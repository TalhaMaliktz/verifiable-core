import { z } from 'zod';
import {
  FundMonthlyMetricCandidate,
  PageProcessingOutcome,
} from '../extractor/extractor.schema';
import { ReadyManifestRecord } from '../manifest/manifest.schema';
import {
  DocumentChunkMetadataDto,
  DocumentChunkMetadataDtoSchema,
  FieldValidationError,
  FundMonthlyMetricDto,
  FundMonthlyMetricDtoSchema,
  FundPeriodRecordDto,
  FundPeriodRecordDtoSchema,
  MAX_PERIOD_YEAR,
  MIN_PERIOD_YEAR,
  PageNormalizationOutcome,
  RejectedMetricAudit,
  ValidationOutcome,
} from './fund-record.schema';

function freezeRecursive<T>(value: T, visited: WeakSet<object>): Readonly<T> {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const target = value as object;
  if (visited.has(target)) {
    return value;
  }
  visited.add(target);

  if (Array.isArray(value)) {
    for (const item of value) {
      freezeRecursive(item, visited);
    }
  } else {
    for (const key of Object.keys(value)) {
      freezeRecursive((value as Record<string, unknown>)[key], visited);
    }
  }

  return Object.isFrozen(target) ? value : Object.freeze(value);
}

/**
 * Recursively freezes objects and arrays so validated DTOs cannot be mutated at runtime.
 */
export function deepFreeze<T>(value: T): Readonly<T> {
  return freezeRecursive(value, new WeakSet<object>());
}

/**
 * Converts Zod validation issues into frozen field-level error records.
 */
export function formatZodIssues(error: z.ZodError): readonly FieldValidationError[] {
  return deepFreeze(
    error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.join('.') : '(root)',
      message: issue.message,
      code: issue.code,
    })),
  );
}

export interface ReportPeriodParts {
  readonly period_year: number;
  readonly period_month: number;
}

const STRICT_PERIOD_PATTERN = /^(\d{4})-(\d{2})$/;

/**
 * Splits a normalized YYYY-MM period string into bounded integer year and month fields.
 */
export function parseReportPeriodParts(reportPeriod: string | null): ReportPeriodParts | null {
  if (reportPeriod === null) {
    return null;
  }
  const match = STRICT_PERIOD_PATTERN.exec(reportPeriod.trim());
  if (!match) {
    return null;
  }
  const period_year = Number.parseInt(match[1], 10);
  const period_month = Number.parseInt(match[2], 10);

  if (
    period_year < MIN_PERIOD_YEAR ||
    period_year > MAX_PERIOD_YEAR ||
    period_month < 1 ||
    period_month > 12
  ) {
    return null;
  }

  return Object.freeze({ period_year, period_month });
}

export type MetricProjectionInput = Pick<
  FundMonthlyMetricCandidate,
  'metricKey' | 'rawValue' | 'numericValue'
>;

export interface ProjectedFundFields {
  readonly fund_size_pkr_mn: number | null;
  readonly nav_pkr: number | null;
  readonly inception_date: string | null;
  readonly return_1m_percent: number | null;
  readonly return_3m_percent: number | null;
  readonly return_6m_percent: number | null;
  readonly return_fytd_percent: number | null;
  readonly return_cytd_percent: number | null;
  readonly return_1y_percent: number | null;
  readonly return_3y_percent: number | null;
  readonly return_5y_percent: number | null;
  readonly return_since_inception_percent: number | null;
  readonly return_since_inception_cagr_percent: number | null;
  readonly ter_percent: number | null;
  readonly management_fee_percent: number | null;
}

/**
 * Projects tall WP2 metric candidates into wide fund-period summary fields in one O(M) pass.
 * Keeps the first non-null value seen for each metric key without mutating the input array.
 */
