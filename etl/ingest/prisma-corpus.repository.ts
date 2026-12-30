import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import {
  formatPgVectorLiteral,
  prepareMetricUpsertBatch,
  splitIntoBatches,
} from './batch-utils';
import {
  CorpusRepository,
  DEFAULT_TENANT_ID,
  FileIngestionPayload,
  FileWriteStats,
  NOMIC_EMBEDDING_DIMENSIONS,
  RetrievedCitationChunk,
} from './ingest.types';

const METRIC_UPSERT_BATCH_SIZE = 200;
const CHUNK_UPSERT_BATCH_SIZE = 25;
const RRF_K = 60;

interface RawCandidateChunk {
  id: string;
  documentId: string;
  documentTitle: string;
  chunkIndex: number;
  text: string;
  amc: string | null;
  fundName: string | null;
  fundSymbol: string | null;
  period: string | null;
  filename: string | null;
  pageNumber: number | null;
  sourceUrl: string | null;
}

/**
 * Prisma/pgvector repository isolating transactional, deadlock-safe, idempotent SQL upserts
 * and hybrid citation retrieval from the ingestion adapter and CLI.
 */
export class PrismaCorpusRepository implements CorpusRepository {
  private readonly pool: Pool;
  private readonly prisma: PrismaClient;

  constructor(connectionString: string | undefined = process.env.DATABASE_URL) {
    if (!connectionString || connectionString.trim().length === 0) {
      throw new Error('DATABASE_URL is required to construct PrismaCorpusRepository.');
    }
    this.pool = new Pool({ connectionString });
    const adapter = new PrismaPg(this.pool);
    this.prisma = new PrismaClient({ adapter });
  }

