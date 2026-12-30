import {
  PageSymbolMap,
  buildAmcScopedSymbolIndex,
  buildPageSymbolKey,
  loadDefaultCorpusCatalog,
  recordPageResolution,
  resolveChunkFundSymbol,
  resolveMetricFundSymbol,
} from './index';

describe('fund-symbol-backfill AMC-scoped heading-only resolver', () => {
  const index = buildAmcScopedSymbolIndex(loadDefaultCorpusCatalog());

  test('Tier 1 matches canonical AMC names, hyphenated manifest slugs, and compact tickers', () => {
    const canonical = resolveChunkFundSymbol(index, {
      amc: 'Al Meezan Investment Management',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'Meezan Islamic Fund',
      text: 'Monthly performance review.',
    });
    const slug = resolveChunkFundSymbol(index, {
      amc: 'al-meezan-investment-management',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'Meezan Islamic Fund',
      text: 'Monthly performance review.',
    });

    expect(canonical).toEqual({
      fundSymbol: 'MIF',
      canonicalFundName: 'Meezan Islamic Fund',
      tier: 'T1_FUND_NAME',
    });
    expect(slug).toEqual(canonical);

    const ablCompact = resolveChunkFundSymbol(index, {
      amc: 'ABL Asset Management',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'ABLCF',
      text: 'Monthly cash factsheet.',
    });
    expect(ablCompact).toEqual({
      fundSymbol: 'ABL-CF',
      canonicalFundName: 'ABL Cash Fund',
      tier: 'T1_FUND_NAME',
    });

    const mcbHyphen = resolveChunkFundSymbol(index, {
      amc: 'MCB Investment Management',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'MCB-PSM',
      text: 'Equity factsheet.',
    });
    expect(mcbHyphen).toEqual({
      fundSymbol: 'MCB-PSM',
      canonicalFundName: 'MCB Pakistan Stock Market Fund',
      tier: 'T1_FUND_NAME',
    });
  });

  test('Tier 1 resolves symbolless funds so canonicalFundName still repairs cleanly', () => {
    const match = resolveChunkFundSymbol(index, {
      amc: 'Pak-Qatar Family Takaful',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'Prosperity Fund',
      text: 'Monthly factsheet.',
    });
    expect(match).toEqual({
      fundSymbol: null,
      canonicalFundName: 'Prosperity Fund',
      tier: 'T1_FUND_NAME',
    });
  });

  test('Tier 2 resolves boilerplate fund_name via unique [SECTION: CUSTOM:...] heading', () => {
    const match = resolveChunkFundSymbol(index, {
      amc: 'AL Habib Asset Management',
      chunkType: 'FUND_FACTSHEET',
      fundName: "FUND MANAGER'S REPORT",
      text: "[SECTION: HEADER]\nFUND MANAGER'S REPORT\n[SECTION: CUSTOM:AL Habib Cash Fund (AHCF)]\nDetails here.",
    });

    expect(match).toEqual({
      fundSymbol: 'AHCF',
      canonicalFundName: 'AL Habib Cash Fund',
      tier: 'T2_CUSTOM_SECTION',
    });
  });

  test('blocks unsafe whole-body Tier 3 name and Tier 4 parenthetical ticker hijacks', () => {
    const bodyNameMention = resolveChunkFundSymbol(index, {
      amc: 'Alfalah Asset Management',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'Fund Managers’ Report August-2026',
      text: 'Alfalah GHP Money Market Fund delivered steady returns during the period.',
    });
    expect(bodyNameMention).toBeNull();

    const bodyParenMention = resolveChunkFundSymbol(index, {
      amc: 'AKD Investment Management',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'Fund Manager’s Report',
      text: 'During the month the NAV of the flagship scheme (AKDOF) rose steadily.',
    });
    expect(bodyParenMention).toBeNull();
  });

  test('isolates cross-AMC ticker collisions such as AICF cleanly', () => {
    const ubl = resolveChunkFundSymbol(index, {
      amc: 'UBL Fund Managers',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'AICF',
      text: 'Fund details.',
    });
    const atlas = resolveChunkFundSymbol(index, {
      amc: 'Atlas Asset Management',
      chunkType: 'FUND_FACTSHEET',
      fundName: 'AICF',
      text: 'Fund details.',
    });

    expect(ubl?.fundSymbol).toBe('AICF');
    expect(ubl?.canonicalFundName).toBe('Al-Ameen Islamic Cash Fund');
    expect(atlas?.fundSymbol).toBe('AICF');
    expect(atlas?.canonicalFundName).toBe('Atlas Islamic Cash Fund');
  });

  test('always returns null for MARKET_COMMENTARY even when text names a fund', () => {
    const commentary = resolveChunkFundSymbol(index, {
      amc: 'Al Meezan Investment Management',
      chunkType: 'MARKET_COMMENTARY',
      fundName: null,
      text: 'Meezan Islamic Fund comment on equity market valuations.',
    });

    expect(commentary).toBeNull();
  });

  test('conflict-aware pageSymbolMap guards resolveMetricFundSymbol against cross-fund overwrites', () => {
    const pageMap: PageSymbolMap = new Map();
    const sha = 'c'.repeat(64);
    const page4 = buildPageSymbolKey('public', sha, 4);
    const page5 = buildPageSymbolKey('public', sha, 5);

    recordPageResolution(pageMap, page4, {
      fundSymbol: 'AHCF',
      canonicalFundName: 'AL Habib Cash Fund',
    });

    // Sibling metric with unmatchable heading inherits unique page resolution.
    expect(
      resolveMetricFundSymbol(index, pageMap, {
        tenantId: 'public',
        sourceSha256: sha,
        pageNumber: 4,
        amc: 'AL Habib Asset Management',
        fundName: "FUND MANAGER'S REPORT",
      }),
    ).toEqual({
      fundSymbol: 'AHCF',
      canonicalFundName: 'AL Habib Cash Fund',
    });

    // Direct Tier 1 match that disagrees with pageSymbolMap must return null (never overwrite).
    expect(
      resolveMetricFundSymbol(index, pageMap, {
        tenantId: 'public',
        sourceSha256: sha,
        pageNumber: 4,
        amc: 'AL Habib Asset Management',
        fundName: 'AL Habib Stock Fund',
      }),
    ).toBeNull();

    // Recording a second distinct fund on page 5 marks the page as CONFLICT.
    recordPageResolution(pageMap, page5, {
      fundSymbol: 'AHCF',
      canonicalFundName: 'AL Habib Cash Fund',
    });
    recordPageResolution(pageMap, page5, {
      fundSymbol: 'AHSF',
      canonicalFundName: 'AL Habib Stock Fund',
    });
    expect(pageMap.get(page5)).toEqual({ kind: 'CONFLICT' });

    // Unknown heading on conflicted page returns null; explicit direct match still resolves itself.
    expect(
      resolveMetricFundSymbol(index, pageMap, {
        tenantId: 'public',
        sourceSha256: sha,
        pageNumber: 5,
        amc: 'AL Habib Asset Management',
        fundName: 'Unknown Nonexistent Heading',
      }),
    ).toBeNull();
    expect(
      resolveMetricFundSymbol(index, pageMap, {
        tenantId: 'public',
        sourceSha256: sha,
        pageNumber: 5,
        amc: 'AL Habib Asset Management',
        fundName: 'AL Habib Stock Fund',
      }),
    ).toEqual({
      fundSymbol: 'AHSF',
      canonicalFundName: 'AL Habib Stock Fund',
    });
  });
});
