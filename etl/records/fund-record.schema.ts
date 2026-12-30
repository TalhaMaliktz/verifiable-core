import { z } from 'zod';
import { MetricUnitSchema } from '../extractor/extractor.schema';

export const MIN_PERIOD_YEAR = 2020;
export const MAX_PERIOD_YEAR = 2035;

export const MAX_FUND_SIZE_PKR_MILLION = 500_000;
export const MIN_NAV_PKR = 1;
export const MAX_NAV_PKR = 100_000;
export const MAX_TER_PERCENT = 15;
export const MAX_MANAGEMENT_FEE_PERCENT = 10;
export const MAX_WAM_DAYS = 36_500;
export const MAX_WAM_YEARS = 100;

export const AllowedMetricSectionSchema = z.enum([
  'FUND_INFO',
  'PERFORMANCE',
  'ASSET_ALLOCATION',
  'CREDIT_QUALITY',
  'RISK_METRICS',
]);

export const STRICTLY_POSITIVE_METRIC_KEYS: ReadonlySet<string> = new Set([
  'fund_size_pkr_million',
  'nav_pkr',
]);

export const NON_NEGATIVE_METRIC_KEYS: ReadonlySet<string> = new Set([
  'ter_percent',
  'management_fee_percent',
  'wam_days',
  'wam_years',
]);

const SHORT_RETURN_KEYS: ReadonlySet<string> = new Set([
  'return_1m_percent',
  'return_3m_percent',
  'return_6m_percent',
]);

const ANNUAL_RETURN_KEYS: ReadonlySet<string> = new Set([
  'return_fytd_percent',
  'return_cytd_percent',
  'return_1y_percent',
]);

const MULTI_YEAR_RETURN_KEYS: ReadonlySet<string> = new Set([
  'return_3y_percent',
  'return_5y_percent',
  'return_since_inception_percent',
  'return_since_inception_cagr_percent',
  'return_total_percent',
]);

const SUSPICIOUS_FUND_NAME_PATTERN = new RegExp(
  [
    "fund\\s+manager(?:'s|s'|s)?\\s+(?:report|comments?|review)",
    'in\\s+touch\\s+monthly',
    '\\bin\\s*focus\\b',
    'infocus',
    "mufap'?s?\\s+recommended\\s+format",
    'monthly\\s+report',
    "^fund'?s?\\s+(?:basic\\s+)?(?:information|details|facts|profile|statistics|review|type|performance)\\b",
    '^asset\\s+allocation(?:\\s*\\([^)]*\\))?$',
    '^(?:general|basic)\\s+information\\b',
    '^investment\\s+objective\\b',
    '^risk\\s+profile\\s+of\\b',
    '^kse-?\\d+',
    'not\\s+yet\\s+rated',
    'investment\\s+plans?\\s+overview',
    'details?\\s+of\\s+investment\\s+plans?',
    'investment\\s+plans?\\s+summary',
    '\\bs\\.?\\s*no\\.?\\b',
    'formation\\s+cost',
    'available\\s+collective\\s+schemes',
    'performance\\s+summary',
    'return\\s+vs\\.?\\s+benchmark',
    'table\\s+of\\s+contents',
    '\\bdisclaimer\\b',
    'construed\\s+as\\s+a\\s+solicitation',
    'subject\\s+to\\s+market\\s+risk',
    'all\\s+investments\\s+in\\s+mutual\\s+funds',
    'also\\s+available\\s+at\\s+branches',
    'their\\s+pension\\s+savings',
    'risk\\s+of\\s+prin(?:ci|ic)pal\\s+erosion',
    '\\bamc\\s+rating\\b',
    '\\bstability\\s+rating\\b',
  ].join('|'),
  'i',
);

const DATE_ONLY_FUND_NAME_PATTERN =
  /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]*\d{0,2}[\s,-]*(?:19|20)?\d{2}$/i;
