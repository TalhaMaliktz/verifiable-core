import { buildChunksFromBundle } from '../chunks/chunk.builder';
import { BuiltDocumentChunk } from '../chunks/chunk.schema';
import { extractDocument } from '../extractor/document-extractor';
import { streamManifest } from '../manifest/manifest.loader';
import { ReadyManifestRecord } from '../manifest/manifest.schema';
import { normalizeExtractedPage } from '../records/fund-record.normalizer';
import {
  AmcScopedSymbolIndex,
  ChunkSymbolInput,
  FundSymbolMatch,
  buildAmcScopedSymbolIndex,
  loadDefaultCorpusCatalog,
  resolveChunkFundSymbol,
} from '../resolver';
import {
  prepareChunkUpsertBatch,
  prepareMetricUpsertBatch,
} from './batch-utils';
import { DeadLetterEntry, DeadLetterStore } from './dead-letter.store';
import {
  CheckpointStore,
  ChunkEmbedder,
  CorpusRepository,
  DEFAULT_TENANT_ID,
  FileFailureRecord,
  FundMetricUpsertRow,
  IngestRunOptions,
  IngestRunSummary,
} from './ingest.types';

let cachedDefaultSymbolIndex: AmcScopedSymbolIndex | null = null;

function defaultResolveFundEntity(input: ChunkSymbolInput): FundSymbolMatch | null {
  if (cachedDefaultSymbolIndex === null) {
    cachedDefaultSymbolIndex = buildAmcScopedSymbolIndex(loadDefaultCorpusCatalog());
  }
  return resolveChunkFundSymbol(cachedDefaultSymbolIndex, input);
}

export interface CorpusIngestionAdapterDeps {
  readonly repository: CorpusRepository;
  readonly embedder: ChunkEmbedder;
  readonly checkpointStore: CheckpointStore;
  readonly deadLetterStore?: DeadLetterStore;
  readonly extractDocumentFn?: typeof extractDocument;
  readonly resolveFundSymbolFn?: (input: ChunkSymbolInput) => string | null;
  readonly resolveFundEntityFn?: (input: ChunkSymbolInput) => FundSymbolMatch | null;
}

/**
 * Single read-only Adapter coordinating WP1 -> WP2 -> WP3 -> WP4 -> ONNX embedding ->
 * transactional Repository upsert -> commit-then-checkpoint persistence.
 * Never mutates or unlinks source files inside the corpus directory.
 */
export class CorpusIngestionAdapter {
  private readonly repository: CorpusRepository;
  private readonly embedder: ChunkEmbedder;
  private readonly checkpointStore: CheckpointStore;
  private readonly deadLetterStore: DeadLetterStore | undefined;
  private readonly extractDocumentFn: typeof extractDocument;
  private readonly resolveFundSymbolFn: ((input: ChunkSymbolInput) => string | null) | undefined;
  private readonly resolveFundEntityFn: (input: ChunkSymbolInput) => FundSymbolMatch | null;

  constructor(deps: CorpusIngestionAdapterDeps) {
    this.repository = deps.repository;
    this.embedder = deps.embedder;
    this.checkpointStore = deps.checkpointStore;
    this.deadLetterStore = deps.deadLetterStore;
    this.extractDocumentFn = deps.extractDocumentFn ?? extractDocument;
    this.resolveFundSymbolFn = deps.resolveFundSymbolFn;
    this.resolveFundEntityFn = deps.resolveFundEntityFn ?? defaultResolveFundEntity;
  }

