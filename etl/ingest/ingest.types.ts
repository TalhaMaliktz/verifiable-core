import { z } from 'zod';
import { NomicDocumentInput, NomicQueryInput } from '../chunks/chunk.schema';
import { ReadyManifestRecord } from '../manifest/manifest.schema';

export const DEFAULT_TENANT_ID = 'public' as const;
export const NOMIC_EMBEDDING_MODEL = 'nomic-ai/nomic-embed-text-v1.5' as const;
export const NOMIC_EMBEDDING_DIMENSIONS = 768 as const;

export interface MetricLockKey {
  readonly tenantId: string;
  readonly sourceSha256: string;
  readonly pageNumber: number;
  readonly section: string;
  readonly metricKey: string;
}

export interface FundMetricUpsertRow extends MetricLockKey {
  readonly amc: string;
  readonly fundName: string;
  readonly fundSymbol: string | null;
  readonly periodYear: number;
  readonly periodMonth: number;
  readonly rawLabel: string;
  readonly rawValue: string;
  readonly numericValue: number | null;
  readonly unit: string;
  readonly sourceUrl: string;
  readonly localPath: string;
  readonly filename: string;
}

export interface DocumentChunkUpsertRow {
  readonly tenantId: string;
  readonly chunkIndex: number;
  readonly chunkType: 'FUND_FACTSHEET' | 'MARKET_COMMENTARY';
  readonly text: string;
  readonly embedding: Float32Array;
  readonly amc: string;
  readonly fundName: string | null;
  readonly fundSymbol: string | null;
  readonly period: string;
  readonly filename: string;
  readonly pageNumber: number;
  readonly sourceUrl: string;
  readonly sourceSha256: string;
  readonly partIndex: number;
  readonly totalParts: number;
}

export interface DocumentUpsertInput {
  readonly title: string;
  readonly fileHash: string;
  readonly fileSize: number;
  readonly embeddingModel: string;
  readonly dimensions: number;
}

export interface FileIngestionPayload {
  readonly tenantId?: string;
  readonly document: DocumentUpsertInput;
  readonly metrics: readonly FundMetricUpsertRow[];
  readonly chunks: readonly DocumentChunkUpsertRow[];
}

export interface FileWriteStats {
  readonly documentId: string;
  readonly metricsUpserted: number;
  readonly inBatchMetricDuplicatesCollapsed: number;
  readonly staleMetricsDeleted: number;
  readonly chunksUpserted: number;
  readonly staleTailChunksDeleted: number;
}

export const CheckpointEntrySchema = z
  .object({
    sha256: z
      .string()
      .trim()
      .regex(/^[a-f0-9]{64}$/i, 'Expected 64-character hex SHA-256')
      .transform((value) => value.toLowerCase()),
    localPath: z.string().trim().min(1, 'localPath is required'),
    amc: z.string().trim().min(1, 'amc is required'),
    completedAt: z
      .string()
      .trim()
      .refine((value) => !Number.isNaN(Date.parse(value)), {
        message: 'completedAt must be a valid ISO timestamp',
      }),
    metricsWritten: z.number().int().nonnegative(),
    chunksWritten: z.number().int().nonnegative(),
    modelName: z.string().trim().min(1, 'modelName is required'),
  })
  .readonly();

export type CheckpointEntry = z.infer<typeof CheckpointEntrySchema>;

export interface RetrievedCitationChunk {
  readonly id: string;
  readonly documentId: string;
  readonly documentTitle: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly amc: string | null;
  readonly fundName: string | null;
  readonly fundSymbol: string | null;
  readonly period: string | null;
  readonly filename: string | null;
  readonly pageNumber: number | null;
  readonly sourceUrl: string | null;
  readonly rrfScore: number;
}

export interface CorpusRepository {
  upsertFileAtomic(payload: FileIngestionPayload): Promise<FileWriteStats>;
  queryHybridCitations(
    queryVector: Float32Array,
    queryText: string,
    limit?: number,
  ): Promise<readonly RetrievedCitationChunk[]>;
  close(): Promise<void>;
}

export interface ChunkEmbedder {
  readonly modelName: string;
  readonly dimensions: number;
  embedDocumentBatch(inputs: readonly NomicDocumentInput[]): Promise<readonly Float32Array[]>;
  embedQuery(input: NomicQueryInput): Promise<Float32Array>;
}

export interface CheckpointStore {
  load(): Promise<ReadonlyMap<string, CheckpointEntry>>;
  markCompleted(entry: CheckpointEntry): Promise<void>;
}

export interface IngestRunOptions {
  readonly manifestPath: string;
  readonly corpusRootDir?: string;
  readonly tenantId?: string;
  readonly limit?: number;
  readonly amcFilter?: string;
  readonly resume?: boolean;
  readonly dryRun?: boolean;
  readonly onProgress?: (event: {
    readonly localPath: string;
    readonly status: 'SKIPPED_CHECKPOINT' | 'INGESTED' | 'DRY_RUN' | 'FAILED';
    readonly metricsWritten: number;
    readonly chunksWritten: number;
    readonly message?: string;
  }) => void;
}

export interface FileFailureRecord {
  readonly localPath: string;
  readonly sha256: string;
  readonly stage: 'EXTRACT' | 'EMBED' | 'DB_WRITE' | 'CHECKPOINT';
  readonly message: string;
}

export interface IngestRunSummary {
  readonly manifestRowsSeen: number;
  readonly manifestSkipped: number;
  readonly filesSkippedAmcFilter: number;
  readonly filesSkippedCheckpoint: number;
  readonly filesRead: number;
  readonly filesIngested: number;
  readonly filesFailed: number;
  readonly pagesProcessed: number;
  readonly vlmFallbackPages: number;
  readonly invalidNormalizedPages: number;
  readonly metricRecordsMade: number;
  readonly metricCollisions: number;
  readonly rejectedMetrics: number;
  readonly inBatchMetricDuplicatesCollapsed: number;
  readonly staleMetricsDeleted: number;
  readonly chunksWritten: number;
  readonly staleTailChunksDeleted: number;
  readonly deadLetterEntriesWritten: number;
  readonly dryRun: boolean;
  readonly failures: readonly FileFailureRecord[];
}

export type ManifestRecordForIngest = ReadyManifestRecord;
