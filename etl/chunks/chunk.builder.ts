import { deepFreeze } from '../records/fund-record.normalizer';
import {
  DualPathPageBundle,
  FundMonthlyMetricDto,
  FundPeriodRecordDto,
} from '../records/fund-record.schema';
import {
  BuiltDocumentChunk,
  BuiltDocumentChunkSchema,
  ChunkBuilderError,
  ChunkSourcePointer,
  ChunkSourcePointerSchema,
  ChunkType,
  DEFAULT_SAFE_TOKEN_BUDGET,
  NOMIC_DOCUMENT_PREFIX,
  NOMIC_MAX_CONTEXT_TOKENS,
  TokenCounter,
  formatNomicDocumentInput,
} from './chunk.schema';
import {
  estimateSubwordTokens,
  splitNarrativeToBudget,
  splitNarrativeWithBudgets,
} from './token-budget';

export interface ChunkIdentityInput {
  readonly amc: string;
  readonly fundName: string | null;
  readonly fundSymbol: string | null;
  readonly period: string;
}

export interface ChunkBuildOptions {
  readonly maxTokens?: number;
  readonly tokenCounter?: TokenCounter;
}

const WP2_RAW_HEADER_PATTERN =
  /^AMC:\s.+\|\sReport Period:\s.+\|\s(?:Fund|Type):\s.+\|\sPage:\s\d+$/;

const CORE_SUMMARY_METRIC_KEYS: ReadonlySet<string> = new Set([
  'fund_size_pkr_million',
  'nav_pkr',
  'launch_date',
  'return_1m_percent',
  'return_3m_percent',
  'return_6m_percent',
  'return_fytd_percent',
  'return_cytd_percent',
  'return_1y_percent',
  'return_3y_percent',
  'return_5y_percent',
  'return_since_inception_percent',
  'return_since_inception_cagr_percent',
  'ter_percent',
  'management_fee_percent',
]);

/**
 * Removes the raw WP2 single-line header from chunkMetadata.text so WP4 emits one canonical header.
 */
export function stripRawWp2Header(rawText: string): string {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (normalized.length === 0) {
    return '';
  }

  const newlineIdx = normalized.indexOf('\n');
  const firstLine = (newlineIdx === -1 ? normalized : normalized.slice(0, newlineIdx)).trim();

  if (!WP2_RAW_HEADER_PATTERN.test(firstLine)) {
    return normalized;
  }
  if (newlineIdx === -1) {
    return '';
  }

  return normalized.slice(newlineIdx + 1).replace(/^\n+/, '').trim();
}