  async run(options: IngestRunOptions): Promise<IngestRunSummary> {
    const tenantId = options.tenantId ?? DEFAULT_TENANT_ID;
    const resume = options.resume ?? true;
    const dryRun = options.dryRun ?? false;
    const amcFilter = options.amcFilter?.trim().toLowerCase() || null;
    const limit = options.limit !== undefined && options.limit > 0 ? options.limit : null;

    const loadedCheckpoints = resume ? await this.checkpointStore.load() : new Map();
    const completedHashes = new Set<string>(loadedCheckpoints.keys());

    let manifestRowsSeen = 0;
    let manifestSkipped = 0;
    let filesSkippedAmcFilter = 0;
    let filesSkippedCheckpoint = 0;
    let filesRead = 0;
    let filesIngested = 0;
    let filesFailed = 0;
    let pagesProcessed = 0;
    let vlmFallbackPages = 0;
    let invalidNormalizedPages = 0;
    let metricRecordsMade = 0;
    let metricCollisions = 0;
    let rejectedMetrics = 0;
    let inBatchMetricDuplicatesCollapsed = 0;
    let staleMetricsDeleted = 0;
    let chunksWritten = 0;
    let staleTailChunksDeleted = 0;
    let deadLetterEntriesWritten = 0;
    const failures: FileFailureRecord[] = [];

    const manifestStream = streamManifest({
      manifestPath: options.manifestPath,
      corpusRootDir: options.corpusRootDir,
      verifyFilesExist: true,
    });

    for await (const outcome of manifestStream) {
      manifestRowsSeen++;
      if (outcome.status !== 'READY') {
        manifestSkipped++;
        continue;
      }

      const record = outcome.data;
      if (amcFilter !== null && record.amc.toLowerCase() !== amcFilter) {
        filesSkippedAmcFilter++;
        continue;
      }

      // Limit caps how many ready files are attempted in this run (checkpoint skips do not consume budget).
      if (resume && completedHashes.has(record.sha256)) {
        filesSkippedCheckpoint++;
        options.onProgress?.({
          localPath: record.local_path,
          status: 'SKIPPED_CHECKPOINT',
          metricsWritten: 0,
          chunksWritten: 0,
        });
        continue;
      }

      if (limit !== null && filesRead >= limit) {
        break;
      }

      filesRead++;
      let stage: FileFailureRecord['stage'] = 'EXTRACT';

      try {
        const extracted = await this.extractFileBundles(record, tenantId);
        pagesProcessed += extracted.pagesProcessed;
        vlmFallbackPages += extracted.vlmFallbackPages;
        invalidNormalizedPages += extracted.invalidNormalizedPages;
        metricCollisions += extracted.metricCollisions;
        rejectedMetrics += extracted.rejectedMetrics;

        if (this.deadLetterStore && extracted.deadLetterEntries.length > 0) {
          deadLetterEntriesWritten += await this.deadLetterStore.appendMany(
            extracted.deadLetterEntries,
          );
        }

        const preparedMetrics = prepareMetricUpsertBatch(extracted.metrics);
        inBatchMetricDuplicatesCollapsed += preparedMetrics.inBatchDuplicatesCollapsed;

        if (dryRun) {
          metricRecordsMade += preparedMetrics.rows.length;
          chunksWritten += extracted.chunks.length;
          options.onProgress?.({
            localPath: record.local_path,
            status: 'DRY_RUN',
            metricsWritten: preparedMetrics.rows.length,
            chunksWritten: extracted.chunks.length,
          });
          continue;
        }

        stage = 'EMBED';
        const embeddingInputs = extracted.chunks.map((chunk) => chunk.embeddingInput);
        const vectors = await this.embedder.embedDocumentBatch(embeddingInputs);
        const chunkRows = prepareChunkUpsertBatch(
          extracted.chunks,
          vectors,
          tenantId,
          this.embedder.dimensions,
        );

        stage = 'DB_WRITE';
        const writeStats = await this.repository.upsertFileAtomic({
          tenantId,
          document: {
            title: record.filename,
            fileHash: record.sha256,
            fileSize: record.bytes,
            embeddingModel: this.embedder.modelName,
            dimensions: this.embedder.dimensions,
          },
          metrics: preparedMetrics.rows,
          chunks: chunkRows,
        });

        metricRecordsMade += writeStats.metricsUpserted;
        staleMetricsDeleted += writeStats.staleMetricsDeleted;
        chunksWritten += writeStats.chunksUpserted;
        staleTailChunksDeleted += writeStats.staleTailChunksDeleted;

        // Commit-then-checkpoint ordering: record checkpoint strictly after DB transaction commits.
        stage = 'CHECKPOINT';
        await this.checkpointStore.markCompleted({
          sha256: record.sha256,
          localPath: record.local_path,
          amc: record.amc,
          completedAt: new Date().toISOString(),
          metricsWritten: writeStats.metricsUpserted,
          chunksWritten: writeStats.chunksUpserted,
          modelName: this.embedder.modelName,
        });
        completedHashes.add(record.sha256);
        filesIngested++;

        options.onProgress?.({
          localPath: record.local_path,
          status: 'INGESTED',
          metricsWritten: writeStats.metricsUpserted,
          chunksWritten: writeStats.chunksUpserted,
        });
      } catch (error: unknown) {
        filesFailed++;
        const message = error instanceof Error ? error.message : String(error);
        failures.push(
          Object.freeze({
            localPath: record.local_path,
            sha256: record.sha256,
            stage,
            message,
          }),
        );
        options.onProgress?.({
          localPath: record.local_path,
          status: 'FAILED',
          metricsWritten: 0,
          chunksWritten: 0,
          message: `[${stage}] ${message}`,
        });
      }
    }

    return Object.freeze({
      manifestRowsSeen,
      manifestSkipped,
      filesSkippedAmcFilter,
      filesSkippedCheckpoint,
      filesRead,
      filesIngested,
      filesFailed,
      pagesProcessed,
      vlmFallbackPages,
      invalidNormalizedPages,
      metricRecordsMade,
      metricCollisions,
      rejectedMetrics,
      inBatchMetricDuplicatesCollapsed,
      staleMetricsDeleted,
      chunksWritten,
      staleTailChunksDeleted,
      deadLetterEntriesWritten,
      dryRun,
      failures: Object.freeze(failures),
    });
  }