export function projectFundSummaryFields(
  metrics: readonly MetricProjectionInput[],
): ProjectedFundFields {
  let fund_size_pkr_mn: number | null = null;
  let nav_pkr: number | null = null;
  let inception_date: string | null = null;
  let return_1m_percent: number | null = null;
  let return_3m_percent: number | null = null;
  let return_6m_percent: number | null = null;
  let return_fytd_percent: number | null = null;
  let return_cytd_percent: number | null = null;
  let return_1y_percent: number | null = null;
  let return_3y_percent: number | null = null;
  let return_5y_percent: number | null = null;
  let return_since_inception_percent: number | null = null;
  let return_since_inception_cagr_percent: number | null = null;
  let ter_percent: number | null = null;
  let management_fee_percent: number | null = null;

  for (const metric of metrics) {
    switch (metric.metricKey) {
      case 'fund_size_pkr_million':
        if (fund_size_pkr_mn === null) {
          fund_size_pkr_mn = metric.numericValue;
        }
        break;
      case 'nav_pkr':
        if (nav_pkr === null) {
          nav_pkr = metric.numericValue;
        }
        break;
      case 'launch_date': {
        const trimmed = metric.rawValue.trim();
        if (inception_date === null && trimmed.length > 0) {
          inception_date = trimmed;
        }
        break;
      }
      case 'return_1m_percent':
        if (return_1m_percent === null) {
          return_1m_percent = metric.numericValue;
        }
        break;
      case 'return_3m_percent':
        if (return_3m_percent === null) {
          return_3m_percent = metric.numericValue;
        }
        break;
      case 'return_6m_percent':
        if (return_6m_percent === null) {
          return_6m_percent = metric.numericValue;
        }
        break;
      case 'return_fytd_percent':
        if (return_fytd_percent === null) {
          return_fytd_percent = metric.numericValue;
        }
        break;
      case 'return_cytd_percent':
        if (return_cytd_percent === null) {
          return_cytd_percent = metric.numericValue;
        }
        break;
      case 'return_1y_percent':
        if (return_1y_percent === null) {
          return_1y_percent = metric.numericValue;
        }
        break;
      case 'return_3y_percent':
        if (return_3y_percent === null) {
          return_3y_percent = metric.numericValue;
        }
        break;
      case 'return_5y_percent':
        if (return_5y_percent === null) {
          return_5y_percent = metric.numericValue;
        }
        break;
      case 'return_since_inception_percent':
        if (return_since_inception_percent === null) {
          return_since_inception_percent = metric.numericValue;
        }
        break;
      case 'return_since_inception_cagr_percent':
        if (return_since_inception_cagr_percent === null) {
          return_since_inception_cagr_percent = metric.numericValue;
        }
        break;
      case 'ter_percent':
        if (ter_percent === null) {
          ter_percent = metric.numericValue;
        }
        break;
      case 'management_fee_percent':
        if (management_fee_percent === null) {
          management_fee_percent = metric.numericValue;
        }
        break;
      default:
        break;
    }
  }

  return Object.freeze({
    fund_size_pkr_mn,
    nav_pkr,
    inception_date,
    return_1m_percent,
    return_3m_percent,
    return_6m_percent,
    return_fytd_percent,
    return_cytd_percent,
    return_1y_percent,
    return_3y_percent,
    return_5y_percent,
    return_since_inception_percent,
    return_since_inception_cagr_percent,
    ter_percent,
    management_fee_percent,
  });
}

function validateWithSchema<T>(schema: z.ZodType<T>, raw: unknown): ValidationOutcome<T> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) {
    return deepFreeze({ status: 'VALID' as const, data: parsed.data });
  }
  return deepFreeze({ status: 'INVALID' as const, errors: formatZodIssues(parsed.error) });
}

export function validateFundPeriodRecord(raw: unknown): ValidationOutcome<FundPeriodRecordDto> {
  return validateWithSchema(FundPeriodRecordDtoSchema, raw);
}

export function validateFundMonthlyMetric(raw: unknown): ValidationOutcome<FundMonthlyMetricDto> {
  return validateWithSchema(FundMonthlyMetricDtoSchema, raw);
}

export function validateDocumentChunkMetadata(
  raw: unknown,
): ValidationOutcome<DocumentChunkMetadataDto> {
  return validateWithSchema(DocumentChunkMetadataDtoSchema, raw);
}

export type ManifestProvenanceInput = Pick<
  ReadyManifestRecord,
  'amc' | 'filename' | 'source_url' | 'local_path' | 'sha256' | 'reportPeriod'
>;

export type ExtractablePageOutcome = Extract<
  PageProcessingOutcome,
  { kind: 'FACTSHEET_EXTRACTED' | 'MARKET_COMMENTARY_EXTRACTED' }
>;

export interface NormalizePageInput {
  readonly manifest: ManifestProvenanceInput;
  readonly outcome: ExtractablePageOutcome;
  readonly periodOverride?: ReportPeriodParts;
  readonly fundSymbol?: string | null;
}

function mergeUniqueErrors(
  first: readonly FieldValidationError[],
  second: readonly FieldValidationError[],
): readonly FieldValidationError[] {
  const seen = new Set<string>();
  const merged: FieldValidationError[] = [];

  for (const error of first) {
    const key = `${error.path}::${error.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(error);
    }
  }
  for (const error of second) {
    const key = `${error.path}::${error.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(error);
    }
  }

  return deepFreeze(merged);
}

/**
 * Joins WP1 manifest provenance with one WP2 extracted page outcome into immutable dual-path DTOs.
 * Routes every validation failure into an explicit error or audit record with zero silent drops.
 */
