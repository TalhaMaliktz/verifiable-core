import 'dotenv/config';
import { Pool } from 'pg';
import {
  BackfillResolutionTier,
  PageSymbolMap,
  buildAmcScopedSymbolIndex,
  buildPageSymbolKey,
  loadDefaultCorpusCatalog,
  recordPageResolution,
  resolveChunkFundSymbol,
  resolveMetricFundSymbol,
} from './index';

const CHUNK_BATCH_SIZE = 1000;
const METRIC_BATCH_SIZE = 2000;

interface ChunkRow {
  id: string;
  tenant_id: string;
  source_sha256: string;
  page_number: number;
  amc: string;
  chunk_type: string;
  fund_name: string | null;
  fund_symbol: string | null;
  text: string;
}

interface MetricRow {
  id: string;
  tenant_id: string;
  source_sha256: string;
  page_number: number;
  amc: string;
  fund_name: string;
  fund_symbol: string | null;
}

interface RowUpdate {
  readonly id: string;
  readonly symbol: string | null;
  readonly fundName: string;
}

async function applyBatchedUpdates(
  updates: readonly RowUpdate[],
  batchSize: number,
  executeSlice: (ids: string[], symbols: (string | null)[], fundNames: string[]) => Promise<number>,
): Promise<number> {
  let totalUpdated = 0;
  for (let i = 0; i < updates.length; i += batchSize) {
    const slice = updates.slice(i, i + batchSize);
    const ids = slice.map((item) => item.id);
    const symbols = slice.map((item) => item.symbol);
    const fundNames = slice.map((item) => item.fundName);
    totalUpdated += await executeSlice(ids, symbols, fundNames);
  }
  return totalUpdated;
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || connectionString.trim().length === 0) {
    throw new Error('DATABASE_URL is required to run fund_symbol backfill.');
  }

  const dryRun = process.argv.slice(2).includes('--dry-run');
  const catalog = loadDefaultCorpusCatalog();
  const index = buildAmcScopedSymbolIndex(catalog);
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 10000 });

  try {
    const chunkRes = await pool.query<ChunkRow>(`
      SELECT
        id,
        tenant_id,
        source_sha256,
        page_number,
        amc,
        chunk_type,
        fund_name,
        fund_symbol,
        text
      FROM "DocumentChunk"
      WHERE chunk_type = 'FUND_FACTSHEET'
        AND source_sha256 IS NOT NULL
        AND page_number IS NOT NULL
        AND amc IS NOT NULL
      ORDER BY tenant_id ASC, source_sha256 ASC, page_number ASC, "chunkIndex" ASC, id ASC;
    `);

    const tierCounts: Record<BackfillResolutionTier, number> = {
      T1_FUND_NAME: 0,
      T2_CUSTOM_SECTION: 0,
      UNMATCHED: 0,
    };

    const pageSymbolMap: PageSymbolMap = new Map();
    const chunkUpdates: RowUpdate[] = [];
    let chunksClearedToNull = 0;
    let chunkNamesRepaired = 0;

    for (const row of chunkRes.rows) {
      const match = resolveChunkFundSymbol(index, {
        amc: row.amc,
        chunkType: row.chunk_type,
        fundName: row.fund_name,
        text: row.text,
      });

      if (match === null) {
        tierCounts.UNMATCHED++;
        if (row.fund_symbol !== null && row.fund_name !== null) {
          chunksClearedToNull++;
          chunkUpdates.push({ id: row.id, symbol: null, fundName: row.fund_name });
        }
        continue;
      }

      tierCounts[match.tier]++;
      recordPageResolution(
        pageSymbolMap,
        buildPageSymbolKey(row.tenant_id, row.source_sha256, row.page_number),
        { fundSymbol: match.fundSymbol, canonicalFundName: match.canonicalFundName },
      );

      const symbolChanged = row.fund_symbol !== match.fundSymbol;
      const nameChanged = row.fund_name !== match.canonicalFundName;
      if (symbolChanged || nameChanged) {
        if (row.fund_symbol !== null && match.fundSymbol === null) {
          chunksClearedToNull++;
        }
        if (nameChanged) {
          chunkNamesRepaired++;
        }
        chunkUpdates.push({
          id: row.id,
          symbol: match.fundSymbol,
          fundName: match.canonicalFundName,
        });
      }
    }

    let pageConflicts = 0;
    for (const entry of pageSymbolMap.values()) {
      if (entry.kind === 'CONFLICT') {
        pageConflicts++;
      }
    }

    const metricRes = await pool.query<MetricRow>(`
      SELECT
        id,
        tenant_id,
        source_sha256,
        page_number,
        amc,
        fund_name,
        fund_symbol
      FROM "FundMonthlyMetric"
      ORDER BY tenant_id ASC, source_sha256 ASC, page_number ASC, section ASC, metric_key ASC, id ASC;
    `);

    let metricsMatched = 0;
    let metricsUnmatched = 0;
    let metricsClearedToNull = 0;
    let metricNamesRepaired = 0;
    const metricUpdates: RowUpdate[] = [];

    for (const row of metricRes.rows) {
      const resolved = resolveMetricFundSymbol(index, pageSymbolMap, {
        tenantId: row.tenant_id,
        sourceSha256: row.source_sha256,
        pageNumber: row.page_number,
        amc: row.amc,
        fundName: row.fund_name,
      });

      if (resolved === null) {
        metricsUnmatched++;
        if (row.fund_symbol !== null) {
          metricsClearedToNull++;
          metricUpdates.push({ id: row.id, symbol: null, fundName: row.fund_name });
        }
        continue;
      }

      metricsMatched++;
      const symbolChanged = row.fund_symbol !== resolved.fundSymbol;
      const nameChanged = row.fund_name !== resolved.canonicalFundName;
      if (symbolChanged || nameChanged) {
        if (row.fund_symbol !== null && resolved.fundSymbol === null) {
          metricsClearedToNull++;
        }
        if (nameChanged) {
          metricNamesRepaired++;
        }
        metricUpdates.push({
          id: row.id,
          symbol: resolved.fundSymbol,
          fundName: resolved.canonicalFundName,
        });
      }
    }

    let chunkRowsUpdated = 0;
    let metricRowsUpdated = 0;

    if (!dryRun && (chunkUpdates.length > 0 || metricUpdates.length > 0)) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        chunkRowsUpdated = await applyBatchedUpdates(
          chunkUpdates,
          CHUNK_BATCH_SIZE,
          async (ids, symbols, fundNames) => {
            const result = await client.query(
              `
              UPDATE "DocumentChunk" AS c
              SET
                "fund_symbol" = u.symbol,
                "fund_name" = u.fund_name
              FROM unnest($1::text[], $2::text[], $3::text[]) AS u(id, symbol, fund_name)
              WHERE c.id = u.id
                AND c."chunk_type" = 'FUND_FACTSHEET'
                AND (
                  c."fund_symbol" IS DISTINCT FROM u.symbol
                  OR c."fund_name" IS DISTINCT FROM u.fund_name
                );
              `,
              [ids, symbols, fundNames],
            );
            return result.rowCount ?? 0;
          },
        );

        metricRowsUpdated = await applyBatchedUpdates(
          metricUpdates,
          METRIC_BATCH_SIZE,
          async (ids, symbols, fundNames) => {
            const result = await client.query(
              `
              UPDATE "FundMonthlyMetric" AS m
              SET
                "fund_symbol" = u.symbol,
                "fund_name" = u.fund_name
              FROM unnest($1::text[], $2::text[], $3::text[]) AS u(id, symbol, fund_name)
              WHERE m.id = u.id
                AND (
                  m."fund_symbol" IS DISTINCT FROM u.symbol
                  OR m."fund_name" IS DISTINCT FROM u.fund_name
                );
              `,
              [ids, symbols, fundNames],
            );
            return result.rowCount ?? 0;
          },
        );

        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    const postChunks = await pool.query<{
      factsheetTotal: number;
      factsheetWithSymbol: number;
      factsheetNullSymbol: number;
      commentaryTotal: number;
      commentaryWithSymbol: number;
    }>(`
      SELECT
        COUNT(*) FILTER (WHERE chunk_type = 'FUND_FACTSHEET')::int AS "factsheetTotal",
        COUNT(*) FILTER (WHERE chunk_type = 'FUND_FACTSHEET' AND fund_symbol IS NOT NULL)::int AS "factsheetWithSymbol",
        COUNT(*) FILTER (WHERE chunk_type = 'FUND_FACTSHEET' AND fund_symbol IS NULL)::int AS "factsheetNullSymbol",
        COUNT(*) FILTER (WHERE chunk_type = 'MARKET_COMMENTARY')::int AS "commentaryTotal",
        COUNT(*) FILTER (WHERE chunk_type = 'MARKET_COMMENTARY' AND fund_symbol IS NOT NULL)::int AS "commentaryWithSymbol"
      FROM "DocumentChunk";
    `);

    const postMetrics = await pool.query<{
      metricTotal: number;
      metricWithSymbol: number;
      metricNullSymbol: number;
    }>(`
      SELECT
        COUNT(*)::int AS "metricTotal",
        COUNT(*) FILTER (WHERE fund_symbol IS NOT NULL)::int AS "metricWithSymbol",
        COUNT(*) FILTER (WHERE fund_symbol IS NULL)::int AS "metricNullSymbol"
      FROM "FundMonthlyMetric";
    `);

    const summary = {
      dryRun,
      catalogSummary: catalog.sourceSummary,
      pageConflicts,
      chunks: {
        factsheetScanned: chunkRes.rows.length,
        matched: chunkRes.rows.length - tierCounts.UNMATCHED,
        unmatched: tierCounts.UNMATCHED,
        clearedToNull: chunksClearedToNull,
        namesRepaired: chunkNamesRepaired,
        matchPct:
          chunkRes.rows.length > 0
            ? Number(
                (
                  (100 * (chunkRes.rows.length - tierCounts.UNMATCHED)) /
                  chunkRes.rows.length
                ).toFixed(2),
              )
            : 0,
        tierCounts,
        pendingUpdates: chunkUpdates.length,
        rowsUpdated: chunkRowsUpdated,
      },
      metrics: {
        scanned: metricRes.rows.length,
        matched: metricsMatched,
        unmatched: metricsUnmatched,
        clearedToNull: metricsClearedToNull,
        namesRepaired: metricNamesRepaired,
        matchPct:
          metricRes.rows.length > 0
            ? Number(((100 * metricsMatched) / metricRes.rows.length).toFixed(2))
            : 0,
        pendingUpdates: metricUpdates.length,
        rowsUpdated: metricRowsUpdated,
      },
      postRunDatabaseState: {
        documentChunk: postChunks.rows[0],
        fundMonthlyMetric: postMetrics.rows[0],
      },
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(`fund_symbol backfill failed: ${message}`);
  process.exit(1);
});
