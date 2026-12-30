import { z } from 'zod';

export interface TextToken {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fontName: string;
  readonly hasLeadingSpace?: boolean;
  readonly hasTrailingSpace?: boolean;
  readonly isBold?: boolean;
}

export interface ExtractedPage {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  readonly tokens: readonly TextToken[];
}

export type PageCategory =
  | 'SCANNED_IMAGE'
  | 'BOILERPLATE'
  | 'MULTI_FUND_TABLE'
  | 'MARKET_COMMENTARY'
  | 'FUND_FACTSHEET';

export interface PageClassification {
  readonly category: PageCategory;
  readonly reasons: readonly string[];
  readonly tokenCount: number;
  readonly numericTokenCount: number;
  readonly charCount: number;
}

export type PanelRole = 'FULL_WIDTH_TOP' | 'COLUMN' | 'FULL_WIDTH_BOTTOM' | 'SINGLE';

export interface LayoutPanel {
  readonly panelIndex: number;
  readonly role: PanelRole;
  readonly xMin: number;
  readonly xMax: number;
  readonly tokens: readonly TextToken[];
}

export interface LayoutSplitResult {
  readonly splitXs: readonly number[];
  readonly panels: readonly LayoutPanel[];
}

export type CanonicalSection =
  | 'HEADER'
  | 'INVESTMENT_OBJECTIVE'
  | 'FUND_INFO'
  | 'PERFORMANCE'
  | 'ASSET_ALLOCATION'
  | 'SECTOR_ALLOCATION'
  | 'TOP_HOLDINGS'
  | 'CREDIT_QUALITY'
  | 'RISK_METRICS'
  | 'FUND_COMMENTARY'
  | 'GOVERNANCE'
  | 'UNKNOWN';

export type SectionState =
  | { readonly kind: 'CANONICAL'; readonly section: CanonicalSection }
  | { readonly kind: 'CUSTOM'; readonly title: string };

export interface VisualLine {
  readonly y: number;
  readonly text: string;
  readonly xMin: number;
  readonly xMax: number;
  readonly maxHeight: number;
  readonly isBoldHint: boolean;
  readonly tokens: readonly TextToken[];
}

export const MetricUnitSchema = z.enum([
  'PERCENT',
  'PKR',
  'PKR_MILLION',
  'DAYS',
  'YEARS',
  'RATIO',
  'TEXT',
]);

export type MetricUnit = z.infer<typeof MetricUnitSchema>;

export const FundMonthlyMetricCandidateSchema = z.object({
  amc: z.string().min(1),
  reportPeriod: z.string().nullable(),
  sourceFile: z.string().min(1),
  pageNumber: z.number().int().positive(),
  fundName: z.string().nullable(),
  section: z.string().min(1),
  metricKey: z.string().min(1),
  rawLabel: z.string().min(1),
  rawValue: z.string().min(1),
  numericValue: z.number().finite().nullable(),
  unit: MetricUnitSchema,
});

export type FundMonthlyMetricCandidate = z.infer<typeof FundMonthlyMetricCandidateSchema>;

export const DocumentChunkCandidateSchema = z.object({
  amc: z.string().min(1),
  reportPeriod: z.string().nullable(),
  sourceFile: z.string().min(1),
  sourceSha256: z.string().min(1),
  pageNumber: z.number().int().positive(),
  chunkType: z.enum(['FUND_FACTSHEET', 'MARKET_COMMENTARY']),
  fundName: z.string().nullable(),
  sections: z.array(z.string()),
  customHeadings: z.array(z.string()),
  text: z.string().min(1),
});

export type DocumentChunkCandidate = z.infer<typeof DocumentChunkCandidateSchema>;

export const MetricCollisionSchema = z.object({
  pageNumber: z.number().int().positive(),
  section: z.string().min(1),
  metricKey: z.string().min(1),
  keptValue: z.string().min(1),
  droppedValue: z.string().min(1),
});

export type MetricCollision = z.infer<typeof MetricCollisionSchema>;

export const VlmFallbackTicketSchema = z.object({
  amc: z.string().min(1),
  reportPeriod: z.string().nullable(),
  sourceFile: z.string().min(1),
  sourceSha256: z.string().min(1),
  pageNumber: z.number().int().positive(),
  reason: z.string().min(1),
  tokenCount: z.number().int().nonnegative(),
  numericTokenCount: z.number().int().nonnegative(),
});

export type VlmFallbackTicket = z.infer<typeof VlmFallbackTicketSchema>;

export type PageProcessingOutcome =
  | {
      readonly kind: 'FACTSHEET_EXTRACTED';
      readonly pageNumber: number;
      readonly classification: PageClassification;
      readonly splitXs: readonly number[];
      readonly fundName: string | null;
      readonly metrics: readonly FundMonthlyMetricCandidate[];
      readonly metricCollisions: readonly MetricCollision[];
      readonly chunk: DocumentChunkCandidate;
      readonly customHeadings: readonly string[];
    }
  | {
      readonly kind: 'MARKET_COMMENTARY_EXTRACTED';
      readonly pageNumber: number;
      readonly classification: PageClassification;
      readonly chunk: DocumentChunkCandidate;
    }
  | {
      readonly kind: 'VLM_FALLBACK';
      readonly pageNumber: number;
      readonly classification: PageClassification;
      readonly ticket: VlmFallbackTicket;
    }
  | {
      readonly kind: 'SKIPPED';
      readonly pageNumber: number;
      readonly classification: PageClassification;
    };

export interface DocumentExtractionSummary {
  sourceFile: string;
  amc: string;
  reportPeriod: string | null;
  totalPages: number;
  factsheetPages: number;
  marketCommentaryPages: number;
  vlmFallbackPages: number;
  skippedBoilerplatePages: number;
  skippedMultiFundTablePages: number;
  metricsExtracted: number;
  metricCollisions: number;
  chunksEmitted: number;
  customHeadingCounts: Record<string, number>;
}
