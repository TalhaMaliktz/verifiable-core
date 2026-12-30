import {
  FundMonthlyMetricCandidate,
  PageClassification,
} from '../extractor/extractor.schema';
import { FundNameSchema } from './fund-record.schema';
import {
  ExtractablePageOutcome,
  ManifestProvenanceInput,
  normalizeExtractedPage,
  parseReportPeriodParts,
  projectFundSummaryFields,
  validateDocumentChunkMetadata,
  validateFundMonthlyMetric,
  validateFundPeriodRecord,
} from './fund-record.normalizer';

const SAMPLE_SHA = 'A'.repeat(64);
const SAMPLE_SHA_LOWER = SAMPLE_SHA.toLowerCase();

const SAMPLE_CLASSIFICATION: PageClassification = {
  category: 'FUND_FACTSHEET',
  reasons: ['factsheet_signals'],
  tokenCount: 120,
  numericTokenCount: 24,
  charCount: 900,
};

function makeValidFundRecordInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    source_url: 'https://www.almeezangroup.com/downloads/FMR April 2024.pdf',
    local_path: 'al-meezan/2024/FMR April 2024.pdf',
    filename: 'FMR April 2024.pdf',
    sha256: SAMPLE_SHA,
    page_number: 6,
    ...overrides,
  };
}

function makeManifest(overrides: Partial<ManifestProvenanceInput> = {}): ManifestProvenanceInput {
  return {
    amc: 'Al Meezan Investment Management',
    filename: 'FMR April 2024.pdf',
    source_url: 'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf',
    local_path: 'al-meezan/2024/FMR April 2024.pdf',
    sha256: SAMPLE_SHA,
    reportPeriod: '2024-04',
    ...overrides,
  };
}

function makeFactsheetOutcome(
  metrics: readonly FundMonthlyMetricCandidate[],
  fundName: string | null = 'Meezan Islamic Fund',
): ExtractablePageOutcome {
  return {
    kind: 'FACTSHEET_EXTRACTED',
    pageNumber: 6,
    classification: SAMPLE_CLASSIFICATION,
    splitXs: [300],
    fundName,
    metrics,
    metricCollisions: [],
    customHeadings: ['Shariah Compliance Note'],
    chunk: {
      amc: 'Al Meezan Investment Management',
      reportPeriod: '2024-04',
      sourceFile: 'al-meezan/2024/FMR April 2024.pdf',
      sourceSha256: SAMPLE_SHA_LOWER,
      pageNumber: 6,
      chunkType: 'FUND_FACTSHEET',
      fundName,
      sections: ['FUND_INFO', 'PERFORMANCE'],
      customHeadings: ['Shariah Compliance Note'],
      text: 'AMC: Al Meezan | Report Period: 2024-04 | Fund: Meezan Islamic Fund',
    },
  };
}