  async upsertFileAtomic(payload: FileIngestionPayload): Promise<FileWriteStats> {
    const preparedMetrics = prepareMetricUpsertBatch(payload.metrics);
    const orderedChunks = [...payload.chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);

    return this.prisma.$transaction(
      async (tx) => {
        const document = await tx.document.upsert({
          where: { fileHash: payload.document.fileHash },
          create: {
            title: payload.document.title,
            fileHash: payload.document.fileHash,
            fileSize: payload.document.fileSize,
            status: 'PROCESSING',
            errorMessage: null,
            embeddingModel: payload.document.embeddingModel,
            dimensions: payload.document.dimensions,
          },
          update: {
            title: payload.document.title,
            fileSize: payload.document.fileSize,
            status: 'PROCESSING',
            errorMessage: null,
            embeddingModel: payload.document.embeddingModel,
            dimensions: payload.document.dimensions,
          },
          select: { id: true },
        });

        const tenantId = payload.tenantId ?? DEFAULT_TENANT_ID;
        // Prune stale metrics for this file inside the transaction so re-ingestion never leaves old keys behind.
        const deletedMetrics = await tx.fundMonthlyMetric.deleteMany({
          where: {
            tenantId,
            sourceSha256: payload.document.fileHash,
          },
        });

        const metricBatches = splitIntoBatches(preparedMetrics.rows, METRIC_UPSERT_BATCH_SIZE);
        for (const batch of metricBatches) {
          const values = batch.map(
            (row) => Prisma.sql`(
              gen_random_uuid()::text,
              ${row.tenantId},
              ${row.amc},
              ${row.fundName},
              ${row.fundSymbol},
              ${row.periodYear},
              ${row.periodMonth},
              ${row.section},
              ${row.metricKey},
              ${row.rawLabel},
              ${row.rawValue},
              ${row.numericValue},
              ${row.unit},
              ${row.sourceUrl},
              ${row.localPath},
              ${row.filename},
              ${row.sourceSha256},
              ${row.pageNumber},
              NOW(),
              NOW()
            )`,
          );

          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "FundMonthlyMetric" (
              "id",
              "tenant_id",
              "amc",
              "fund_name",
              "fund_symbol",
              "period_year",
              "period_month",
              "section",
              "metric_key",
              "raw_label",
              "raw_value",
              "numeric_value",
              "unit",
              "source_url",
              "local_path",
              "filename",
              "source_sha256",
              "page_number",
              "createdAt",
              "updatedAt"
            )
            VALUES ${Prisma.join(values)}
            ON CONFLICT ("tenant_id", "source_sha256", "page_number", "section", "metric_key")
            DO UPDATE SET
              "amc" = EXCLUDED."amc",
              "fund_name" = EXCLUDED."fund_name",
              "fund_symbol" = EXCLUDED."fund_symbol",
              "period_year" = EXCLUDED."period_year",
              "period_month" = EXCLUDED."period_month",
              "raw_label" = EXCLUDED."raw_label",
              "raw_value" = EXCLUDED."raw_value",
              "numeric_value" = EXCLUDED."numeric_value",
              "unit" = EXCLUDED."unit",
              "source_url" = EXCLUDED."source_url",
              "local_path" = EXCLUDED."local_path",
              "filename" = EXCLUDED."filename",
              "updatedAt" = NOW()
          `);
        }

        const chunkBatches = splitIntoBatches(orderedChunks, CHUNK_UPSERT_BATCH_SIZE);
        for (const batch of chunkBatches) {
          const values = batch.map((row) => {
            const vectorLiteral = formatPgVectorLiteral(
              row.embedding,
              payload.document.dimensions,
            );
            return Prisma.sql`(
              gen_random_uuid()::text,
              ${row.chunkIndex},
              ${row.text},
              ${document.id},
              ${vectorLiteral}::vector,
              ${row.tenantId},
              ${row.chunkType},
              ${row.amc},
              ${row.fundName},
              ${row.fundSymbol},
              ${row.period},
              ${row.filename},
              ${row.pageNumber},
              ${row.sourceUrl},
              ${row.sourceSha256},
              ${row.partIndex},
              ${row.totalParts},
              NOW()
            )`;
          });

          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "DocumentChunk" (
              "id",
              "chunkIndex",
              "text",
              "documentId",
              "embedding",
              "tenant_id",
              "chunk_type",
              "amc",
              "fund_name",
              "fund_symbol",
              "period",
              "filename",
              "page_number",
              "source_url",
              "source_sha256",
              "part_index",
              "total_parts",
              "createdAt"
            )
            VALUES ${Prisma.join(values)}
            ON CONFLICT ("documentId", "chunkIndex")
            DO UPDATE SET
              "text" = EXCLUDED."text",
              "embedding" = EXCLUDED."embedding",
              "tenant_id" = EXCLUDED."tenant_id",
              "chunk_type" = EXCLUDED."chunk_type",
              "amc" = EXCLUDED."amc",
              "fund_name" = EXCLUDED."fund_name",
              "fund_symbol" = EXCLUDED."fund_symbol",
              "period" = EXCLUDED."period",
              "filename" = EXCLUDED."filename",
              "page_number" = EXCLUDED."page_number",
              "source_url" = EXCLUDED."source_url",
              "source_sha256" = EXCLUDED."source_sha256",
              "part_index" = EXCLUDED."part_index",
              "total_parts" = EXCLUDED."total_parts"
          `);
        }

        const deletedTail = await tx.documentChunk.deleteMany({
          where: {
            documentId: document.id,
            chunkIndex: { gte: orderedChunks.length },
          },
        });

        await tx.document.update({
          where: { id: document.id },
          data: { status: 'COMPLETED', errorMessage: null },
        });

        return Object.freeze({
          documentId: document.id,
          metricsUpserted: preparedMetrics.rows.length,
          inBatchMetricDuplicatesCollapsed: preparedMetrics.inBatchDuplicatesCollapsed,
          staleMetricsDeleted: deletedMetrics.count,
          chunksUpserted: orderedChunks.length,
          staleTailChunksDeleted: deletedTail.count,
        });
      },
      { maxWait: 15000, timeout: 120000 },
    );
  }

  async queryHybridCitations(
    queryVector: Float32Array,
    queryText: string,
    limit: number = 5,
  ): Promise<readonly RetrievedCitationChunk[]> {
    const candidateLimit = Math.max(limit * 4, 20);
    const vectorLiteral = formatPgVectorLiteral(queryVector, NOMIC_EMBEDDING_DIMENSIONS);

    const [denseCandidates, sparseCandidates] = await Promise.all([
      this.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL hnsw.ef_search = 100;');
        return tx.$queryRaw<RawCandidateChunk[]>`
          SELECT
            c.id,
            c."documentId",
            d.title AS "documentTitle",
            c."chunkIndex",
            c.text,
            c.amc,
            c."fund_name" AS "fundName",
            c."fund_symbol" AS "fundSymbol",
            c.period,
            c.filename,
            c."page_number" AS "pageNumber",
            c."source_url" AS "sourceUrl"
          FROM "DocumentChunk" c
          JOIN "Document" d ON c."documentId" = d.id
          WHERE vector_dims(c.embedding) = 768
            AND d.status = 'COMPLETED'
          ORDER BY (c.embedding::vector(768)) <=> ${vectorLiteral}::vector(768) ASC
          LIMIT ${candidateLimit};
        `;
      }),
      this.prisma.$queryRaw<RawCandidateChunk[]>`
        SELECT
          c.id,
          c."documentId",
          d.title AS "documentTitle",
          c."chunkIndex",
          c.text,
          c.amc,
          c."fund_name" AS "fundName",
          c."fund_symbol" AS "fundSymbol",
          c.period,
          c.filename,
          c."page_number" AS "pageNumber",
          c."source_url" AS "sourceUrl"
        FROM "DocumentChunk" c
        JOIN "Document" d ON c."documentId" = d.id
        WHERE d.status = 'COMPLETED'
          AND to_tsvector('english', c.text) @@ plainto_tsquery('english', ${queryText})
        ORDER BY ts_rank(to_tsvector('english', c.text), plainto_tsquery('english', ${queryText})) DESC
        LIMIT ${candidateLimit};
      `,
    ]);

    const fused = new Map<string, { chunk: RawCandidateChunk; rrfScore: number }>();

    denseCandidates.forEach((chunk, index) => {
      fused.set(chunk.id, { chunk, rrfScore: 1 / (RRF_K + index + 1) });
    });
    sparseCandidates.forEach((chunk, index) => {
      const existing = fused.get(chunk.id);
      if (existing) {
        existing.rrfScore += 1 / (RRF_K + index + 1);
      } else {
        fused.set(chunk.id, { chunk, rrfScore: 1 / (RRF_K + index + 1) });
      }
    });

    const ranked = Array.from(fused.values())
      .sort((a, b) => b.rrfScore - a.rrfScore)
      .slice(0, limit)
      .map(({ chunk, rrfScore }) =>
        Object.freeze({
          ...chunk,
          rrfScore: Number(rrfScore.toFixed(6)),
        }),
      );

    return Object.freeze(ranked);
  }

  async close(): Promise<void> {
    await this.prisma.$disconnect();
    await this.pool.end();
  }
}
