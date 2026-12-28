import { BuiltDocumentChunk } from '../chunks/chunk.schema';
import {
  DocumentChunkUpsertRow,
  MetricLockKey,
  NOMIC_EMBEDDING_DIMENSIONS,
} from './ingest.types';

export interface PreparedMetricBatch<T extends MetricLockKey> {
  readonly rows: readonly T[];
  readonly inBatchDuplicatesCollapsed: number;
}

/**
 * Builds a collision-free string key for the 5-part FundMonthlyMetric unique constraint.
 */
export function buildMetricLockKeyString(row: MetricLockKey): string {
  return [
    row.tenantId,
    row.sourceSha256,
    String(row.pageNumber),
    row.section,
    row.metricKey,
  ].join('\u0000');
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Compares two metric lock keys in one fixed canonical order to prevent PostgreSQL lock-order cycles.
 */
export function compareMetricLockKeys(a: MetricLockKey, b: MetricLockKey): number {
  return (
    compareText(a.tenantId, b.tenantId) ||
    compareText(a.sourceSha256, b.sourceSha256) ||
    a.pageNumber - b.pageNumber ||
    compareText(a.section, b.section) ||
    compareText(a.metricKey, b.metricKey)
  );
}

/**
 * Deduplicates duplicate 5-part keys (last row wins, preventing PostgreSQL error 21000)
 * and returns a canonically sorted frozen array without mutating the input array.
 */
export function prepareMetricUpsertBatch<T extends MetricLockKey>(
  rows: readonly T[],
): PreparedMetricBatch<T> {
  const uniqueMap = new Map<string, T>();
  let inBatchDuplicatesCollapsed = 0;

  for (const row of rows) {
    const key = buildMetricLockKeyString(row);
    if (uniqueMap.has(key)) {
      inBatchDuplicatesCollapsed++;
    }
    uniqueMap.set(key, row);
  }

  const sorted = Array.from(uniqueMap.values()).sort(compareMetricLockKeys);
  return Object.freeze({
    rows: Object.freeze(sorted),
    inBatchDuplicatesCollapsed,
  });
}

/**
 * Validates vector dimensions and finiteness and formats a PostgreSQL pgvector literal.
 */
export function formatPgVectorLiteral(
  vector: ArrayLike<number>,
  expectedDims: number = NOMIC_EMBEDDING_DIMENSIONS,
): string {
  if (!Number.isInteger(expectedDims) || expectedDims <= 0) {
    throw new RangeError(`expectedDims must be a positive integer, received ${expectedDims}`);
  }
  if (vector.length !== expectedDims) {
    throw new RangeError(
      `Vector dimension mismatch: expected ${expectedDims}, received ${vector.length}`,
    );
  }

  const parts = new Array<string>(expectedDims);
  for (let i = 0; i < expectedDims; i++) {
    const value = vector[i];
    if (!Number.isFinite(value)) {
      throw new RangeError(`Vector contains non-finite value at index ${i}`);
    }
    parts[i] = String(value);
  }

  return `[${parts.join(',')}]`;
}

/**
 * Pairs built chunks with their embedding vectors, sorts deterministically by (page_number, partIndex),
 * and assigns sequential chunkIndex values starting at 0.
 */
export function prepareChunkUpsertBatch(
  chunks: readonly BuiltDocumentChunk[],
  vectors: readonly Float32Array[],
  tenantId: string,
  expectedDims: number = NOMIC_EMBEDDING_DIMENSIONS,
): readonly DocumentChunkUpsertRow[] {
  if (chunks.length !== vectors.length) {
    throw new Error(
      `Chunk and vector count mismatch: ${chunks.length} chunks versus ${vectors.length} vectors`,
    );
  }

  const paired = chunks.map((chunk, index) => {
    const embedding = vectors[index];
    if (embedding.length !== expectedDims) {
      throw new RangeError(
        `Chunk vector at index ${index} has ${embedding.length} dims, expected ${expectedDims}`,
      );
    }
    for (let i = 0; i < embedding.length; i++) {
      if (!Number.isFinite(embedding[i])) {
        throw new RangeError(`Chunk vector at index ${index} has non-finite value at dim ${i}`);
      }
    }
    return { chunk, embedding };
  });

  paired.sort(
    (a, b) =>
      a.chunk.sourcePointer.page_number - b.chunk.sourcePointer.page_number ||
      a.chunk.partIndex - b.chunk.partIndex,
  );

  const rows: DocumentChunkUpsertRow[] = paired.map(({ chunk, embedding }, chunkIndex) =>
    Object.freeze({
      tenantId,
      chunkIndex,
      chunkType: chunk.chunkType,
      text: chunk.text,
      embedding,
      amc: chunk.sourcePointer.amc,
      fundName: chunk.sourcePointer.fund_name,
      fundSymbol: chunk.sourcePointer.fund_symbol,
      period: chunk.sourcePointer.period,
      filename: chunk.sourcePointer.filename,
      pageNumber: chunk.sourcePointer.page_number,
      sourceUrl: chunk.sourcePointer.source_url,
      sourceSha256: chunk.sourcePointer.sha256,
      partIndex: chunk.partIndex,
      totalParts: chunk.totalParts,
    }),
  );

  return Object.freeze(rows);
}

/**
 * Splits an array into bounded slices of at most batchSize items without mutating the input.
 */
export function splitIntoBatches<T>(
  items: readonly T[],
  batchSize: number,
): readonly (readonly T[])[] {
  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new RangeError(`batchSize must be a positive integer, received ${batchSize}`);
  }
  const batches: (readonly T[])[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }
  return Object.freeze(batches);
}