export function normalizeExtractedPage(input: NormalizePageInput): PageNormalizationOutcome {
  const { manifest, outcome } = input;
  const chunkType = outcome.chunk.chunkType;
  const periodParts =
    input.periodOverride ??
    parseReportPeriodParts(manifest.reportPeriod ?? outcome.chunk.reportPeriod);

  if (periodParts === null) {
    return deepFreeze({
      status: 'INVALID' as const,
      pageNumber: outcome.pageNumber,
      chunkType,
      errors: [
        {
          path: 'period',
          message: 'Valid YYYY-MM report period is required',
          code: 'custom',
        },
      ],
      rejectedMetrics: [],
    });
  }

  const period = `${periodParts.period_year}-${String(periodParts.period_month).padStart(2, '0')}`;
  const fundSymbol = input.fundSymbol === undefined ? null : input.fundSymbol;

  if (outcome.kind === 'MARKET_COMMENTARY_EXTRACTED') {
    const chunkResult = validateDocumentChunkMetadata({
      amc: manifest.amc,
      fund_name: null,
      fund_symbol: fundSymbol,
      period_year: periodParts.period_year,
      period_month: periodParts.period_month,
      period,
      chunk_type: 'MARKET_COMMENTARY',
      sections: outcome.chunk.sections,
      custom_headings: outcome.chunk.customHeadings,
      source_url: manifest.source_url,
      local_path: manifest.local_path,
      filename: manifest.filename,
      sha256: manifest.sha256,
      page_number: outcome.pageNumber,
      text: outcome.chunk.text,
    });

    if (chunkResult.status === 'INVALID') {
      return deepFreeze({
        status: 'INVALID' as const,
        pageNumber: outcome.pageNumber,
        chunkType: 'MARKET_COMMENTARY' as const,
        errors: chunkResult.errors,
        rejectedMetrics: [],
      });
    }

    return deepFreeze({
      status: 'VALID' as const,
      bundle: {
        kind: 'MARKET_COMMENTARY_BUNDLE' as const,
        chunkMetadata: chunkResult.data,
      },
    });
  }

  const validMetrics: FundMonthlyMetricDto[] = [];
  const rejectedMetrics: RejectedMetricAudit[] = [];

  for (const metric of outcome.metrics) {
    const metricResult = validateFundMonthlyMetric({
      amc: manifest.amc,
      fund_name: metric.fundName ?? outcome.fundName,
      fund_symbol: fundSymbol,
      period_year: periodParts.period_year,
      period_month: periodParts.period_month,
      section: metric.section,
      metric_key: metric.metricKey,
      raw_label: metric.rawLabel,
      raw_value: metric.rawValue,
      numeric_value: metric.numericValue,
      unit: metric.unit,
      source_url: manifest.source_url,
      local_path: manifest.local_path,
      filename: manifest.filename,
      sha256: manifest.sha256,
      page_number: metric.pageNumber,
    });

    if (metricResult.status === 'VALID') {
      validMetrics.push(metricResult.data);
    } else {
      rejectedMetrics.push({
        pageNumber: metric.pageNumber,
        section: metric.section,
        metricKey: metric.metricKey,
        rawValue: metric.rawValue,
        errors: metricResult.errors,
      });
    }
  }

  if (validMetrics.length === 0) {
    return deepFreeze({
      status: 'INVALID' as const,
      pageNumber: outcome.pageNumber,
      chunkType: 'FUND_FACTSHEET' as const,
      errors: [
        {
          path: 'metrics',
          message: 'FUND_FACTSHEET page must contain at least one validated metric',
          code: 'custom',
        },
      ],
      rejectedMetrics,
    });
  }

  // Project from validated metrics so one quarantined outlier is dead-lettered without destroying the page.
  const projected = projectFundSummaryFields(
    validMetrics.map((metric) => ({
      metricKey: metric.metric_key,
      rawValue: metric.raw_value,
      numericValue: metric.numeric_value,
    })),
  );

  const fundRecordResult = validateFundPeriodRecord({
    amc: manifest.amc,
    fund_name: outcome.fundName,
    fund_symbol: fundSymbol,
    period_year: periodParts.period_year,
    period_month: periodParts.period_month,
    ...projected,
    source_url: manifest.source_url,
    local_path: manifest.local_path,
    filename: manifest.filename,
    sha256: manifest.sha256,
    page_number: outcome.pageNumber,
  });

  const chunkResult = validateDocumentChunkMetadata({
    amc: manifest.amc,
    fund_name: outcome.fundName,
    fund_symbol: fundSymbol,
    period_year: periodParts.period_year,
    period_month: periodParts.period_month,
    period,
    chunk_type: 'FUND_FACTSHEET',
    sections: outcome.chunk.sections,
    custom_headings: outcome.chunk.customHeadings,
    source_url: manifest.source_url,
    local_path: manifest.local_path,
    filename: manifest.filename,
    sha256: manifest.sha256,
    page_number: outcome.pageNumber,
    text: outcome.chunk.text,
  });

  if (fundRecordResult.status === 'INVALID' || chunkResult.status === 'INVALID') {
    const errors = mergeUniqueErrors(
      fundRecordResult.status === 'INVALID' ? fundRecordResult.errors : [],
      chunkResult.status === 'INVALID' ? chunkResult.errors : [],
    );
    return deepFreeze({
      status: 'INVALID' as const,
      pageNumber: outcome.pageNumber,
      chunkType: 'FUND_FACTSHEET' as const,
      errors,
      rejectedMetrics,
    });
  }

  return deepFreeze({
    status: 'VALID' as const,
    bundle: {
      kind: 'FACTSHEET_BUNDLE' as const,
      fundRecord: fundRecordResult.data,
      metrics: validMetrics,
      rejectedMetrics,
      chunkMetadata: chunkResult.data,
    },
  });
}