describe('WP3 Fund Record Schema and Dual-Path Validation', () => {
  describe('FundPeriodRecordDto validation and immutability', () => {
    it('parses a valid Meezan Islamic Fund record into a frozen immutable DTO', () => {
      const result = validateFundPeriodRecord(makeValidFundRecordInput());

      expect(result.status).toBe('VALID');
      if (result.status !== 'VALID') {
        return;
      }

      expect(result.data.source_url).toBe(
        'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf',
      );
      expect(result.data.sha256).toBe(SAMPLE_SHA_LOWER);
      expect(result.data.return_1m_percent).toBe(-2.45);
      expect(result.data.return_1y_percent).toBe(-8.1);
      expect(Object.isFrozen(result.data)).toBe(true);
      expect(() => {
        (result.data as { fund_size_pkr_mn: number | null }).fund_size_pkr_mn = 999;
      }).toThrow(TypeError);
    });

    it('does not double-encode an already-encoded %20 URL from WP1', () => {
      const alreadyEncoded = 'https://www.ablfunds.com/downloads/FMR%20April%202026.pdf';
      const result = validateFundPeriodRecord(
        makeValidFundRecordInput({ source_url: alreadyEncoded }),
      );

      expect(result.status).toBe('VALID');
      if (result.status === 'VALID') {
        expect(result.data.source_url).toBe(alreadyEncoded);
      }
    });

    it('rejects negative and zero fund_size_pkr_mn with a field-level error', () => {
      for (const badSize of [-120.5, 0]) {
        const result = validateFundPeriodRecord(
          makeValidFundRecordInput({ fund_size_pkr_mn: badSize }),
        );

        expect(result.status).toBe('INVALID');
        if (result.status === 'INVALID') {
          expect(result.errors.some((e) => e.path === 'fund_size_pkr_mn')).toBe(true);
        }
      }
    });

    it('rejects negative nav_pkr and negative ter_percent with field-level errors', () => {
      const result = validateFundPeriodRecord(
        makeValidFundRecordInput({ nav_pkr: -10.5, ter_percent: -0.5 }),
      );

      expect(result.status).toBe('INVALID');
      if (result.status === 'INVALID') {
        expect(result.errors.some((e) => e.path === 'nav_pkr')).toBe(true);
        expect(result.errors.some((e) => e.path === 'ter_percent')).toBe(true);
      }
    });

    it('rejects out-of-range period_month and period_year values', () => {
      for (const badMonth of [0, 13, 4.5]) {
        const result = validateFundPeriodRecord(
          makeValidFundRecordInput({ period_month: badMonth }),
        );
        expect(result.status).toBe('INVALID');
        if (result.status === 'INVALID') {
          expect(result.errors.some((e) => e.path === 'period_month')).toBe(true);
        }
      }

      for (const badYear of [2019, 2036]) {
        const result = validateFundPeriodRecord(
          makeValidFundRecordInput({ period_year: badYear }),
        );
        expect(result.status).toBe('INVALID');
        if (result.status === 'INVALID') {
          expect(result.errors.some((e) => e.path === 'period_year')).toBe(true);
        }
      }
    });

    it('rejects missing, non-HTTP, control-char, and malformed source_url values', () => {
      const badUrls: unknown[] = [
        '',
        '   ',
        undefined,
        'ftp://example.com/a.pdf',
        'javascript:alert(1)',
        'not-a-url',
        'https://example.com/file\nname.pdf',
      ];

      for (const badUrl of badUrls) {
        const result = validateFundPeriodRecord(makeValidFundRecordInput({ source_url: badUrl }));
        expect(result.status).toBe('INVALID');
        if (result.status === 'INVALID') {
          expect(result.errors.some((e) => e.path === 'source_url')).toBe(true);
        }
      }
    });

    it('rejects invalid sha256 and non-positive page_number values', () => {
      const badSha = validateFundPeriodRecord(makeValidFundRecordInput({ sha256: 'z'.repeat(64) }));
      expect(badSha.status).toBe('INVALID');
      if (badSha.status === 'INVALID') {
        expect(badSha.errors.some((e) => e.path === 'sha256')).toBe(true);
      }

      for (const badPage of [0, -3]) {
        const result = validateFundPeriodRecord(makeValidFundRecordInput({ page_number: badPage }));
        expect(result.status).toBe('INVALID');
        if (result.status === 'INVALID') {
          expect(result.errors.some((e) => e.path === 'page_number')).toBe(true);
        }
      }
    });
  });

  describe('FundMonthlyMetricDto and DocumentChunkMetadataDto validation', () => {
    const baseMetric = {
      amc: 'Al Meezan Investment Management',
      fund_name: 'Meezan Islamic Fund',
      fund_symbol: 'MIF',
      period_year: 2024,
      period_month: 4,
      section: 'FUND_INFO',
      metric_key: 'fund_size_pkr_million',
      raw_label: 'Fund Size',
      raw_value: '-120.5',
      numeric_value: -120.5,
      unit: 'PKR_MILLION',
      source_url: 'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf',
      local_path: 'al-meezan/2024/FMR April 2024.pdf',
      filename: 'FMR April 2024.pdf',
      sha256: SAMPLE_SHA,
      page_number: 6,
    };

    it('rejects negative fund_size_pkr_million and zero nav_pkr at numeric_value', () => {
      const badSize = validateFundMonthlyMetric(baseMetric);
      expect(badSize.status).toBe('INVALID');
      if (badSize.status === 'INVALID') {
        expect(badSize.errors.some((e) => e.path === 'numeric_value')).toBe(true);
      }

      const zeroNav = validateFundMonthlyMetric({
        ...baseMetric,
        metric_key: 'nav_pkr',
        raw_label: 'NAV',
        raw_value: '0',
        numeric_value: 0,
        unit: 'PKR',
      });
      expect(zeroNav.status).toBe('INVALID');
      if (zeroNav.status === 'INVALID') {
        expect(zeroNav.errors.some((e) => e.path === 'numeric_value')).toBe(true);
      }
    });

    it('allows negative return_1m_percent in FundMonthlyMetricDto', () => {
      const result = validateFundMonthlyMetric({
        ...baseMetric,
        section: 'PERFORMANCE',
        metric_key: 'return_1m_percent',
        raw_label: '1M',
        raw_value: '-4.2%',
        numeric_value: -4.2,
        unit: 'PERCENT',
      });

      expect(result.status).toBe('VALID');
      if (result.status === 'VALID') {
        expect(result.data.numeric_value).toBe(-4.2);
        expect(Object.isFrozen(result.data)).toBe(true);
      }
    });

    it('rejects mismatched period and null fund_name for FUND_FACTSHEET chunks', () => {
      const result = validateDocumentChunkMetadata({
        amc: 'Al Meezan Investment Management',
        fund_name: null,
        fund_symbol: 'MIF',
        period_year: 2024,
        period_month: 4,
        period: '2024-05',
        chunk_type: 'FUND_FACTSHEET',
        sections: ['FUND_INFO'],
        custom_headings: [],
        source_url: 'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf',
        local_path: 'al-meezan/2024/FMR April 2024.pdf',
        filename: 'FMR April 2024.pdf',
        sha256: SAMPLE_SHA,
        page_number: 6,
        text: 'Sample factsheet text',
      });

      expect(result.status).toBe('INVALID');
      if (result.status === 'INVALID') {
        expect(result.errors.some((e) => e.path === 'period')).toBe(true);
        expect(result.errors.some((e) => e.path === 'fund_name')).toBe(true);
      }
    });

    it('freezes nested sections and custom_headings arrays at runtime', () => {
      const result = validateDocumentChunkMetadata({
        amc: 'Al Meezan Investment Management',
        fund_name: 'Meezan Islamic Fund',
        fund_symbol: 'MIF',
        period_year: 2024,
        period_month: 4,
        period: '2024-04',
        chunk_type: 'FUND_FACTSHEET',
        sections: ['FUND_INFO', 'PERFORMANCE'],
        custom_headings: ['Shariah Note'],
        source_url: 'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf',
        local_path: 'al-meezan/2024/FMR April 2024.pdf',
        filename: 'FMR April 2024.pdf',
        sha256: SAMPLE_SHA,
        page_number: 6,
        text: 'Sample factsheet text',
      });

      expect(result.status).toBe('VALID');
      if (result.status !== 'VALID') {
        return;
      }

      expect(Object.isFrozen(result.data)).toBe(true);
      expect(Object.isFrozen(result.data.sections)).toBe(true);
      expect(Object.isFrozen(result.data.custom_headings)).toBe(true);
      expect(() => {
        (result.data.sections as string[]).push('MUTATED');
      }).toThrow(TypeError);
      expect(() => {
        (result.data.custom_headings as string[]).push('MUTATED');
      }).toThrow(TypeError);
    });
  });

  describe('projectFundSummaryFields and parseReportPeriodParts', () => {
    it('projects wide fund fields in one pass, trims launch_date, keeps first seen, and freezes output', () => {
      const metrics = [
        { metricKey: 'launch_date', rawValue: '   ', numericValue: null },
        { metricKey: 'launch_date', rawValue: ' 08-Aug-2003 ', numericValue: null },
        { metricKey: 'launch_date', rawValue: '01-Jan-2020', numericValue: null },
        { metricKey: 'fund_size_pkr_million', rawValue: '18450.75', numericValue: 18450.75 },
        { metricKey: 'fund_size_pkr_million', rawValue: '99999', numericValue: 99999 },
        { metricKey: 'nav_pkr', rawValue: '84.32', numericValue: 84.32 },
        { metricKey: 'return_1m_percent', rawValue: '-2.45%', numericValue: -2.45 },
        { metricKey: 'return_fytd_percent', rawValue: '38.2%', numericValue: 38.2 },
        { metricKey: 'return_1y_percent', rawValue: '41.0%', numericValue: 41.0 },
        {
          metricKey: 'return_since_inception_cagr_percent',
          rawValue: '10.1%',
          numericValue: 10.1,
        },
        { metricKey: 'ter_percent', rawValue: '3.12%', numericValue: 3.12 },
      ];
      const snapshot = metrics.map((m) => ({ ...m }));

      const projected = projectFundSummaryFields(metrics);

      expect(Object.isFrozen(projected)).toBe(true);
      expect(metrics).toEqual(snapshot);
      expect(projected.inception_date).toBe('08-Aug-2003');
      expect(projected.fund_size_pkr_mn).toBe(18450.75);
      expect(projected.nav_pkr).toBe(84.32);
      expect(projected.return_1m_percent).toBe(-2.45);
      expect(projected.return_fytd_percent).toBe(38.2);
      expect(projected.return_1y_percent).toBe(41.0);
      expect(projected.return_since_inception_cagr_percent).toBe(10.1);
      expect(projected.ter_percent).toBe(3.12);
      expect(projected.return_3y_percent).toBeNull();
    });

    it('parses strict YYYY-MM period strings and rejects invalid formats or ranges', () => {
      expect(parseReportPeriodParts('2024-04')).toEqual({
        period_year: 2024,
        period_month: 4,
      });
      expect(parseReportPeriodParts(null)).toBeNull();
      expect(parseReportPeriodParts('2024-13')).toBeNull();
      expect(parseReportPeriodParts('2024-00')).toBeNull();
      expect(parseReportPeriodParts('April 2024')).toBeNull();
    });
  });

  describe('normalizeExtractedPage WP1 + WP2 bridge', () => {
    const validMetrics: FundMonthlyMetricCandidate[] = [
      {
        amc: 'Al Meezan Investment Management',
        reportPeriod: '2024-04',
        sourceFile: 'al-meezan/2024/FMR April 2024.pdf',
        pageNumber: 6,
        fundName: 'Meezan Islamic Fund',
        section: 'FUND_INFO',
        metricKey: 'fund_size_pkr_million',
        rawLabel: 'Fund Size',
        rawValue: '18450.75',
        numericValue: 18450.75,
        unit: 'PKR_MILLION',
      },
      {
        amc: 'Al Meezan Investment Management',
        reportPeriod: '2024-04',
        sourceFile: 'al-meezan/2024/FMR April 2024.pdf',
        pageNumber: 6,
        fundName: 'Meezan Islamic Fund',
        section: 'PERFORMANCE',
        metricKey: 'return_1m_percent',
        rawLabel: '1M',
        rawValue: '2.35%',
        numericValue: 2.35,
        unit: 'PERCENT',
      },
    ];

    it('normalizes a valid FACTSHEET_EXTRACTED page into a frozen FACTSHEET_BUNDLE', () => {
      const result = normalizeExtractedPage({
        manifest: makeManifest(),
        outcome: makeFactsheetOutcome(validMetrics),
        fundSymbol: 'MIF',
      });

      expect(result.status).toBe('VALID');
      if (result.status !== 'VALID' || result.bundle.kind !== 'FACTSHEET_BUNDLE') {
        return;
      }

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.bundle)).toBe(true);
      expect(Object.isFrozen(result.bundle.fundRecord)).toBe(true);
      expect(Object.isFrozen(result.bundle.metrics)).toBe(true);
      expect(Object.isFrozen(result.bundle.chunkMetadata.sections)).toBe(true);
      expect(result.bundle.rejectedMetrics).toHaveLength(0);
      expect(result.bundle.fundRecord.fund_size_pkr_mn).toBe(18450.75);
      expect(result.bundle.fundRecord.return_1m_percent).toBe(2.35);
      expect(result.bundle.fundRecord.sha256).toBe(SAMPLE_SHA_LOWER);
      expect(result.bundle.chunkMetadata.period).toBe('2024-04');
    });

    it('quarantines an invalid scalar metric without destroying a valid page, and rejects the page when zero valid metrics remain', () => {
      const badMetrics: FundMonthlyMetricCandidate[] = [
        {
          ...validMetrics[0],
          rawValue: '-120.5',
          numericValue: -120.5,
        },
        validMetrics[1],
      ];

      const quarantined = normalizeExtractedPage({
        manifest: makeManifest(),
        outcome: makeFactsheetOutcome(badMetrics),
      });

      expect(quarantined.status).toBe('VALID');
      if (quarantined.status === 'VALID' && quarantined.bundle.kind === 'FACTSHEET_BUNDLE') {
        expect(quarantined.bundle.fundRecord.fund_size_pkr_mn).toBeNull();
        expect(quarantined.bundle.fundRecord.return_1m_percent).toBe(2.35);
        expect(quarantined.bundle.rejectedMetrics).toHaveLength(1);
        expect(quarantined.bundle.rejectedMetrics[0].metricKey).toBe('fund_size_pkr_million');
      }

      const allInvalid = normalizeExtractedPage({
        manifest: makeManifest(),
        outcome: makeFactsheetOutcome([badMetrics[0]]),
      });

      expect(allInvalid.status).toBe('INVALID');
      if (allInvalid.status === 'INVALID') {
        expect(allInvalid.errors.some((e) => e.path === 'metrics')).toBe(true);
        expect(allInvalid.rejectedMetrics).toHaveLength(1);
        expect(allInvalid.rejectedMetrics[0].metricKey).toBe('fund_size_pkr_million');
      }
    });

    it('enforces FundNameSchema, plausibility bounds, unit consistency, and PERFORMANCE non-return checks', () => {
      const noisyNames = [
        "Fund Manager's Report - January 2025 | IN TOUCH MONTHLY",
        "FUND MANAGER'S COMMENTS",
        'Asset Allocation (% of Total Assets)',
        'construed as a solicitation, recommendation',
        'May 2026',
        '(AHMMF)',
      ];
      for (const noisyName of noisyNames) {
        const res = validateFundPeriodRecord(makeValidFundRecordInput({ fund_name: noisyName }));
        expect(res.status).toBe('INVALID');
      }

      expect(
        validateFundPeriodRecord(makeValidFundRecordInput({ fund_size_pkr_mn: 2_634_929_093 })).status,
      ).toBe('INVALID');
      expect(
        validateFundPeriodRecord(makeValidFundRecordInput({ nav_pkr: 0.38 })).status,
      ).toBe('INVALID');
      expect(
        validateFundPeriodRecord(makeValidFundRecordInput({ ter_percent: 186.5 })).status,
      ).toBe('INVALID');
      expect(
        validateFundPeriodRecord(makeValidFundRecordInput({ management_fee_percent: 15 })).status,
      ).toBe('INVALID');

      const textWithNumber = validateFundMonthlyMetric({
        amc: 'Al Meezan Investment Management',
        fund_name: 'Meezan Islamic Fund',
        fund_symbol: 'MIF',
        period_year: 2024,
        period_month: 4,
        section: 'FUND_INFO',
        metric_key: 'risk_profile',
        raw_label: 'Risk Profile',
        raw_value: 'High',
        numeric_value: 5,
        unit: 'TEXT',
        source_url: 'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf',
        local_path: 'al-meezan/2024/FMR April 2024.pdf',
        filename: 'FMR April 2024.pdf',
        sha256: SAMPLE_SHA,
        page_number: 6,
      });
      expect(textWithNumber.status).toBe('INVALID');

      const percentWithNull = validateFundMonthlyMetric({
        amc: 'Al Meezan Investment Management',
        fund_name: 'Meezan Islamic Fund',
        fund_symbol: 'MIF',
        period_year: 2024,
        period_month: 4,
        section: 'PERFORMANCE',
        metric_key: 'return_1m_percent',
        raw_label: '1M',
        raw_value: '2.35%',
        numeric_value: null,
        unit: 'PERCENT',
        source_url: 'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf',
        local_path: 'al-meezan/2024/FMR April 2024.pdf',
        filename: 'FMR April 2024.pdf',
        sha256: SAMPLE_SHA,
        page_number: 6,
      });
      expect(percentWithNull.status).toBe('INVALID');

      const bareTotalInPerf = validateFundMonthlyMetric({
        amc: 'Al Meezan Investment Management',
        fund_name: 'Meezan Islamic Fund',
        fund_symbol: 'MIF',
        period_year: 2024,
        period_month: 4,
        section: 'PERFORMANCE',
        metric_key: 'return_total_percent',
        raw_label: 'Total',
        raw_value: '100.00%',
        numeric_value: 100,
        unit: 'PERCENT',
        source_url: 'https://www.almeezangroup.com/downloads/FMR%20April%202024.pdf',
        local_path: 'al-meezan/2024/FMR April 2024.pdf',
        filename: 'FMR April 2024.pdf',
        sha256: SAMPLE_SHA,
        page_number: 6,
      });
      expect(bareTotalInPerf.status).toBe('INVALID');
    });

    it('fails when reportPeriod is missing and succeeds when periodOverride is supplied', () => {
      const manifestWithoutPeriod = makeManifest({ reportPeriod: null });
      const outcome: ExtractablePageOutcome = {
        ...makeFactsheetOutcome(validMetrics),
        chunk: {
          ...makeFactsheetOutcome(validMetrics).chunk,
          reportPeriod: null,
        },
      };

      const missingPeriod = normalizeExtractedPage({
        manifest: manifestWithoutPeriod,
        outcome,
      });
      expect(missingPeriod.status).toBe('INVALID');
      if (missingPeriod.status === 'INVALID') {
        expect(missingPeriod.errors.some((e) => e.path === 'period')).toBe(true);
      }

      const withOverride = normalizeExtractedPage({
        manifest: manifestWithoutPeriod,
        outcome,
        periodOverride: { period_year: 2024, period_month: 4 },
      });
      expect(withOverride.status).toBe('VALID');
    });

    it('separates invalid auxiliary metrics into rejectedMetrics without silent drops', () => {
      const metricsWithBadWam: FundMonthlyMetricCandidate[] = [
        ...validMetrics,
        {
          ...validMetrics[0],
          metricKey: 'wam_days',
          rawLabel: 'WAM',
          rawValue: '-15 days',
          numericValue: -15,
          unit: 'DAYS',
        },
      ];

      const result = normalizeExtractedPage({
        manifest: makeManifest(),
        outcome: makeFactsheetOutcome(metricsWithBadWam),
      });

      expect(result.status).toBe('VALID');
      if (result.status !== 'VALID' || result.bundle.kind !== 'FACTSHEET_BUNDLE') {
        return;
      }

      expect(result.bundle.metrics).toHaveLength(2);
      expect(result.bundle.rejectedMetrics).toHaveLength(1);
      expect(result.bundle.rejectedMetrics[0].metricKey).toBe('wam_days');
      expect(result.bundle.rejectedMetrics[0].rawValue).toBe('-15 days');
    });

    it('normalizes a valid MARKET_COMMENTARY_EXTRACTED page with fund_name set to null', () => {
      const commentaryOutcome: ExtractablePageOutcome = {
        kind: 'MARKET_COMMENTARY_EXTRACTED',
        pageNumber: 2,
        classification: {
          category: 'MARKET_COMMENTARY',
          reasons: ['commentary_signals'],
          tokenCount: 250,
          numericTokenCount: 5,
          charCount: 1600,
        },
        chunk: {
          amc: 'Al Meezan Investment Management',
          reportPeriod: '2024-04',
          sourceFile: 'al-meezan/2024/FMR April 2024.pdf',
          sourceSha256: SAMPLE_SHA_LOWER,
          pageNumber: 2,
          chunkType: 'MARKET_COMMENTARY',
          fundName: null,
          sections: ['MARKET_COMMENTARY'],
          customHeadings: [],
          text: 'Equity market overview for April 2024.',
        },
      };

      const result = normalizeExtractedPage({
        manifest: makeManifest(),
        outcome: commentaryOutcome,
      });

      expect(result.status).toBe('VALID');
      if (result.status !== 'VALID' || result.bundle.kind !== 'MARKET_COMMENTARY_BUNDLE') {
        return;
      }

      expect(Object.isFrozen(result.bundle.chunkMetadata)).toBe(true);
      expect(result.bundle.chunkMetadata.fund_name).toBeNull();
      expect(result.bundle.chunkMetadata.chunk_type).toBe('MARKET_COMMENTARY');
      expect(result.bundle.chunkMetadata.period).toBe('2024-04');
    });

    it('accepts real Asset Allocation Fund names and rejects bare section headings', () => {
      const validNames = [
        'AL Habib Asset Allocation Fund',
        'Faysal Islamic Asset Allocation Fund',
        'Meezan Asset Allocation Fund',
        'Pak Oman Advantage Asset Allocation Fund (POAAAF)',
      ];
      for (const name of validNames) {
        expect(FundNameSchema.safeParse(name).success).toBe(true);
      }

      const invalidNames = [
        'Asset Allocation',
        'Asset Allocation (% of Total Assets)',
        'FUND DETAILS',
        'Fund Review',
        "Fund's Basic Information",
        'Risk Profile of Collective Investment Scheme / Plans',
      ];
      for (const name of invalidNames) {
        expect(FundNameSchema.safeParse(name).success).toBe(false);
      }
    });
  });
});
