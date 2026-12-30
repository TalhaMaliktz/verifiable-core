import 'dotenv/config';
import * as path from 'node:path';
import { formatNomicQueryInput } from '../chunks/chunk.schema';
import { JsonlCheckpointStore } from './checkpoint.store';
import { CorpusIngestionAdapter } from './corpus-ingestion.adapter';
import { JsonlDeadLetterStore } from './dead-letter.store';
import {
  CorpusRepository,
  FileIngestionPayload,
  FileWriteStats,
  RetrievedCitationChunk,
} from './ingest.types';
import { OnnxNomicEmbedder } from './onnx-embedder';
import { PrismaCorpusRepository } from './prisma-corpus.repository';

interface CliArgs {
  readonly manifestPath: string;
  readonly checkpointPath: string;
  readonly deadLetterPath: string;
  readonly limit: number | undefined;
  readonly amcFilter: string | undefined;
  readonly batchSize: number;
  readonly resume: boolean;
  readonly dryRun: boolean;
  readonly verifyQuery: string | undefined;
}

function parsePositiveInt(raw: string, flag: string): number {
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Expected positive integer for ${flag}, received '${raw}'`);
  }
  return value;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  let manifestPath = path.resolve(process.cwd(), 'test-assets/mutual-fund-corpus/_manifest.csv');
  let checkpointPath = path.resolve(process.cwd(), 'etl/output/ingest-checkpoint.jsonl');
  let deadLetterPath = path.resolve(process.cwd(), 'etl/output/dead-letter.jsonl');
  let limit: number | undefined;
  let amcFilter: string | undefined;
  let batchSize = 8;
  let resume = true;
  let dryRun = false;
  let verifyQuery: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--manifest' && i + 1 < argv.length) {
      manifestPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg.startsWith('--manifest=')) {
      manifestPath = path.resolve(process.cwd(), arg.slice('--manifest='.length));
    } else if (arg === '--checkpoint' && i + 1 < argv.length) {
      checkpointPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg.startsWith('--checkpoint=')) {
      checkpointPath = path.resolve(process.cwd(), arg.slice('--checkpoint='.length));
    } else if (arg === '--dead-letter' && i + 1 < argv.length) {
      deadLetterPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg.startsWith('--dead-letter=')) {
      deadLetterPath = path.resolve(process.cwd(), arg.slice('--dead-letter='.length));
    } else if (arg === '--limit' && i + 1 < argv.length) {
      limit = parsePositiveInt(argv[++i], '--limit');
    } else if (arg.startsWith('--limit=')) {
      limit = parsePositiveInt(arg.slice('--limit='.length), '--limit');
    } else if (arg === '--amc' && i + 1 < argv.length) {
      amcFilter = argv[++i];
    } else if (arg.startsWith('--amc=')) {
      amcFilter = arg.slice('--amc='.length);
    } else if (arg === '--batch-size' && i + 1 < argv.length) {
      batchSize = parsePositiveInt(argv[++i], '--batch-size');
    } else if (arg.startsWith('--batch-size=')) {
      batchSize = parsePositiveInt(arg.slice('--batch-size='.length), '--batch-size');
    } else if (arg === '--resume') {
      resume = true;
    } else if (arg === '--no-resume') {
      resume = false;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--verify-query' && i + 1 < argv.length) {
      verifyQuery = argv[++i];
    } else if (arg.startsWith('--verify-query=')) {
      verifyQuery = arg.slice('--verify-query='.length);
    }
  }

  return {
    manifestPath,
    checkpointPath,
    deadLetterPath,
    limit,
    amcFilter,
    batchSize,
    resume,
    dryRun,
    verifyQuery,
  };
}

class NoopDryRunRepository implements CorpusRepository {
  async upsertFileAtomic(_payload: FileIngestionPayload): Promise<FileWriteStats> {
    throw new Error('upsertFileAtomic must never be called during --dry-run');
  }

  async queryHybridCitations(): Promise<readonly RetrievedCitationChunk[]> {
    throw new Error('queryHybridCitations must never be called during --dry-run');
  }

  async close(): Promise<void> {
    // No resources to release in dry-run mode.
  }
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const needsDb = !args.dryRun || args.verifyQuery !== undefined;
  const repository: CorpusRepository = needsDb
    ? new PrismaCorpusRepository(process.env.DATABASE_URL)
    : new NoopDryRunRepository();
  const embedder = new OnnxNomicEmbedder({ batchSize: args.batchSize });
  const checkpointStore = new JsonlCheckpointStore(args.checkpointPath, (msg) => {
    console.warn(`[CHECKPOINT WARN] ${msg}`);
  });
  const deadLetterStore = new JsonlDeadLetterStore(args.deadLetterPath);

  try {
    const adapter = new CorpusIngestionAdapter({
      repository,
      embedder,
      checkpointStore,
      deadLetterStore,
    });

    const summary = await adapter.run({
      manifestPath: args.manifestPath,
      limit: args.limit,
      amcFilter: args.amcFilter,
      resume: args.resume,
      dryRun: args.dryRun,
      onProgress: (event) => {
        const suffix = event.message ? ` | ${event.message}` : '';
        console.log(
          `[${event.status}] ${event.localPath} (metrics=${event.metricsWritten}, chunks=${event.chunksWritten})${suffix}`,
        );
      },
    });

    console.log('\n=== WP5 INGESTION SUMMARY ===');
    console.log(JSON.stringify(summary, null, 2));

    if (args.verifyQuery !== undefined && !args.dryRun) {
      const formattedQuery = formatNomicQueryInput(args.verifyQuery);
      const queryVector = await embedder.embedQuery(formattedQuery);
      const hits = await repository.queryHybridCitations(queryVector, args.verifyQuery, 5);

      console.log('\n=== WP5 RETRIEVAL VERIFICATION ===');
      console.log(JSON.stringify({ query: args.verifyQuery, hits }, null, 2));
    }

    if (summary.filesFailed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await repository.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(`Ingest CLI failed: ${message}`);
  process.exit(1);
});