  private async extractFileBundles(
    record: ReadyManifestRecord,
    tenantId: string,
  ): Promise<{
    readonly metrics: readonly FundMetricUpsertRow[];
    readonly chunks: readonly BuiltDocumentChunk[];
    readonly deadLetterEntries: readonly DeadLetterEntry[];
    readonly pagesProcessed: number;
    readonly vlmFallbackPages: number;
    readonly invalidNormalizedPages: number;
    readonly metricCollisions: number;
    readonly rejectedMetrics: number;
  }> {
    const metrics: FundMetricUpsertRow[] = [];
    const chunks: BuiltDocumentChunk[] = [];
    const deadLetterEntries: DeadLetterEntry[] = [];
    let pagesProcessed = 0;
    let vlmFallbackPages = 0;
    let invalidNormalizedPages = 0;
    let metricCollisions = 0;
    let rejectedMetrics = 0;

    for await (const outcome of this.extractDocumentFn(record)) {
      pagesProcessed++;

      if (outcome.kind === 'VLM_FALLBACK') {
        vlmFallbackPages++;
        continue;
      }
      if (outcome.kind === 'SKIPPED') {
        continue;
      }

      if (outcome.kind === 'FACTSHEET_EXTRACTED') {
        metricCollisions += outcome.metricCollisions.length;
      }

      let fundSymbol: string | null = null;
      let effectiveOutcome = outcome;

      if (outcome.kind === 'FACTSHEET_EXTRACTED') {
        const lookupInput: ChunkSymbolInput = {
          amc: record.amc,
          chunkType: outcome.chunk.chunkType,
          fundName: outcome.fundName,
          text: outcome.chunk.text,
        };
        if (this.resolveFundSymbolFn !== undefined && this.resolveFundEntityFn === defaultResolveFundEntity) {
          fundSymbol = this.resolveFundSymbolFn(lookupInput);
        } else {
          const matchedEntity = this.resolveFundEntityFn(lookupInput);
          if (matchedEntity !== null) {
            fundSymbol = matchedEntity.fundSymbol;
            // Propagate verified canonicalFundName across outcome, chunk, and metrics before WP3/WP4.
            effectiveOutcome = {
              ...outcome,
              fundName: matchedEntity.canonicalFundName,
              chunk: {
                ...outcome.chunk,
                fundName: matchedEntity.canonicalFundName,
              },
              metrics: outcome.metrics.map((metric) => ({
                ...metric,
                fundName: matchedEntity.canonicalFundName,
              })),
            };
          }
        }
      }

      const normalized = normalizeExtractedPage({
        manifest: record,
        outcome: effectiveOutcome,
        fundSymbol,
      });

      const recordedAt = new Date().toISOString();

      if (normalized.status === 'INVALID') {
        invalidNormalizedPages++;
        rejectedMetrics += normalized.rejectedMetrics.length;
        deadLetterEntries.push({
          kind: 'REJECTED_PAGE',
          recordedAt,
          amc: record.amc,
          localPath: record.local_path,
          sha256: record.sha256,
          pageNumber: normalized.pageNumber,
          chunkType: normalized.chunkType,
          fundName: outcome.kind === 'FACTSHEET_EXTRACTED' ? outcome.fundName : null,
          errors: normalized.errors,
        });
        for (const rejected of normalized.rejectedMetrics) {
          deadLetterEntries.push({
            kind: 'REJECTED_METRIC',
            recordedAt,
            amc: record.amc,
            localPath: record.local_path,
            sha256: record.sha256,
            pageNumber: rejected.pageNumber,
            section: rejected.section,
            metricKey: rejected.metricKey,
            rawValue: rejected.rawValue,
            errors: rejected.errors,
          });
        }
        continue;
      }

      if (normalized.bundle.kind === 'FACTSHEET_BUNDLE') {
        rejectedMetrics += normalized.bundle.rejectedMetrics.length;
        for (const rejected of normalized.bundle.rejectedMetrics) {
          deadLetterEntries.push({
            kind: 'REJECTED_METRIC',
            recordedAt,
            amc: record.amc,
            localPath: record.local_path,
            sha256: record.sha256,
            pageNumber: rejected.pageNumber,
            section: rejected.section,
            metricKey: rejected.metricKey,
            rawValue: rejected.rawValue,
            errors: rejected.errors,
          });
        }
        for (const metric of normalized.bundle.metrics) {
          metrics.push({
            tenantId,
            amc: metric.amc,
            fundName: metric.fund_name,
            fundSymbol: metric.fund_symbol,
            periodYear: metric.period_year,
            periodMonth: metric.period_month,
            section: metric.section,
            metricKey: metric.metric_key,
            rawLabel: metric.raw_label,
            rawValue: metric.raw_value,
            numericValue: metric.numeric_value,
            unit: metric.unit,
            sourceUrl: metric.source_url,
            localPath: metric.local_path,
            filename: metric.filename,
            sourceSha256: metric.sha256,
            pageNumber: metric.page_number,
          });
        }
      }

      const builtChunks = buildChunksFromBundle(normalized.bundle);
      chunks.push(...builtChunks);
    }

    return {
      metrics,
      chunks,
      deadLetterEntries,
      pagesProcessed,
      vlmFallbackPages,
      invalidNormalizedPages,
      metricCollisions,
      rejectedMetrics,
    };
  }
}
