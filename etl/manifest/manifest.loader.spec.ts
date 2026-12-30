import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { streamManifest } from './manifest.loader';
import { ManifestRowOutcome, ManifestSummary } from './manifest.schema';
import { parseReportPeriod, parseReportPeriodFromText } from './report-period';

const HEADER =
  'amc,year,filename,source_url,local_path,bytes,sha256,http_status,downloaded_at';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

async function collectManifest(
  manifestPath: string,
  corpusRootDir?: string,
  verifyFilesExist: boolean = true,
): Promise<{ outcomes: ManifestRowOutcome[]; summary: ManifestSummary }> {
  const outcomes: ManifestRowOutcome[] = [];
  const gen = streamManifest({ manifestPath, corpusRootDir, verifyFilesExist });

  while (true) {
    const step = await gen.next();
    if (step.done) {
      return { outcomes, summary: step.value };
    }
    outcomes.push(step.value);
  }
}

describe('WP1 Manifest Loader & Report Period Parser', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vc-manifest-test-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('parses a valid row with raw spaces in source_url and coerces numeric fields', async () => {
    const pdfRelPath = 'abl/2026/FMR April 2026.pdf';
    await fs.mkdir(path.dirname(path.join(tempDir, pdfRelPath)), { recursive: true });
    await fs.writeFile(path.join(tempDir, pdfRelPath), '%PDF-1.7');

    const csv = [
      HEADER,
      `ABL Asset Management,2026,FMR April 2026.pdf,https://www.ablfunds.com/downloads/FMR April 2026.pdf,${pdfRelPath},12345,${HASH_A},200,2026-09-17T12:00:00+00:00`,
    ].join('\n');
    const manifestPath = path.join(tempDir, '_manifest.csv');
    await fs.writeFile(manifestPath, csv, 'utf8');

    const { outcomes, summary } = await collectManifest(manifestPath, tempDir);

    expect(summary).toEqual({
      totalRows: 1,
      readyCount: 1,
      skippedErrCount: 0,
      skippedInvalidCount: 0,
      skippedDuplicateCount: 0,
      skippedMissingCount: 0,
      missingReportPeriodCount: 0,
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].status).toBe('READY');
    if (outcomes[0].status === 'READY') {
      expect(outcomes[0].data.year).toBe(2026);
      expect(outcomes[0].data.bytes).toBe(12345);
      expect(outcomes[0].data.source_url).toBe(
        'https://www.ablfunds.com/downloads/FMR%20April%202026.pdf',
      );
      expect(outcomes[0].data.reportPeriod).toBe('2026-04');
      expect(outcomes[0].data.absolutePath).toBe(path.join(tempDir, pdfRelPath));
    }
  });

  it('yields SKIPPED_ERR for http_status=ERR rows without halting subsequent valid rows', async () => {
    const pdfRelPath = 'abl/2024/ok.pdf';
    await fs.mkdir(path.dirname(path.join(tempDir, pdfRelPath)), { recursive: true });
    await fs.writeFile(path.join(tempDir, pdfRelPath), '%PDF-1.7');

    const csv = [
      HEADER,
      'ABL Asset Management,2024,ABL FMR Apr 2024.pdf,https://example.com/a.pdf,,0,,ERR,2026-09-17T13:00:00+00:00',
      `ABL Asset Management,2024,FMR May 2024.pdf,https://example.com/ok.pdf,${pdfRelPath},500,${HASH_A},200,2026-09-17T13:01:00+00:00`,
    ].join('\n');
    const manifestPath = path.join(tempDir, '_manifest.csv');
    await fs.writeFile(manifestPath, csv, 'utf8');

    const { outcomes, summary } = await collectManifest(manifestPath, tempDir);

    expect(summary.totalRows).toBe(2);
    expect(summary.skippedErrCount).toBe(1);
    expect(summary.readyCount).toBe(1);
    expect(outcomes[0].status).toBe('SKIPPED_ERR');
    expect(outcomes[1].status).toBe('READY');
  });

  it('yields SKIPPED_INVALID for malformed sha256 or zero byte size', async () => {
    const csv = [
      HEADER,
      'AMC A,2025,FMR Jan 2025.pdf,https://example.com/a.pdf,a.pdf,500,not-a-sha,200,2026-09-17T13:00:00+00:00',
      `AMC B,2025,FMR Feb 2025.pdf,https://example.com/b.pdf,b.pdf,0,${HASH_B},200,2026-09-17T13:00:00+00:00`,
    ].join('\n');
    const manifestPath = path.join(tempDir, '_manifest.csv');
    await fs.writeFile(manifestPath, csv, 'utf8');

    const { outcomes, summary } = await collectManifest(manifestPath, tempDir, false);

    expect(summary.skippedInvalidCount).toBe(2);
    expect(outcomes[0].status).toBe('SKIPPED_INVALID');
    expect(outcomes[1].status).toBe('SKIPPED_INVALID');
  });

  it('yields SKIPPED_DUPLICATE referencing the first local_path on duplicate sha256', async () => {
    const fileOne = 'nbp/2025/first.pdf';
    const fileTwo = 'nbp/2026/second.pdf';
    await fs.mkdir(path.dirname(path.join(tempDir, fileOne)), { recursive: true });
    await fs.mkdir(path.dirname(path.join(tempDir, fileTwo)), { recursive: true });
    await fs.writeFile(path.join(tempDir, fileOne), '%PDF-1.7');
    await fs.writeFile(path.join(tempDir, fileTwo), '%PDF-1.7');

    const csv = [
      HEADER,
      `NBP,2025,FMR-December-2025.pdf,https://example.com/1.pdf,${fileOne},100,${HASH_A},200,2026-09-17T12:00:00+00:00`,
      `NBP,2026,Complete-FMR-Dec-2025.pdf,https://example.com/2.pdf,${fileTwo},100,${HASH_A},200,2026-09-17T12:01:00+00:00`,
    ].join('\n');
    const manifestPath = path.join(tempDir, '_manifest.csv');
    await fs.writeFile(manifestPath, csv, 'utf8');

    const { outcomes, summary } = await collectManifest(manifestPath, tempDir);

    expect(summary.readyCount).toBe(1);
    expect(summary.skippedDuplicateCount).toBe(1);
    expect(outcomes[1]).toEqual({
      status: 'SKIPPED_DUPLICATE',
      rowNumber: 3,
      sha256: HASH_A,
      localPath: fileTwo,
      duplicateOfPath: fileOne,
    });
  });

  it('yields SKIPPED_MISSING when a validated file is missing on disk', async () => {
    const csv = [
      HEADER,
      `AMC,2026,FMR-Jan-2026.pdf,https://example.com/missing.pdf,amc/2026/missing.pdf,200,${HASH_A},200,2026-09-17T12:00:00+00:00`,
    ].join('\n');
    const manifestPath = path.join(tempDir, '_manifest.csv');
    await fs.writeFile(manifestPath, csv, 'utf8');

    const { outcomes, summary } = await collectManifest(manifestPath, tempDir, true);

    expect(summary.skippedMissingCount).toBe(1);
    expect(outcomes[0].status).toBe('SKIPPED_MISSING');
  });

  it('blocks path traversal attempts as SKIPPED_INVALID', async () => {
    const csv = [
      HEADER,
      `AMC,2026,FMR-Jan-2026.pdf,https://example.com/evil.pdf,../../secret.pdf,200,${HASH_A},200,2026-09-17T12:00:00+00:00`,
    ].join('\n');
    const manifestPath = path.join(tempDir, '_manifest.csv');
    await fs.writeFile(manifestPath, csv, 'utf8');

    const { outcomes, summary } = await collectManifest(manifestPath, tempDir, false);

    expect(summary.skippedInvalidCount).toBe(1);
    expect(outcomes[0].status).toBe('SKIPPED_INVALID');
    if (outcomes[0].status === 'SKIPPED_INVALID') {
      expect(outcomes[0].reason).toContain('escapes corpus root');
    }
  });

  it('parses RFC-4180 quoted CSV fields containing commas without column shift', async () => {
    const pdfRelPath = 'amc/2026/quoted.pdf';
    await fs.mkdir(path.dirname(path.join(tempDir, pdfRelPath)), { recursive: true });
    await fs.writeFile(path.join(tempDir, pdfRelPath), '%PDF-1.7');

    const csv = [
      HEADER,
      `"Alpha, Asset Management",2026,"FMR, May 2026.pdf",https://example.com/q.pdf,${pdfRelPath},300,${HASH_A},200,2026-09-17T12:00:00+00:00`,
    ].join('\n');
    const manifestPath = path.join(tempDir, '_manifest.csv');
    await fs.writeFile(manifestPath, csv, 'utf8');

    const { outcomes, summary } = await collectManifest(manifestPath, tempDir);

    expect(summary.readyCount).toBe(1);
    expect(outcomes[0].status).toBe('READY');
    if (outcomes[0].status === 'READY') {
      expect(outcomes[0].data.amc).toBe('Alpha, Asset Management');
      expect(outcomes[0].data.filename).toBe('FMR, May 2026.pdf');
      expect(outcomes[0].data.reportPeriod).toBe('2026-05');
    }
  });

  it('extracts reportPeriod accurately including misfiled years, compact two-digit years, and concatenated AMC filenames', () => {
    expect(parseReportPeriod('786-FMR-IMMF-Dec-2025.pdf', 2026)).toBe('2025-12');
    expect(parseReportPeriod('AKDIMLJuly2024.pdf', 2024)).toBe('2024-07');
    expect(parseReportPeriod('AKDIMLPMJULY2025.pdf', 2025)).toBe('2025-07');
    expect(parseReportPeriod('AKDIMLFMRAPRIL2026.pdf', 2026)).toBe('2026-04');
    expect(parseReportPeriod('fmr_apr-26-conventional.pdf', 2026)).toBe('2026-04');
    expect(parseReportPeriod('ABL_FMR_DEC23-Conventional.pdf', 2024)).toBe('2023-12');
    expect(parseReportPeriod('Shariah-Compliant-FMR-DEC23-1-1.pdf', 2024)).toBe('2023-12');
    expect(parseReportPeriod('Complete-FMR-Conventional.pdf', 2026)).toBeNull();
  });

  it('infers reportPeriod from PDF cover and header text when filenames omit the month', () => {
    expect(
      parseReportPeriodFromText('Note: Detailed reports DEC-2024 FUND MANAGER REPORT Rated AM1'),
    ).toBe('2024-12');
    expect(
      parseReportPeriodFromText('Rated by PACRA AM1 FUND MANAGER REPORT AUG-2026'),
    ).toBe('2026-08');
    expect(parseReportPeriodFromText('Monthly update as of July 2025.')).toBe('2025-07');
    expect(parseReportPeriodFromText('No period or year listed here')).toBeNull();
  });
});
