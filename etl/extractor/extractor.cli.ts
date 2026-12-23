import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { streamManifest } from '../manifest/manifest.loader';
import { ReadyManifestRecord } from '../manifest/manifest.schema';
import { parseReportPeriod } from '../manifest/report-period';
import { extractDocument } from './document-extractor';
import { DocumentExtractionSummary } from './extractor.schema';

interface CliArgs {
  readonly manifestPath: string;
  readonly pdfPath: string | null;
  readonly limit: number;
  readonly maxPages: number | undefined;
}

function parseNonNegativeInt(raw: string, flagName: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    throw new Error(`Invalid integer for ${flagName}: ${raw}`);
  }
  return parsed;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  let manifestPath = path.resolve(process.cwd(), 'test-assets/mutual-fund-corpus/_manifest.csv');
  let pdfPath: string | null = null;
  let limit = 4;
  let maxPages: number | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--manifest' && i + 1 < argv.length) {
      manifestPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg.startsWith('--manifest=')) {
      manifestPath = path.resolve(process.cwd(), arg.slice('--manifest='.length));
    } else if (arg === '--pdf' && i + 1 < argv.length) {
      pdfPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg.startsWith('--pdf=')) {
      pdfPath = path.resolve(process.cwd(), arg.slice('--pdf='.length));
    } else if (arg === '--limit' && i + 1 < argv.length) {
      limit = parseNonNegativeInt(argv[++i], '--limit');
    } else if (arg.startsWith('--limit=')) {
      limit = parseNonNegativeInt(arg.slice('--limit='.length), '--limit');
    } else if (arg === '--max-pages' && i + 1 < argv.length) {
      const value = parseNonNegativeInt(argv[++i], '--max-pages');
      maxPages = value > 0 ? value : undefined;
    } else if (arg.startsWith('--max-pages=')) {
      const value = parseNonNegativeInt(arg.slice('--max-pages='.length), '--max-pages');
      maxPages = value > 0 ? value : undefined;
    }
  }

  return { manifestPath, pdfPath, limit, maxPages };
}

function buildAdHocRecord(pdfPath: string): ReadyManifestRecord {
  const stats = fs.statSync(pdfPath);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(pdfPath)).digest('hex');
  const filename = path.basename(pdfPath);
  const yearMatch = /\b(20\d{2})\b/.exec(pdfPath);
  const year = yearMatch ? Number.parseInt(yearMatch[1], 10) : new Date().getUTCFullYear();

  return {
    rowNumber: 1,
    amc: path.basename(path.dirname(path.dirname(pdfPath))) || 'unknown',
    year,
    filename,
    source_url: 'https://example.invalid/local-pdf',
    local_path: path.relative(process.cwd(), pdfPath),
    bytes: stats.size,
    sha256: hash,
    http_status: '200',
    downloaded_at: new Date().toISOString(),
    absolutePath: pdfPath,
    reportPeriod: parseReportPeriod(filename, year),
  };
}

async function runDocument(
  record: ReadyManifestRecord,
  maxPages: number | undefined,
): Promise<DocumentExtractionSummary> {
  const generator = extractDocument(record, { maxPages });
  while (true) {
    const step = await generator.next();
    if (step.done) {
      return step.value;
    }
  }
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const records: ReadyManifestRecord[] = [];

  if (args.pdfPath !== null) {
    records.push(buildAdHocRecord(args.pdfPath));
  } else {
    const manifestStream = streamManifest({ manifestPath: args.manifestPath });
    for await (const outcome of manifestStream) {
      if (outcome.status !== 'READY') {
        continue;
      }
      records.push(outcome.data);
      if (args.limit > 0 && records.length >= args.limit) {
        break;
      }
    }
  }

  const documentSummaries: DocumentExtractionSummary[] = [];
  const aggregateCustomHeadings = new Map<string, number>();

  const totals = {
    documentsProcessed: 0,
    totalPages: 0,
    factsheetPages: 0,
    marketCommentaryPages: 0,
    vlmFallbackPages: 0,
    skippedBoilerplatePages: 0,
    skippedMultiFundTablePages: 0,
    metricsExtracted: 0,
    metricCollisions: 0,
    chunksEmitted: 0,
  };

  for (const record of records) {
    const summary = await runDocument(record, args.maxPages);
    documentSummaries.push(summary);

    totals.documentsProcessed++;
    totals.totalPages += summary.totalPages;
    totals.factsheetPages += summary.factsheetPages;
    totals.marketCommentaryPages += summary.marketCommentaryPages;
    totals.vlmFallbackPages += summary.vlmFallbackPages;
    totals.skippedBoilerplatePages += summary.skippedBoilerplatePages;
    totals.skippedMultiFundTablePages += summary.skippedMultiFundTablePages;
    totals.metricsExtracted += summary.metricsExtracted;
    totals.metricCollisions += summary.metricCollisions;
    totals.chunksEmitted += summary.chunksEmitted;

    for (const [heading, count] of Object.entries(summary.customHeadingCounts)) {
      aggregateCustomHeadings.set(heading, (aggregateCustomHeadings.get(heading) ?? 0) + count);
    }
  }

  const topCustomHeadings = Array.from(aggregateCustomHeadings.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([heading, count]) => ({ heading, count }));

  console.log('=== WP2 EXTRACTION AUDIT SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        totals,
        documents: documentSummaries.map((doc) => ({
          sourceFile: doc.sourceFile,
          amc: doc.amc,
          reportPeriod: doc.reportPeriod,
          totalPages: doc.totalPages,
          factsheetPages: doc.factsheetPages,
          marketCommentaryPages: doc.marketCommentaryPages,
          vlmFallbackPages: doc.vlmFallbackPages,
          skippedBoilerplatePages: doc.skippedBoilerplatePages,
          skippedMultiFundTablePages: doc.skippedMultiFundTablePages,
          metricsExtracted: doc.metricsExtracted,
          metricCollisions: doc.metricCollisions,
          chunksEmitted: doc.chunksEmitted,
        })),
        topCustomHeadings,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(`Extractor CLI failed: ${message}`);
  process.exit(1);
});
