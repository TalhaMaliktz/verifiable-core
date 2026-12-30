import { deepFreeze } from '../records/fund-record.normalizer';
import {
  DualPathPageBundle,
  FundMonthlyMetricDto,
  FundPeriodRecordDto,
} from '../records/fund-record.schema';
import {
  AtomicFundChunkBuilder,
  buildChunksFromBundle,
  stripRawWp2Header,
} from './chunk.builder';
import {
  ChunkBuilderError,
  DEFAULT_SAFE_TOKEN_BUDGET,
  NOMIC_DOCUMENT_PREFIX,
  NOMIC_MAX_CONTEXT_TOKENS,
  NOMIC_QUERY_PREFIX,
  formatNomicDocumentInput,
  formatNomicQueryInput,
} from './chunk.schema';
import {
  estimateSubwordTokens,
  splitNarrativeToBudget,
  splitOversizedLineByWords,
} from './token-budget';

const SAMPLE_SHA = 'a'.repeat(64);
const SAMPLE_URL = 'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf';
const SAMPLE_LOCAL_PATH = 'al-meezan/2024/FMR April 2024.pdf';
const SAMPLE_FILENAME = 'FMR April 2024.pdf';

function makeFundRecord(overrides: Partial<FundPeriodRecordDto> = {}): FundPeriodRecordDto {
  return deepFreeze({
    amc: 'Al Meezan Investment Management',
    fund_name: 'Meezan Islamic Fund',
    fund_symbol: 'MIF',
    period_year: 2024,
    period_month: 4,
    fund_size_pkr_mn: 18450.75,
    nav_pkr: 84.32,
    inception_date: '08-Aug-2003',
    return_1m_percent: -2.45,
    return_3m_percent: 4.1,
    return_6m_percent: 12.8,
    return_fytd_percent: 38.2,
    return_cytd_percent: 9.4,
    return_1y_percent: -8.1,
    return_3y_percent: 42.5,
    return_5y_percent: 71.2,
    return_since_inception_percent: 615.4,
    return_since_inception_cagr_percent: 10.1,
    ter_percent: 3.12,
    management_fee_percent: 2.0,
    source_url: SAMPLE_URL,
    local_path: SAMPLE_LOCAL_PATH,
    filename: SAMPLE_FILENAME,
    sha256: SAMPLE_SHA,
    page_number: 6,
    ...overrides,
  });
}

function makeMetric(overrides: Partial<FundMonthlyMetricDto> = {}): FundMonthlyMetricDto {
  return deepFreeze({
    amc: 'Al Meezan Investment Management',
    fund_name: 'Meezan Islamic Fund',
    fund_symbol: 'MIF',
    period_year: 2024,
    period_month: 4,
    section: 'RISK_METRICS',
    metric_key: 'sharpe_ratio',
    raw_label: 'Sharpe Ratio',
    raw_value: '1.24',
    numeric_value: 1.24,
    unit: 'RATIO',
    source_url: SAMPLE_URL,
    local_path: SAMPLE_LOCAL_PATH,
    filename: SAMPLE_FILENAME,
    sha256: SAMPLE_SHA,
    page_number: 6,
    ...overrides,
  });
}

function makeFactsheetBundle(narrativeText: string): DualPathPageBundle {
  const fundRecord = makeFundRecord();
  const coreDuplicateMetric = makeMetric({
    section: 'FUND_INFO',
    metric_key: 'fund_size_pkr_million',
    raw_label: 'Fund Size',
    raw_value: '18450.75',
    numeric_value: 18450.75,
    unit: 'PKR_MILLION',
  });
  const extraSharpe = makeMetric();
  const extraStd = makeMetric({
    metric_key: 'standard_deviation_percent',
    raw_label: 'Standard Deviation',
    raw_value: '17.8%',
    numeric_value: 17.8,
    unit: 'PERCENT',
  });

  return deepFreeze({
    kind: 'FACTSHEET_BUNDLE' as const,
    fundRecord,
    metrics: [coreDuplicateMetric, extraSharpe, extraSharpe, extraStd],
    rejectedMetrics: [],
    chunkMetadata: {
      amc: fundRecord.amc,
      fund_name: fundRecord.fund_name,
      fund_symbol: fundRecord.fund_symbol,
      period_year: 2024,
      period_month: 4,
      period: '2024-04',
      chunk_type: 'FUND_FACTSHEET' as const,
      sections: ['FUND_INFO', 'PERFORMANCE', 'FUND_COMMENTARY'],
      custom_headings: ['Shariah Compliance Note'],
      source_url: SAMPLE_URL,
      local_path: SAMPLE_LOCAL_PATH,
      filename: SAMPLE_FILENAME,
      sha256: SAMPLE_SHA,
      page_number: 6,
      text: narrativeText,
    },
  });
}

