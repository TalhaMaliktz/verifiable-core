import {
  CanonicalEntity,
  CorpusAliasCatalog,
  CorpusAliasCatalogSchema,
  SymbolSource,
} from './resolver.schema';
import {
  cleanCorpusFundHeading,
  extractParentheticalSymbol,
  normalizeAliasKey,
} from './text-normalizer';

export interface CorpusFundObservation {
  readonly amc: string;
  readonly fundName: string;
  readonly sampleFilename: string | null;
  readonly chunkCount: number;
}

interface AmcSeed {
  readonly amc: string;
  readonly aliases: readonly string[];
}

interface SeriesSeed {
  readonly amc: string;
  readonly series: string;
  readonly aliases: readonly string[];
}

interface CuratedFundSeed {
  readonly amc: string;
  readonly fundName: string;
  readonly fundSymbol: string | null;
  readonly symbolSource: SymbolSource | null;
  readonly evidenceRef: string | null;
  readonly series: string | null;
  readonly aliases: readonly string[];
}

const AMC_SEEDS: readonly AmcSeed[] = [
  {
    amc: '786 Investments',
    aliases: ['786 Investments', '786 Investments Limited', '786'],
  },
  {
    amc: 'ABL Asset Management',
    aliases: ['ABL Asset Management', 'ABL Funds', 'ABL AMC', 'ABL'],
  },
  {
    amc: 'AKD Investment Management',
    aliases: ['AKD Investment Management', 'AKDIML', 'AKD Funds', 'AKD'],
  },
  {
    amc: 'AL Habib Asset Management',
    aliases: ['AL Habib Asset Management', 'AL Habib Funds', 'Al Habib', 'AHAM'],
  },
  {
    amc: 'Al Meezan Investment Management',
    aliases: [
      'Al Meezan Investment Management',
      'Al Meezan Investments',
      'Al Meezan',
      'Meezan Funds',
      'Meezan',
      'AMIM',
    ],
  },
  {
    amc: 'Alfalah Asset Management',
    aliases: ['Alfalah Asset Management', 'Alfalah GHP', 'Alfalah Investments', 'Alfalah'],
  },
  {
    amc: 'Atlas Asset Management',
    aliases: ['Atlas Asset Management', 'Atlas Funds', 'Atlas'],
  },
  {
    amc: 'Faysal Asset Management',
    aliases: ['Faysal Asset Management', 'Faysal Funds', 'Faysal'],
  },
  {
    amc: 'First Capital Investments',
    aliases: ['First Capital Investments', 'First Capital', 'FCI'],
  },
  {
    amc: 'HBL Asset Management',
    aliases: ['HBL Asset Management', 'HBL Funds', 'HBL AMC', 'HBL'],
  },
  {
    amc: 'JS Investments',
    aliases: ['JS Investments', 'JSIL', 'JS Funds', 'JS'],
  },
  {
    amc: 'Lakson Investments',
    aliases: ['Lakson Investments', 'Lakson Funds', 'Lakson'],
  },
  {
    amc: 'MCB Investment Management',
    aliases: ['MCB Investment Management', 'MCB Funds', 'MCB Arif Habib', 'MCB'],
  },
  {
    amc: 'NBP Fund Management',
    aliases: ['NBP Fund Management', 'NBP Funds', 'NAFA', 'NBP'],
  },
  {
    amc: 'National Investment Trust',
    aliases: ['National Investment Trust', 'NITL', 'NIT'],
  },
  {
    amc: 'Pak Oman Asset Management',
    aliases: ['Pak Oman Asset Management', 'Pak Oman Funds', 'Pak Oman', 'POAMCL'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    aliases: ['Pak-Qatar Family Takaful', 'Pak Qatar Takaful', 'Pak Qatar', 'PQFT', 'PQFTL'],
  },
  {
    amc: 'UBL Fund Managers',
    aliases: ['UBL Fund Managers', 'UBL Funds', 'UBL AMC', 'UBL'],
  },
];

const SERIES_SEEDS: readonly SeriesSeed[] = [
  {
    amc: '786 Investments',
    series: '786 IMMF',
    aliases: ['786 IMMF Series', '786-IMMF-FMR'],
  },
  {
    amc: '786 Investments',
    series: '786 Smart Fund',
    aliases: ['786 Smart Fund Series', '786-SmartFund-FMR'],
  },
  {
    amc: 'UBL Fund Managers',
    series: 'UBL Conventional',
    aliases: ['UBL-FMR', 'UBL Conventional', 'UBL Conventional FMR'],
  },
  {
    amc: 'UBL Fund Managers',
    series: 'Al-Ameen Islamic',
    aliases: [
      'Al-Ameen-Islamic-FMR',
      'Al-Ameen Islamic',
      'Al-Ameen',
      'Al Ameen',
      'Al-Ameen Funds',
      'AA-FMR',
    ],
  },
  {
    amc: 'MCB Investment Management',
    series: 'MCB Conventional',
    aliases: ['MCB Conventional', 'MCB Conventional FMR'],
  },
  {
    amc: 'MCB Investment Management',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra', 'Alhamra Islamic', 'Alhamra Funds', 'MCB Alhamra'],
  },
  {
    amc: 'Pak Oman Asset Management',
    series: 'Pak Oman',
    aliases: ['Pak Oman Series', 'Pak Oman Funds Series'],
  },
  {
    amc: 'Pak Oman Asset Management',
    series: 'Askari',
    aliases: ['Askari', 'Askari Funds', 'Askari Mutual Funds'],
  },
];

/**
 * Official-only curated fund registry across all 18 AMCs.
 * Every non-null fundSymbol carries verified symbolSource and evidenceRef provenance.
 * Zero synthetic or heuristic tickers are permitted.
 */
const CURATED_FUND_SEEDS: readonly CuratedFundSeed[] = [
  // 786 Investments (2 distinct series: IMMF vs Smart Fund)
  {
    amc: '786 Investments',
    fundName: '786 Islamic Money Market Fund',
    fundSymbol: '786-IMMF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol 786-IMMF; filename prefix 786-FMR-IMMF',
    series: '786 IMMF',
    aliases: [
      '786 Islamic Money Market Fund',
      '786-IMMF',
      '786IMMF',
      'IMMF',
      '786 IMMF',
      '786-FMR-IMMF',
    ],
  },
  {
    amc: '786 Investments',
    fundName: '786 Smart Fund',
    fundSymbol: '786SMF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP/PSX official symbol 786SMF',
    series: '786 Smart Fund',
    aliases: [
      '786 Smart Fund',
      '786SMF',
      '786SF',
      '786-SF',
      '786 Smart',
      'Smart Fund',
      '786-SmartFund',
    ],
  },

  // Al Meezan Investment Management
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Islamic Fund',
    fundSymbol: 'MIF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol MIF; al-meezan-investment-management/2026/FMR-May-2026.pdf',
    series: null,
    aliases: ['Meezan Islamic Fund', 'MIF', 'meezan islamic'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Al Meezan Mutual Fund',
    fundSymbol: 'AMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.10',
    series: null,
    aliases: ['Al Meezan Mutual Fund', 'AMMF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Cash Fund',
    fundSymbol: 'MCF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.31',
    series: null,
    aliases: ['Meezan Cash Fund', 'MCF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Sovereign Fund',
    fundSymbol: 'MSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.24',
    series: null,
    aliases: ['Meezan Sovereign Fund', 'MSF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Islamic Income Fund',
    fundSymbol: 'MIIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.23',
    series: null,
    aliases: ['Meezan Islamic Income Fund', 'MIIF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Balanced Fund',
    fundSymbol: 'MBF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.18',
    series: null,
    aliases: ['Meezan Balanced Fund', 'MBF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Asset Allocation Fund',
    fundSymbol: 'MAAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.20',
    series: null,
    aliases: ['Meezan Asset Allocation Fund', 'MAAF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Energy Fund',
    fundSymbol: 'MEF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.12',
    series: null,
    aliases: ['Meezan Energy Fund', 'MEF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Gold Fund',
    fundSymbol: 'MGF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol MGF',
    series: null,
    aliases: ['Meezan Gold Fund', 'MGF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'KSE - Meezan Index Fund',
    fundSymbol: 'KMIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.14',
    series: null,
    aliases: ['KSE - Meezan Index Fund', 'KSE Meezan Index Fund', 'KMIF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Pakistan Exchange Traded Fund',
    fundSymbol: 'MZNP-ETF',
    symbolSource: 'PSX_OFFICIAL',
    evidenceRef: 'PSX ticker MZNP-ETF; FMR code MP-ETF in al-meezan-investment-management/2026/FMR-May-2026.pdf p.16',
    series: null,
    aliases: ['Meezan Pakistan Exchange Traded Fund', 'Meezan Pakistan ETF', 'MZNP-ETF', 'MP-ETF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Rozana Amdani Fund',
    fundSymbol: 'MRAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.33',
    series: null,
    aliases: ['Meezan Rozana Amdani Fund', 'MRAF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Dedicated Equity Fund',
    fundSymbol: 'MDEF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol MDEF',
    series: null,
    aliases: ['Meezan Dedicated Equity Fund', 'MDEF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Tahaffuz Pension Fund',
    fundSymbol: 'MTPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.5',
    series: null,
    aliases: ['Meezan Tahaffuz Pension Fund', 'MTPF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Financial Planning Fund of Funds',
    fundSymbol: 'MFPF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol MFPF',
    series: null,
    aliases: [
      'Meezan Financial Planning Fund of Funds',
      'Meezan Financial Planning Fund of Fund',
      'MFPF',
    ],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Strategic Allocation Fund',
    fundSymbol: 'MSAF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol MSAF',
    series: null,
    aliases: ['Meezan Strategic Allocation Fund', 'MSAF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Capital Secure Plan - I',
    fundSymbol: 'MCSP-I',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol MCSP-I',
    series: null,
    aliases: ['Meezan Capital Secure Plan - I', 'Meezan Capital Secure Plan I', 'MCSP-I'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Daily Income Plan I',
    fundSymbol: 'MDIP-I',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.25',
    series: null,
    aliases: ['Meezan Daily Income Plan I', 'MDIP-I'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Islamic Asaan Cash Fund',
    fundSymbol: 'MIACF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.32',
    series: null,
    aliases: ['Meezan Islamic Asaan Cash Fund', 'MIACF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Dividend Yield Plan',
    fundSymbol: 'MDYP',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.21',
    series: null,
    aliases: ['Meezan Dividend Yield Plan', 'MDYP'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Mahana Munafa Plan',
    fundSymbol: 'MMMP',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.26',
    series: null,
    aliases: ['Meezan Mahana Munafa Plan', 'MMMP'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Sehl Account Plan',
    fundSymbol: 'MSHP',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.27',
    series: null,
    aliases: ['Meezan Sehl Account Plan', 'MSHP'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Munafa Plan I',
    fundSymbol: 'MMP-I',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.28',
    series: null,
    aliases: ['Meezan Munafa Plan I', 'MeezanMunafa Plan I', 'MMP-I'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Sovereign Savings Plan',
    fundSymbol: 'MSSP',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-meezan-investment-management/2026/FMR-May-2026.pdf p.29',
    series: null,
    aliases: ['Meezan Sovereign Savings Plan', 'MSSP'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan GOKP Pension Fund',
    fundSymbol: 'MGOKPPF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol MGOKPPF',
    series: null,
    aliases: ['Meezan GOKP Pension Fund', 'MGOKPPF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Government Securities Plan-I',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Meezan Government Securities Plan-I'],
  },

  // UBL Fund Managers — UBL Conventional series
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Cash Fund',
    fundSymbol: 'UCF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Cash Fund', 'UCF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Liquidity Plus Fund',
    fundSymbol: 'ULPF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Liquidity Plus Fund', 'ULPF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Liquidity Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: 'UBL Conventional',
    aliases: ['UBL Liquidity Fund'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Money Market Fund',
    fundSymbol: 'UMMF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Money Market Fund', 'UMMF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Government Securities Fund',
    fundSymbol: 'UGSF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Government Securities Fund', 'UGSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Growth and Income Fund',
    fundSymbol: 'UGIF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol UGIF',
    series: 'UBL Conventional',
    aliases: ['UBL Growth and Income Fund', 'UGIF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Income Opportunity Fund',
    fundSymbol: 'UIOF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Income Opportunity Fund', 'UIOF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Asset Allocation Fund',
    fundSymbol: 'UAAF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol UAAF',
    series: 'UBL Conventional',
    aliases: ['UBL Asset Allocation Fund', 'UAAF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Stock Advantage Fund',
    fundSymbol: 'USF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol USF',
    series: 'UBL Conventional',
    aliases: ['UBL Stock Advantage Fund', 'USF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Financial Sector Fund',
    fundSymbol: 'UFSF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol UFSF',
    series: 'UBL Conventional',
    aliases: ['UBL Financial Sector Fund', 'UFSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Pakistan Enterprise Exchange Traded Fund',
    fundSymbol: 'UBLP-ETF',
    symbolSource: 'PSX_OFFICIAL',
    evidenceRef: 'PSX official symbol UBLP-ETF',
    series: 'UBL Conventional',
    aliases: ['UBL Pakistan Enterprise Exchange Traded Fund', 'UBL Enterprise ETF', 'UBLP-ETF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Retirement Savings Fund',
    fundSymbol: 'URSF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol URSF',
    series: 'UBL Conventional',
    aliases: ['UBL Retirement Savings Fund', 'URSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Dedicated Equity Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: 'UBL Conventional',
    aliases: ['UBL Dedicated Equity Fund'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Special Savings Fund',
    fundSymbol: 'USSF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Special Savings Fund', 'USSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Special Savings Fund - II',
    fundSymbol: 'USSF-II',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Special Savings Fund - II', 'UBL Special Savings Fund-II', 'USSF-II'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Special Savings Plan-V',
    fundSymbol: 'USSP-V',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Special Savings Plan-V', 'USSP-V'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Special Savings Plan-IX',
    fundSymbol: 'USSP-IX',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Special Savings Plan-IX', 'USSP-IX'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Special Savings Plan-X',
    fundSymbol: 'USSP-X',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Special Savings Plan-X', 'USSP-X'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Special Savings Plan-XI',
    fundSymbol: 'USSP-XI',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.5',
    series: 'UBL Conventional',
    aliases: ['UBL Special Savings Plan-XI', 'USSP-XI'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Fixed Return Fund-I',
    fundSymbol: 'UFRP-I',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.6',
    series: 'UBL Conventional',
    aliases: ['UBL Fixed Return Fund-I', 'UBL Fixed Return Fund - I', 'UFRP-I'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Fixed Return Fund - II',
    fundSymbol: 'UFRP-II',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.6',
    series: 'UBL Conventional',
    aliases: ['UBL Fixed Return Fund - II', 'UBL Fixed Return Fund-II', 'UFRP-II', 'UFRF-II'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Fixed Return Fund-III',
    fundSymbol: 'UFRP-III',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.6',
    series: 'UBL Conventional',
    aliases: ['UBL Fixed Return Fund-III', 'UBL Fixed Return Fund - III', 'UFRP-III'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Fixed Return Plan-II-K',
    fundSymbol: 'UFRP-II-K',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'ubl-fund-managers/2024/FMR-January-2024.pdf p.6',
    series: 'UBL Conventional',
    aliases: ['UBL Fixed Return Plan-II-K', 'UFRP-II-K'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Fixed Return Plan-III-P',
    fundSymbol: 'UFRP-III-P',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'ubl-fund-managers/2025/FMR-March-2025.pdf p.36',
    series: 'UBL Conventional',
    aliases: ['UBL Fixed Return Plan-III-P', 'UFRP-III-P'],
  },

  // UBL Fund Managers — Al-Ameen Islamic series (AICF/AISF/AIIF/AIEF intentionally collide with Atlas)
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Cash Fund',
    fundSymbol: 'AICF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'ubl-fund-managers/2026/FMR-May-2026-Islamic.pdf p.6',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Cash Fund', 'AICF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Cash Plan-I',
    fundSymbol: 'AICP-I',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'ubl-fund-managers/2026/FMR-May-2026-Islamic.pdf p.9',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Cash Plan-I', 'AICP-I', 'AICP- I'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Sovereign Fund',
    fundSymbol: 'AISF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol AISF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Sovereign Fund', 'AISF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Income Fund',
    fundSymbol: 'AIIF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol AIIF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Income Fund', 'Al Ameen Islamic Income Fund', 'AIIF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Aggressive Income Fund',
    fundSymbol: 'AIAIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'ubl-fund-managers/2026/FMR-May-2026-Islamic.pdf p.25',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Aggressive Income Fund', 'AIAIF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Asset Allocation Fund',
    fundSymbol: 'AIAAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'ubl-fund-managers/2026/FMR-May-2026-Islamic.pdf p.3',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Asset Allocation Fund', 'AIAAF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Shariah Stock Fund',
    fundSymbol: 'ASSF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol ASSF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Shariah Stock Fund', 'ASSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Energy Fund',
    fundSymbol: 'AIEF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol AIEF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Energy Fund', 'AIEF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Dedicated Equity Fund',
    fundSymbol: 'AIDEF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol AIDEF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Dedicated Equity Fund', 'AIDEF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Retirement Savings Fund',
    fundSymbol: 'AIRSF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol AIRSF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Retirement Savings Fund', 'AIRSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Fixed Return Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Fixed Return Fund', 'Al Ameen Islamic Fixed Return Fund'],
  },

  // ABL Asset Management (official hyphenated tickers preserved)
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Cash Fund',
    fundSymbol: 'ABL-CF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.5',
    series: null,
    aliases: ['ABL Cash Fund', 'ABL-CF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Income Fund',
    fundSymbol: 'ABL-IF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.7',
    series: null,
    aliases: ['ABL Income Fund', 'ABL-IF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Government Securities Fund',
    fundSymbol: 'ABL-GSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.8',
    series: null,
    aliases: ['ABL Government Securities Fund', 'ABL-GSF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Financial Sector Fund - PLAN-1',
    fundSymbol: 'ABL-FSP-I',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.9',
    series: null,
    aliases: ['ABL Financial Sector Fund - PLAN-1', 'ABL Financial Sector Plan-I', 'ABL-FSP-I'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Stock Fund',
    fundSymbol: 'ABL-SF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.19',
    series: null,
    aliases: ['ABL Stock Fund', 'ABL-SF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'Allied Finergy Fund',
    fundSymbol: 'ABL-AFF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.20',
    series: null,
    aliases: ['Allied Finergy Fund', 'ABL-AFF', 'AFF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Cash Fund',
    fundSymbol: 'ABL-ICF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.21',
    series: null,
    aliases: ['ABL Islamic Cash Fund', 'ABL-ICF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Income Fund',
    fundSymbol: 'ABL-IIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.23',
    series: null,
    aliases: ['ABL Islamic Income Fund', 'ABL-IIF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Asset Allocation Fund',
    fundSymbol: 'ABL-IAAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.25',
    series: null,
    aliases: ['ABL Islamic Asset Allocation Fund', 'ABL-IAAF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Stock Fund',
    fundSymbol: 'ABL-ISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.27',
    series: null,
    aliases: ['ABL Islamic Stock Fund', 'ABL-ISF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Dedicated Stock Fund',
    fundSymbol: 'ABL-IDSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'abl-asset-management/2026/FMR May 2026.pdf p.28',
    series: null,
    aliases: ['ABL Islamic Dedicated Stock Fund', 'ABL-IDSF'],
  },

  // AKD Investment Management
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Opportunity Fund',
    fundSymbol: 'AKDOF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.2',
    series: null,
    aliases: ['AKD Opportunity Fund', 'AKDOF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'Golden Arrow Stock Fund',
    fundSymbol: 'GASF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.3',
    series: null,
    aliases: ['Golden Arrow Stock Fund', 'GASF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Index Tracker Fund',
    fundSymbol: 'AKDITF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.4',
    series: null,
    aliases: ['AKD Index Tracker Fund', 'AKDITF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Islamic Stock Fund',
    fundSymbol: 'AKDISSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.5',
    series: null,
    aliases: ['AKD Islamic Stock Fund', 'AKDISSF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Cash Fund',
    fundSymbol: 'AKDCF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.6',
    series: null,
    aliases: ['AKD Cash Fund', 'AKDCF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Aggressive Income Fund',
    fundSymbol: 'AKDAIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.7',
    series: null,
    aliases: ['AKD Aggressive Income Fund', 'AKDAIF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Islamic Income Fund',
    fundSymbol: 'AKDISIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.8',
    series: null,
    aliases: ['AKD Islamic Income Fund', 'AKDISIF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Islamic Cash Fund',
    fundSymbol: 'AKDICF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.9',
    series: null,
    aliases: ['AKD Islamic Cash Fund', 'AKD Islamic Daily Dividend Fund', 'AKDICF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Alpha Income Fund',
    fundSymbol: 'AKDALIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf p.10',
    series: null,
    aliases: ['AKD Alpha Income Fund', 'AKDALIF'],
  },

  // AL Habib Asset Management
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Cash Fund',
    fundSymbol: 'AHCF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.4',
    series: null,
    aliases: ['AL Habib Cash Fund', 'AHCF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Money Market Fund',
    fundSymbol: 'AHMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.5',
    series: null,
    aliases: ['AL Habib Money Market Fund', 'AHMMF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Income Fund',
    fundSymbol: 'AHIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.6',
    series: null,
    aliases: ['AL Habib Income Fund', 'AHIF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Government Securities Fund',
    fundSymbol: 'AHGSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.7',
    series: null,
    aliases: ['AL Habib Government Securities Fund', 'AL Habib Government Securities', 'AHGSF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Asset Allocation Fund',
    fundSymbol: 'AHAAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.8',
    series: null,
    aliases: ['AL Habib Asset Allocation Fund', 'AHAAF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Stock Fund',
    fundSymbol: 'AHSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.9',
    series: null,
    aliases: ['AL Habib Stock Fund', 'AHSF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Cash Fund',
    fundSymbol: 'AHICF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.10',
    series: null,
    aliases: ['AL Habib Islamic Cash Fund', 'AHICF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Money Market Fund',
    fundSymbol: 'AHIMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.11',
    series: null,
    aliases: ['AL Habib Islamic Money Market Fund', 'AL Habib Islamic Money Market', 'AHIMMF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Income Fund',
    fundSymbol: 'AHIIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.12',
    series: null,
    aliases: ['AL Habib Islamic Income Fund', 'AHIIF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Savings Fund',
    fundSymbol: 'AHISAVF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.13',
    series: null,
    aliases: ['AL Habib Islamic Savings Fund', 'AHISAVF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Stock Fund',
    fundSymbol: 'AHISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.14',
    series: null,
    aliases: ['AL Habib Islamic Stock Fund', 'AHISF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Pension Fund',
    fundSymbol: 'AHPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.28',
    series: null,
    aliases: ['AL Habib Pension Fund', 'AHPF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Pension Fund',
    fundSymbol: 'AHIPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'al-habib-asset-management/2026/fmr_2026_aug.pdf p.29',
    series: null,
    aliases: ['AL Habib Islamic Pension Fund', 'AHIPF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib GoKP Pension Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['AL Habib GoKP Pension Fund'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic GoKP Pension Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['AL Habib Islamic GoKP Pension Fund', 'AL Habib Islamic GoKP Pension'],
  },

  // Alfalah Asset Management
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Money Market Fund',
    fundSymbol: 'AGMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Conventional Fund Manager Report – April 2026.pdf p.6',
    series: null,
    aliases: ['Alfalah GHP Money Market Fund', 'AGMMF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Cash Fund',
    fundSymbol: 'AGCF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Conventional Fund Manager Report – April 2026.pdf p.8',
    series: null,
    aliases: ['Alfalah GHP Cash Fund', 'AGCF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Stock Fund',
    fundSymbol: 'AGSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Conventional Fund Manager Report – April 2026.pdf p.11',
    series: null,
    aliases: ['Alfalah GHP Stock Fund', 'AGSF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Alpha Fund',
    fundSymbol: 'AGAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Conventional Fund Manager Report – April 2026.pdf p.13',
    series: null,
    aliases: ['Alfalah GHP Alpha Fund', 'Alfalah Alpha Fund', 'AGAF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Dedicated Equity Fund',
    fundSymbol: 'AGDEF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Conventional Fund Manager Report – April 2026.pdf p.14',
    series: null,
    aliases: ['Alfalah GHP Dedicated Equity Fund', 'AGDEF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Income Fund',
    fundSymbol: 'AGIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Conventional Fund Manager Report – April 2026.pdf p.16',
    series: null,
    aliases: ['Alfalah GHP Income Fund', 'AGIF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Value Fund',
    fundSymbol: 'AGVF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Conventional Fund Manager Report – April 2026.pdf p.26',
    series: null,
    aliases: ['Alfalah GHP Value Fund', 'AGVF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah Islamic Money Market Fund',
    fundSymbol: 'AIMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Islamic Fund Manager Report – May 2026.pdf p.4',
    series: null,
    aliases: ['Alfalah Islamic Money Market Fund', 'AIMMF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah Islamic Rozana Amdani Fund',
    fundSymbol: 'AIRAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Islamic Fund Manager Report – May 2026.pdf p.5',
    series: null,
    aliases: ['Alfalah Islamic Rozana Amdani Fund', 'AIRAF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Islamic Income Fund',
    fundSymbol: 'AGIIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Islamic Fund Manager Report – May 2026.pdf p.7',
    series: null,
    aliases: ['Alfalah GHP Islamic Income Fund', 'AGIIF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Islamic Stock Fund',
    fundSymbol: 'AGISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Islamic Fund Manager Report – May 2026.pdf p.11',
    series: null,
    aliases: ['Alfalah GHP Islamic Stock Fund', 'AGISF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Islamic Dedicated Equity Fund',
    fundSymbol: 'AGIDEF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Islamic Fund Manager Report – May 2026.pdf p.12',
    series: null,
    aliases: ['Alfalah GHP Islamic Dedicated Equity Fund', 'AGIDEF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Islamic Value Fund',
    fundSymbol: 'AGIVF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'alfalah-asset-management/2026/Islamic Fund Manager Report – May 2026.pdf p.14',
    series: null,
    aliases: ['Alfalah GHP Islamic Value Fund', 'AGIVF'],
  },

  // Atlas Asset Management (official parenthetical tickers in corpus)
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Money Market Fund',
    fundSymbol: 'AMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_apr-26-conventional.pdf p.6',
    series: null,
    aliases: ['Atlas Money Market Fund', 'AMF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Liquid Fund',
    fundSymbol: 'ALF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_apr-26-conventional.pdf p.7',
    series: null,
    aliases: ['Atlas Liquid Fund', 'ALF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Sovereign Fund',
    fundSymbol: 'ASF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_apr-26-conventional.pdf p.8',
    series: null,
    aliases: ['Atlas Sovereign Fund', 'ASF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Income Fund',
    fundSymbol: 'AIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_apr-26-conventional.pdf p.9',
    series: null,
    aliases: ['Atlas Income Fund', 'AIF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Stock Market Fund',
    fundSymbol: 'ASMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_apr-26-conventional.pdf p.10',
    series: null,
    aliases: ['Atlas Stock Market Fund', 'ASMF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Financial Sector Fund',
    fundSymbol: 'AFSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_apr-26-conventional.pdf p.11',
    series: null,
    aliases: ['Atlas Financial Sector Fund', 'AFSF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Dividend Yield Fund',
    fundSymbol: 'ADYF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_apr-26-conventional.pdf p.12',
    series: null,
    aliases: ['Atlas Dividend Yield Fund', 'ADYF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Pension Fund',
    fundSymbol: 'APF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_apr-26-conventional.pdf p.13',
    series: null,
    aliases: ['Atlas Pension Fund', 'APF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Income Fund',
    fundSymbol: 'AIIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.5',
    series: null,
    aliases: ['Atlas Islamic Income Fund', 'AIIF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Money Market Fund',
    fundSymbol: 'AIMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.6',
    series: null,
    aliases: ['Atlas Islamic Money Market Fund', 'AIMF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Cash Fund',
    fundSymbol: 'AICF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.7',
    series: null,
    aliases: ['Atlas Islamic Cash Fund', 'AICF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Stock Fund',
    fundSymbol: 'AISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.8',
    series: null,
    aliases: ['Atlas Islamic Stock Fund', 'AISF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Benchmark Market Fund',
    fundSymbol: 'AIBMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.9',
    series: null,
    aliases: ['Atlas Islamic Benchmark Market Fund', 'AIBMF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Energy Fund',
    fundSymbol: 'AIEF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.10',
    series: null,
    aliases: ['Atlas Islamic Energy Fund', 'AIEF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Dedicated Stock Fund',
    fundSymbol: 'AIDSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.11',
    series: null,
    aliases: ['Atlas Islamic Dedicated Stock Fund', 'AIDSF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Pension Islamic Fund',
    fundSymbol: 'APIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.13',
    series: null,
    aliases: ['Atlas Pension Islamic Fund', 'APIF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas KPK Islamic Pension Fund',
    fundSymbol: 'AKPKIPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'atlas-asset-management/2026/fmr_may-26-shariah.pdf p.15',
    series: null,
    aliases: ['Atlas KPK Islamic Pension Fund', 'AKPKIPF'],
  },

  // Faysal Asset Management
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Halal Amdani Fund',
    fundSymbol: 'FHAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'faysal-asset-management/2026/FMR-May-2026.pdf p.6',
    series: null,
    aliases: ['Faysal Halal Amdani Fund', 'FHAF'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Cash Fund',
    fundSymbol: 'FICF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'faysal-asset-management/2026/FMR-May-2026.pdf p.7',
    series: null,
    aliases: ['Faysal Islamic Cash Fund', 'FICF'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Savings Growth Fund',
    fundSymbol: 'FISGF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'faysal-asset-management/2026/FMR-May-2026.pdf p.8',
    series: null,
    aliases: ['Faysal Islamic Savings Growth Fund', 'FISGF'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Sovereign Plan-I',
    fundSymbol: 'FISP-I',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'faysal-asset-management/2026/FMR-May-2026.pdf p.12',
    series: null,
    aliases: ['Faysal Islamic Sovereign Plan-I', 'Faysal Islamic Sovereign Plan I', 'FISP-I'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Sovereign Plan-II',
    fundSymbol: 'FISP-II',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'faysal-asset-management/2026/FMR-May-2026.pdf p.13',
    series: null,
    aliases: ['Faysal Islamic Sovereign Plan-II', 'Faysal Islamic Sovereign Plan II', 'FISP-II'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Sovereign Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Faysal Islamic Sovereign Fund'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Stock Fund',
    fundSymbol: 'FISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'faysal-asset-management/2026/FMR-May-2026.pdf p.34',
    series: null,
    aliases: ['Faysal Islamic Stock Fund', 'FISF'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Stock Fund - II',
    fundSymbol: 'FISF-II',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'faysal-asset-management/2026/FMR-May-2026.pdf p.35',
    series: null,
    aliases: ['Faysal Islamic Stock Fund - II', 'Faysal Islamic Stock Fund-II', 'FISF-II'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Money Market Fund',
    fundSymbol: 'FMMF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol FMMF',
    series: null,
    aliases: ['Faysal Money Market Fund', 'FMMF'],
  },

  // First Capital Investments
  {
    amc: 'First Capital Investments',
    fundName: 'First Capital Mutual Fund',
    fundSymbol: 'FCMFB',
    symbolSource: 'PSX_OFFICIAL',
    evidenceRef: 'MUFAP/PSX official symbol FCMFB',
    series: null,
    aliases: ['First Capital Mutual Fund', 'FCMFB', 'FCMF'],
  },

  // HBL Asset Management
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Money Market Fund',
    fundSymbol: 'HBL MMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.6',
    series: null,
    aliases: ['HBL Money Market Fund', 'HBL MMF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Cash Fund',
    fundSymbol: 'HBL-CF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.7',
    series: null,
    aliases: ['HBL Cash Fund', 'HBL-CF', 'HBL CF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Income Fund',
    fundSymbol: 'HBL-IF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.8',
    series: null,
    aliases: ['HBL Income Fund', 'HBL-IF', 'HBL IF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Government Securities Fund',
    fundSymbol: 'HBL-GSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.11',
    series: null,
    aliases: ['HBL Government Securities Fund', 'HBL-GSF', 'HBL GSF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Stock Fund',
    fundSymbol: 'HBL SF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.13',
    series: null,
    aliases: ['HBL Stock Fund', 'HBL SF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Total Treasury Exchange Traded Fund',
    fundSymbol: 'HBLTETF',
    symbolSource: 'PSX_OFFICIAL',
    evidenceRef: 'PSX ticker HBLTETF; FMR code HBL TT ETF in hbl-asset-management/2026/FMR-May-2026.pdf p.21',
    series: null,
    aliases: [
      'HBL Total Treasury Exchange Traded Fund',
      'HBL Total Treasury ETF',
      'HBLTETF',
      'HBL TT ETF',
      'HBL TTETF',
    ],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Islamic Money Market Fund',
    fundSymbol: 'HBL ISMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.30',
    series: null,
    aliases: ['HBL Islamic Money Market Fund', 'HBL ISMMF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Islamic Income Fund',
    fundSymbol: 'HBL-IIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.31',
    series: null,
    aliases: ['HBL Islamic Income Fund', 'HBL-IIF', 'HBL IIF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Islamic Asset Allocation Fund',
    fundSymbol: 'HBL IAAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.32',
    series: null,
    aliases: ['HBL Islamic Asset Allocation Fund', 'HBL IAAF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Islamic Stock Fund',
    fundSymbol: 'HBL ISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.33',
    series: null,
    aliases: ['HBL Islamic Stock Fund', 'HBL ISF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Islamic Equity Fund',
    fundSymbol: 'HBL IEF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'hbl-asset-management/2026/FMR-May-2026.pdf p.34',
    series: null,
    aliases: ['HBL Islamic Equity Fund', 'HBL IEF'],
  },

  // JS Investments
  {
    amc: 'JS Investments',
    fundName: 'JS Cash Fund',
    fundSymbol: 'JSCF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Cash Fund', 'JSCF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Money Market Fund',
    fundSymbol: 'JSMMF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Money Market Fund', 'JSMMF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Income Fund',
    fundSymbol: 'JSIF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Income Fund', 'JSIF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Government Securities Fund',
    fundSymbol: 'JSGSF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Government Securities Fund', 'JSGSF', 'JS GSF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Microfinance Sector Fund',
    fundSymbol: 'JSMFSF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Microfinance Sector Fund', 'JSMFSF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Momentum Factor Exchange Traded Fund',
    fundSymbol: 'JSMFETF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Momentum Factor Exchange Traded Fund', 'JSMFETF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'Unit Trust of Pakistan',
    fundSymbol: 'UTP',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['Unit Trust of Pakistan', 'UTP'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Growth Fund',
    fundSymbol: 'JSGF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Growth Fund', 'JSGF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Large Cap Fund',
    fundSymbol: 'JSLCF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Large Cap Fund', 'JSLCF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Islamic Money Market Fund',
    fundSymbol: 'JSIMMF',
    symbolSource: 'PDF_SYMBOL_TABLE',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.3',
    series: null,
    aliases: ['JS Islamic Money Market Fund', 'JSIMMF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Islamic Income Fund',
    fundSymbol: 'JSIIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.16',
    series: null,
    aliases: ['JS Islamic Income Fund', 'JSIIF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS Islamic Pension Savings Fund',
    fundSymbol: 'JSIPSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.34',
    series: null,
    aliases: ['JS Islamic Pension Savings Fund', 'JSIPSF'],
  },
  {
    amc: 'JS Investments',
    fundName: 'JS KPK Pension Fund',
    fundSymbol: 'JSKPKPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'js-investments/2026/JSIL_FMR_MAY_2026-1.pdf p.35',
    series: null,
    aliases: ['JS KPK Pension Fund', 'JSKPKPF'],
  },

  // Lakson Investments
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Equity Fund',
    fundSymbol: 'LEF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol LEF',
    series: null,
    aliases: ['Lakson Equity Fund', 'LEF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Income Fund',
    fundSymbol: 'LIF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol LIF',
    series: null,
    aliases: ['Lakson Income Fund', 'LIF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Money Market Fund',
    fundSymbol: 'LMMF',
    symbolSource: 'MUFAP_OFFICIAL',
    evidenceRef: 'MUFAP official symbol LMMF',
    series: null,
    aliases: ['Lakson Money Market Fund', 'LMMF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Islamic Money Market Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Lakson Islamic Money Market Fund'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Tactical Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Lakson Tactical Fund'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Islamic Tactical Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Lakson Islamic Tactical Fund'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Asset Allocation Developed Markets Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Lakson Asset Allocation Developed Markets Fund'],
  },

  // MCB Investment Management — Conventional vs Alhamra Islamic series
  {
    amc: 'MCB Investment Management',
    fundName: 'MCB Pakistan Stock Market Fund',
    fundSymbol: 'MCB-PSM',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Conventional-FMR-May-2026.pdf p.3',
    series: 'MCB Conventional',
    aliases: ['MCB Pakistan Stock Market Fund', 'MCB-PSM'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'MCB Cash Management Optimizer',
    fundSymbol: 'MCB-CMOP',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Conventional-FMR-May-2026.pdf p.4',
    series: 'MCB Conventional',
    aliases: ['MCB Cash Management Optimizer', 'MCB-CMOP'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Pakistan Cash Management Fund',
    fundSymbol: 'PCF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Conventional-FMR-May-2026.pdf p.5',
    series: 'MCB Conventional',
    aliases: ['Pakistan Cash Management Fund', 'PCF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'MCB DCF Income Fund',
    fundSymbol: 'MCB-DCFIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Conventional-FMR-May-2026.pdf p.6',
    series: 'MCB Conventional',
    aliases: ['MCB DCF Income Fund', 'MCB-DCFIF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Pakistan Income Fund',
    fundSymbol: 'PIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Conventional-FMR-May-2026.pdf p.7',
    series: 'MCB Conventional',
    aliases: ['Pakistan Income Fund', 'PIF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'MCB Pakistan Sovereign Fund',
    fundSymbol: 'MCB-PSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Conventional-FMR-May-2026.pdf p.8',
    series: 'MCB Conventional',
    aliases: ['MCB Pakistan Sovereign Fund', 'MCB-PSF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Islamic Income Fund',
    fundSymbol: 'ALHIIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Islamic-FMR-May-2026.pdf p.4',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Islamic Income Fund', 'ALHIIF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Daily Dividend Fund',
    fundSymbol: 'ALHDDF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Islamic-FMR-May-2026.pdf p.5',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Daily Dividend Fund', 'ALHDDF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Islamic Money Market Fund',
    fundSymbol: 'ALHIMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Islamic-FMR-May-2026.pdf p.7',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Islamic Money Market Fund', 'ALHIMMF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Cash Management Optimizer',
    fundSymbol: 'ALHCMOP',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Islamic-FMR-May-2026.pdf p.8',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Cash Management Optimizer', 'ALHCMOP'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Islamic Asset Allocation Fund',
    fundSymbol: 'ALHAA',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Islamic-FMR-May-2026.pdf p.10',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Islamic Asset Allocation Fund', 'ALHAA'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Islamic Stock Fund',
    fundSymbol: 'ALHISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'mcb-investment-management/2026/Islamic-FMR-May-2026.pdf p.11',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Islamic Stock Fund', 'ALHISF'],
  },

  // NBP Fund Management
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Government Securities Liquid Fund',
    fundSymbol: 'NGSLF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.6',
    series: null,
    aliases: ['NBP Government Securities Liquid Fund', 'NGSLF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Money Market Fund',
    fundSymbol: 'NMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.7',
    series: null,
    aliases: ['NBP Money Market Fund', 'NMMF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Money Market Liquid Fund',
    fundSymbol: 'NMMLF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.8',
    series: null,
    aliases: ['NBP Money Market Liquid Fund', 'NMMLF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Government Securities Savings Fund',
    fundSymbol: 'NGSSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.9',
    series: null,
    aliases: ['NBP Government Securities Savings Fund', 'NGSSF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Mahana Amdani Fund',
    fundSymbol: 'NMAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.10',
    series: null,
    aliases: ['NBP Mahana Amdani Fund', 'NMAF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Financial Sector Income Fund',
    fundSymbol: 'NFSIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.11',
    series: null,
    aliases: ['NBP Financial Sector Income Fund', 'NFSIF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Financial Sector Income Plus Fund',
    fundSymbol: 'NFSIPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.12',
    series: null,
    aliases: ['NBP Financial Sector Income Plus Fund', 'NFSIPF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Income Opportunity Fund',
    fundSymbol: 'NIOF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.13',
    series: null,
    aliases: ['NBP Income Opportunity Fund', 'NIOF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Savings Fund',
    fundSymbol: 'NBP-SF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.14',
    series: null,
    aliases: ['NBP Savings Fund', 'NBP-SF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Sarmaya Izafa Fund',
    fundSymbol: 'NSIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.15',
    series: null,
    aliases: ['NBP Sarmaya Izafa Fund', 'NSIF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Balanced Fund',
    fundSymbol: 'NBF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.16',
    series: null,
    aliases: ['NBP Balanced Fund', 'NBF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Stock Fund',
    fundSymbol: 'NSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.17',
    series: null,
    aliases: ['NBP Stock Fund', 'NSF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Financial Sector Fund',
    fundSymbol: 'NFSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.18',
    series: null,
    aliases: ['NBP Financial Sector Fund', 'NFSF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Pakistan Growth Exchange Traded Fund',
    fundSymbol: 'NBP-GETF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.19',
    series: null,
    aliases: ['NBP Pakistan Growth Exchange Traded Fund', 'NBP-GETF', 'NBPGETF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NAFA Pension Fund',
    fundSymbol: 'NPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Conventional.pdf p.20',
    series: null,
    aliases: ['NAFA Pension Fund', 'NPF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Daily Dividend Fund',
    fundSymbol: 'NIDDF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.6',
    series: null,
    aliases: ['NBP Islamic Daily Dividend Fund', 'NIDDF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Riba Free Savings Fund',
    fundSymbol: 'NRFSF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.7',
    series: null,
    aliases: ['NBP Riba Free Savings Fund', 'NRFSF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Mahana Amdani Fund',
    fundSymbol: 'NIMAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.8',
    series: null,
    aliases: ['NBP Islamic Mahana Amdani Fund', 'NIMAF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Savings Fund',
    fundSymbol: 'NBP-ISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.9',
    series: null,
    aliases: ['NBP Islamic Savings Fund', 'NBP-ISF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Income Fund',
    fundSymbol: 'NBP-IIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.10',
    series: null,
    aliases: ['NBP Islamic Income Fund', 'NBP-IIF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Money Market Fund',
    fundSymbol: 'NIMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.11',
    series: null,
    aliases: ['NBP Islamic Money Market Fund', 'NIMMF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Sarmaya Izafa Fund',
    fundSymbol: 'NISIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.12',
    series: null,
    aliases: ['NBP Islamic Sarmaya Izafa Fund', 'NISIF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Stock Fund',
    fundSymbol: 'NISF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.13',
    series: null,
    aliases: ['NBP Islamic Stock Fund', 'NISF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Energy Fund',
    fundSymbol: 'NIEF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.14',
    series: null,
    aliases: ['NBP Islamic Energy Fund', 'NIEF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NAFA Islamic Pension Fund',
    fundSymbol: 'NIPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.15',
    series: null,
    aliases: ['NAFA Islamic Pension Fund', 'NIPF'],
  },
  {
    amc: 'NBP Fund Management',
    fundName: 'NBP Islamic Gold Fund',
    fundSymbol: 'NIGF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nbp-fund-management/2026/Complete-FMR-Islamic.pdf p.30',
    series: null,
    aliases: ['NBP Islamic Gold Fund', 'NIGF'],
  },

  // National Investment Trust
  {
    amc: 'National Investment Trust',
    fundName: 'National Investment Unit Trust',
    fundSymbol: 'NI(U)T',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.2',
    series: null,
    aliases: ['National Investment Unit Trust', 'NI(U)T', 'NIUT'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Islamic Equity Fund',
    fundSymbol: 'NIT-IEF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.3',
    series: null,
    aliases: ['NIT Islamic Equity Fund', 'NIT-IEF', 'NIT IEF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Government Bond Fund',
    fundSymbol: 'NIT-GBF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.4',
    series: null,
    aliases: ['NIT Government Bond Fund', 'NIT-GBF', 'NIT GBF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Income Fund',
    fundSymbol: 'NIT-IF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.5',
    series: null,
    aliases: ['NIT Income Fund', 'NIT-IF', 'NIT IF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Islamic Income Fund',
    fundSymbol: 'NIT-IIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.6',
    series: null,
    aliases: ['NIT Islamic Income Fund', 'NIT-IIF', 'NIT IIF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Social Impact Fund',
    fundSymbol: 'NIT-SIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.7',
    series: null,
    aliases: ['NIT Social Impact Fund', 'NIT-SIF', 'NIT SIF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Money Market Fund',
    fundSymbol: 'NIT-MMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.8',
    series: null,
    aliases: ['NIT Money Market Fund', 'NIT-MMF', 'NIT MMF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Islamic Money Market Fund',
    fundSymbol: 'NIT-IMMF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.9',
    series: null,
    aliases: ['NIT Islamic Money Market Fund', 'NIT-IMMF', 'NIT IMMF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Asset Allocation Fund',
    fundSymbol: 'NIT-AAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.10',
    series: null,
    aliases: ['NIT Asset Allocation Fund', 'NIT-AAF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Pakistan Gateway Exchange Traded Fund',
    fundSymbol: 'NIT PGETF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.11',
    series: null,
    aliases: ['NIT Pakistan Gateway Exchange Traded Fund', 'NIT PGETF', 'NIT-PGETF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Pension Fund',
    fundSymbol: 'NIT PF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.12',
    series: null,
    aliases: ['NIT Pension Fund', 'NIT PF', 'NIT-PF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT KP Islamic Pension Fund',
    fundSymbol: 'KP IPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.13',
    series: null,
    aliases: ['NIT KP Islamic Pension Fund', 'KP IPF', 'NIT-KPIPF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT KP Pension Fund',
    fundSymbol: 'NIT KP PF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.14',
    series: null,
    aliases: ['NIT KP Pension Fund', 'NIT KP PF', 'NIT-KPPF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Islamic Pension Fund',
    fundSymbol: 'NIT-IPF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'nit/2026/08FMR - Aug-2026.pdf p.15',
    series: null,
    aliases: ['NIT Islamic Pension Fund', 'NIT-IPF', 'IPF'],
  },

  // Pak Oman Asset Management — Askari vs Pak Oman series
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Askari Cash Fund',
    fundSymbol: 'ACF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.6',
    series: 'Askari',
    aliases: ['Askari Cash Fund', 'ACF'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Pak Oman Advantage Asset Allocation Fund',
    fundSymbol: 'POAAAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.7',
    series: 'Pak Oman',
    aliases: ['Pak Oman Advantage Asset Allocation Fund', 'POAAAF'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Pak Oman Islamic Asset Allocation Fund',
    fundSymbol: 'POIAAF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.8',
    series: 'Pak Oman',
    aliases: ['Pak Oman Islamic Asset Allocation Fund', 'POIAAF'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Pak Oman Advantage Islamic Income Fund',
    fundSymbol: 'POAIIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.9',
    series: 'Pak Oman',
    aliases: ['Pak Oman Advantage Islamic Income Fund', 'POAIIF'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Pak Oman Income Fund',
    fundSymbol: 'POIF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.10',
    series: 'Pak Oman',
    aliases: ['Pak Oman Income Fund', 'POIF'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Askari High Yield Scheme',
    fundSymbol: 'AHYS',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.11',
    series: 'Askari',
    aliases: ['Askari High Yield Scheme', 'AHYS'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Askari Sovereign Yield Enhancer',
    fundSymbol: 'ASYE',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.12',
    series: 'Askari',
    aliases: ['Askari Sovereign Yield Enhancer', 'ASYE'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Pak Oman Daily Dividend Fund',
    fundSymbol: 'PODDF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.13',
    series: 'Pak Oman',
    aliases: ['Pak Oman Daily Dividend Fund', 'PODDF'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Pak Oman Micro Finance Fund',
    fundSymbol: 'POMFF',
    symbolSource: 'PDF_FACTSHEET_EXPLICIT',
    evidenceRef: 'pak-oman-asset-management/2026/FMR-May-2026.pdf p.14',
    series: 'Pak Oman',
    aliases: ['Pak Oman Micro Finance Fund', 'POMFF'],
  },

  // Pak-Qatar Family Takaful (real fund names from FMR-Individual-August-2026.pdf p.6; no ticker codes exist)
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'PIF Aggressive',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['PIF Aggressive'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'PIF Balance',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['PIF Balance'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'PIF Conservative',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['PIF Conservative'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'Secure Wealth',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Secure Wealth'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'Pure Saving',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Pure Saving'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'Mustehkam Munafa',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Mustehkam Munafa'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'Prosperity Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Prosperity Fund'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'Kafalat Pension Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Kafalat Pension Fund'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'Pure Protection Fund',
    fundSymbol: null,
    symbolSource: null,
    evidenceRef: null,
    series: null,
    aliases: ['Pure Protection Fund'],
  },
];

function inferSeries(amc: string, fundName: string, sampleFilename: string | null): string | null {
  const lowerName = fundName.toLowerCase();
  const lowerFile = (sampleFilename ?? '').toLowerCase();

  if (amc === 'UBL Fund Managers') {
    if (
      lowerName.includes('al-ameen') ||
      lowerName.includes('al ameen') ||
      lowerFile.includes('al-ameen') ||
      lowerFile.startsWith('aa-fmr') ||
      lowerFile.includes('islamic') ||
      lowerFile.includes('shariah')
    ) {
      return 'Al-Ameen Islamic';
    }
    return 'UBL Conventional';
  }

  if (amc === '786 Investments') {
    if (lowerName.includes('smart fund') || lowerFile.includes('smartfund')) {
      return '786 Smart Fund';
    }
    return '786 IMMF';
  }

  if (amc === 'MCB Investment Management') {
    if (
      lowerName.includes('alhamra') ||
      lowerFile.includes('shariah') ||
      lowerFile.includes('islamic')
    ) {
      return 'Alhamra Islamic';
    }
    return 'MCB Conventional';
  }

  if (amc === 'Pak Oman Asset Management') {
    if (lowerName.startsWith('askari')) {
      return 'Askari';
    }
    return 'Pak Oman';
  }

  return null;
}

function dedupeAliases(aliases: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of aliases) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = normalizeAliasKey(trimmed);
    if (key.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(trimmed);
  }
  return unique;
}

function buildFundEntityId(amc: string, fundName: string, fundSymbol: string | null): string {
  if (fundSymbol !== null) {
    return `FUND:${amc}:${fundSymbol}`;
  }
  return `FUND:${amc}:NAME:${normalizeAliasKey(fundName).replace(/\s+/g, '-')}`;
}

/**
 * Pure builder combining official curated seeds with optional clean corpus observations.
 * Never invents synthetic fund symbols: unprovenanced funds retain fundSymbol = null.
 */
export function buildCorpusAliasCatalog(
  observations: readonly CorpusFundObservation[],
  observedAmcs: readonly string[],
  generatedAt: string = new Date().toISOString(),
): CorpusAliasCatalog {
  const entities: CanonicalEntity[] = [];
  const amcSet = new Set<string>(observedAmcs);

  const amcSeedByName = new Map<string, AmcSeed>();
  for (const seed of AMC_SEEDS) {
    amcSeedByName.set(seed.amc, seed);
    amcSet.add(seed.amc);
  }

  for (const amc of Array.from(amcSet).sort()) {
    const seed = amcSeedByName.get(amc);
    const aliases = dedupeAliases(seed ? seed.aliases : [amc]);
    entities.push({
      id: `AMC:${amc}`,
      kind: 'AMC',
      amc,
      fundName: null,
      fundSymbol: null,
      symbolSource: null,
      evidenceRef: null,
      series: null,
      aliases,
    });
  }

  const seriesEntities = [...SERIES_SEEDS].sort((a, b) =>
    `${a.amc}:${a.series}`.localeCompare(`${b.amc}:${b.series}`),
  );
  for (const seed of seriesEntities) {
    entities.push({
      id: `SERIES:${seed.amc}:${seed.series}`,
      kind: 'SERIES',
      amc: seed.amc,
      fundName: null,
      fundSymbol: null,
      symbolSource: null,
      evidenceRef: null,
      series: seed.series,
      aliases: dedupeAliases(seed.aliases),
    });
  }

  const fundByKey = new Map<
    string,
    {
      amc: string;
      fundName: string;
      fundSymbol: string | null;
      symbolSource: SymbolSource | null;
      evidenceRef: string | null;
      series: string | null;
      aliases: string[];
    }
  >();
  const takenSymbolsByAmc = new Map<string, Set<string>>();

  const markSymbolTaken = (amc: string, symbol: string): void => {
    let set = takenSymbolsByAmc.get(amc);
    if (!set) {
      set = new Set<string>();
      takenSymbolsByAmc.set(amc, set);
    }
    set.add(symbol.toLowerCase());
  };

  for (const seed of CURATED_FUND_SEEDS) {
    const normName = normalizeAliasKey(seed.fundName);
    const compositeKey = `${seed.amc}::${normName}`;
    fundByKey.set(compositeKey, {
      amc: seed.amc,
      fundName: seed.fundName,
      fundSymbol: seed.fundSymbol,
      symbolSource: seed.symbolSource,
      evidenceRef: seed.evidenceRef,
      series: seed.series,
      aliases: [...seed.aliases],
    });
    if (seed.fundSymbol !== null) {
      markSymbolTaken(seed.amc, seed.fundSymbol);
    }
  }

  const curatedAliasToKey = new Map<string, string>();
  for (const [compositeKey, entry] of fundByKey.entries()) {
    for (const alias of entry.aliases) {
      const norm = normalizeAliasKey(alias);
      if (norm.length > 0) {
        curatedAliasToKey.set(`${entry.amc}::${norm}`, compositeKey);
      }
    }
  }

  const sortedObservations = [...observations].sort(
    (a, b) =>
      a.amc.localeCompare(b.amc) ||
      b.chunkCount - a.chunkCount ||
      a.fundName.localeCompare(b.fundName),
  );

  for (const obs of sortedObservations) {
    const cleaned = cleanCorpusFundHeading(obs.amc, obs.fundName);
    if (cleaned === null) {
      continue;
    }

    const { cleanName, symbol: extractedSymbol } = extractParentheticalSymbol(cleaned);
    const normClean = normalizeAliasKey(cleanName);
    if (normClean.length === 0) {
      continue;
    }

    const existingKey = curatedAliasToKey.get(`${obs.amc}::${normClean}`);
    if (existingKey !== undefined) {
      const existing = fundByKey.get(existingKey)!;
      existing.aliases.push(cleanName);
      continue;
    }

    const compositeKey = `${obs.amc}::${normClean}`;
    const existing = fundByKey.get(compositeKey);
    if (existing !== undefined) {
      existing.aliases.push(cleanName);
      continue;
    }

    // Keep clean corpus-observed funds with >= 2 chunks or an explicit official parenthetical ticker.
    if (obs.chunkCount < 2 && extractedSymbol === null) {
      continue;
    }

    const taken = takenSymbolsByAmc.get(obs.amc);
    const hasUniqueExplicitSymbol =
      extractedSymbol !== null && (taken === undefined || !taken.has(extractedSymbol.toLowerCase()));

    const finalSymbol = hasUniqueExplicitSymbol ? extractedSymbol : null;
    const symbolSource: SymbolSource | null = hasUniqueExplicitSymbol
      ? 'PDF_FACTSHEET_EXPLICIT'
      : null;
    const evidenceRef: string | null = hasUniqueExplicitSymbol
      ? (obs.sampleFilename ?? 'corpus-factsheet-heading')
      : null;

    if (finalSymbol !== null) {
      markSymbolTaken(obs.amc, finalSymbol);
    }

    const series = inferSeries(obs.amc, cleanName, obs.sampleFilename);
    const aliases = finalSymbol !== null ? [cleanName, finalSymbol] : [cleanName];

    fundByKey.set(compositeKey, {
      amc: obs.amc,
      fundName: cleanName,
      fundSymbol: finalSymbol,
      symbolSource,
      evidenceRef,
      series,
      aliases,
    });
    curatedAliasToKey.set(compositeKey, compositeKey);
  }

  const fundEntries = Array.from(fundByKey.values()).sort((a, b) =>
    `${a.amc}:${a.fundSymbol ?? a.fundName}`.localeCompare(
      `${b.amc}:${b.fundSymbol ?? b.fundName}`,
    ),
  );

  let verifiedSymbolCount = 0;
  let symbollessFundCount = 0;

  for (const entry of fundEntries) {
    if (entry.fundSymbol !== null) {
      verifiedSymbolCount++;
    } else {
      symbollessFundCount++;
    }

    const baseAliases =
      entry.fundSymbol !== null
        ? [entry.fundName, entry.fundSymbol, ...entry.aliases]
        : [entry.fundName, ...entry.aliases];

    entities.push({
      id: buildFundEntityId(entry.amc, entry.fundName, entry.fundSymbol),
      kind: 'FUND',
      amc: entry.amc,
      fundName: entry.fundName,
      fundSymbol: entry.fundSymbol,
      symbolSource: entry.symbolSource,
      evidenceRef: entry.evidenceRef,
      series: entry.series,
      aliases: dedupeAliases(baseAliases),
    });
  }

  const catalog: CorpusAliasCatalog = {
    version: 1,
    generatedAt,
    sourceSummary: {
      amcCount: amcSet.size,
      seriesCount: seriesEntities.length,
      fundCount: fundEntries.length,
      verifiedSymbolCount,
      symbollessFundCount,
    },
    entities,
  };

  return CorpusAliasCatalogSchema.parse(catalog);
}
