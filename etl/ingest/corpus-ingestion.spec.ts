import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  NOMIC_DOCUMENT_PREFIX,
  NomicDocumentInput,
  NomicQueryInput,
} from '../chunks/chunk.schema';
import {
  DocumentExtractionSummary,
  PageProcessingOutcome,
} from '../extractor/extractor.schema';
import { EXPECTED_MANIFEST_HEADERS } from '../manifest/manifest.schema';
import {
  compareMetricLockKeys,
  formatPgVectorLiteral,
  prepareChunkUpsertBatch,
  prepareMetricUpsertBatch,
} from './batch-utils';
import { JsonlCheckpointStore } from './checkpoint.store';
import { CorpusIngestionAdapter } from './corpus-ingestion.adapter';
import { JsonlDeadLetterStore } from './dead-letter.store';
import {
  ChunkEmbedder,
  CorpusRepository,
  DocumentChunkUpsertRow,
  FileIngestionPayload,
  FileWriteStats,
  FundMetricUpsertRow,
  NOMIC_EMBEDDING_DIMENSIONS,
  NOMIC_EMBEDDING_MODEL,
  RetrievedCitationChunk,
} from './ingest.types';

function makeVector(seed: number, dims: number = NOMIC_EMBEDDING_DIMENSIONS): Float32Array {
  const vec = new Float32Array(dims);
  for (let i = 0; i < dims; i++) {
    vec[i] = ((seed + i) % 17) / 100;
  }
  return vec;
}

