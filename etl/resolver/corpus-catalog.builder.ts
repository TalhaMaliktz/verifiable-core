import {
  CanonicalEntity,
  CorpusAliasCatalog,
  CorpusAliasCatalogSchema,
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
  readonly fundSymbol: string;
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
    aliases: ['Pak-Qatar Family Takaful', 'Pak Qatar Takaful', 'Pak Qatar', 'PQFT'],
  },
  {
    amc: 'UBL Fund Managers',
    aliases: ['UBL Fund Managers', 'UBL Funds', 'UBL AMC', 'UBL'],
  },
];

const SERIES_SEEDS: readonly SeriesSeed[] = [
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
 * Curated fund seed table grounded in live PostgreSQL DocumentChunk rows across all 18 AMCs.
 * Covers flagship symbols, multi-series assignments, and AMCs whose PDF headers omit fund titles.
 */
const CURATED_FUND_SEEDS: readonly CuratedFundSeed[] = [
  // 786 Investments (2 distinct series: IMMF vs Smart Fund)
  {
    amc: '786 Investments',
    fundName: '786 Islamic Money Market Fund',
    fundSymbol: 'IMMF',
    series: '786 IMMF',
    aliases: [
      '786 Islamic Money Market Fund',
      'IMMF',
      '786 IMMF',
      '786-IMMF',
      '786-FMR-IMMF',
    ],
  },
  {
    amc: '786 Investments',
    fundName: '786 Smart Fund',
    fundSymbol: '786SF',
    series: '786 Smart Fund',
    aliases: [
      '786 Smart Fund',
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
    series: null,
    aliases: ['Meezan Islamic Fund', 'MIF', 'meezan islamic'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Al Meezan Mutual Fund',
    fundSymbol: 'AMMF',
    series: null,
    aliases: ['Al Meezan Mutual Fund', 'AMMF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Cash Fund',
    fundSymbol: 'MCF',
    series: null,
    aliases: ['Meezan Cash Fund', 'MCF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Sovereign Fund',
    fundSymbol: 'MSF',
    series: null,
    aliases: ['Meezan Sovereign Fund', 'MSF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Islamic Income Fund',
    fundSymbol: 'MIIF',
    series: null,
    aliases: ['Meezan Islamic Income Fund', 'MIIF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Balanced Fund',
    fundSymbol: 'MBF',
    series: null,
    aliases: ['Meezan Balanced Fund', 'MBF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Asset Allocation Fund',
    fundSymbol: 'MAAF',
    series: null,
    aliases: ['Meezan Asset Allocation Fund', 'MAAF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Energy Fund',
    fundSymbol: 'MEF',
    series: null,
    aliases: ['Meezan Energy Fund', 'MEF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Gold Fund',
    fundSymbol: 'MGF',
    series: null,
    aliases: ['Meezan Gold Fund', 'MGF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'KSE - Meezan Index Fund',
    fundSymbol: 'KMIF',
    series: null,
    aliases: ['KSE - Meezan Index Fund', 'KSE Meezan Index Fund', 'KMIF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Pakistan Exchange Traded Fund',
    fundSymbol: 'MZNP-ETF',
    series: null,
    aliases: ['Meezan Pakistan Exchange Traded Fund', 'Meezan Pakistan ETF', 'MZNP-ETF', 'MZNPETF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Rozana Amdani Fund',
    fundSymbol: 'MRAF',
    series: null,
    aliases: ['Meezan Rozana Amdani Fund', 'MRAF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Dedicated Equity Fund',
    fundSymbol: 'MDEF',
    series: null,
    aliases: ['Meezan Dedicated Equity Fund', 'MDEF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Tahaffuz Pension Fund',
    fundSymbol: 'MTPF',
    series: null,
    aliases: ['Meezan Tahaffuz Pension Fund', 'MTPF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Financial Planning Fund of Funds',
    fundSymbol: 'MFPF',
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
    series: null,
    aliases: ['Meezan Strategic Allocation Fund', 'MSAF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Capital Secure Plan - I',
    fundSymbol: 'MCSP-I',
    series: null,
    aliases: ['Meezan Capital Secure Plan - I', 'Meezan Capital Secure Plan I', 'MCSP-I'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Daily Income Plan I',
    fundSymbol: 'MDIP-I',
    series: null,
    aliases: ['Meezan Daily Income Plan I', 'MDIP-I'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Islamic Asaan Cash Fund',
    fundSymbol: 'MIACF',
    series: null,
    aliases: ['Meezan Islamic Asaan Cash Fund', 'MIACF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Dividend Yield Plan',
    fundSymbol: 'MDYP',
    series: null,
    aliases: ['Meezan Dividend Yield Plan', 'MDYP'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Mahana Munafa Plan',
    fundSymbol: 'MMMP',
    series: null,
    aliases: ['Meezan Mahana Munafa Plan', 'MMMP'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Sehl Account Plan',
    fundSymbol: 'MSAP',
    series: null,
    aliases: ['Meezan Sehl Account Plan', 'MSAP'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Munafa Plan I',
    fundSymbol: 'MMP-I',
    series: null,
    aliases: ['Meezan Munafa Plan I', 'MeezanMunafa Plan I', 'MMP-I'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan GOKP Pension Fund',
    fundSymbol: 'MGOKPPF',
    series: null,
    aliases: ['Meezan GOKP Pension Fund', 'MGOKPPF'],
  },
  {
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Government Securities Plan-I',
    fundSymbol: 'MGSP-I',
    series: null,
    aliases: ['Meezan Government Securities Plan-I', 'MGSP-I'],
  },

  // UBL Fund Managers — UBL Conventional series
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Cash Fund',
    fundSymbol: 'UCF',
    series: 'UBL Conventional',
    aliases: ['UBL Cash Fund', 'UCF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Liquidity Plus Fund',
    fundSymbol: 'ULPF',
    series: 'UBL Conventional',
    aliases: ['UBL Liquidity Plus Fund', 'ULPF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Liquidity Fund',
    fundSymbol: 'ULF',
    series: 'UBL Conventional',
    aliases: ['UBL Liquidity Fund', 'ULF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Money Market Fund',
    fundSymbol: 'UMMF',
    series: 'UBL Conventional',
    aliases: ['UBL Money Market Fund', 'UMMF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Government Securities Fund',
    fundSymbol: 'UGSF',
    series: 'UBL Conventional',
    aliases: ['UBL Government Securities Fund', 'UGSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Growth and Income Fund',
    fundSymbol: 'UGIF',
    series: 'UBL Conventional',
    aliases: ['UBL Growth and Income Fund', 'UGIF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Income Opportunity Fund',
    fundSymbol: 'UIOF',
    series: 'UBL Conventional',
    aliases: ['UBL Income Opportunity Fund', 'UIOF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Asset Allocation Fund',
    fundSymbol: 'UAAF',
    series: 'UBL Conventional',
    aliases: ['UBL Asset Allocation Fund', 'UAAF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Stock Advantage Fund',
    fundSymbol: 'USF',
    series: 'UBL Conventional',
    aliases: ['UBL Stock Advantage Fund', 'USF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Financial Sector Fund',
    fundSymbol: 'UFSF',
    series: 'UBL Conventional',
    aliases: ['UBL Financial Sector Fund', 'UFSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Pakistan Enterprise Exchange Traded Fund',
    fundSymbol: 'UBLP-ETF',
    series: 'UBL Conventional',
    aliases: ['UBL Pakistan Enterprise Exchange Traded Fund', 'UBL Enterprise ETF', 'UBLP-ETF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Retirement Savings Fund',
    fundSymbol: 'URSF',
    series: 'UBL Conventional',
    aliases: ['UBL Retirement Savings Fund', 'URSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Dedicated Equity Fund',
    fundSymbol: 'UDEF',
    series: 'UBL Conventional',
    aliases: ['UBL Dedicated Equity Fund', 'UDEF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Special Savings Fund',
    fundSymbol: 'USSF',
    series: 'UBL Conventional',
    aliases: ['UBL Special Savings Fund', 'USSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'UBL Fixed Return Fund',
    fundSymbol: 'UFRF',
    series: 'UBL Conventional',
    aliases: ['UBL Fixed Return Fund', 'UFRF'],
  },

  // UBL Fund Managers — Al-Ameen Islamic series (tickers AICF/AISF/AIIF/AIEF intentionally collide with Atlas)
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Cash Fund',
    fundSymbol: 'AICF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Cash Fund', 'AICF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Cash Plan-I',
    fundSymbol: 'AICP-I',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Cash Plan-I', 'AICP-I'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Sovereign Fund',
    fundSymbol: 'AISF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Sovereign Fund', 'AISF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Income Fund',
    fundSymbol: 'AIIF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Income Fund', 'Al Ameen Islamic Income Fund', 'AIIF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Aggressive Income Fund',
    fundSymbol: 'AIAIF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Aggressive Income Fund', 'AIAIF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Asset Allocation Fund',
    fundSymbol: 'AIAAF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Asset Allocation Fund', 'AIAAF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Shariah Stock Fund',
    fundSymbol: 'ASSF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Shariah Stock Fund', 'ASSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Energy Fund',
    fundSymbol: 'AIEF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Energy Fund', 'AIEF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Dedicated Equity Fund',
    fundSymbol: 'AIDEF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Dedicated Equity Fund', 'AIDEF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Retirement Savings Fund',
    fundSymbol: 'AIRSF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Retirement Savings Fund', 'AIRSF'],
  },
  {
    amc: 'UBL Fund Managers',
    fundName: 'Al-Ameen Islamic Fixed Return Fund',
    fundSymbol: 'AIFRF',
    series: 'Al-Ameen Islamic',
    aliases: ['Al-Ameen Islamic Fixed Return Fund', 'Al Ameen Islamic Fixed Return Fund', 'AIFRF'],
  },

  // ABL Asset Management
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Cash Fund',
    fundSymbol: 'ABLCF',
    series: null,
    aliases: ['ABL Cash Fund', 'ABLCF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Cash Fund',
    fundSymbol: 'ABLICF',
    series: null,
    aliases: ['ABL Islamic Cash Fund', 'ABLICF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Income Fund',
    fundSymbol: 'ABLIF',
    series: null,
    aliases: ['ABL Income Fund', 'ABLIF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Income Fund',
    fundSymbol: 'ABLIIF',
    series: null,
    aliases: ['ABL Islamic Income Fund', 'ABLIIF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Government Securities Fund',
    fundSymbol: 'ABLGSF',
    series: null,
    aliases: ['ABL Government Securities Fund', 'ABLGSF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Stock Fund',
    fundSymbol: 'ABLISF',
    series: null,
    aliases: ['ABL Islamic Stock Fund', 'ABLISF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Dedicated Stock Fund',
    fundSymbol: 'ABLIDSF',
    series: null,
    aliases: ['ABL Islamic Dedicated Stock Fund', 'ABLIDSF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'ABL Islamic Asset Allocation Fund',
    fundSymbol: 'ABLIAAF',
    series: null,
    aliases: ['ABL Islamic Asset Allocation Fund', 'ABLIAAF'],
  },
  {
    amc: 'ABL Asset Management',
    fundName: 'Allied Finergy Fund',
    fundSymbol: 'AFF',
    series: null,
    aliases: ['Allied Finergy Fund', 'AFF'],
  },

  // AKD Investment Management (verbatim headings read from PostgreSQL p2-p10)
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Opportunity Fund',
    fundSymbol: 'AKDOF',
    series: null,
    aliases: ['AKD Opportunity Fund', 'AKDOF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'Golden Arrow Stock Fund',
    fundSymbol: 'GASF',
    series: null,
    aliases: ['Golden Arrow Stock Fund', 'GASF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Index Tracker Fund',
    fundSymbol: 'AKDITF',
    series: null,
    aliases: ['AKD Index Tracker Fund', 'AKDITF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Islamic Stock Fund',
    fundSymbol: 'AKDISF',
    series: null,
    aliases: ['AKD Islamic Stock Fund', 'AKDISF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Cash Fund',
    fundSymbol: 'AKDCF',
    series: null,
    aliases: ['AKD Cash Fund', 'AKDCF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Aggressive Income Fund',
    fundSymbol: 'AKDAIF',
    series: null,
    aliases: ['AKD Aggressive Income Fund', 'AKDAIF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Islamic Income Fund',
    fundSymbol: 'AKDIIF',
    series: null,
    aliases: ['AKD Islamic Income Fund', 'AKDIIF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Islamic Cash Fund',
    fundSymbol: 'AKDICF',
    series: null,
    aliases: ['AKD Islamic Cash Fund', 'AKD Islamic Daily Dividend Fund', 'AKDICF'],
  },
  {
    amc: 'AKD Investment Management',
    fundName: 'AKD Alpha Income Fund',
    fundSymbol: 'AKDALIF',
    series: null,
    aliases: ['AKD Alpha Income Fund', 'AKDALIF'],
  },

  // AL Habib Asset Management (verbatim headings read from PostgreSQL p4-p31)
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Cash Fund',
    fundSymbol: 'AHCF',
    series: null,
    aliases: ['AL Habib Cash Fund', 'AHCF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Stock Fund',
    fundSymbol: 'AHSF',
    series: null,
    aliases: ['AL Habib Stock Fund', 'AHSF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Government Securities Fund',
    fundSymbol: 'AHGSF',
    series: null,
    aliases: ['AL Habib Government Securities Fund', 'AL Habib Government Securities', 'AHGSF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Asset Allocation Fund',
    fundSymbol: 'AHAAF',
    series: null,
    aliases: ['AL Habib Asset Allocation Fund', 'AHAAF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Cash Fund',
    fundSymbol: 'AHICF',
    series: null,
    aliases: ['AL Habib Islamic Cash Fund', 'AHICF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Money Market Fund',
    fundSymbol: 'AHIMMF',
    series: null,
    aliases: ['AL Habib Islamic Money Market Fund', 'AL Habib Islamic Money Market', 'AHIMMF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Income Fund',
    fundSymbol: 'AHIIF',
    series: null,
    aliases: ['AL Habib Islamic Income Fund', 'AHIIF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Savings Fund',
    fundSymbol: 'AHISF',
    series: null,
    aliases: ['AL Habib Islamic Savings Fund', 'AHISF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Stock Fund',
    fundSymbol: 'AHISKF',
    series: null,
    aliases: ['AL Habib Islamic Stock Fund', 'AHISKF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic Pension Fund',
    fundSymbol: 'AHIPF',
    series: null,
    aliases: ['AL Habib Islamic Pension Fund', 'AHIPF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib GoKP Pension Fund',
    fundSymbol: 'AHGOKPPF',
    series: null,
    aliases: ['AL Habib GoKP Pension Fund', 'AHGOKPPF'],
  },
  {
    amc: 'AL Habib Asset Management',
    fundName: 'AL Habib Islamic GoKP Pension Fund',
    fundSymbol: 'AHIGOKPPF',
    series: null,
    aliases: [
      'AL Habib Islamic GoKP Pension Fund',
      'AL Habib Islamic GoKP Pension',
      'AHIGOKPPF',
    ],
  },

  // Alfalah Asset Management
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Alpha Fund',
    fundSymbol: 'AGHPAF',
    series: null,
    aliases: ['Alfalah GHP Alpha Fund', 'Alfalah Alpha Fund', 'AGHPAF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Cash Fund',
    fundSymbol: 'AGHPCF',
    series: null,
    aliases: ['Alfalah GHP Cash Fund', 'AGHPCF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Money Market Fund',
    fundSymbol: 'AGHPMMF',
    series: null,
    aliases: ['Alfalah GHP Money Market Fund', 'AGHPMMF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Stock Fund',
    fundSymbol: 'AGHPSF',
    series: null,
    aliases: ['Alfalah GHP Stock Fund', 'AGHPSF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah GHP Islamic Stock Fund',
    fundSymbol: 'AGHPISF',
    series: null,
    aliases: ['Alfalah GHP Islamic Stock Fund', 'AGHPISF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah Islamic Money Market Fund',
    fundSymbol: 'ALFIMMF',
    series: null,
    aliases: ['Alfalah Islamic Money Market Fund', 'ALFIMMF'],
  },
  {
    amc: 'Alfalah Asset Management',
    fundName: 'Alfalah Islamic Rozana Amdani Fund',
    fundSymbol: 'AIRAF',
    series: null,
    aliases: ['Alfalah Islamic Rozana Amdani Fund', 'AIRAF'],
  },

  // Atlas Asset Management (official parenthetical tickers in corpus)
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Income Fund',
    fundSymbol: 'AIF',
    series: null,
    aliases: ['Atlas Income Fund', 'AIF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Cash Fund',
    fundSymbol: 'AICF',
    series: null,
    aliases: ['Atlas Islamic Cash Fund', 'AICF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Stock Fund',
    fundSymbol: 'AISF',
    series: null,
    aliases: ['Atlas Islamic Stock Fund', 'AISF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Income Fund',
    fundSymbol: 'AIIF',
    series: null,
    aliases: ['Atlas Islamic Income Fund', 'AIIF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Energy Fund',
    fundSymbol: 'AIEF',
    series: null,
    aliases: ['Atlas Islamic Energy Fund', 'AIEF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Money Market Fund',
    fundSymbol: 'AMF',
    series: null,
    aliases: ['Atlas Money Market Fund', 'AMF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Stock Market Fund',
    fundSymbol: 'ASMF',
    series: null,
    aliases: ['Atlas Stock Market Fund', 'ASMF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Sovereign Fund',
    fundSymbol: 'ASF',
    series: null,
    aliases: ['Atlas Sovereign Fund', 'ASF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Liquid Fund',
    fundSymbol: 'ALF',
    series: null,
    aliases: ['Atlas Liquid Fund', 'ALF'],
  },
  {
    amc: 'Atlas Asset Management',
    fundName: 'Atlas Islamic Money Market Fund',
    fundSymbol: 'AIMF',
    series: null,
    aliases: ['Atlas Islamic Money Market Fund', 'AIMF'],
  },

  // Faysal Asset Management
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Cash Fund',
    fundSymbol: 'FICF',
    series: null,
    aliases: ['Faysal Islamic Cash Fund', 'FICF'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Halal Amdani Fund',
    fundSymbol: 'FHAF',
    series: null,
    aliases: ['Faysal Halal Amdani Fund', 'FHAF'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Sovereign Fund',
    fundSymbol: 'FISF',
    series: null,
    aliases: ['Faysal Islamic Sovereign Fund', 'FISF'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Islamic Stock Fund',
    fundSymbol: 'FISKF',
    series: null,
    aliases: ['Faysal Islamic Stock Fund', 'FISKF'],
  },
  {
    amc: 'Faysal Asset Management',
    fundName: 'Faysal Money Market Fund',
    fundSymbol: 'FMMF',
    series: null,
    aliases: ['Faysal Money Market Fund', 'FMMF'],
  },

  // First Capital Investments
  {
    amc: 'First Capital Investments',
    fundName: 'First Capital Mutual Fund',
    fundSymbol: 'FCMF',
    series: null,
    aliases: ['First Capital Mutual Fund', 'FCMF'],
  },

  // HBL Asset Management
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Cash Fund',
    fundSymbol: 'HBLCF',
    series: null,
    aliases: ['HBL Cash Fund', 'HBLCF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Money Market Fund',
    fundSymbol: 'HBLMMF',
    series: null,
    aliases: ['HBL Money Market Fund', 'HBLMMF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Islamic Money Market Fund',
    fundSymbol: 'HBLIMMF',
    series: null,
    aliases: ['HBL Islamic Money Market Fund', 'HBLIMMF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Stock Fund',
    fundSymbol: 'HBLSF',
    series: null,
    aliases: ['HBL Stock Fund', 'HBLSF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Islamic Stock Fund',
    fundSymbol: 'HBLISF',
    series: null,
    aliases: ['HBL Islamic Stock Fund', 'HBLISF'],
  },
  {
    amc: 'HBL Asset Management',
    fundName: 'HBL Total Treasury Exchange Traded Fund',
    fundSymbol: 'HBLTETF',
    series: null,
    aliases: ['HBL Total Treasury Exchange Traded Fund', 'HBL Total Treasury ETF', 'HBLTETF'],
  },

  // Lakson Investments
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Equity Fund',
    fundSymbol: 'LEF',
    series: null,
    aliases: ['Lakson Equity Fund', 'LEF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Income Fund',
    fundSymbol: 'LIF',
    series: null,
    aliases: ['Lakson Income Fund', 'LIF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Money Market Fund',
    fundSymbol: 'LMMF',
    series: null,
    aliases: ['Lakson Money Market Fund', 'LMMF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Islamic Money Market Fund',
    fundSymbol: 'LIMMF',
    series: null,
    aliases: ['Lakson Islamic Money Market Fund', 'LIMMF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Tactical Fund',
    fundSymbol: 'LTF',
    series: null,
    aliases: ['Lakson Tactical Fund', 'LTF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Islamic Tactical Fund',
    fundSymbol: 'LITF',
    series: null,
    aliases: ['Lakson Islamic Tactical Fund', 'LITF'],
  },
  {
    amc: 'Lakson Investments',
    fundName: 'Lakson Asset Allocation Developed Markets Fund',
    fundSymbol: 'LAADMF',
    series: null,
    aliases: ['Lakson Asset Allocation Developed Markets Fund', 'LAADMF'],
  },

  // MCB Investment Management — Conventional vs Alhamra Islamic series
  {
    amc: 'MCB Investment Management',
    fundName: 'MCB Cash Management Optimizer',
    fundSymbol: 'MCBCMO',
    series: 'MCB Conventional',
    aliases: ['MCB Cash Management Optimizer', 'MCBCMO'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'MCB Pakistan Stock Market Fund',
    fundSymbol: 'MCBPSM',
    series: 'MCB Conventional',
    aliases: ['MCB Pakistan Stock Market Fund', 'MCBPSM'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'MCB DCF Income Fund',
    fundSymbol: 'MCBDCF',
    series: 'MCB Conventional',
    aliases: ['MCB DCF Income Fund', 'MCBDCF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Pakistan Cash Management Fund',
    fundSymbol: 'PCMF',
    series: 'MCB Conventional',
    aliases: ['Pakistan Cash Management Fund', 'PCMF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Pakistan Income Fund',
    fundSymbol: 'PIF',
    series: 'MCB Conventional',
    aliases: ['Pakistan Income Fund', 'PIF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Islamic Money Market Fund',
    fundSymbol: 'ALHIMMF',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Islamic Money Market Fund', 'ALHIMMF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Islamic Stock Fund',
    fundSymbol: 'ALHISF',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Islamic Stock Fund', 'ALHISF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Islamic Income Fund',
    fundSymbol: 'ALHIIF',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Islamic Income Fund', 'ALHIIF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Daily Dividend Fund',
    fundSymbol: 'ALHDDF',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Daily Dividend Fund', 'ALHDDF'],
  },
  {
    amc: 'MCB Investment Management',
    fundName: 'Alhamra Cash Management Optimizer',
    fundSymbol: 'ALHCMO',
    series: 'Alhamra Islamic',
    aliases: ['Alhamra Cash Management Optimizer', 'ALHCMO'],
  },

  // National Investment Trust (verbatim tickers from PostgreSQL p2-p15)
  {
    amc: 'National Investment Trust',
    fundName: 'National Investment Unit Trust',
    fundSymbol: 'NI(U)T',
    series: null,
    aliases: ['National Investment Unit Trust', 'NI(U)T', 'NIUT'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Government Bond Fund',
    fundSymbol: 'NIT-GBF',
    series: null,
    aliases: ['NIT Government Bond Fund', 'NIT-GBF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Income Fund',
    fundSymbol: 'NIT-IF',
    series: null,
    aliases: ['NIT Income Fund', 'NIT-IF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Islamic Income Fund',
    fundSymbol: 'NIT-IIF',
    series: null,
    aliases: ['NIT Islamic Income Fund', 'NIT-IIF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Social Impact Fund',
    fundSymbol: 'NIT-SIF',
    series: null,
    aliases: ['NIT Social Impact Fund', 'NIT-SIF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Money Market Fund',
    fundSymbol: 'NIT-MMF',
    series: null,
    aliases: ['NIT Money Market Fund', 'NIT-MMF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Islamic Money Market Fund',
    fundSymbol: 'NIT-IMMF',
    series: null,
    aliases: ['NIT Islamic Money Market Fund', 'NIT-IMMF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Asset Allocation Fund',
    fundSymbol: 'NIT-AAF',
    series: null,
    aliases: ['NIT Asset Allocation Fund', 'NIT-AAF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Pension Fund',
    fundSymbol: 'NIT-PF',
    series: null,
    aliases: ['NIT Pension Fund', 'NIT-PF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT Islamic Pension Fund',
    fundSymbol: 'NIT-IPF',
    series: null,
    aliases: ['NIT Islamic Pension Fund', 'NIT-IPF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT KP Pension Fund',
    fundSymbol: 'NIT-KPPF',
    series: null,
    aliases: ['NIT KP Pension Fund', 'NIT-KPPF'],
  },
  {
    amc: 'National Investment Trust',
    fundName: 'NIT KP Islamic Pension Fund',
    fundSymbol: 'NIT-KPIPF',
    series: null,
    aliases: ['NIT KP Islamic Pension Fund', 'NIT-KPIPF'],
  },

  // Pak Oman Asset Management — Askari vs Pak Oman series
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Askari Cash Fund',
    fundSymbol: 'ACF',
    series: 'Askari',
    aliases: ['Askari Cash Fund', 'ACF'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Askari High Yield Scheme',
    fundSymbol: 'AHYS',
    series: 'Askari',
    aliases: ['Askari High Yield Scheme', 'AHYS'],
  },
  {
    amc: 'Pak Oman Asset Management',
    fundName: 'Askari Sovereign Yield Enhancer',
    fundSymbol: 'ASYE',
    series: 'Askari',
    aliases: ['Askari Sovereign Yield Enhancer', 'ASYE'],
  },

  // Pak-Qatar Family Takaful (fund names observed in PostgreSQL)
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'Pure Protection Fund 507',
    fundSymbol: 'PQFT-PPF507',
    series: null,
    aliases: ['Pure Protection Fund 507', 'PQFT-PPF507'],
  },
  {
    amc: 'Pak-Qatar Family Takaful',
    fundName: 'Pure Protection Fund 510',
    fundSymbol: 'PQFT-PPF510',
    series: null,
    aliases: ['Pure Protection Fund 510', 'PQFT-PPF510'],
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
      lowerFile.startsWith('aa-fmr')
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
    if (lowerName.includes('alhamra') || lowerFile.includes('shariah') || lowerFile.includes('islamic')) {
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

const STOPWORDS = new Set(['of', 'and', 'the', 'for', 'in', 'to', 'an', 'a']);

function generateDeterministicSymbol(fundName: string, takenInAmc: Set<string>): string {
  const normalized = normalizeAliasKey(fundName);
  const words = normalized.split(' ').filter((w) => w.length > 0 && !STOPWORDS.has(w));
  const parts: string[] = [];

  for (const word of words) {
    if (/^\d+$/.test(word)) {
      parts.push(word);
    } else if (/^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv|xvi|xvii|xviii|xix|xx)$/i.test(word)) {
      parts.push(word.toUpperCase());
    } else {
      parts.push(word[0].toUpperCase());
    }
  }

  let base = parts.join('').slice(0, 12);
  if (base.length < 2) {
    base = normalized.replace(/\s+/g, '').toUpperCase().slice(0, 8) || 'FUND';
  }

  let candidate = base;
  let suffix = 2;
  while (takenInAmc.has(candidate.toLowerCase())) {
    candidate = `${base}${suffix}`;
    suffix++;
  }
  return candidate;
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

/**
 * Pure builder combining observed PostgreSQL AMC/fund rows with curated tickers and multi-series
 * metadata into a schema-validated CorpusAliasCatalog.
 */
export function buildCorpusAliasCatalog(
  observations: readonly CorpusFundObservation[],
  observedAmcs: readonly string[],
  generatedAt: string = new Date().toISOString(),
): CorpusAliasCatalog {
  const entities: CanonicalEntity[] = [];
  const amcSet = new Set<string>(observedAmcs);

  // 1. Register every observed AMC (and fail loudly if an unexpected AMC lacks a seed or keep it cleanly).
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
      series: null,
      aliases,
    });
  }

  // 2. Register explicit multi-series families so sibling fund families never conflate.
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
      series: seed.series,
      aliases: dedupeAliases(seed.aliases),
    });
  }

  // 3. Seed curated fund entries keyed by (amc, normalizedFundName).
  const fundByKey = new Map<string, {
    amc: string;
    fundName: string;
    fundSymbol: string;
    series: string | null;
    aliases: string[];
  }>();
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
      series: seed.series,
      aliases: [...seed.aliases],
    });
    markSymbolTaken(seed.amc, seed.fundSymbol);
  }

  // Build quick alias lookup for curated funds inside each AMC so corpus variants merge cleanly.
  const curatedAliasToKey = new Map<string, string>();
  for (const [compositeKey, entry] of fundByKey.entries()) {
    for (const alias of entry.aliases) {
      const norm = normalizeAliasKey(alias);
      if (norm.length > 0) {
        curatedAliasToKey.set(`${entry.amc}::${norm}`, compositeKey);
      }
    }
  }

  // 4. Fold live PostgreSQL fund_name observations into curated or auto-derived FUND entities.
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
      if (extractedSymbol !== null) {
        existing.aliases.push(extractedSymbol);
      }
      continue;
    }

    const compositeKey = `${obs.amc}::${normClean}`;
    const existing = fundByKey.get(compositeKey);
    if (existing !== undefined) {
      existing.aliases.push(cleanName);
      if (extractedSymbol !== null) {
        existing.aliases.push(extractedSymbol);
      }
      continue;
    }

    // Keep clean corpus-observed funds with >= 2 chunks or an official parenthetical ticker.
    if (obs.chunkCount < 2 && extractedSymbol === null) {
      continue;
    }

    let taken = takenSymbolsByAmc.get(obs.amc);
    if (!taken) {
      taken = new Set<string>();
      takenSymbolsByAmc.set(obs.amc, taken);
    }

    const finalSymbol =
      extractedSymbol !== null && !taken.has(extractedSymbol.toLowerCase())
        ? extractedSymbol
        : generateDeterministicSymbol(cleanName, taken);
    markSymbolTaken(obs.amc, finalSymbol);

    const series = inferSeries(obs.amc, cleanName, obs.sampleFilename);
    const aliases = extractedSymbol !== null ? [cleanName, extractedSymbol] : [cleanName];

    fundByKey.set(compositeKey, {
      amc: obs.amc,
      fundName: cleanName,
      fundSymbol: finalSymbol,
      series,
      aliases,
    });
    curatedAliasToKey.set(compositeKey, compositeKey);
  }

  const fundEntries = Array.from(fundByKey.values()).sort((a, b) =>
    `${a.amc}:${a.fundSymbol}`.localeCompare(`${b.amc}:${b.fundSymbol}`),
  );

  for (const entry of fundEntries) {
    entities.push({
      id: `FUND:${entry.amc}:${entry.fundSymbol}`,
      kind: 'FUND',
      amc: entry.amc,
      fundName: entry.fundName,
      fundSymbol: entry.fundSymbol,
      series: entry.series,
      aliases: dedupeAliases([entry.fundName, entry.fundSymbol, ...entry.aliases]),
    });
  }

  const catalog: CorpusAliasCatalog = {
    version: 1,
    generatedAt,
    sourceSummary: {
      amcCount: amcSet.size,
      seriesCount: seriesEntities.length,
      fundCount: fundEntries.length,
    },
    entities,
  };

  return CorpusAliasCatalogSchema.parse(catalog);
}