function formatPeriod(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function renderIdentityHeader(
  chunkType: ChunkType,
  pointer: ChunkSourcePointer,
  partNumber: number,
  totalParts: number,
): string {
  if (chunkType === 'MARKET_COMMENTARY') {
    return [
      '[MARKET COMMENTARY]',
      `AMC: ${pointer.amc}`,
      `Period: ${pointer.period}`,
      'Chunk Type: MARKET_COMMENTARY',
      `Part: ${partNumber}/${totalParts}`,
    ].join('\n');
  }

  const fundLabel =
    pointer.fund_symbol !== null
      ? `${pointer.fund_name} (${pointer.fund_symbol})`
      : `${pointer.fund_name}`;

  return [
    '[FUND IDENTITY]',
    `AMC: ${pointer.amc}`,
    `Fund: ${fundLabel}`,
    `Period: ${pointer.period}`,
    'Chunk Type: FUND_FACTSHEET',
    `Part: ${partNumber}/${totalParts}`,
  ].join('\n');
}

function pushMetricLine(
  lines: string[],
  label: string,
  value: number | string | null,
  suffix = '',
): void {
  if (value === null) {
    return;
  }
  lines.push(`${label}: ${value}${suffix}`);
}

function renderStructuredMetricsBlock(
  fundRecord: FundPeriodRecordDto | null,
  extraMetrics: readonly FundMonthlyMetricDto[],
): string {
  const lines: string[] = [];

  if (fundRecord !== null) {
    pushMetricLine(lines, 'Fund Size (PKR Mn)', fundRecord.fund_size_pkr_mn);
    pushMetricLine(lines, 'NAV (PKR)', fundRecord.nav_pkr);
    pushMetricLine(lines, 'Inception Date', fundRecord.inception_date);
    pushMetricLine(lines, 'Return 1M', fundRecord.return_1m_percent, '%');
    pushMetricLine(lines, 'Return 3M', fundRecord.return_3m_percent, '%');
    pushMetricLine(lines, 'Return 6M', fundRecord.return_6m_percent, '%');
    pushMetricLine(lines, 'Return FYTD', fundRecord.return_fytd_percent, '%');
    pushMetricLine(lines, 'Return CYTD', fundRecord.return_cytd_percent, '%');
    pushMetricLine(lines, 'Return 1Y', fundRecord.return_1y_percent, '%');
    pushMetricLine(lines, 'Return 3Y', fundRecord.return_3y_percent, '%');
    pushMetricLine(lines, 'Return 5Y', fundRecord.return_5y_percent, '%');
    pushMetricLine(lines, 'Return Since Inception', fundRecord.return_since_inception_percent, '%');
    pushMetricLine(
      lines,
      'Return Since Inception CAGR',
      fundRecord.return_since_inception_cagr_percent,
      '%',
    );
    pushMetricLine(lines, 'TER', fundRecord.ter_percent, '%');
    pushMetricLine(lines, 'Management Fee', fundRecord.management_fee_percent, '%');
  }

  const seenExtra = new Set<string>();
  for (const metric of extraMetrics) {
    if (fundRecord !== null && CORE_SUMMARY_METRIC_KEYS.has(metric.metric_key)) {
      continue;
    }
    const dedupeKey = `${metric.section}::${metric.metric_key}`;
    if (seenExtra.has(dedupeKey)) {
      continue;
    }
    seenExtra.add(dedupeKey);
    lines.push(`[${metric.section}] ${metric.raw_label}: ${metric.raw_value}`);
  }

  if (lines.length === 0) {
    return '';
  }

  return ['[STRUCTURED METRICS]', ...lines].join('\n');
}

function renderSourceBlock(pointer: ChunkSourcePointer): string {
  return [
    '[SOURCE]',
    `File: ${pointer.filename} | Page: ${pointer.page_number}`,
    `URL: ${pointer.source_url}`,
    `SHA-256: ${pointer.sha256}`,
  ].join('\n');
}

interface AssembledPartDraft {
  readonly narrativeLabel: '[VERBATIM NARRATIVE]' | '[VERBATIM NARRATIVE (CONTINUED)]' | null;
  readonly narrativeBody: string | null;
  readonly includeMetrics: boolean;
}

/**
 * Fluent Builder constructing immutable, atomic fund-period or market-commentary chunks
 * sized within the nomic-embed-text-v1.5 token ceiling without splitting numeric metrics.
 */
export class AtomicFundChunkBuilder {
  private chunkType: ChunkType = 'FUND_FACTSHEET';
  private identity: ChunkIdentityInput | null = null;
  private fundRecord: FundPeriodRecordDto | null = null;
  private extraMetrics: readonly FundMonthlyMetricDto[] = [];
  private narrative = '';
  private sections: readonly string[] = [];
  private customHeadings: readonly string[] = [];
  private sourcePointer: ChunkSourcePointer | null = null;
  private maxTokens: number = DEFAULT_SAFE_TOKEN_BUDGET;
  private tokenCounter: TokenCounter = estimateSubwordTokens;

  withChunkType(chunkType: ChunkType): this {
    this.chunkType = chunkType;
    return this;
  }

  withIdentity(identity: ChunkIdentityInput): this {
    this.identity = identity;
    return this;
  }

  withFundRecord(record: FundPeriodRecordDto): this {
    this.fundRecord = record;
    if (this.sourcePointer === null) {
      this.sourcePointer = {
        amc: record.amc,
        fund_name: record.fund_name,
        fund_symbol: record.fund_symbol,
        period: formatPeriod(record.period_year, record.period_month),
        filename: record.filename,
        local_path: record.local_path,
        page_number: record.page_number,
        source_url: record.source_url,
        sha256: record.sha256,
      };
    }
    return this;
  }

  withMetrics(metrics: readonly FundMonthlyMetricDto[]): this {
    this.extraMetrics = metrics;
    return this;
  }

  withNarrative(
    narrative: string,
    sections: readonly string[] = [],
    customHeadings: readonly string[] = [],
  ): this {
    this.narrative = narrative;
    this.sections = sections;
    this.customHeadings = customHeadings;
    return this;
  }

  withSourcePointer(pointer: ChunkSourcePointer): this {
    this.sourcePointer = pointer;
    return this;
  }

  withTokenBudget(maxTokens: number, tokenCounter?: TokenCounter): this {
    if (
      !Number.isInteger(maxTokens) ||
      maxTokens < 1 ||
      maxTokens > NOMIC_MAX_CONTEXT_TOKENS
    ) {
      throw new ChunkBuilderError(
        'INVALID_TOKEN_BUDGET',
        `maxTokens must be an integer between 1 and ${NOMIC_MAX_CONTEXT_TOKENS}`,
      );
    }
    this.maxTokens = maxTokens;
    if (tokenCounter !== undefined) {
      this.tokenCounter = tokenCounter;
    }
    return this;
  }

  build(): readonly BuiltDocumentChunk[] {
    if (this.sourcePointer === null) {
      throw new ChunkBuilderError(
        'MISSING_REQUIRED_FIELD',
        'sourcePointer is required before building chunks',
      );
    }

    const parsedPointer = ChunkSourcePointerSchema.safeParse(this.sourcePointer);
    if (!parsedPointer.success) {
      const detail = parsedPointer.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      throw new ChunkBuilderError(
        'INVALID_CHUNK_PAYLOAD',
        `Invalid sourcePointer metadata: ${detail}`,
      );
    }
    const pointer = parsedPointer.data;

    if (this.identity !== null) {
      const identityAmc = this.identity.amc.trim();
      const identityPeriod = this.identity.period.trim();
      const identityFundName =
        this.identity.fundName === null ? null : this.identity.fundName.trim();
      const identityFundSymbol =
        this.identity.fundSymbol === null ? null : this.identity.fundSymbol.trim();

      if (
        identityAmc !== pointer.amc ||
        identityPeriod !== pointer.period ||
        identityFundName !== pointer.fund_name ||
        identityFundSymbol !== pointer.fund_symbol
      ) {
        throw new ChunkBuilderError(
          'INVALID_CHUNK_PAYLOAD',
          'withIdentity fields do not match sourcePointer identity metadata',
        );
      }
    }

    if (this.chunkType === 'FUND_FACTSHEET' && pointer.fund_name === null) {
      throw new ChunkBuilderError(
        'INVALID_CHUNK_PAYLOAD',
        'fund_name is required for FUND_FACTSHEET chunks',
      );
    }

    const metricsBlock = renderStructuredMetricsBlock(this.fundRecord, this.extraMetrics);
    const cleanedNarrative = stripRawWp2Header(this.narrative);

    if (this.chunkType === 'FUND_FACTSHEET' && metricsBlock.length === 0) {
      throw new ChunkBuilderError(
        'MISSING_REQUIRED_FIELD',
        'At least one structured metric is required for FUND_FACTSHEET chunks',
      );
    }

    if (metricsBlock.length === 0 && cleanedNarrative.length === 0) {
      throw new ChunkBuilderError(
        'MISSING_REQUIRED_FIELD',
        'At least one structured metric or non-empty narrative is required',
      );
    }

    const sourceBlock = renderSourceBlock(pointer);

    // Atomic invariant: identity header, complete numeric table, and source pointer must fit together.
    const coreSections: string[] = [renderIdentityHeader(this.chunkType, pointer, 999, 999)];
    if (metricsBlock.length > 0) {
      coreSections.push(metricsBlock);
    }
    coreSections.push(sourceBlock);
    const coreEmbeddingInput = `${NOMIC_DOCUMENT_PREFIX}${coreSections.join('\n\n')}`;
    if (this.tokenCounter(coreEmbeddingInput) > this.maxTokens) {
      throw new ChunkBuilderError(
        'ATOMIC_CORE_EXCEEDS_BUDGET',
        'Atomic chunk identity header, structured metrics, and source pointer exceed maxTokens',
      );
    }

    const assembleDraftText = (
      draft: AssembledPartDraft,
      partNumber: number,
      totalParts: number,
    ): string => {
      const blocks: string[] = [
        renderIdentityHeader(this.chunkType, pointer, partNumber, totalParts),
      ];
      if (draft.includeMetrics && metricsBlock.length > 0) {
        blocks.push(metricsBlock);
      }
      if (draft.narrativeLabel !== null && draft.narrativeBody !== null) {
        blocks.push(`${draft.narrativeLabel}\n${draft.narrativeBody}`);
      }
      blocks.push(sourceBlock);
      return blocks.join('\n\n');
    };

    const finalizeDrafts = (drafts: readonly AssembledPartDraft[]): readonly BuiltDocumentChunk[] => {
      const totalParts = drafts.length;
      const built: BuiltDocumentChunk[] = drafts.map((draft, partIndex) => {
        const text = assembleDraftText(draft, partIndex + 1, totalParts);
        const embeddingInput = formatNomicDocumentInput(text);
        const estimatedTokens = this.tokenCounter(embeddingInput);

        if (estimatedTokens > this.maxTokens) {
          throw new ChunkBuilderError(
            'INVALID_CHUNK_PAYLOAD',
            `Built chunk part ${partIndex + 1}/${totalParts} (${estimatedTokens} tokens) exceeds maxTokens (${this.maxTokens})`,
          );
        }

        const parsedChunk = BuiltDocumentChunkSchema.safeParse({
          chunkType: this.chunkType,
          text,
          embeddingInput,
          estimatedTokens,
          partIndex,
          totalParts,
          sections: this.sections,
          customHeadings: this.customHeadings,
          sourcePointer: pointer,
        });

        if (!parsedChunk.success) {
          const detail = parsedChunk.error.issues
            .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
            .join('; ');
          throw new ChunkBuilderError(
            'INVALID_CHUNK_PAYLOAD',
            `Built chunk failed schema validation: ${detail}`,
          );
        }

        return parsedChunk.data;
      });

      return deepFreeze(built);
    };

    // Single-chunk fast path: keep everything atomic whenever it fits within maxTokens.
    const singleDraft: AssembledPartDraft = {
      narrativeLabel: cleanedNarrative.length > 0 ? '[VERBATIM NARRATIVE]' : null,
      narrativeBody: cleanedNarrative.length > 0 ? cleanedNarrative : null,
      includeMetrics: metricsBlock.length > 0,
    };
    const singleText = assembleDraftText(singleDraft, 1, 1);
    const singleEmbeddingInput = formatNomicDocumentInput(singleText);
    const singleTokens = this.tokenCounter(singleEmbeddingInput);

    if (cleanedNarrative.length === 0 || singleTokens <= this.maxTokens) {
      if (singleTokens > this.maxTokens) {
        throw new ChunkBuilderError(
          'ATOMIC_CORE_EXCEEDS_BUDGET',
          'Atomic chunk core exceeds maxTokens',
        );
      }
      return finalizeDrafts([singleDraft]);
    }

    // Overflow path: lock metrics in Part 1 and split only trailing narrative.
    const continuationOverhead =
      this.tokenCounter(
        `${NOMIC_DOCUMENT_PREFIX}${[
          renderIdentityHeader(this.chunkType, pointer, 999, 999),
          '[VERBATIM NARRATIVE (CONTINUED)]',
          sourceBlock,
        ].join('\n\n')}`,
      ) + 2;
    const continuationBudget = this.maxTokens - continuationOverhead;
    if (continuationBudget <= 0) {
      throw new ChunkBuilderError(
        'ATOMIC_CORE_EXCEEDS_BUDGET',
        'Continuation chunk header and source pointer leave no budget for narrative text',
      );
    }

    const part1OverheadSections: string[] = [
      renderIdentityHeader(this.chunkType, pointer, 999, 999),
    ];
    if (metricsBlock.length > 0) {
      part1OverheadSections.push(metricsBlock);
    }
    part1OverheadSections.push('[VERBATIM NARRATIVE]', sourceBlock);

    const part1Overhead =
      this.tokenCounter(`${NOMIC_DOCUMENT_PREFIX}${part1OverheadSections.join('\n\n')}`) + 2;
    const part1NarrativeBudget = this.maxTokens - part1Overhead;

    const drafts: AssembledPartDraft[] = [];

    if (part1NarrativeBudget <= 0) {
      drafts.push({
        narrativeLabel: null,
        narrativeBody: null,
        includeMetrics: metricsBlock.length > 0,
      });
      const overflowParts = splitNarrativeToBudget(
        cleanedNarrative,
        continuationBudget,
        this.tokenCounter,
      );
      for (const body of overflowParts) {
        drafts.push({
          narrativeLabel: '[VERBATIM NARRATIVE (CONTINUED)]',
          narrativeBody: body,
          includeMetrics: false,
        });
      }
    } else {
      const narrativeParts = splitNarrativeWithBudgets(
        cleanedNarrative,
        part1NarrativeBudget,
        continuationBudget,
        this.tokenCounter,
      );
      narrativeParts.forEach((body, idx) => {
        drafts.push({
          narrativeLabel: idx === 0 ? '[VERBATIM NARRATIVE]' : '[VERBATIM NARRATIVE (CONTINUED)]',
          narrativeBody: body,
          includeMetrics: idx === 0 && metricsBlock.length > 0,
        });
      });
    }

    return finalizeDrafts(drafts);
  }
}

/**
 * Bridges a validated WP3 DualPathPageBundle into immutable WP4 BuiltDocumentChunk records.
 */
export function buildChunksFromBundle(
  bundle: DualPathPageBundle,
  options?: ChunkBuildOptions,
): readonly BuiltDocumentChunk[] {
  const meta = bundle.chunkMetadata;
  const builder = new AtomicFundChunkBuilder()
    .withChunkType(meta.chunk_type)
    .withSourcePointer({
      amc: meta.amc,
      fund_name: meta.fund_name,
      fund_symbol: meta.fund_symbol,
      period: meta.period,
      filename: meta.filename,
      local_path: meta.local_path,
      page_number: meta.page_number,
      source_url: meta.source_url,
      sha256: meta.sha256,
    })
    .withNarrative(meta.text, meta.sections, meta.custom_headings);

  if (bundle.kind === 'FACTSHEET_BUNDLE') {
    builder.withFundRecord(bundle.fundRecord).withMetrics(bundle.metrics);
  }

  if (options?.maxTokens !== undefined) {
    builder.withTokenBudget(options.maxTokens, options.tokenCounter);
  } else if (options?.tokenCounter !== undefined) {
    builder.withTokenBudget(DEFAULT_SAFE_TOKEN_BUDGET, options.tokenCounter);
  }

  return builder.build();
}