const STANDALONE_TICKER_PATTERN = /^\([A-Za-z0-9][A-Za-z0-9-]{1,15}\)$/;
const INVALID_PERFORMANCE_LABEL_PATTERN =
  /^(?:total)$|\b(?:expense\s+ratio|govt\.?\s*lev|levy|levies|management\s+fee|trustee\s+fee)\b/i;

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function normalizeForSemanticCheck(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[’‘`]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns a rejection reason if a candidate fund_name looks like a report banner,
 * section heading, disclaimer, date, or malformed fragment; otherwise returns null.
 */
export function isSuspiciousFundName(value: string): string | null {
  const normalized = normalizeForSemanticCheck(value);
  if (normalized.length < 4) {
    return 'fund_name must be at least 4 characters';
  }
  if (normalized.length > 110) {
    return 'fund_name must not exceed 110 characters';
  }
  if (hasAsciiControlChar(normalized)) {
    return 'fund_name must not contain control characters';
  }
  if (/^[a-z]/.test(normalized)) {
    return 'fund_name must not start with a lowercase letter';
  }
  if (normalized.includes('%')) {
    return 'fund_name must not contain percentage values';
  }
  if (/(?:\bRs\.?|\bPKR)\s*\d/i.test(normalized)) {
    return 'fund_name must not contain currency amounts';
  }
  if (DATE_ONLY_FUND_NAME_PATTERN.test(normalized)) {
    return 'fund_name must not be a standalone date';
  }
  if (STANDALONE_TICKER_PATTERN.test(normalized)) {
    return 'fund_name must not be a standalone ticker';
  }
  if (SUSPICIOUS_FUND_NAME_PATTERN.test(normalized)) {
    return 'fund_name matches excluded banner, heading, or disclaimer text';
  }
  return null;
}

export const FundNameSchema = z
  .string({
    required_error: 'Fund name is required',
    invalid_type_error: 'Fund name must be a string',
  })
  .trim()
  .min(1, 'Fund name is required')
  .superRefine((value, ctx) => {
    const reason = isSuspiciousFundName(value);
    if (reason !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: reason,
      });
    }
  });

function getPerformanceBounds(metricKey: string): readonly [number, number] | null {
  if (SHORT_RETURN_KEYS.has(metricKey)) {
    return [-99, 300];
  }
  if (
    ANNUAL_RETURN_KEYS.has(metricKey) ||
    /^return_fy_\d+_percent$/.test(metricKey) ||
    metricKey.startsWith('return_period_')
  ) {
    return [-99, 500];
  }
  if (MULTI_YEAR_RETURN_KEYS.has(metricKey)) {
    return [-99, 25_000];
  }
  return null;
}

export const PeriodYearSchema = z
  .number({
    required_error: 'period_year is required',
    invalid_type_error: 'period_year must be a number',
  })
  .int('period_year must be an integer')
  .min(MIN_PERIOD_YEAR, 'period_year must be between 2020 and 2035')
  .max(MAX_PERIOD_YEAR, 'period_year must be between 2020 and 2035');

export const PeriodMonthSchema = z
  .number({
    required_error: 'period_month is required',
    invalid_type_error: 'period_month must be a number',
  })
  .int('period_month must be an integer')
  .min(1, 'period_month must be between 1 and 12')
  .max(12, 'period_month must be between 1 and 12');

export const HttpUrlSchema = z
  .string({
    required_error: 'Source URL is required',
    invalid_type_error: 'Source URL must be a string',
  })
  .trim()
  .min(1, 'Source URL is required')
  .refine((value) => !hasAsciiControlChar(value), {
    message: 'Source URL must not contain control characters',
  })
  // Encode only literal spaces so WP1 URLs that already contain %20 are not double-encoded into %2520.
  .transform((value) => value.replace(/ /g, '%20'))
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          parsed.hostname.length > 0
        );
      } catch {
        return false;
      }
    },
    { message: 'Source URL must be a valid HTTP or HTTPS URL' },
  );

export const Sha256Schema = z
  .string({
    required_error: 'SHA-256 hash is required',
    invalid_type_error: 'SHA-256 hash must be a string',
  })
  .trim()
  .regex(/^[a-f0-9]{64}$/i, 'Expected 64-character hex SHA-256')
  .transform((value) => value.toLowerCase());

export const PageNumberSchema = z
  .number({
    required_error: 'page_number is required',
    invalid_type_error: 'page_number must be a number',
  })
  .int('page_number must be an integer')
  .positive('page_number must be a positive integer');

export const PeriodStringSchema = z
  .string({
    required_error: 'period is required',
    invalid_type_error: 'period must be a string',
  })
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'period must match YYYY-MM');

/**
 * Path 1 relational metric DTO aligned with WP5 upsert key
 * (tenant_id, source_sha256, page_number, section, metric_key).
 */
export const FundMonthlyMetricDtoSchema = z
  .object({
    amc: z.string().trim().min(1, 'AMC name is required'),
    fund_name: FundNameSchema,
    fund_symbol: z.string().trim().min(1, 'Fund symbol cannot be empty').nullable(),
    period_year: PeriodYearSchema,
    period_month: PeriodMonthSchema,
    section: AllowedMetricSectionSchema,
    metric_key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{1,55}$/, 'metric_key must be a lowercase snake_case identifier'),
    raw_label: z.string().trim().min(1, 'Raw label is required').max(80, 'raw_label must not exceed 80 characters'),
    raw_value: z.string().trim().min(1, 'Raw value is required'),
    numeric_value: z.number().finite('numeric_value must be a finite number').nullable(),
    unit: MetricUnitSchema,
    source_url: HttpUrlSchema,
    local_path: z.string().trim().min(1, 'Local file path is required'),
    filename: z.string().trim().min(1, 'Filename is required'),
    sha256: Sha256Schema,
    page_number: PageNumberSchema,
  })
  .superRefine((data, ctx) => {
    // Unit-to-numeric_value consistency check.
    if (data.unit === 'TEXT' && data.numeric_value !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: 'TEXT unit rows must have numeric_value set to null',
      });
    }
    if (data.unit !== 'TEXT' && data.numeric_value === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `${data.unit} unit rows require a non-null numeric_value`,
      });
    }

    if (
      data.section === 'PERFORMANCE' &&
      INVALID_PERFORMANCE_LABEL_PATTERN.test(normalizeForSemanticCheck(data.raw_label))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['raw_label'],
        message: 'Non-return label is not allowed in PERFORMANCE section',
      });
    }

    const value = data.numeric_value;
    if (value === null) {
      return;
    }

    if (STRICTLY_POSITIVE_METRIC_KEYS.has(data.metric_key) && value <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `${data.metric_key} must be strictly positive`,
      });
    }
    if (NON_NEGATIVE_METRIC_KEYS.has(data.metric_key) && value < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `${data.metric_key} must be non-negative`,
      });
    }

    if (data.metric_key === 'fund_size_pkr_million' && value > MAX_FUND_SIZE_PKR_MILLION) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `fund_size_pkr_million must not exceed ${MAX_FUND_SIZE_PKR_MILLION}`,
      });
    }
    if (data.metric_key === 'nav_pkr' && (value < MIN_NAV_PKR || value > MAX_NAV_PKR)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `nav_pkr must be between ${MIN_NAV_PKR} and ${MAX_NAV_PKR}`,
      });
    }
    if (data.metric_key === 'ter_percent' && value > MAX_TER_PERCENT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `ter_percent must not exceed ${MAX_TER_PERCENT}`,
      });
    }
    if (data.metric_key === 'management_fee_percent' && value > MAX_MANAGEMENT_FEE_PERCENT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `management_fee_percent must not exceed ${MAX_MANAGEMENT_FEE_PERCENT}`,
      });
    }
    if (data.metric_key === 'wam_days' && value > MAX_WAM_DAYS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `wam_days must not exceed ${MAX_WAM_DAYS}`,
      });
    }
    if (data.metric_key === 'wam_years' && value > MAX_WAM_YEARS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `wam_years must not exceed ${MAX_WAM_YEARS}`,
      });
    }
    if (data.section === 'ASSET_ALLOCATION' && (value < -5 || value > 100.5)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: 'ASSET_ALLOCATION percentage must be between -5 and 100.5',
      });
    }
    if (data.section === 'CREDIT_QUALITY' && (value < 0 || value > 100.5)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: 'CREDIT_QUALITY percentage must be between 0 and 100.5',
      });
    }
    if (data.section === 'PERFORMANCE') {
      const bounds = getPerformanceBounds(data.metric_key);
      if (bounds !== null && (value < bounds[0] || value > bounds[1])) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['numeric_value'],
          message: `${data.metric_key} must be between ${bounds[0]} and ${bounds[1]}`,
        });
      }
    }
  })
  .readonly();

export type FundMonthlyMetricDto = z.infer<typeof FundMonthlyMetricDtoSchema>;

/**
 * Path 2 wide fund-period DTO carrying validated scalar fields into WP4 chunk construction.
 */
export const FundPeriodRecordDtoSchema = z
  .object({
    amc: z.string().trim().min(1, 'AMC name is required'),
    fund_name: FundNameSchema,
    fund_symbol: z.string().trim().min(1, 'Fund symbol cannot be empty').nullable(),
    period_year: PeriodYearSchema,
    period_month: PeriodMonthSchema,
    fund_size_pkr_mn: z
      .number()
      .finite('fund_size_pkr_mn must be a finite number')
      .positive('fund_size_pkr_mn must be strictly positive')
      .max(MAX_FUND_SIZE_PKR_MILLION, `fund_size_pkr_mn must not exceed ${MAX_FUND_SIZE_PKR_MILLION}`)
      .nullable(),
    nav_pkr: z
      .number()
      .finite('nav_pkr must be a finite number')
      .min(MIN_NAV_PKR, `nav_pkr must be at least ${MIN_NAV_PKR}`)
      .max(MAX_NAV_PKR, `nav_pkr must not exceed ${MAX_NAV_PKR}`)
      .nullable(),
    inception_date: z.string().trim().min(1, 'inception_date cannot be empty').nullable(),
    return_1m_percent: z.number().finite().min(-99).max(300).nullable(),
    return_3m_percent: z.number().finite().min(-99).max(300).nullable(),
    return_6m_percent: z.number().finite().min(-99).max(300).nullable(),
    return_fytd_percent: z.number().finite().min(-99).max(500).nullable(),
    return_cytd_percent: z.number().finite().min(-99).max(500).nullable(),
    return_1y_percent: z.number().finite().min(-99).max(500).nullable(),
    return_3y_percent: z.number().finite().min(-99).max(25_000).nullable(),
    return_5y_percent: z.number().finite().min(-99).max(25_000).nullable(),
    return_since_inception_percent: z.number().finite().min(-99).max(25_000).nullable(),
    return_since_inception_cagr_percent: z.number().finite().min(-99).max(25_000).nullable(),
    ter_percent: z
      .number()
      .finite('ter_percent must be a finite number')
      .nonnegative('ter_percent must be non-negative')
      .max(MAX_TER_PERCENT, `ter_percent must not exceed ${MAX_TER_PERCENT}`)
      .nullable(),
    management_fee_percent: z
      .number()
      .finite('management_fee_percent must be a finite number')
      .nonnegative('management_fee_percent must be non-negative')
      .max(MAX_MANAGEMENT_FEE_PERCENT, `management_fee_percent must not exceed ${MAX_MANAGEMENT_FEE_PERCENT}`)
      .nullable(),
    source_url: HttpUrlSchema,
    local_path: z.string().trim().min(1, 'Local file path is required'),
    filename: z.string().trim().min(1, 'Filename is required'),
    sha256: Sha256Schema,
    page_number: PageNumberSchema,
  })
  .readonly();

export type FundPeriodRecordDto = z.infer<typeof FundPeriodRecordDtoSchema>;

/**
 * Path 2 chunk metadata DTO pairing verbatim text with complete citation provenance.
 */
export const DocumentChunkMetadataDtoSchema = z
  .object({
    amc: z.string().trim().min(1, 'AMC name is required'),
    fund_name: FundNameSchema.nullable(),
    fund_symbol: z.string().trim().min(1, 'Fund symbol cannot be empty').nullable(),
    period_year: PeriodYearSchema,
    period_month: PeriodMonthSchema,
    period: PeriodStringSchema,
    chunk_type: z.enum(['FUND_FACTSHEET', 'MARKET_COMMENTARY']),
    sections: z.array(z.string().trim().min(1)).readonly(),
    custom_headings: z.array(z.string().trim().min(1)).readonly(),
    source_url: HttpUrlSchema,
    local_path: z.string().trim().min(1, 'Local file path is required'),
    filename: z.string().trim().min(1, 'Filename is required'),
    sha256: Sha256Schema,
    page_number: PageNumberSchema,
    text: z.string().trim().min(1, 'Chunk text is required'),
  })
  .superRefine((data, ctx) => {
    const expectedPeriod = `${data.period_year}-${String(data.period_month).padStart(2, '0')}`;
    if (data.period !== expectedPeriod) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['period'],
        message: 'period must match period_year and period_month',
      });
    }
    if (data.chunk_type === 'FUND_FACTSHEET' && data.fund_name === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['fund_name'],
        message: 'fund_name is required for FUND_FACTSHEET chunks',
      });
    }
  })
  .readonly();

export type DocumentChunkMetadataDto = z.infer<typeof DocumentChunkMetadataDtoSchema>;

export interface FieldValidationError {
  readonly path: string;
  readonly message: string;
  readonly code: string;
}

export type ValidationOutcome<T> =
  | { readonly status: 'VALID'; readonly data: T }
  | { readonly status: 'INVALID'; readonly errors: readonly FieldValidationError[] };

export interface RejectedMetricAudit {
  readonly pageNumber: number;
  readonly section: string;
  readonly metricKey: string;
  readonly rawValue: string;
  readonly errors: readonly FieldValidationError[];
}

export type DualPathPageBundle =
  | {
      readonly kind: 'FACTSHEET_BUNDLE';
      readonly fundRecord: FundPeriodRecordDto;
      readonly metrics: readonly FundMonthlyMetricDto[];
      readonly rejectedMetrics: readonly RejectedMetricAudit[];
      readonly chunkMetadata: DocumentChunkMetadataDto;
    }
  | {
      readonly kind: 'MARKET_COMMENTARY_BUNDLE';
      readonly chunkMetadata: DocumentChunkMetadataDto;
    };

export type PageNormalizationOutcome =
  | { readonly status: 'VALID'; readonly bundle: DualPathPageBundle }
  | {
      readonly status: 'INVALID';
      readonly pageNumber: number;
      readonly chunkType: 'FUND_FACTSHEET' | 'MARKET_COMMENTARY';
      readonly errors: readonly FieldValidationError[];
      readonly rejectedMetrics: readonly RejectedMetricAudit[];
    };