function sha256Of(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function makeFakeMetric(overrides: Partial<FundMetricUpsertRow>): FundMetricUpsertRow {
  return {
    tenantId: 'public',
    amc: 'al-meezan-investment-management',
    fundName: 'Meezan Islamic Fund',
    fundSymbol: 'MIF',
    periodYear: 2024,
    periodMonth: 4,
    section: 'FUND_INFO',
    metricKey: 'nav_pkr',
    rawLabel: 'NAV',
    rawValue: '100.50',
    numericValue: 100.5,
    unit: 'PKR',
    sourceUrl: 'https://example.com/report.pdf',
    localPath: 'al-meezan/2024/report.pdf',
    filename: 'report.pdf',
    sourceSha256: 'a'.repeat(64),
    pageNumber: 2,
    ...overrides,
  };
}

class FakeCorpusRepository implements CorpusRepository {
  readonly documents = new Map<string, { id: string; fileHash: string; title: string }>();
  readonly metrics = new Map<string, FundMetricUpsertRow>();
  readonly chunks = new Map<string, DocumentChunkUpsertRow>();
  readonly receivedPayloads: FileIngestionPayload[] = [];
  failOnHashes = new Set<string>();
  nextId = 1;

  async upsertFileAtomic(payload: FileIngestionPayload): Promise<FileWriteStats> {
    if (this.failOnHashes.has(payload.document.fileHash)) {
      throw new Error(`Simulated DB write failure for ${payload.document.fileHash}`);
    }

    // Verify canonical metric lock ordering before accepting writes.
    for (let i = 1; i < payload.metrics.length; i++) {
      expect(compareMetricLockKeys(payload.metrics[i - 1], payload.metrics[i])).toBeLessThan(0);
    }

    this.receivedPayloads.push(payload);

    let doc = this.documents.get(payload.document.fileHash);
    if (!doc) {
      doc = {
        id: `doc-${this.nextId++}`,
        fileHash: payload.document.fileHash,
        title: payload.document.title,
      };
      this.documents.set(payload.document.fileHash, doc);
    }

    const tenantId = payload.tenantId ?? 'public';
    let staleMetricsDeleted = 0;
    for (const [key, value] of Array.from(this.metrics.entries())) {
      if (value.tenantId === tenantId && value.sourceSha256 === payload.document.fileHash) {
        this.metrics.delete(key);
        staleMetricsDeleted++;
      }
    }

    for (const metric of payload.metrics) {
      const key = [
        metric.tenantId,
        metric.sourceSha256,
        metric.pageNumber,
        metric.section,
        metric.metricKey,
      ].join('\u0000');
      this.metrics.set(key, metric);
    }

    for (const chunk of payload.chunks) {
      const key = `${doc.id}\u0000${chunk.chunkIndex}`;
      this.chunks.set(key, chunk);
    }

    let staleDeleted = 0;
    for (const [key, value] of Array.from(this.chunks.entries())) {
      if (key.startsWith(`${doc.id}\u0000`) && value.chunkIndex >= payload.chunks.length) {
        this.chunks.delete(key);
        staleDeleted++;
      }
    }

    return {
      documentId: doc.id,
      metricsUpserted: payload.metrics.length,
      inBatchMetricDuplicatesCollapsed: 0,
      staleMetricsDeleted,
      chunksUpserted: payload.chunks.length,
      staleTailChunksDeleted: staleDeleted,
    };
  }

  async queryHybridCitations(): Promise<readonly RetrievedCitationChunk[]> {
    return [];
  }

  async close(): Promise<void> {
    // No-op for in-memory fake repository.
  }
}

class FakeChunkEmbedder implements ChunkEmbedder {
  readonly modelName = NOMIC_EMBEDDING_MODEL;
  readonly dimensions = NOMIC_EMBEDDING_DIMENSIONS;
  readonly seenDocumentInputs: NomicDocumentInput[] = [];
  embedCalls = 0;

  async embedDocumentBatch(
    inputs: readonly NomicDocumentInput[],
  ): Promise<readonly Float32Array[]> {
    this.embedCalls++;
    this.seenDocumentInputs.push(...inputs);
    return inputs.map((_, index) => makeVector(index + 1));
  }

  async embedQuery(_input: NomicQueryInput): Promise<Float32Array> {
    return makeVector(1);
  }
}

async function createTempCorpusFixture(): Promise<{
  tmpDir: string;
  manifestPath: string;
  files: Array<{ localPath: string; absolutePath: string; sha256: string; bytes: number }>;
}> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vc-wp5-test-'));
  const amcDir = path.join(tmpDir, 'al-meezan-investment-management', '2024');
  await fs.mkdir(amcDir, { recursive: true });

  const specs = [
    { filename: 'Meezan_FMR_Apr_2024.pdf', body: '%PDF-1.4 sample-file-one' },
    { filename: 'Meezan_FMR_May_2024.pdf', body: '%PDF-1.4 sample-file-two' },
    { filename: 'Meezan_FMR_Jun_2024.pdf', body: '%PDF-1.4 sample-file-three' },
  ];

  const files: Array<{ localPath: string; absolutePath: string; sha256: string; bytes: number }> =
    [];
  const rows: string[] = [EXPECTED_MANIFEST_HEADERS.join(',')];

  for (const spec of specs) {
    const localPath = path.join('al-meezan-investment-management', '2024', spec.filename);
    const absolutePath = path.join(tmpDir, localPath);
    await fs.writeFile(absolutePath, spec.body, 'utf8');
    const bytes = Buffer.byteLength(spec.body, 'utf8');
    const sha256 = sha256Of(spec.body);
    files.push({ localPath, absolutePath, sha256, bytes });
    rows.push(
      [
        'al-meezan-investment-management',
        '2024',
        spec.filename,
        `https://www.almeezangroup.com/${spec.filename}`,
        localPath,
        String(bytes),
        sha256,
        '200',
        '2026-10-02T12:00:00Z',
      ].join(','),
    );
  }

  const manifestPath = path.join(tmpDir, '_manifest.csv');
  await fs.writeFile(manifestPath, `${rows.join('\n')}\n`, 'utf8');
  return { tmpDir, manifestPath, files };
}

