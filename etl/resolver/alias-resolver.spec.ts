import {
  CorpusAliasCatalog,
  ExactAliasStrategy,
  FundAliasResolver,
  LevenshteinFuzzyStrategy,
  TriePrefixStrategy,
  boundedLevenshteinDistance,
  compactAliasKey,
  createDefaultFundAliasResolver,
  loadDefaultCorpusCatalog,
  maxAllowedEditDistance,
  normalizeAliasKey,
} from './index';

const ALL_18_CANONICAL_AMCS: readonly string[] = [
  '786 Investments',
  'ABL Asset Management',
  'AKD Investment Management',
  'AL Habib Asset Management',
  'Al Meezan Investment Management',
  'Alfalah Asset Management',
  'Atlas Asset Management',
  'Faysal Asset Management',
  'First Capital Investments',
  'HBL Asset Management',
  'JS Investments',
  'Lakson Investments',
  'MCB Investment Management',
  'NBP Fund Management',
  'National Investment Trust',
  'Pak Oman Asset Management',
  'Pak-Qatar Family Takaful',
  'UBL Fund Managers',
];

describe('MF-WP06 Fund Name and AMC Alias Resolver', () => {
  const catalog = loadDefaultCorpusCatalog();
  const resolver = createDefaultFundAliasResolver();

  describe('text normalizer and bounded Levenshtein helpers', () => {
    it('normalizes case, punctuation, curly quotes, hyphens, and whitespace deterministically', () => {
      expect(normalizeAliasKey('  Meezan-Islamic  ')).toBe('meezan islamic');
      expect(normalizeAliasKey('Faysal Barak’ah Women’s Plan!')).toBe('faysal barakah womens plan');
      expect(normalizeAliasKey('Al-Ameen/Islamic_FMR')).toBe('al ameen islamic fmr');
      expect(normalizeAliasKey('---   ...  ')).toBe('');
      expect(compactAliasKey(normalizeAliasKey('MCSP - I'))).toBe('mcspi');
    });

    it('scales allowed edit distance by input length and blocks short fuzzy matches', () => {
      expect(maxAllowedEditDistance('mif')).toBe(0);
      expect(maxAllowedEditDistance('abcd')).toBe(0);
      expect(maxAllowedEditDistance('abcde')).toBe(1);
      expect(maxAllowedEditDistance('al meezan')).toBe(1);
      expect(maxAllowedEditDistance('meezan islmic')).toBe(2);
      expect(maxAllowedEditDistance('meezan islamic fund')).toBe(3);

      expect(boundedLevenshteinDistance('mif', 'mcf', 0)).toBeNull();
      expect(boundedLevenshteinDistance('meezan islmic', 'meezan islamic', 2)).toBe(1);
      expect(boundedLevenshteinDistance('kitten', 'sitting', 2)).toBeNull();
      expect(boundedLevenshteinDistance('kitten', 'sitting', 3)).toBe(3);
      expect(boundedLevenshteinDistance('short', 'very long target', 2)).toBeNull();
    });
  });

  describe('Acceptance Criteria #1: canonical Meezan Islamic Fund resolution', () => {
    it.each([
      'meezan islamic',
      'MIF',
      'mif',
      'Meezan Islamic Fund',
      '  MEEZAN-ISLAMIC  ',
    ])('resolves "%s" exactly to MIF under Al Meezan Investment Management', (query) => {
      const result = resolver.resolve(query);
      expect(result.status).toBe('EXACT');
      if (result.status !== 'EXACT') {
        throw new Error(`Expected EXACT for "${query}", received ${result.status}`);
      }
      expect(result.strategy).toBe('EXACT_MAP');
      expect(result.distance).toBe(0);
      expect(result.confidence).toBe(1);
      expect(result.entity.kind).toBe('FUND');
      expect(result.entity.amc).toBe('Al Meezan Investment Management');
      expect(result.entity.fundSymbol).toBe('MIF');
      expect(Object.isFrozen(result)).toBe(true);
    });

    it('resolves "al meezan" to the parent AMC entity rather than a single fund', () => {
      const result = resolver.resolve('al meezan');
      expect(result.status).toBe('EXACT');
      if (result.status !== 'EXACT') {
        throw new Error(`Expected EXACT, received ${result.status}`);
      }
      expect(result.entity.kind).toBe('AMC');
      expect(result.entity.amc).toBe('Al Meezan Investment Management');
      expect(result.entity.fundSymbol).toBeNull();
    });
  });

  describe('all 18 corpus AMCs and common short aliases', () => {
    it('contains all 18 canonical AMCs in the generated catalog', () => {
      expect(catalog.sourceSummary.amcCount).toBe(18);
      expect(resolver.getAmcNames()).toEqual([...ALL_18_CANONICAL_AMCS].sort());
    });

    it.each(ALL_18_CANONICAL_AMCS)('resolves canonical AMC name "%s" exactly', (amcName) => {
      const result = resolver.resolve(amcName);
      expect(result.status).toBe('EXACT');
      if (result.status !== 'EXACT') {
        throw new Error(`Expected EXACT for AMC "${amcName}", received ${result.status}`);
      }
      expect(result.entity.kind).toBe('AMC');
      expect(result.entity.amc).toBe(amcName);
    });

    it.each([
      ['al meezan', 'Al Meezan Investment Management'],
      ['meezan', 'Al Meezan Investment Management'],
      ['ubl', 'UBL Fund Managers'],
      ['hbl', 'HBL Asset Management'],
      ['mcb', 'MCB Investment Management'],
      ['nbp', 'NBP Fund Management'],
      ['nafa', 'NBP Fund Management'],
      ['abl', 'ABL Asset Management'],
      ['akd', 'AKD Investment Management'],
      ['alfalah', 'Alfalah Asset Management'],
      ['al habib', 'AL Habib Asset Management'],
      ['atlas', 'Atlas Asset Management'],
      ['faysal', 'Faysal Asset Management'],
      ['first capital', 'First Capital Investments'],
      ['js', 'JS Investments'],
      ['jsil', 'JS Investments'],
      ['lakson', 'Lakson Investments'],
      ['nit', 'National Investment Trust'],
      ['pak oman', 'Pak Oman Asset Management'],
      ['pak qatar', 'Pak-Qatar Family Takaful'],
      ['PQFTL', 'Pak-Qatar Family Takaful'],
      ['786', '786 Investments'],
    ])('resolves short alias "%s" to "%s"', (alias, expectedAmc) => {
      const result = resolver.resolve(alias);
      expect(result.status).toBe('EXACT');
      if (result.status !== 'EXACT') {
        throw new Error(`Expected EXACT for alias "${alias}", received ${result.status}`);
      }
      expect(result.entity.amc).toBe(expectedAmc);
    });
  });

  describe('multi-series AMC family isolation', () => {
    it('keeps UBL Conventional and Al-Ameen Islamic series separate', () => {
      const ublSeries = resolver.resolve('UBL-FMR');
      const alAmeenSeries = resolver.resolve('Al-Ameen-Islamic-FMR');
      const alAmeenShort = resolver.resolve('Al-Ameen');

      expect(ublSeries.status).toBe('EXACT');
      expect(alAmeenSeries.status).toBe('EXACT');
      expect(alAmeenShort.status).toBe('EXACT');

      if (
        ublSeries.status === 'EXACT' &&
        alAmeenSeries.status === 'EXACT' &&
        alAmeenShort.status === 'EXACT'
      ) {
        expect(ublSeries.entity.amc).toBe('UBL Fund Managers');
        expect(ublSeries.entity.series).toBe('UBL Conventional');
        expect(alAmeenSeries.entity.amc).toBe('UBL Fund Managers');
        expect(alAmeenSeries.entity.series).toBe('Al-Ameen Islamic');
        expect(alAmeenShort.entity.series).toBe('Al-Ameen Islamic');
        expect(ublSeries.entity.id).not.toBe(alAmeenSeries.entity.id);
      }

      const ucf = resolver.resolve('UBL Cash Fund');
      const aicf = resolver.resolve('Al-Ameen Islamic Cash Fund');
      expect(ucf.status).toBe('EXACT');
      expect(aicf.status).toBe('EXACT');
      if (ucf.status === 'EXACT' && aicf.status === 'EXACT') {
        expect(ucf.entity.fundSymbol).toBe('UCF');
        expect(ucf.entity.series).toBe('UBL Conventional');
        expect(aicf.entity.fundSymbol).toBe('AICF');
        expect(aicf.entity.series).toBe('Al-Ameen Islamic');
      }
    });

    it('keeps 786 IMMF and 786 Smart Fund separate', () => {
      const immf = resolver.resolve('786 IMMF');
      const immfTicker = resolver.resolve('IMMF');
      const smart = resolver.resolve('786 Smart Fund');
      const smartTicker = resolver.resolve('786SF');

      expect(immf.status).toBe('EXACT');
      expect(immfTicker.status).toBe('EXACT');
      expect(smart.status).toBe('EXACT');
      expect(smartTicker.status).toBe('EXACT');

      if (
        immf.status === 'EXACT' &&
        immfTicker.status === 'EXACT' &&
        smart.status === 'EXACT' &&
        smartTicker.status === 'EXACT'
      ) {
        expect(immf.entity.amc).toBe('786 Investments');
        expect(immf.entity.fundSymbol).toBe('786-IMMF');
        expect(immf.entity.series).toBe('786 IMMF');
        expect(immfTicker.entity.id).toBe(immf.entity.id);

        expect(smart.entity.amc).toBe('786 Investments');
        expect(smart.entity.fundSymbol).toBe('786SMF');
        expect(smart.entity.series).toBe('786 Smart Fund');
        expect(smartTicker.entity.id).toBe(smart.entity.id);
        expect(immf.entity.id).not.toBe(smart.entity.id);
      }
    });

    it('keeps MCB Alhamra Islamic and Pak Oman Askari series tagged accurately', () => {
      const alhamra = resolver.resolve('Alhamra');
      const mcbCash = resolver.resolve('MCB Cash Management Optimizer');
      const askariCash = resolver.resolve('Askari Cash Fund');

      expect(alhamra.status).toBe('EXACT');
      expect(mcbCash.status).toBe('EXACT');
      expect(askariCash.status).toBe('EXACT');

      if (alhamra.status === 'EXACT' && mcbCash.status === 'EXACT' && askariCash.status === 'EXACT') {
        expect(alhamra.entity.amc).toBe('MCB Investment Management');
        expect(alhamra.entity.series).toBe('Alhamra Islamic');
        expect(mcbCash.entity.amc).toBe('MCB Investment Management');
        expect(mcbCash.entity.series).toBe('MCB Conventional');
        expect(askariCash.entity.amc).toBe('Pak Oman Asset Management');
        expect(askariCash.entity.fundSymbol).toBe('ACF');
        expect(askariCash.entity.series).toBe('Askari');
      }
    });
  });

  describe('fuzzy fallback, ambiguity guards, and gibberish rejection', () => {
    it.each([
      ['meezan islmic fund', 'Al Meezan Investment Management', 'MIF'],
      ['meezan islmic', 'Al Meezan Investment Management', 'MIF'],
      ['al mezan', 'Al Meezan Investment Management', null],
      ['786 smrt fund', '786 Investments', '786SMF'],
      ['ubl cash fnd', 'UBL Fund Managers', 'UCF'],
    ])('resolves minor typo "%s" via FUZZY fallback', (query, expectedAmc, expectedSymbol) => {
      const result = resolver.resolve(query);
      expect(result.status).toBe('FUZZY');
      if (result.status !== 'FUZZY') {
        throw new Error(`Expected FUZZY for "${query}", received ${result.status}`);
      }
      expect(result.strategy).toBe('LEVENSHTEIN_FUZZY');
      expect(result.distance).toBeGreaterThan(0);
      expect(result.confidence).toBeGreaterThanOrEqual(0.78);
      expect(result.entity.amc).toBe(expectedAmc);
      expect(result.entity.fundSymbol).toBe(expectedSymbol);
    });

    it('returns AMBIGUOUS for colliding cross-AMC official ticker "AICF"', () => {
      const result = resolver.resolve('AICF');
      expect(result.status).toBe('AMBIGUOUS');
      if (result.status !== 'AMBIGUOUS') {
        throw new Error(`Expected AMBIGUOUS for "AICF", received ${result.status}`);
      }
      expect(result.strategy).toBe('EXACT_MAP');
      expect(result.candidates.map((c) => c.entity.amc)).toEqual([
        'Atlas Asset Management',
        'UBL Fund Managers',
      ]);
      expect(resolver.resolveFilter('AICF')).toBeNull();
    });

    it('returns AMBIGUOUS on an equidistant fuzzy tie rather than guessing', () => {
      const syntheticCatalog: CorpusAliasCatalog = {
        version: 1,
        generatedAt: '2026-12-29T00:00:00.000Z',
        sourceSummary: { amcCount: 2, seriesCount: 0, fundCount: 0 },
        entities: [
          {
            id: 'AMC:Alpha Capital',
            kind: 'AMC',
            amc: 'Alpha Capital',
            fundName: null,
            fundSymbol: null,
            symbolSource: null,
            evidenceRef: null,
            series: null,
            aliases: ['alpha fund'],
          },
          {
            id: 'AMC:Alpho Capital',
            kind: 'AMC',
            amc: 'Alpho Capital',
            fundName: null,
            fundSymbol: null,
            symbolSource: null,
            evidenceRef: null,
            series: null,
            aliases: ['alpho fund'],
          },
        ],
      };
      const tieResolver = new FundAliasResolver(syntheticCatalog);
      const result = tieResolver.resolve('alphz fund');
      expect(result.status).toBe('AMBIGUOUS');
      if (result.status !== 'AMBIGUOUS') {
        throw new Error(`Expected AMBIGUOUS on tie, received ${result.status}`);
      }
      expect(result.strategy).toBe('LEVENSHTEIN_FUZZY');
      expect(result.candidates.length).toBe(2);
    });

    it.each(['xyz', 'asdf', 'zxqplmnbvc', 'totally fake fund xyz', '---', ''])(
      'returns NONE for unknown gibberish or empty input "%s"',
      (query) => {
        const result = resolver.resolve(query);
        expect(result.status).toBe('NONE');
        expect(result.strategy).toBe('NONE');
        expect(result.confidence).toBe(0);
        expect(resolver.resolveFilter(query)).toBeNull();
      },
    );
  });

  describe('Strategy pattern swappability and metadata filter helper', () => {
    it('supports swapping in TriePrefixStrategy without modifying caller code', () => {
      const trieResolver = resolver.withStrategies([
        new ExactAliasStrategy(),
        new TriePrefixStrategy(resolver.getIndex()),
        new LevenshteinFuzzyStrategy(),
      ]);

      const prefixHit = trieResolver.resolve('meezan rozana amd');
      expect(prefixHit.status).toBe('FUZZY');
      if (prefixHit.status !== 'FUZZY') {
        throw new Error(`Expected FUZZY via TRIE_PREFIX, received ${prefixHit.status}`);
      }
      expect(prefixHit.strategy).toBe('TRIE_PREFIX');
      expect(prefixHit.entity.amc).toBe('Al Meezan Investment Management');
      expect(prefixHit.entity.fundSymbol).toBe('MRAF');

      const typoHit = trieResolver.resolve('meezan islmic');
      expect(typoHit.status).toBe('FUZZY');
      if (typoHit.status === 'FUZZY') {
        expect(typoHit.strategy).toBe('LEVENSHTEIN_FUZZY');
        expect(typoHit.entity.fundSymbol).toBe('MIF');
      }

      const miss = trieResolver.resolve('zxqplmnbvc');
      expect(miss.status).toBe('NONE');
    });

    it('returns a frozen ResolvedMetadataFilter only for unambiguous matches', () => {
      const filter = resolver.resolveFilter('MIF');
      expect(filter).toEqual({
        amc: 'Al Meezan Investment Management',
        fundSymbol: 'MIF',
        series: null,
      });
      expect(Object.isFrozen(filter)).toBe(true);
    });
  });

  describe('MF-WP08 Phase 3 official-only provenance and compact-key lookup', () => {
    it('contains 8 series entities and requires verified symbolSource and evidenceRef on every non-null symbol', () => {
      expect(catalog.sourceSummary.seriesCount).toBe(8);
      for (const entity of catalog.entities) {
        if (entity.kind !== 'FUND') {
          expect(entity.fundSymbol).toBeNull();
          expect(entity.symbolSource).toBeNull();
          expect(entity.evidenceRef).toBeNull();
          continue;
        }
        if (entity.fundSymbol !== null) {
          expect(entity.symbolSource).not.toBeNull();
          expect(entity.evidenceRef).not.toBeNull();
          // Ensure zero collision-suffixed synthetic symbols such as "PCMF2" or "AFRPX7".
          expect(entity.fundSymbol).not.toMatch(/\d$/);
        } else {
          expect(entity.symbolSource).toBeNull();
          expect(entity.evidenceRef).toBeNull();
        }
      }
    });

    it.each([
      ['ABLCF', 'ABL-CF'],
      ['MCBPSM', 'MCB-PSM'],
      ['UFRPII', 'UFRP-II'],
      ['HBLISMMF', 'HBL ISMMF'],
      ['NITPGETF', 'NIT PGETF'],
    ])('matches compact ticker "%s" to official hyphenated/spaced symbol "%s"', (query, expected) => {
      const result = resolver.resolve(query);
      expect(result.status).toBe('EXACT');
      if (result.status !== 'EXACT') {
        throw new Error(`Expected EXACT for "${query}", received ${result.status}`);
      }
      expect(result.entity.fundSymbol).toBe(expected);
    });

    it.each([
      ['AL Habib Islamic Savings Fund', 'AHISAVF'],
      ['AL Habib Islamic Stock Fund', 'AHISF'],
      ['Faysal Islamic Stock Fund', 'FISF'],
      ['Faysal Islamic Sovereign Plan-I', 'FISP-I'],
      ['Meezan Sehl Account Plan', 'MSHP'],
      ['Alfalah GHP Money Market Fund', 'AGMMF'],
      ['AKD Islamic Stock Fund', 'AKDISSF'],
      ['MCB Cash Management Optimizer', 'MCB-CMOP'],
      ['Pakistan Cash Management Fund', 'PCF'],
      ['First Capital Mutual Fund', 'FCMFB'],
      ['NIT Islamic Equity Fund', 'NIT-IEF'],
      ['Prosperity Fund', null],
    ])('resolves verified Phase 3 fund "%s" to official symbol %s', (query, expectedSymbol) => {
      const result = resolver.resolve(query);
      expect(result.status).toBe('EXACT');
      if (result.status !== 'EXACT') {
        throw new Error(`Expected EXACT for "${query}", received ${result.status}`);
      }
      expect(result.entity.fundSymbol).toBe(expectedSymbol);
    });
  });
});
