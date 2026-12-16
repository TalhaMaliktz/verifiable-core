import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import {
  EXPECTED_MANIFEST_HEADERS,
  ManifestRowOutcome,
  ManifestSummary,
  ValidManifestRowSchema,
} from './manifest.schema';
import { parseReportPeriod } from './report-period';

export interface StreamManifestOptions {
  manifestPath: string;
  corpusRootDir?: string;
  verifyFilesExist?: boolean;
}

/**
 * Single-pass RFC-4180 CSV line parser supporting quoted commas and escaped double quotes.
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }

  fields.push(current);
  return fields;
}

function assertExpectedHeaders(headerColumns: string[]): void {
  if (headerColumns.length !== EXPECTED_MANIFEST_HEADERS.length) {
    throw new Error(
      `Manifest header column count mismatch: expected ${EXPECTED_MANIFEST_HEADERS.length}, got ${headerColumns.length}`,
    );
  }

  for (let i = 0; i < EXPECTED_MANIFEST_HEADERS.length; i++) {
    const actual = headerColumns[i].trim();
    const expected = EXPECTED_MANIFEST_HEADERS[i];
    if (actual !== expected) {
      throw new Error(
        `Manifest header mismatch at column ${i + 1}: expected '${expected}', got '${actual}'`,
      );
    }
  }
}

function isInsideRoot(corpusRoot: string, candidateAbsolutePath: string): boolean {
  const relative = path.relative(corpusRoot, candidateAbsolutePath);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Streams `_manifest.csv` row-by-row with O(1) line memory, validates every row at runtime via Zod,
 * deduplicates identical SHA-256 hashes in O(1), and yields a typed discriminated union outcome.
 */
export async function* streamManifest(
  options: StreamManifestOptions,
): AsyncGenerator<ManifestRowOutcome, ManifestSummary, void> {
  const resolvedManifestPath = path.resolve(options.manifestPath);
  const corpusRoot = path.resolve(
    options.corpusRootDir ?? path.dirname(resolvedManifestPath),
  );
  const verifyFilesExist = options.verifyFilesExist ?? true;

  const summary: ManifestSummary = {
    totalRows: 0,
    readyCount: 0,
    skippedErrCount: 0,
    skippedInvalidCount: 0,
    skippedDuplicateCount: 0,
    skippedMissingCount: 0,
    missingReportPeriodCount: 0,
  };

  const seenHashes = new Map<string, string>();
  const stream = fs.createReadStream(resolvedManifestPath, { encoding: 'utf8' });
  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  let headerProcessed = false;
  let lineNumber = 0;

  try {
    for await (const rawLine of rl) {
      lineNumber++;

      if (!headerProcessed) {
        const cleanHeaderLine = rawLine.replace(/^\uFEFF/, '');
        if (cleanHeaderLine.trim().length === 0) {
          continue;
        }
        const headerColumns = parseCsvLine(cleanHeaderLine);
        assertExpectedHeaders(headerColumns);
        headerProcessed = true;
        continue;
      }

      if (rawLine.trim().length === 0) {
        continue;
      }

      summary.totalRows++;
      const columns = parseCsvLine(rawLine);

      if (columns.length !== EXPECTED_MANIFEST_HEADERS.length) {
        summary.skippedInvalidCount++;
        yield {
          status: 'SKIPPED_INVALID',
          rowNumber: lineNumber,
          rawLine,
          reason: `Expected ${EXPECTED_MANIFEST_HEADERS.length} columns, found ${columns.length}`,
        };
        continue;
      }

      const rawRecord: Record<string, string> = {};
      for (let i = 0; i < EXPECTED_MANIFEST_HEADERS.length; i++) {
        rawRecord[EXPECTED_MANIFEST_HEADERS[i]] = columns[i];
      }

      if (rawRecord.http_status.trim().toUpperCase() === 'ERR') {
        summary.skippedErrCount++;
        yield {
          status: 'SKIPPED_ERR',
          rowNumber: lineNumber,
          filename: rawRecord.filename.trim(),
          httpStatus: rawRecord.http_status.trim(),
          reason: 'Download failed during corpus collection (http_status=ERR)',
        };
        continue;
      }

      const parsed = ValidManifestRowSchema.safeParse(rawRecord);
      if (!parsed.success) {
        const reason = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'row'}: ${issue.message}`)
          .join('; ');
        summary.skippedInvalidCount++;
        yield {
          status: 'SKIPPED_INVALID',
          rowNumber: lineNumber,
          rawLine,
          reason,
        };
        continue;
      }

      const absolutePath = path.resolve(corpusRoot, parsed.data.local_path);
      if (!isInsideRoot(corpusRoot, absolutePath)) {
        summary.skippedInvalidCount++;
        yield {
          status: 'SKIPPED_INVALID',
          rowNumber: lineNumber,
          rawLine,
          reason: `Path escapes corpus root directory: ${parsed.data.local_path}`,
        };
        continue;
      }

      const duplicateOfPath = seenHashes.get(parsed.data.sha256);
      if (duplicateOfPath !== undefined) {
        summary.skippedDuplicateCount++;
        yield {
          status: 'SKIPPED_DUPLICATE',
          rowNumber: lineNumber,
          sha256: parsed.data.sha256,
          localPath: parsed.data.local_path,
          duplicateOfPath,
        };
        continue;
      }

      if (verifyFilesExist) {
        try {
          await fs.promises.access(absolutePath, fs.constants.R_OK);
        } catch {
          summary.skippedMissingCount++;
          yield {
            status: 'SKIPPED_MISSING',
            rowNumber: lineNumber,
            localPath: parsed.data.local_path,
            absolutePath,
            reason: `File does not exist or is unreadable at ${absolutePath}`,
          };
          continue;
        }
      }

      const reportPeriod = parseReportPeriod(parsed.data.filename, parsed.data.year);
      if (reportPeriod === null) {
        summary.missingReportPeriodCount++;
      }

      seenHashes.set(parsed.data.sha256, parsed.data.local_path);
      summary.readyCount++;

      yield {
        status: 'READY',
        rowNumber: lineNumber,
        data: {
          ...parsed.data,
          rowNumber: lineNumber,
          absolutePath,
          reportPeriod,
        },
      };
    }

    if (!headerProcessed) {
      throw new Error(`Manifest file is empty: ${resolvedManifestPath}`);
    }

    return summary;
  } finally {
    rl.close();
    stream.destroy();
  }
}