function makeLargeNarrative(repeatCount: number): string {
  const lines: string[] = ['[SECTION: FUND_COMMENTARY]'];
  for (let i = 1; i <= repeatCount; i++) {
    lines.push(
      `Paragraph ${i}: Equity portfolio allocation remained overweight in oil exploration, commercial banking, and cement manufacturers during April 2024 with disciplined Shariah screening and liquidity buffers.`,
    );
  }
  return lines.join('\n');
}

describe('WP4 Atomic Fund-Period Chunk Builder', () => {
  describe('Meezan Islamic Fund atomic factsheet construction', () => {
    it('emits one deeply frozen atomic chunk with identity, all returns, extra metrics, narrative, and source pointer', () => {
      const wp2Text = [
        'AMC: Al Meezan Investment Management | Report Period: 2024-04 | Fund: Meezan Islamic Fund | Page: 6',
        '',
        '[SECTION: FUND_COMMENTARY]',
        'The fund maintained disciplined exposure to Shariah-compliant equities throughout April 2024.',
      ].join('\n');

      const chunks = buildChunksFromBundle(makeFactsheetBundle(wp2Text));

      expect(chunks).toHaveLength(1);
      const chunk = chunks[0];

      expect(Object.isFrozen(chunks)).toBe(true);
      expect(Object.isFrozen(chunk)).toBe(true);
      expect(Object.isFrozen(chunk.sourcePointer)).toBe(true);
      expect(Object.isFrozen(chunk.sections)).toBe(true);
      expect(Object.isFrozen(chunk.customHeadings)).toBe(true);
      expect(() => {
        (chunk as { text: string }).text = 'mutated';
      }).toThrow(TypeError);

      expect(chunk.chunkType).toBe('FUND_FACTSHEET');
      expect(chunk.partIndex).toBe(0);
      expect(chunk.totalParts).toBe(1);
      expect(chunk.estimatedTokens).toBeLessThanOrEqual(DEFAULT_SAFE_TOKEN_BUDGET);

      // Clean text excludes Nomic prefix; embeddingInput enforces exact parity.
      expect(chunk.text.startsWith(NOMIC_DOCUMENT_PREFIX)).toBe(false);
      expect(chunk.embeddingInput).toBe(`${NOMIC_DOCUMENT_PREFIX}${chunk.text}`);

      // Raw WP2 header must be stripped with zero duplicate header line.
      expect(chunk.text).not.toContain('Report Period: 2024-04 | Fund: Meezan Islamic Fund');
      expect(chunk.text).toContain('Fund: Meezan Islamic Fund (MIF)');
      expect(chunk.text).toContain('Period: 2024-04');
      expect(chunk.text).toContain('Part: 1/1');

      // Structured numeric metrics and all returns stay intact.
      expect(chunk.text).toContain('Fund Size (PKR Mn): 18450.75');
      expect(chunk.text).toContain('NAV (PKR): 84.32');
      expect(chunk.text).toContain('Inception Date: 08-Aug-2003');
      expect(chunk.text).toContain('Return 1M: -2.45%');
      expect(chunk.text).toContain('Return 3M: 4.1%');
      expect(chunk.text).toContain('Return 6M: 12.8%');
      expect(chunk.text).toContain('Return FYTD: 38.2%');
      expect(chunk.text).toContain('Return CYTD: 9.4%');
      expect(chunk.text).toContain('Return 1Y: -8.1%');
      expect(chunk.text).toContain('Return 3Y: 42.5%');
      expect(chunk.text).toContain('Return 5Y: 71.2%');
      expect(chunk.text).toContain('Return Since Inception: 615.4%');
      expect(chunk.text).toContain('Return Since Inception CAGR: 10.1%');
      expect(chunk.text).toContain('TER: 3.12%');
      expect(chunk.text).toContain('Management Fee: 2%');

      // Extra metrics are appended once without duplicating core keys.
      expect(chunk.text).toContain('[RISK_METRICS] Sharpe Ratio: 1.24');
      expect(chunk.text).toContain('[RISK_METRICS] Standard Deviation: 17.8%');
      expect(chunk.text.match(/\[RISK_METRICS\] Sharpe Ratio: 1\.24/g)).toHaveLength(1);
      expect(chunk.text).not.toContain('[FUND_INFO] Fund Size: 18450.75');

      // Verbatim narrative and full source pointer metadata are preserved.
      expect(chunk.text).toContain('disciplined exposure to Shariah-compliant equities');
      expect(chunk.sourcePointer).toEqual({
        amc: 'Al Meezan Investment Management',
        fund_name: 'Meezan Islamic Fund',
        fund_symbol: 'MIF',
        period: '2024-04',
        filename: SAMPLE_FILENAME,
        local_path: SAMPLE_LOCAL_PATH,
        page_number: 6,
        source_url: SAMPLE_URL,
        sha256: SAMPLE_SHA,
      });
    });

    it('strips WP2 raw headers and leaves non-WP2 text untouched', () => {
      const withHeader =
        'AMC: Test AMC | Report Period: 2024-04 | Type: MARKET_COMMENTARY | Page: 2\n\nBody text.';
      expect(stripRawWp2Header(withHeader)).toBe('Body text.');
      expect(stripRawWp2Header('Plain narrative without WP2 header.')).toBe(
        'Plain narrative without WP2 header.',
      );
      expect(
        stripRawWp2Header('AMC: Test AMC | Report Period: 2024-04 | Fund: MIF | Page: 1'),
      ).toBe('');
    });
  });

  describe('Nomic asymmetric prefix helpers', () => {
    it('formats query and document inputs with matching task prefixes and blocks double-prefixing', () => {
      expect(formatNomicQueryInput('Meezan Islamic Fund 1Y return')).toBe(
        `${NOMIC_QUERY_PREFIX}Meezan Islamic Fund 1Y return`,
      );
      expect(formatNomicDocumentInput('Fund: MIF')).toBe(`${NOMIC_DOCUMENT_PREFIX}Fund: MIF`);

      expect(() => formatNomicDocumentInput(`${NOMIC_DOCUMENT_PREFIX}already prefixed`)).toThrow(
        ChunkBuilderError,
      );
      expect(() => formatNomicQueryInput(`${NOMIC_QUERY_PREFIX}already prefixed`)).toThrow(
        ChunkBuilderError,
      );
      expect(() => formatNomicDocumentInput('   ')).toThrow(ChunkBuilderError);
      expect(() => formatNomicQueryInput('   ')).toThrow(ChunkBuilderError);
    });
  });

  describe('Overflow handling and atomic metric preservation', () => {
    it('splits only trailing narrative when exceeding the default 7500-token budget', () => {
      const largeBundle = makeFactsheetBundle(makeLargeNarrative(180));
      const chunks = buildChunksFromBundle(largeBundle);

      expect(chunks.length).toBeGreaterThan(1);

      const firstChunk = chunks[0];
      expect(firstChunk.text).toContain('[STRUCTURED METRICS]');
      expect(firstChunk.text).toContain('Fund Size (PKR Mn): 18450.75');
      expect(firstChunk.text).toContain('Return 1Y: -8.1%');
      expect(firstChunk.text).toContain('Management Fee: 2%');

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        expect(chunk.partIndex).toBe(i);
        expect(chunk.totalParts).toBe(chunks.length);
        expect(chunk.estimatedTokens).toBeLessThanOrEqual(DEFAULT_SAFE_TOKEN_BUDGET);
        expect(chunk.embeddingInput).toBe(`${NOMIC_DOCUMENT_PREFIX}${chunk.text}`);
        expect(chunk.text).toContain('AMC: Al Meezan Investment Management');
        expect(chunk.text).toContain('Fund: Meezan Islamic Fund (MIF)');
        expect(chunk.text).toContain('Period: 2024-04');
        expect(chunk.text).toContain('[SOURCE]');
        expect(chunk.sourcePointer.sha256).toBe(SAMPLE_SHA);

        if (i > 0) {
          expect(chunk.text).toContain('[VERBATIM NARRATIVE (CONTINUED)]');
          expect(chunk.text).not.toContain('[STRUCTURED METRICS]');
          expect(chunk.text).not.toContain('Fund Size (PKR Mn): 18450.75');
        }
      }
    });

    it('keeps metrics atomic in Part 1 and splits narrative cleanly under a tight 400-token budget', () => {
      const bundle = makeFactsheetBundle(makeLargeNarrative(12));
      const chunks = buildChunksFromBundle(bundle, { maxTokens: 400 });

      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks[0].text).toContain('[STRUCTURED METRICS]');
      expect(chunks[0].text).toContain('Return Since Inception CAGR: 10.1%');
      expect(chunks[0].text).toContain('TER: 3.12%');
      expect(chunks[0].estimatedTokens).toBeLessThanOrEqual(400);

      for (let i = 1; i < chunks.length; i++) {
        expect(chunks[i].text).not.toContain('[STRUCTURED METRICS]');
        expect(chunks[i].text).toContain('[VERBATIM NARRATIVE (CONTINUED)]');
        expect(chunks[i].text).toContain('[SOURCE]');
        expect(chunks[i].estimatedTokens).toBeLessThanOrEqual(400);
      }
    });

    it('keeps Part 1 narrative-free when metrics consume the entire Part 1 budget', () => {
      const bundle = makeFactsheetBundle(makeLargeNarrative(5));
      const metricsOnlyTokens = new AtomicFundChunkBuilder()
        .withChunkType('FUND_FACTSHEET')
        .withFundRecord(bundle.kind === 'FACTSHEET_BUNDLE' ? bundle.fundRecord : makeFundRecord())
        .withMetrics(bundle.kind === 'FACTSHEET_BUNDLE' ? bundle.metrics : [])
        .build()[0].estimatedTokens;

      const tightBudget = metricsOnlyTokens + 2;
      const chunks = buildChunksFromBundle(bundle, { maxTokens: tightBudget });

      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks[0].text).toContain('[STRUCTURED METRICS]');
      expect(chunks[0].text).not.toContain('[VERBATIM NARRATIVE]');
      expect(chunks[1].text).toContain('[VERBATIM NARRATIVE (CONTINUED)]');
      expect(chunks[1].text).toContain('Paragraph 1:');
      expect(chunks[0].estimatedTokens).toBeLessThanOrEqual(tightBudget);
    });

    it('throws ATOMIC_CORE_EXCEEDS_BUDGET when the indivisible atomic core cannot fit maxTokens', () => {
      const bundle = makeFactsheetBundle('Short narrative.');
      let caught: unknown;
      try {
        buildChunksFromBundle(bundle, { maxTokens: 120 });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ChunkBuilderError);
      expect((caught as ChunkBuilderError).code).toBe('ATOMIC_CORE_EXCEEDS_BUDGET');
    });
  });

  describe('splitNarrativeToBudget and estimateSubwordTokens', () => {
    it('throws RangeError for non-positive or non-finite maxTokens and returns frozen empty array for blank text', () => {
      expect(() => splitNarrativeToBudget('hello', 0)).toThrow(RangeError);
      expect(() => splitNarrativeToBudget('hello', -10)).toThrow(RangeError);
      expect(() => splitNarrativeToBudget('hello', Number.NaN)).toThrow(RangeError);
      expect(() => splitNarrativeToBudget('hello', Number.POSITIVE_INFINITY)).toThrow(RangeError);

      const empty = splitNarrativeToBudget('   \n\t  ', 100);
      expect(empty).toEqual([]);
      expect(Object.isFrozen(empty)).toBe(true);
    });

    it('splits an oversized single paragraph on whitespace boundaries within budget', () => {
      const words = Array.from({ length: 60 }, (_, idx) => `equity${idx + 1}`).join(' ');
      const parts = splitNarrativeToBudget(words, 25);

      expect(parts.length).toBeGreaterThan(1);
      for (const part of parts) {
        expect(estimateSubwordTokens(part)).toBeLessThanOrEqual(25);
      }
      expect(parts.join(' ')).toBe(words);
    });

    it('slices an unbroken oversized token without looping infinitely', () => {
      const unbroken = 'A'.repeat(120);
      const parts = splitOversizedLineByWords(unbroken, 10);

      expect(parts.length).toBeGreaterThan(1);
      expect(parts.join('')).toBe(unbroken);
      for (const part of parts) {
        expect(estimateSubwordTokens(part)).toBeLessThanOrEqual(10);
      }
    });

    it('enforces maxTokens even with a custom super-additive token counter', () => {
      const superAdditiveCounter = (text: string): number =>
        text.trim().length === 0 ? 0 : Math.ceil(text.length * text.length * 0.02);
      const narrative = ['alpha beta gamma', 'delta epsilon zeta', 'eta theta iota'].join('\n');
      const parts = splitNarrativeToBudget(narrative, 10, superAdditiveCounter);

      expect(parts.length).toBeGreaterThan(1);
      for (const part of parts) {
        expect(superAdditiveCounter(part)).toBeLessThanOrEqual(10);
      }
    });

    it('returns 0 for blank text and counts dense financial tokens higher than whitespace word count', () => {
      expect(estimateSubwordTokens('')).toBe(0);
      expect(estimateSubwordTokens('   \n\t  ')).toBe(0);

      const denseFinancial = '18,450.75% -2.45% 84.32';
      const whitespaceWords = denseFinancial.split(/\s+/).length;
      expect(estimateSubwordTokens(denseFinancial)).toBeGreaterThan(whitespaceWords);
    });
  });

  describe('Market commentary bundle and builder error guards', () => {
    it('builds a valid frozen MARKET_COMMENTARY chunk with null fund_name and stripped WP2 header', () => {
      const commentaryBundle: DualPathPageBundle = deepFreeze({
        kind: 'MARKET_COMMENTARY_BUNDLE' as const,
        chunkMetadata: {
          amc: 'Al Meezan Investment Management',
          fund_name: null,
          fund_symbol: null,
          period_year: 2024,
          period_month: 4,
          period: '2024-04',
          chunk_type: 'MARKET_COMMENTARY' as const,
          sections: ['MARKET_COMMENTARY'],
          custom_headings: [],
          source_url: SAMPLE_URL,
          local_path: SAMPLE_LOCAL_PATH,
          filename: SAMPLE_FILENAME,
          sha256: SAMPLE_SHA,
          page_number: 2,
          text: 'AMC: Al Meezan Investment Management | Report Period: 2024-04 | Type: MARKET_COMMENTARY | Page: 2\n\nKMI-30 index posted strong gains in April 2024.',
        },
      });

      const chunks = buildChunksFromBundle(commentaryBundle);

      expect(chunks).toHaveLength(1);
      expect(Object.isFrozen(chunks[0])).toBe(true);
      expect(chunks[0].chunkType).toBe('MARKET_COMMENTARY');
      expect(chunks[0].sourcePointer.fund_name).toBeNull();
      expect(chunks[0].text).toContain('[MARKET COMMENTARY]');
      expect(chunks[0].text).not.toContain('Type: MARKET_COMMENTARY | Page: 2');
      expect(chunks[0].text).toContain('KMI-30 index posted strong gains in April 2024.');
      expect(chunks[0].embeddingInput).toBe(`${NOMIC_DOCUMENT_PREFIX}${chunks[0].text}`);
    });

    it('rejects missing sourcePointer, out-of-range maxTokens, null fund_name on factsheets, and mismatched identity', () => {
      expect(() =>
        new AtomicFundChunkBuilder().withNarrative('Some narrative text.').build(),
      ).toThrow(ChunkBuilderError);

      expect(() =>
        new AtomicFundChunkBuilder().withTokenBudget(NOMIC_MAX_CONTEXT_TOKENS + 1),
      ).toThrow(ChunkBuilderError);

      expect(() => new AtomicFundChunkBuilder().withTokenBudget(0)).toThrow(ChunkBuilderError);

      let nullFundErr: unknown;
      try {
        new AtomicFundChunkBuilder()
          .withChunkType('FUND_FACTSHEET')
          .withSourcePointer({
            amc: 'Al Meezan Investment Management',
            fund_name: null,
            fund_symbol: null,
            period: '2024-04',
            filename: SAMPLE_FILENAME,
            local_path: SAMPLE_LOCAL_PATH,
            page_number: 6,
            source_url: SAMPLE_URL,
            sha256: SAMPLE_SHA,
          })
          .withNarrative('Narrative without fund name.')
          .build();
      } catch (err) {
        nullFundErr = err;
      }
      expect(nullFundErr).toBeInstanceOf(ChunkBuilderError);
      expect((nullFundErr as ChunkBuilderError).code).toBe('INVALID_CHUNK_PAYLOAD');

      let mismatchErr: unknown;
      try {
        new AtomicFundChunkBuilder()
          .withFundRecord(makeFundRecord())
          .withIdentity({
            amc: 'Different AMC',
            fundName: 'Meezan Islamic Fund',
            fundSymbol: 'MIF',
            period: '2024-04',
          })
          .withNarrative('Narrative with conflicting identity.')
          .build();
      } catch (err) {
        mismatchErr = err;
      }
      expect(mismatchErr).toBeInstanceOf(ChunkBuilderError);
      expect((mismatchErr as ChunkBuilderError).code).toBe('INVALID_CHUNK_PAYLOAD');

      let emptyMetricsErr: unknown;
      try {
        new AtomicFundChunkBuilder()
          .withChunkType('FUND_FACTSHEET')
          .withSourcePointer({
            amc: 'Al Meezan Investment Management',
            fund_name: 'Meezan Islamic Fund',
            fund_symbol: 'MIF',
            period: '2024-04',
            filename: SAMPLE_FILENAME,
            local_path: SAMPLE_LOCAL_PATH,
            page_number: 6,
            source_url: SAMPLE_URL,
            sha256: SAMPLE_SHA,
          })
          .withNarrative('Narrative with zero structured metrics.')
          .build();
      } catch (err) {
        emptyMetricsErr = err;
      }
      expect(emptyMetricsErr).toBeInstanceOf(ChunkBuilderError);
      expect((emptyMetricsErr as ChunkBuilderError).code).toBe('MISSING_REQUIRED_FIELD');

      let noisyFundErr: unknown;
      try {
        new AtomicFundChunkBuilder()
          .withChunkType('FUND_FACTSHEET')
          .withSourcePointer({
            amc: 'Al Meezan Investment Management',
            fund_name: "Fund Manager's Report - January 2025 | IN TOUCH MONTHLY",
            fund_symbol: null,
            period: '2025-01',
            filename: SAMPLE_FILENAME,
            local_path: SAMPLE_LOCAL_PATH,
            page_number: 8,
            source_url: SAMPLE_URL,
            sha256: SAMPLE_SHA,
          })
          .withNarrative('Banner fund name should fail validation.')
          .build();
      } catch (err) {
        noisyFundErr = err;
      }
      expect(noisyFundErr).toBeInstanceOf(ChunkBuilderError);
      expect((noisyFundErr as ChunkBuilderError).code).toBe('INVALID_CHUNK_PAYLOAD');
    });
  });
});
