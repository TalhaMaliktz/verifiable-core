import 'dotenv/config';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Pool } from 'pg';
import { buildAliasIndex } from './alias-resolver';
import { CorpusFundObservation, buildCorpusAliasCatalog } from './corpus-catalog.builder';

const DEFAULT_OUTPUT_PATH = path.resolve(__dirname, 'corpus-catalog.json');

async function writeCatalogSummary(
  outputPath: string,
  observedAmcCount: number,
  observedFundRows: number,
  observations: readonly CorpusFundObservation[],
  observedAmcs: readonly string[],
): Promise<void> {
  const catalog = buildCorpusAliasCatalog(observations, observedAmcs);
  const index = buildAliasIndex(catalog);

  let collidingAliasCount = 0;
  const sampleCollisions: string[] = [];
  for (const [alias, ids] of index.aliasToEntityIds.entries()) {
    if (ids.size > 1) {
      collidingAliasCount++;
      if (sampleCollisions.length < 15) {
        sampleCollisions.push(`${alias} -> [${Array.from(ids).sort().join(', ')}]`);
      }
    }
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');

  console.log(
    JSON.stringify(
      {
        outputPath,
        observedAmcs: observedAmcCount,
        observedFundRows,
        amcCount: catalog.sourceSummary.amcCount,
        seriesCount: catalog.sourceSummary.seriesCount,
        fundCount: catalog.sourceSummary.fundCount,
        verifiedSymbolCount: catalog.sourceSummary.verifiedSymbolCount,
        symbollessFundCount: catalog.sourceSummary.symbollessFundCount,
        totalAliasKeys: index.aliasToEntityIds.size,
        collidingAliasCount,
        sampleCollisions,
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  const curatedOnly = process.argv.includes('--curated-only');
  const outputArgIdx = process.argv.indexOf('--output');
  const outputPath =
    outputArgIdx !== -1 && process.argv[outputArgIdx + 1]
      ? path.resolve(process.argv[outputArgIdx + 1])
      : DEFAULT_OUTPUT_PATH;

  if (curatedOnly) {
    await writeCatalogSummary(outputPath, 0, 0, [], []);
    return;
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || connectionString.trim().length === 0) {
    throw new Error('DATABASE_URL is required to extract the corpus alias catalog.');
  }

  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  try {
    const amcResult = await pool.query<{ amc: string }>(`
      SELECT DISTINCT amc
      FROM "DocumentChunk"
      WHERE amc IS NOT NULL
      ORDER BY amc ASC;
    `);
    const observedAmcs = amcResult.rows.map((row) => row.amc);

    const fundResult = await pool.query<{
      amc: string;
      fund_name: string;
      sample_filename: string | null;
      chunk_count: number;
    }>(`
      SELECT
        amc,
        fund_name,
        MIN(filename) AS sample_filename,
        COUNT(*)::int AS chunk_count
      FROM "DocumentChunk"
      WHERE amc IS NOT NULL
        AND fund_name IS NOT NULL
      GROUP BY amc, fund_name
      ORDER BY amc ASC, chunk_count DESC, fund_name ASC;
    `);

    const observations: CorpusFundObservation[] = fundResult.rows.map((row) => ({
      amc: row.amc,
      fundName: row.fund_name,
      sampleFilename: row.sample_filename,
      chunkCount: row.chunk_count,
    }));

    await writeCatalogSummary(
      outputPath,
      observedAmcs.length,
      observations.length,
      observations,
      observedAmcs,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Failed to build corpus alias catalog: ${message}`);
  process.exit(1);
});