function createFakeExtractor(extraPageByHash: Map<string, boolean> = new Map()) {
  return async function* fakeExtract(
    record: Parameters<CorpusIngestionAdapter['run']>[0] extends never
      ? never
      : {
          amc: string;
          reportPeriod: string | null;
          local_path: string;
          sha256: string;
        },
  ): AsyncGenerator<PageProcessingOutcome, DocumentExtractionSummary, void> {
    yield {
      kind: 'FACTSHEET_EXTRACTED',
      pageNumber: 3,
      classification: {
        category: 'FUND_FACTSHEET',
        tokenCount: 50,
        numericTokenCount: 10,
        charCount: 300,
        reasons: ['single-fund'],
      },
      splitXs: [],
      fundName: 'Meezan Islamic Fund',
      metrics: [
        {
          amc: record.amc,
          reportPeriod: record.reportPeriod,
          sourceFile: record.local_path,
          pageNumber: 3,
          fundName: 'Meezan Islamic Fund',
          section: 'FUND_INFO',
          metricKey: 'nav_pkr',
          rawLabel: 'NAV',
          rawValue: '105.25',
          numericValue: 105.25,
          unit: 'PKR',
        },
        {
          amc: record.amc,
          reportPeriod: record.reportPeriod,
          sourceFile: record.local_path,
          pageNumber: 3,
          fundName: 'Meezan Islamic Fund',
          section: 'FUND_INFO',
          metricKey: 'fund_size_pkr_million',
          rawLabel: 'Fund Size',
          rawValue: '4500.50',
          numericValue: 4500.5,
          unit: 'PKR_MILLION',
        },
      ],
      metricCollisions: [],
      chunk: {
        amc: record.amc,
        reportPeriod: record.reportPeriod,
        sourceFile: record.local_path,
        sourceSha256: record.sha256,
        pageNumber: 3,
        fundName: 'Meezan Islamic Fund',
        chunkType: 'FUND_FACTSHEET',
        sections: ['FUND_INFO'],
        customHeadings: [],
        text: `AMC: ${record.amc} | Report Period: ${record.reportPeriod} | Fund: Meezan Islamic Fund | Page: 3\nFund performance commentary for ${record.reportPeriod}.`,
      },
      customHeadings: [],
    };

    if (extraPageByHash.get(record.sha256)) {
      yield {
        kind: 'MARKET_COMMENTARY_EXTRACTED',
        pageNumber: 4,
        classification: {
          category: 'MARKET_COMMENTARY',
          tokenCount: 40,
          numericTokenCount: 2,
          charCount: 240,
          reasons: ['commentary'],
        },
        chunk: {
          amc: record.amc,
          reportPeriod: record.reportPeriod,
          sourceFile: record.local_path,
          sourceSha256: record.sha256,
          pageNumber: 4,
          fundName: null,
          chunkType: 'MARKET_COMMENTARY',
          sections: ['MARKET_REVIEW'],
          customHeadings: [],
          text: 'Equity market rose during the review month.',
        },
      };
    }

    return {
      sourceFile: record.local_path,
      amc: record.amc,
      reportPeriod: record.reportPeriod,
      totalPages: extraPageByHash.get(record.sha256) ? 2 : 1,
      factsheetPages: 1,
      marketCommentaryPages: extraPageByHash.get(record.sha256) ? 1 : 0,
      vlmFallbackPages: 0,
      skippedBoilerplatePages: 0,
      skippedMultiFundTablePages: 0,
      metricsExtracted: 2,
      metricCollisions: 0,
      chunksEmitted: extraPageByHash.get(record.sha256) ? 2 : 1,
      customHeadingCounts: {},
    };
  };
}

