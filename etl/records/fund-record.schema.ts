import { z } from 'zod';
import { MetricUnitSchema } from '../extractor/extractor.schema';

export const MIN_PERIOD_YEAR = 2020;
export const MAX_PERIOD_YEAR = 2035;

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

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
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
    fund_name: z.string().trim().min(1, 'Fund name cannot be empty').nullable(),
    fund_symbol: z.string().trim().min(1, 'Fund symbol cannot be empty').nullable(),
    period_year: PeriodYearSchema,
    period_month: PeriodMonthSchema,
    section: z.string().trim().min(1, 'Section is required'),
    metric_key: z.string().trim().min(1, 'Metric key is required'),
    raw_label: z.string().trim().min(1, 'Raw label is required'),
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
    if (
      STRICTLY_POSITIVE_METRIC_KEYS.has(data.metric_key) &&
      data.numeric_value !== null &&
      data.numeric_value <= 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `${data.metric_key} must be strictly positive`,
      });
    }
    if (
      NON_NEGATIVE_METRIC_KEYS.has(data.metric_key) &&
      data.numeric_value !== null &&
      data.numeric_value < 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['numeric_value'],
        message: `${data.metric_key} must be non-negative`,
      });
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
    fund_name: z
      .string({
        required_error: 'Fund name is required',
        invalid_type_error: 'Fund name must be a string',
      })
      .trim()
      .min(1, 'Fund name is required'),
    fund_symbol: z.string().trim().min(1, 'Fund symbol cannot be empty').nullable(),
    period_year: PeriodYearSchema,
    period_month: PeriodMonthSchema,
    fund_size_pkr_mn: z
      .number()
      .finite('fund_size_pkr_mn must be a finite number')
      .positive('fund_size_pkr_mn must be strictly positive')
      .nullable(),
    nav_pkr: z
      .number()
      .finite('nav_pkr must be a finite number')
      .positive('nav_pkr must be strictly positive')
      .nullable(),
    inception_date: z.string().trim().min(1, 'inception_date cannot be empty').nullable(),
    return_1m_percent: z.number().finite().nullable(),
    return_3m_percent: z.number().finite().nullable(),
    return_6m_percent: z.number().finite().nullable(),
    return_fytd_percent: z.number().finite().nullable(),
    return_cytd_percent: z.number().finite().nullable(),
    return_1y_percent: z.number().finite().nullable(),
    return_3y_percent: z.number().finite().nullable(),
    return_5y_percent: z.number().finite().nullable(),
    return_since_inception_percent: z.number().finite().nullable(),
    return_since_inception_cagr_percent: z.number().finite().nullable(),
    ter_percent: z
      .number()
      .finite('ter_percent must be a finite number')
      .nonnegative('ter_percent must be non-negative')
      .nullable(),
    management_fee_percent: z
      .number()
      .finite('management_fee_percent must be a finite number')
      .nonnegative('management_fee_percent must be non-negative')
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
    fund_name: z.string().trim().min(1, 'Fund name cannot be empty').nullable(),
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