describe('WP5 Safe Checkpointed Corpus Ingestion Adapter', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  test('prepareMetricUpsertBatch deduplicates keys, sorts numerically by page, and freezes output', () => {
    const input: FundMetricUpsertRow[] = [
      makeFakeMetric({ pageNumber: 10, metricKey: 'nav_pkr', rawValue: '10' }),
      makeFakeMetric({ pageNumber: 2, metricKey: 'nav_pkr', rawValue: 'first-value' }),
      makeFakeMetric({ pageNumber: 2, metricKey: 'nav_pkr', rawValue: 'last-value' }),
      makeFakeMetric({ pageNumber: 2, metricKey: 'fund_size_pkr_million', rawValue: '500' }),
    ];

    const prepared = prepareMetricUpsertBatch(input);

    expect(prepared.inBatchDuplicatesCollapsed).toBe(1);
    expect(prepared.rows).toHaveLength(3);
    expect(prepared.rows.map((r) => `${r.pageNumber}:${r.metricKey}:${r.rawValue}`)).toEqual([
      '2:fund_size_pkr_million:500',
      '2:nav_pkr:last-value',
      '10:nav_pkr:10',
    ]);
    expect(input[0].pageNumber).toBe(10);
    expect(Object.isFrozen(prepared.rows)).toBe(true);
  });

  test('formatPgVectorLiteral validates dimensions and finiteness', () => {
    const valid = formatPgVectorLiteral(makeVector(1), 768);
    expect(valid.startsWith('[')).toBe(true);
    expect(valid.endsWith(']')).toBe(true);
    expect(valid.split(',')).toHaveLength(768);

    expect(() => formatPgVectorLiteral(new Float32Array(10), 768)).toThrow(RangeError);
    const withNaN = makeVector(1);
    withNaN[5] = Number.NaN;
    expect(() => formatPgVectorLiteral(withNaN, 768)).toThrow(RangeError);
    const withInf = makeVector(1);
    withInf[10] = Number.POSITIVE_INFINITY;
    expect(() => formatPgVectorLiteral(withInf, 768)).toThrow(RangeError);
  });

  test('prepareChunkUpsertBatch orders by (page_number, partIndex) and assigns sequential chunkIndex', () => {
    const makeChunk = (page: number, partIndex: number) => ({
      chunkType: 'FUND_FACTSHEET' as const,
      text: `Chunk p${page} part${partIndex}`,
      embeddingInput: `search_document: Chunk p${page} part${partIndex}` as NomicDocumentInput,
      estimatedTokens: 10,
      partIndex,
      totalParts: 2,
      sections: ['FUND_INFO'],
      customHeadings: [],
      sourcePointer: {
        amc: 'al-meezan-investment-management',
        fund_name: 'Meezan Islamic Fund',
        fund_symbol: 'MIF',
        period: '2024-04',
        filename: 'report.pdf',
        local_path: 'al-meezan/2024/report.pdf',
        page_number: page,
        source_url: 'https://example.com/report.pdf',
        sha256: 'a'.repeat(64),
      },
    });

    const rows = prepareChunkUpsertBatch(
      [makeChunk(10, 0), makeChunk(2, 1), makeChunk(2, 0)],
      [makeVector(1), makeVector(2), makeVector(3)],
      'public',
    );

    expect(rows.map((r) => `${r.pageNumber}:${r.partIndex}:${r.chunkIndex}`)).toEqual([
      '2:0:0',
      '2:1:1',
      '10:0:2',
    ]);
  });

  test('JsonlCheckpointStore persists entries and ignores a torn trailing line', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vc-wp5-ckpt-'));
    tempDirs.push(tmpDir);
    const ckptPath = path.join(tmpDir, 'nested', 'checkpoint.jsonl');
    const warnings: string[] = [];
    const store = new JsonlCheckpointStore(ckptPath, (msg) => warnings.push(msg));

    const hash = 'b'.repeat(64);
    await store.markCompleted({
      sha256: hash,
      localPath: 'amc/2024/a.pdf',
      amc: 'amc',
      completedAt: '2026-12-28T10:00:00.000Z',
      metricsWritten: 12,
      chunksWritten: 3,
      modelName: NOMIC_EMBEDDING_MODEL,
    });

    await fs.appendFile(ckptPath, '{"sha256":"truncated', 'utf8');

    const loaded = await store.load();
    expect(loaded.size).toBe(1);
    expect(loaded.has(hash)).toBe(true);
    expect(warnings).toHaveLength(1);
  });

  test('re-running ingestion without resume produces zero duplicates and removes stale tail chunks', async () => {
    const fixture = await createTempCorpusFixture();
    tempDirs.push(fixture.tmpDir);

    const repo = new FakeCorpusRepository();
    const embedder = new FakeChunkEmbedder();
    const ckpt = new JsonlCheckpointStore(path.join(fixture.tmpDir, 'ckpt.jsonl'));
    const extraPages = new Map<string, boolean>([[fixture.files[0].sha256, true]]);

    const adapter1 = new CorpusIngestionAdapter({
      repository: repo,
      embedder,
      checkpointStore: ckpt,
      extractDocumentFn: createFakeExtractor(extraPages) as never,
    });

    const run1 = await adapter1.run({ manifestPath: fixture.manifestPath, resume: false });
    expect(run1.filesIngested).toBe(3);
    expect(repo.documents.size).toBe(3);
    expect(repo.metrics.size).toBe(6);
    expect(repo.chunks.size).toBe(4);

    // Re-run with file 1 shrinking from 2 chunks to 1 chunk (and resume disabled).
    const adapter2 = new CorpusIngestionAdapter({
      repository: repo,
      embedder,
      checkpointStore: ckpt,
      extractDocumentFn: createFakeExtractor(new Map()) as never,
    });

    const run2 = await adapter2.run({ manifestPath: fixture.manifestPath, resume: false });
    expect(run2.filesIngested).toBe(3);
    expect(run2.staleTailChunksDeleted).toBe(1);
    expect(repo.documents.size).toBe(3);
    expect(repo.metrics.size).toBe(6);
    expect(repo.chunks.size).toBe(3);
  });

  test('supports resume after failure, replays uncommitted-checkpoint file safely, keeps Nomic prefix parity, and never deletes source files', async () => {
    const fixture = await createTempCorpusFixture();
    tempDirs.push(fixture.tmpDir);

    const repo = new FakeCorpusRepository();
    repo.failOnHashes.add(fixture.files[1].sha256);

    const embedder = new FakeChunkEmbedder();
    const ckptPath = path.join(fixture.tmpDir, 'ckpt.jsonl');
    const ckpt = new JsonlCheckpointStore(ckptPath);

    const adapter = new CorpusIngestionAdapter({
      repository: repo,
      embedder,
      checkpointStore: ckpt,
      extractDocumentFn: createFakeExtractor() as never,
    });

    // Run 1: file 1 commits and checkpoints; file 2 fails DB write (no checkpoint); file 3 commits and checkpoints.
    const run1 = await adapter.run({ manifestPath: fixture.manifestPath, resume: true });
    expect(run1.filesIngested).toBe(2);
    expect(run1.filesFailed).toBe(1);
    expect(run1.failures[0].stage).toBe('DB_WRITE');
    expect(repo.documents.size).toBe(2);
    expect(repo.chunks.size).toBe(2);
    expect(embedder.embedCalls).toBe(3);

    // Simulate crash between DB commit and checkpoint write for file 3 by dropping its checkpoint line.
    const rawCkpt = await fs.readFile(ckptPath, 'utf8');
    const keptLines = rawCkpt
      .split(/\r?\n/)
      .filter((line) => line.length > 0 && !line.includes(fixture.files[2].sha256));
    await fs.writeFile(ckptPath, `${keptLines.join('\n')}\n`, 'utf8');

    // Run 2: clear simulated DB failure and resume. File 1 is skipped; file 2 retries; file 3 replays idempotently.
    repo.failOnHashes.clear();
    const embedCallsBeforeResume = embedder.embedCalls;
    const run2 = await adapter.run({ manifestPath: fixture.manifestPath, resume: true });

    expect(run2.filesSkippedCheckpoint).toBe(1);
    expect(run2.filesIngested).toBe(2);
    expect(run2.filesFailed).toBe(0);
    expect(embedder.embedCalls - embedCallsBeforeResume).toBe(2);
    expect(repo.documents.size).toBe(3);
    expect(repo.metrics.size).toBe(6);
    expect(repo.chunks.size).toBe(3);

    // Nomic prefix parity: embedder sees "search_document: ", stored chunk text stays clean.
    expect(
      embedder.seenDocumentInputs.every((input) => input.startsWith(NOMIC_DOCUMENT_PREFIX)),
    ).toBe(true);
    for (const chunk of repo.chunks.values()) {
      expect(chunk.text.startsWith(NOMIC_DOCUMENT_PREFIX)).toBe(false);
      expect(chunk.sourceUrl).toContain('https://www.almeezangroup.com/');
    }

    // Source files remain completely untouched on disk.
    for (const file of fixture.files) {
      const content = await fs.readFile(file.absolutePath, 'utf8');
      expect(sha256Of(content)).toBe(file.sha256);
    }
  });

  test('automatically resolves fundSymbol on factsheet chunks and metrics while leaving market commentary null', async () => {
    const fixture = await createTempCorpusFixture();
    tempDirs.push(fixture.tmpDir);

    const repo = new FakeCorpusRepository();
    const embedder = new FakeChunkEmbedder();
    const ckpt = new JsonlCheckpointStore(path.join(fixture.tmpDir, 'ckpt.jsonl'));
    const extraPages = new Map<string, boolean>([[fixture.files[0].sha256, true]]);

    const adapter = new CorpusIngestionAdapter({
      repository: repo,
      embedder,
      checkpointStore: ckpt,
      extractDocumentFn: createFakeExtractor(extraPages) as never,
    });

    await adapter.run({
      manifestPath: fixture.manifestPath,
      limit: 1,
      resume: false,
    });

    const factsheetChunks = Array.from(repo.chunks.values()).filter(
      (chunk) => chunk.chunkType === 'FUND_FACTSHEET',
    );
    const commentaryChunks = Array.from(repo.chunks.values()).filter(
      (chunk) => chunk.chunkType === 'MARKET_COMMENTARY',
    );
    const metrics = Array.from(repo.metrics.values());

    expect(factsheetChunks).toHaveLength(1);
    expect(factsheetChunks[0].fundSymbol).toBe('MIF');
    expect(commentaryChunks).toHaveLength(1);
    expect(commentaryChunks[0].fundSymbol).toBeNull();
    expect(metrics.length).toBeGreaterThan(0);
    expect(metrics.every((metric) => metric.fundSymbol === 'MIF')).toBe(true);
  });

  test('prunes stale FundMonthlyMetric rows on re-ingestion and appends rejected pages and metrics to dead-letter JSONL', async () => {
    const fixture = await createTempCorpusFixture();
    tempDirs.push(fixture.tmpDir);

    const repo = new FakeCorpusRepository();
    const embedder = new FakeChunkEmbedder();
    const ckpt = new JsonlCheckpointStore(path.join(fixture.tmpDir, 'ckpt.jsonl'));
    const deadLetterPath = path.join(fixture.tmpDir, 'dead-letter.jsonl');
    const deadLetterStore = new JsonlDeadLetterStore(deadLetterPath);

    // Seed a stale metric key from a prior buggy extraction for file 1.
    repo.metrics.set(
      ['public', fixture.files[0].sha256, 3, 'ASSET_ALLOCATION', 'stale_old_key'].join('\u0000'),
      makeFakeMetric({
        sourceSha256: fixture.files[0].sha256,
        pageNumber: 3,
        section: 'ASSET_ALLOCATION',
        metricKey: 'stale_old_key',
      }),
    );

    const badExtractor = async function* (record: {
      amc: string;
      reportPeriod: string | null;
      local_path: string;
      sha256: string;
    }): AsyncGenerator<PageProcessingOutcome, DocumentExtractionSummary, void> {
      // Valid page with one quarantined outlier metric (ter_percent = 186.5%).
      yield {
        kind: 'FACTSHEET_EXTRACTED',
        pageNumber: 2,
        classification: {
          category: 'FUND_FACTSHEET',
          tokenCount: 50,
          numericTokenCount: 10,
          charCount: 300,
          reasons: ['factsheet_anchor_match'],
        },
        splitXs: [],
        fundName: 'Meezan Islamic Fund',
        metrics: [
          {
            amc: record.amc,
            reportPeriod: record.reportPeriod,
            sourceFile: record.local_path,
            pageNumber: 2,
            fundName: 'Meezan Islamic Fund',
            section: 'FUND_INFO',
            metricKey: 'nav_pkr',
            rawLabel: 'NAV',
            rawValue: '102.50',
            numericValue: 102.5,
            unit: 'PKR',
          },
          {
            amc: record.amc,
            reportPeriod: record.reportPeriod,
            sourceFile: record.local_path,
            pageNumber: 2,
            fundName: 'Meezan Islamic Fund',
            section: 'FUND_INFO',
            metricKey: 'ter_percent',
            rawLabel: 'Total Expense Ratio',
            rawValue: '186.50%',
            numericValue: 186.5,
            unit: 'PERCENT',
          },
        ],
        metricCollisions: [],
        chunk: {
          amc: record.amc,
          reportPeriod: record.reportPeriod,
          sourceFile: record.local_path,
          sourceSha256: record.sha256,
          pageNumber: 2,
          fundName: 'Meezan Islamic Fund',
          chunkType: 'FUND_FACTSHEET',
          sections: ['FUND_INFO'],
          customHeadings: [],
          text: 'Valid fund page with one outlier TER.',
        },
        customHeadings: [],
      };
      // Invalid page with noisy banner fundName.
      yield {
        kind: 'FACTSHEET_EXTRACTED',
        pageNumber: 3,
        classification: {
          category: 'FUND_FACTSHEET',
          tokenCount: 50,
          numericTokenCount: 10,
          charCount: 300,
          reasons: ['factsheet_anchor_match'],
        },
        splitXs: [],
        fundName: "FUND MANAGER'S REPORT",
        metrics: [
          {
            amc: record.amc,
            reportPeriod: record.reportPeriod,
            sourceFile: record.local_path,
            pageNumber: 3,
            fundName: "FUND MANAGER'S REPORT",
            section: 'FUND_INFO',
            metricKey: 'nav_pkr',
            rawLabel: 'NAV',
            rawValue: '100.00',
            numericValue: 100,
            unit: 'PKR',
          },
        ],
        metricCollisions: [],
        chunk: {
          amc: record.amc,
          reportPeriod: record.reportPeriod,
          sourceFile: record.local_path,
          sourceSha256: record.sha256,
          pageNumber: 3,
          fundName: "FUND MANAGER'S REPORT",
          chunkType: 'FUND_FACTSHEET',
          sections: ['FUND_INFO'],
          customHeadings: [],
          text: 'Banner page.',
        },
        customHeadings: [],
      };

      return {
        sourceFile: record.local_path,
        amc: record.amc,
        reportPeriod: record.reportPeriod,
        totalPages: 2,
        factsheetPages: 2,
        marketCommentaryPages: 0,
        vlmFallbackPages: 0,
        skippedBoilerplatePages: 0,
        skippedMultiFundTablePages: 0,
        metricsExtracted: 3,
        metricCollisions: 0,
        chunksEmitted: 2,
        customHeadingCounts: {},
      };
    };

    const adapter = new CorpusIngestionAdapter({
      repository: repo,
      embedder,
      checkpointStore: ckpt,
      deadLetterStore,
      extractDocumentFn: badExtractor as never,
    });

    const summary = await adapter.run({
      manifestPath: fixture.manifestPath,
      limit: 1,
      resume: false,
    });

    expect(summary.staleMetricsDeleted).toBe(1);
    expect(summary.invalidNormalizedPages).toBe(1);
    expect(summary.rejectedMetrics).toBe(2);
    expect(summary.deadLetterEntriesWritten).toBe(3);

    const remainingKeys = Array.from(repo.metrics.values()).map((m) => m.metricKey);
    expect(remainingKeys).toEqual(['nav_pkr']);

    const rawDeadLetter = await fs.readFile(deadLetterPath, 'utf8');
    const entries = rawDeadLetter
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; metricKey?: string });
    expect(entries.some((e) => e.kind === 'REJECTED_PAGE')).toBe(true);
    expect(entries.some((e) => e.kind === 'REJECTED_METRIC' && e.metricKey === 'ter_percent')).toBe(
      true,
    );
  });

  test('repairs canonical fundName and propagates official hyphenated fundSymbol during ingestion', async () => {
    const fixture = await createTempCorpusFixture();
    tempDirs.push(fixture.tmpDir);

    const repo = new FakeCorpusRepository();
    const embedder = new FakeChunkEmbedder();
    const ckpt = new JsonlCheckpointStore(path.join(fixture.tmpDir, 'ckpt.jsonl'));

    const aliasExtractor = async function* (record: {
      amc: string;
      reportPeriod: string | null;
      local_path: string;
      sha256: string;
    }): AsyncGenerator<PageProcessingOutcome, DocumentExtractionSummary, void> {
      yield {
        kind: 'FACTSHEET_EXTRACTED',
        pageNumber: 2,
        classification: {
          category: 'FUND_FACTSHEET',
          tokenCount: 50,
          numericTokenCount: 10,
          charCount: 300,
          reasons: ['factsheet_anchor_match'],
        },
        splitXs: [],
        fundName: 'meezan islamic',
        metrics: [
          {
            amc: record.amc,
            reportPeriod: record.reportPeriod,
            sourceFile: record.local_path,
            pageNumber: 2,
            fundName: 'meezan islamic',
            section: 'FUND_INFO',
            metricKey: 'nav_pkr',
            rawLabel: 'NAV',
            rawValue: '105.25',
            numericValue: 105.25,
            unit: 'PKR',
          },
        ],
        metricCollisions: [],
        chunk: {
          amc: record.amc,
          reportPeriod: record.reportPeriod,
          sourceFile: record.local_path,
          sourceSha256: record.sha256,
          pageNumber: 2,
          fundName: 'meezan islamic',
          chunkType: 'FUND_FACTSHEET',
          sections: ['FUND_INFO'],
          customHeadings: [],
          text: 'Factsheet with lowercase alias.',
        },
        customHeadings: [],
      };

      return {
        sourceFile: record.local_path,
        amc: record.amc,
        reportPeriod: record.reportPeriod,
        totalPages: 1,
        factsheetPages: 1,
        marketCommentaryPages: 0,
        vlmFallbackPages: 0,
        skippedBoilerplatePages: 0,
        skippedMultiFundTablePages: 0,
        metricsExtracted: 1,
        metricCollisions: 0,
        chunksEmitted: 1,
        customHeadingCounts: {},
      };
    };

    const adapter = new CorpusIngestionAdapter({
      repository: repo,
      embedder,
      checkpointStore: ckpt,
      extractDocumentFn: aliasExtractor as never,
    });

    const summary = await adapter.run({
      manifestPath: fixture.manifestPath,
      limit: 1,
      resume: false,
    });

    expect(summary.invalidNormalizedPages).toBe(0);
    const savedChunks = Array.from(repo.chunks.values());
    const savedMetrics = Array.from(repo.metrics.values());
    expect(savedChunks[0].fundName).toBe('Meezan Islamic Fund');
    expect(savedChunks[0].fundSymbol).toBe('MIF');
    expect(savedMetrics[0].fundName).toBe('Meezan Islamic Fund');
    expect(savedMetrics[0].fundSymbol).toBe('MIF');
  });
});
