import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseReportPeriod, parseReportPeriodFromText } from '../manifest/report-period';
import { extractDocument } from './document-extractor';
import { ExtractedPage, TextToken } from './extractor.schema';
import { splitPageIntoPanels } from './layout-splitter';
import { classifyPage } from './page-classifier';
import { streamPdfPages } from './pdf-coordinates';
import {
  detectCustomHeading,
  groupPanelIntoVisualLines,
  mapFactsheetPanelsToOutputs,
} from './row-mapper';

function makeToken(
  text: string,
  x: number,
  y: number,
  width = text.length * 5,
  height = 8,
  fontName = 'Calibri',
  isBold = false,
): TextToken {
  return { text, x, y, width, height, fontName, isBold };
}

describe('MF-WP08 Phase 2 — 18-AMC regression suite', () => {
  test('1. Al Meezan: stitches 36pt+19.9pt multi-line title and skips running banner', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'Al Meezan Investment Management',
      reportPeriod: '2025-01',
      sourceFile: 'al-meezan/2025/FMR-January-2025.pdf',
      sourceSha256: '1'.repeat(64),
      pageNumber: 8,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 900,
          tokens: [
            makeToken("Fund Manager's Report - January 2025 | IN TOUCH MONTHLY", 27, 1153, 400, 7.9),
            makeToken('Al Meezan', 27, 1111, 200, 36, 'Calibri-Bold', true),
            makeToken('Mutual Fund', 27, 1085, 160, 19.9, 'Calibri-Bold', true),
          ],
        },
        {
          panelIndex: 1,
          role: 'COLUMN',
          xMin: 0,
          xMax: 463,
          tokens: [
            makeToken('Fund Details', 27, 946, 80, 13, 'Calibri-Bold', true),
            makeToken('Launch Date 13-Jul-1995', 27, 889, 130, 10),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('Al Meezan Mutual Fund');
  });

  test('2. UBL: excludes disclaimer fragments and benchmark rows in horizontal performance tables', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'UBL Fund Managers',
      reportPeriod: '2025-04',
      sourceFile: 'ubl/2025/FMR-April-2025.pdf',
      sourceSha256: '2'.repeat(64),
      pageNumber: 10,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [
            makeToken('construed as a solicitation, recommendation or an offer', 24, 790, 260, 6),
            makeToken('UBL Cash Fund', 28, 754, 120, 16.8, 'Arial-BoldMT', true),
          ],
        },
        {
          panelIndex: 1,
          role: 'COLUMN',
          xMin: 0,
          xMax: 300,
          tokens: [
            makeToken('Fund Performance', 24, 682, 90, 9, 'Arial-BoldMT', true),
            makeToken('1M 3M 6M FYTD', 24, 668, 120, 7),
            makeToken('KSE-100 (1.50%) 2.00% 3.00% 10.00%', 24, 654, 180, 7),
            makeToken('UCF (0.50%) 3.20% 5.40% 14.10%', 24, 640, 180, 7),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('UBL Cash Fund');
    expect(result.metrics.find((m) => m.metricKey === 'return_1m_percent')?.numericValue).toBe(-0.5);
  });

  test('3. ABL: parses compact DEC23 filename and stitches PLAN-1 with Managed under parent fund', () => {
    expect(parseReportPeriod('ABL_FMR_DEC23-Conventional.pdf', 2024)).toBe('2023-12');
    const result = mapFactsheetPanelsToOutputs({
      amc: 'ABL Asset Management',
      reportPeriod: '2023-12',
      sourceFile: 'abl/2024/ABL_FMR_DEC23-Conventional.pdf',
      sourceSha256: '3'.repeat(64),
      pageNumber: 10,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 595,
          tokens: [
            makeToken('PLAN-1', 521, 797, 30, 7),
            makeToken('(Managed under', 491, 788, 50, 7.5),
            makeToken('IN FOCUS', 34, 784, 140, 35, 'Arial-BoldMT', true),
            makeToken('ABL Financial Sector Fund)', 474, 780, 84, 7.5),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('ABL Financial Sector Fund - PLAN-1');

    const dateOnlyNav = mapFactsheetPanelsToOutputs({
      amc: 'ABL Asset Management',
      reportPeriod: '2023-12',
      sourceFile: 'abl/2024/ABL_FMR_DEC23-Conventional.pdf',
      sourceSha256: '3'.repeat(64),
      pageNumber: 10,
      panels: [
        {
          panelIndex: 0,
          role: 'COLUMN',
          xMin: 0,
          xMax: 300,
          tokens: [
            makeToken('Fund Information', 20, 700, 90, 9, 'Arial-BoldMT', true),
            makeToken('NAV as at December 31, 2023', 20, 680, 150, 7),
          ],
        },
      ],
    });
    expect(dateOnlyNav.metrics.find((m) => m.metricKey === 'nav_pkr')).toBeUndefined();
  });

  test('4. MCB: skips Management Fee cap and captures actual fee plus date-matched allocation column', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'MCB Investment Management',
      reportPeriod: '2024-02',
      sourceFile: 'mcb/2024/FMR-FEBRUARY-2024-SHARIAH.pdf',
      sourceSha256: '4'.repeat(64),
      pageNumber: 13,
      panels: [
        {
          panelIndex: 0,
          role: 'COLUMN',
          xMin: 0,
          xMax: 260,
          tokens: [
            makeToken('General Information', 20, 700, 90, 9, 'Arial-BoldMT', true),
            makeToken('Management Fee Up to 4.0% per annum of gross earnings', 20, 684, 210, 7),
            makeToken('[Actual rate of Management Fee:0.2%]', 20, 670, 180, 7),
            makeToken('Asset Allocation (%age of Total Assets) Jan-24 Feb-24', 20, 640, 220, 7, 'Arial-BoldMT', true),
            makeToken('Cash 12.0% 15.5%', 20, 628, 120, 7),
          ],
        },
      ],
    });
    expect(
      result.metrics.find((m) => m.metricKey === 'management_fee_percent')?.numericValue,
    ).toBeCloseTo(0.2);
    expect(
      result.metrics.find((m) => m.metricKey === 'asset_allocation_cash')?.numericValue,
    ).toBeCloseTo(15.5);
  });

  test('5. Faysal: blocks FEL/BEL of NAV load line from overriding real NAV per unit', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'Faysal Asset Management',
      reportPeriod: '2026-05',
      sourceFile: 'faysal/2026/FMR-May-2026.pdf',
      sourceSha256: '5'.repeat(64),
      pageNumber: 6,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 595,
          tokens: [makeToken('Faysal Halal Amdani Fund', 24, 788, 220, 30, 'Arial-BoldMT', true)],
        },
        {
          panelIndex: 1,
          role: 'COLUMN',
          xMin: 0,
          xMax: 290,
          tokens: [
            makeToken('FUND INFORMATION', 24, 755, 100, 9, 'Arial-BoldMT', true),
            makeToken('FEL up to 2% of NAV(Actual...) & BEL 0%', 24, 620, 190, 7),
            makeToken('NAV Per Unit (PKR) 104.2500', 24, 526, 150, 7),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('Faysal Halal Amdani Fund');
    expect(result.metrics.find((m) => m.metricKey === 'nav_pkr')?.numericValue).toBeCloseTo(104.25);
  });

  test('6. NIT: converts Bln fund size to PKR million and finds fund title in Panel 1', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'National Investment Trust',
      reportPeriod: '2025-01',
      sourceFile: 'nit/2025/01FMR - January-2025.pdf',
      sourceSha256: '6'.repeat(64),
      pageNumber: 11,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [makeToken('FUND MANAGER REPORT - January 2025', 24, 705, 180, 6.4)],
        },
        {
          panelIndex: 1,
          role: 'COLUMN',
          xMin: 0,
          xMax: 263,
          tokens: [
            makeToken('NIT - Pakistan Gateway Exchange Traded Fund', 24, 624, 210, 7, 'Arial-BoldMT', true),
            makeToken("Fund's Information", 24, 600, 90, 7, 'Arial-BoldMT', true),
            makeToken('Net Assets Rs. 2.95 Bln', 24, 585, 120, 7),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('NIT - Pakistan Gateway Exchange Traded Fund');
    expect(
      result.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue,
    ).toBeCloseTo(2950);
  });

  test('7. AL Habib: skips banner and standalone ticker when inferring fund name', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'AL Habib Asset Management',
      reportPeriod: '2026-08',
      sourceFile: 'al-habib/2026/fmr_2026_aug.pdf',
      sourceSha256: '7'.repeat(64),
      pageNumber: 5,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [
            makeToken('FUND MANAGER’S REPORT', 24, 809, 200, 21, 'Arial-BoldMT', true),
            makeToken('August 2026', 24, 788, 100, 16),
            makeToken('AL Habib Money Market Fund', 24, 742, 260, 32, 'Arial-BoldMT', true),
            makeToken('(AHMMF)', 24, 705, 90, 32, 'Arial-BoldMT', true),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('AL Habib Money Market Fund');
  });

  test('8. AKD: scales raw PKR Net Assets to millions and keeps commentary pages with complaint footers', () => {
    const commentaryPage: ExtractedPage = {
      pageNumber: 2,
      width: 612,
      height: 792,
      tokens: [
        makeToken('Economic & Markets Review', 24, 760, 180, 12, 'Arial-BoldMT', true),
        ...Array.from({ length: 18 }, (_, i) =>
          makeToken(`Inflation CPI and SBP policy rate update line ${i}.`, 24, 730 - i * 16),
        ),
        makeToken('Dispute Resolution / Complaint Handling Mechanism', 24, 60, 260, 6),
      ],
    };
    expect(classifyPage(commentaryPage).category).toBe('MARKET_COMMENTARY');

    const result = mapFactsheetPanelsToOutputs({
      amc: 'AKD Investment Management',
      reportPeriod: '2026-05',
      sourceFile: 'akd/2026/AKDIMLFMRMAY2026.pdf',
      sourceSha256: '8'.repeat(64),
      pageNumber: 4,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [makeToken('AKD Index Tracker Fund', 12, 725, 180, 12, 'Arial-BoldMT', true)],
        },
        {
          panelIndex: 1,
          role: 'COLUMN',
          xMin: 0,
          xMax: 268,
          tokens: [
            makeToken('Fund Information', 12, 673, 80, 7, 'Arial-BoldMT', true),
            makeToken('Net Assets (PKR) 2,060,658,054', 12, 610, 140, 7),
            makeToken('NAV (PKR) 42.0842', 12, 601, 120, 7),
          ],
        },
      ],
    });
    expect(
      result.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue,
    ).toBeCloseTo(2060.6581, 3);
  });

  test('9. HBL: skips date-only line and boilerplate comments header', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'HBL Asset Management',
      reportPeriod: '2026-05',
      sourceFile: 'hbl/2026/FMR-May-2026.pdf',
      sourceSha256: '9'.repeat(64),
      pageNumber: 6,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [
            makeToken('May 2026', 24, 827, 80, 17.2),
            makeToken('HBL Money Market Fund', 24, 820, 220, 17.2, 'Arial-BoldMT', true),
            makeToken("FUND MANAGER'S COMMENTS", 24, 763, 180, 8.2, 'Arial-BoldMT', true),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('HBL Money Market Fund');
  });

  test('10. JS Investments: classifies Available Collective Schemes table with Prinicpal typo as MULTI_FUND_TABLE', () => {
    const page: ExtractedPage = {
      pageNumber: 2,
      width: 612,
      height: 792,
      tokens: [
        makeToken('Available Collective Schemes / Investment Plans', 24, 700, 250, 11),
        makeToken('Risk of Prinicpal Erosion', 350, 700, 150, 11),
        ...Array.from({ length: 16 }, (_, i) =>
          makeToken(`JS Plan ${i + 1} Low Risk 10.50%`, 24, 660 - i * 16),
        ),
      ],
    };
    expect(classifyPage(page).category).toBe('MULTI_FUND_TABLE');
  });

  test('11. Pak-Qatar: extracts explicit Fund Name row and scales raw PKR Fund Size', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'Pak-Qatar Family Takaful',
      reportPeriod: '2026-08',
      sourceFile: 'pak-qatar/2026/FMR-Individual-August-2026.pdf',
      sourceSha256: 'a'.repeat(64),
      pageNumber: 13,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [
            makeToken('Investment Objective', 24, 693, 120, 13, 'Arial-BoldMT', true),
            makeToken("Managers' Comment", 24, 633, 120, 13, 'Arial-BoldMT', true),
          ],
        },
        {
          panelIndex: 1,
          role: 'COLUMN',
          xMin: 0,
          xMax: 295,
          tokens: [
            makeToken('Fund Information', 24, 589, 100, 13, 'Arial-BoldMT', true),
            makeToken('Fund Name Prosperity Fund', 24, 562, 130, 8),
            makeToken('Fund Size (PKR) 2,634,929,093', 24, 530, 150, 8),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('Prosperity Fund');
    expect(
      result.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue,
    ).toBeCloseTo(2634.9291, 3);
  });

  test('12. Pak Oman: blocks narrative prose inside ASSET_ALLOCATION and HEADER', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'Pak Oman Asset Management',
      reportPeriod: '2026-05',
      sourceFile: 'pak-oman/2026/FMR-May-2026.pdf',
      sourceSha256: 'b'.repeat(64),
      pageNumber: 6,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [
            makeToken('Askari Cash Fund (ACF)', 24, 749, 160, 14, 'Arial-BoldMT', true),
            makeToken('Asset Allocation (% of Total Assets)', 24, 707, 160, 8),
            makeToken('In the month of May 2026, ACF posted a return of 9.45%', 24, 687, 250, 9),
          ],
        },
      ],
    });
    expect(result.metrics).toHaveLength(0);
  });

  test('13. NBP: infers period from cover text, parses accounting parentheses, and blocks NAV prose', () => {
    expect(parseReportPeriodFromText('DEC-2024 FUND MANAGER REPORT Rated AM1')).toBe('2024-12');
    const result = mapFactsheetPanelsToOutputs({
      amc: 'NBP Fund Management',
      reportPeriod: '2024-01',
      sourceFile: 'nbp/2024/FMR-January-2024-Conventional.pdf',
      sourceSha256: 'c'.repeat(64),
      pageNumber: 17,
      panels: [
        {
          panelIndex: 0,
          role: 'COLUMN',
          xMin: 0,
          xMax: 300,
          tokens: [
            makeToken('NBP BALANCED FUND (NBF) NBP FUNDS', 20, 760, 220, 12, 'Arial-BoldMT', true),
            makeToken('NPF Equity Sub-fund unit price increased by 0.02% compared with 0.8%', 20, 730, 260, 7),
            makeToken('Performance', 20, 700, 80, 9, 'Arial-BoldMT', true),
            makeToken('1M 3M 6M', 20, 685, 80, 7),
            makeToken('NBF (6.53%) (0.30%) 4.20%', 20, 670, 140, 7),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('NBP BALANCED FUND (NBF)');
    expect(result.metrics.find((m) => m.metricKey === 'nav_pkr')).toBeUndefined();
    expect(result.metrics.find((m) => m.metricKey === 'return_1m_percent')?.numericValue).toBe(-6.53);
  });

  test('14. Alfalah: strips smaller trailing AMC rating metadata from mixed-size title line', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'Alfalah Asset Management',
      reportPeriod: '2026-04',
      sourceFile: 'alfalah/2026/Conventional Fund Manager Report – April 2026.pdf',
      sourceSha256: 'd'.repeat(64),
      pageNumber: 6,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [
            makeToken('Fund Managers’ Report April-2026', 24, 827, 150, 8.8),
            makeToken('Alfalah GHP Money Market Fund', 24, 810, 220, 17.6, 'Arial-BoldMT', true),
            makeToken('AMC rating: “AM1” by PACRA 29-August-25', 300, 810, 180, 7.5),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('Alfalah GHP Money Market Fund');
  });

  test('15. First Capital: strips MUFAP Recommended Format suffix from fund name', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'First Capital Investments',
      reportPeriod: '2026-04',
      sourceFile: 'first-capital/2026/Fund-Manager-Report-April-2026.pdf',
      sourceSha256: 'e'.repeat(64),
      pageNumber: 3,
      panels: [
        {
          panelIndex: 0,
          role: 'FULL_WIDTH_TOP',
          xMin: 0,
          xMax: 612,
          tokens: [
            makeToken('First Capital Mutual Fund MUFAP’s Recommended Format', 24, 780, 320, 14, 'Arial-BoldMT', true),
          ],
        },
      ],
    });
    expect(result.fundName).toBe('First Capital Mutual Fund');
  });

  test('16. 786 Investments: converts WAM in months to days and filters non-rating CREDIT_QUALITY prose', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: '786 Investments',
      reportPeriod: '2025-10',
      sourceFile: '786/2025/786-FMR-IMMF-Oct-2025.pdf',
      sourceSha256: 'f'.repeat(64),
      pageNumber: 1,
      panels: [
        {
          panelIndex: 0,
          role: 'COLUMN',
          xMin: 0,
          xMax: 300,
          tokens: [
            makeToken('Fund Statistics', 24, 600, 90, 9, 'Arial-BoldMT', true),
            makeToken('WAM 3 months', 24, 585, 80, 7),
            makeToken('Asset Allocation (Credit Quality)', 24, 555, 140, 8, 'Arial-BoldMT', true),
            makeToken('AA+ 80.50%', 24, 540, 70, 7),
            makeToken('Load and Contingent Load up to 2.00%', 24, 525, 180, 7),
          ],
        },
      ],
    });
    expect(result.metrics.find((m) => m.metricKey === 'wam_days')?.numericValue).toBe(90);
    expect(result.metrics.find((m) => m.metricKey === 'credit_quality_aa_plus')?.numericValue).toBe(
      80.5,
    );
    expect(
      result.metrics.find((m) => m.metricKey.includes('load_and_contingent')),
    ).toBeUndefined();
  });

  test('17. Atlas: extracts Sharpe Ratio (3-Year) value instead of the 3-year qualifier', () => {
    const result = mapFactsheetPanelsToOutputs({
      amc: 'Atlas Asset Management',
      reportPeriod: '2026-04',
      sourceFile: 'atlas/2026/fmr_apr-26-conventional.pdf',
      sourceSha256: '0'.repeat(64),
      pageNumber: 5,
      panels: [
        {
          panelIndex: 0,
          role: 'COLUMN',
          xMin: 0,
          xMax: 300,
          tokens: [
            makeToken('Risk Measures', 24, 600, 90, 9, 'Arial-BoldMT', true),
            makeToken('Sharpe Ratio (3-Year) 1.24', 24, 585, 120, 7),
          ],
        },
      ],
    });
    expect(result.metrics.find((m) => m.metricKey === 'sharpe_ratio')?.numericValue).toBeCloseTo(1.24);
  });

  test('18. Lakson: preserves horizontal spacing proportionally and routes corrupt glyphs to SCANNED_IMAGE', () => {
    const corruptPage: ExtractedPage = {
      pageNumber: 4,
      width: 612,
      height: 792,
      tokens: Array.from({ length: 20 }, (_, i) =>
        makeToken('\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD', 24, 700 - i * 16),
      ),
    };
    expect(classifyPage(corruptPage).category).toBe('SCANNED_IMAGE');

    const lines = groupPanelIntoVisualLines([
      makeToken('Asset', 20, 700, 20, 8),
      makeToken('Allocation', 41.8, 700, 35, 8),
    ]);
    expect(lines[0].text).toBe('Asset Allocation');
  });

  test('layout-splitter keeps both-column top headings split and segments horizontal mixed-zone bands', () => {
    const tokens: TextToken[] = [
      makeToken('FULL WIDTH TOP BANNER TABLE SUMMARY ACROSS ENTIRE PAGE', 20, 760, 520, 10),
    ];
    for (let i = 0; i < 12; i++) {
      const y = 700 - i * 14;
      tokens.push(makeToken(`LeftCol ${i}`, 24, y, 80, 7));
      tokens.push(makeToken(`Value ${i}`, 120, y, 60, 7));
      tokens.push(makeToken(`RightCol ${i}`, 330, y, 80, 7));
      tokens.push(makeToken(`${i}.5%`, 440, y, 40, 7));
    }
    tokens.push(makeToken('MID PAGE FULL WIDTH PERFORMANCE TABLE ACROSS CENTER GUTTER', 20, 480, 520, 8));
    const banded = splitPageIntoPanels({ pageNumber: 5, width: 612, height: 792, tokens });
    expect(banded.splitXs.length).toBeGreaterThanOrEqual(1);
    expect(banded.panels.some((p) => p.role === 'COLUMN')).toBe(true);
  });

  const corpusRoot = path.resolve(process.cwd(), 'test-assets/mutual-fund-corpus');
  const hasCorpus = fs.existsSync(corpusRoot);
  const runCorpusSmoke = hasCorpus ? test : test.skip;

  runCorpusSmoke(
    'real corpus smoke: verifies key failing PDFs when test-assets/mutual-fund-corpus exists locally',
    async () => {
      const readOne = async (rel: string, pageNumber: number) => {
        const full = path.join(corpusRoot, rel);
        for await (const page of streamPdfPages(full, { startPage: pageNumber, endPage: pageNumber })) {
          return page;
        }
        throw new Error(`Missing page ${pageNumber} in ${rel}`);
      };

      const meezan = await readOne('al-meezan-investment-management/2025/FMR-January-2025.pdf', 8);
      const meezanMapped = mapFactsheetPanelsToOutputs({
        amc: 'Al Meezan Investment Management',
        reportPeriod: '2025-01',
        sourceFile: 'al-meezan-investment-management/2025/FMR-January-2025.pdf',
        sourceSha256: '1'.repeat(64),
        pageNumber: 8,
        panels: splitPageIntoPanels(meezan).panels,
      });
      expect(meezanMapped.fundName).toBe('Al Meezan Mutual Fund');

      const mcb4 = await readOne('mcb-investment-management/2024/FMR-FEBRUARY-2024-SHARIAH.pdf', 4);
      const mcb4Mapped = mapFactsheetPanelsToOutputs({
        amc: 'MCB Investment Management',
        reportPeriod: '2024-02',
        sourceFile: 'mcb-investment-management/2024/FMR-FEBRUARY-2024-SHARIAH.pdf',
        sourceSha256: '2'.repeat(64),
        pageNumber: 4,
        panels: splitPageIntoPanels(mcb4).panels,
      });
      expect(mcb4Mapped.fundName).toBe('Alhamra Daily Dividend Fund');

      const nit11 = await readOne('nit/2025/01FMR - January-2025.pdf', 11);
      const nit11Mapped = mapFactsheetPanelsToOutputs({
        amc: 'National Investment Trust',
        reportPeriod: '2025-01',
        sourceFile: 'nit/2025/01FMR - January-2025.pdf',
        sourceSha256: '3'.repeat(64),
        pageNumber: 11,
        panels: splitPageIntoPanels(nit11).panels,
      });
      expect(nit11Mapped.fundName).toContain('Pakistan Gateway Exchange Traded Fund');

      const pakQatar13 = await readOne(
        'pak-qatar-family-takaful/2026/FMR-Individual-August-2026.pdf',
        13,
      );
      const pqMapped = mapFactsheetPanelsToOutputs({
        amc: 'Pak-Qatar Family Takaful',
        reportPeriod: '2026-08',
        sourceFile: 'pak-qatar-family-takaful/2026/FMR-Individual-August-2026.pdf',
        sourceSha256: '4'.repeat(64),
        pageNumber: 13,
        panels: splitPageIntoPanels(pakQatar13).panels,
      });
      expect(pqMapped.fundName).toBe('Prosperity Fund');
      expect(
        pqMapped.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue,
      ).toBeCloseTo(2634.9291, 2);

      const akd4 = await readOne('akd-investment-management/2026/AKDIMLFMRMAY2026.pdf', 4);
      const akdMapped = mapFactsheetPanelsToOutputs({
        amc: 'AKD Investment Management',
        reportPeriod: '2026-05',
        sourceFile: 'akd-investment-management/2026/AKDIMLFMRMAY2026.pdf',
        sourceSha256: '5'.repeat(64),
        pageNumber: 4,
        panels: splitPageIntoPanels(akd4).panels,
      });
      expect(akdMapped.fundName).toBe('AKD Index Tracker Fund');
      expect(
        akdMapped.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue,
      ).toBeCloseTo(2060.6581, 2);

      const faysal6 = await readOne('faysal-asset-management/2026/FMR-May-2026.pdf', 6);
      const faysalMapped = mapFactsheetPanelsToOutputs({
        amc: 'Faysal Asset Management',
        reportPeriod: '2026-05',
        sourceFile: 'faysal-asset-management/2026/FMR-May-2026.pdf',
        sourceSha256: '6'.repeat(64),
        pageNumber: 6,
        panels: splitPageIntoPanels(faysal6).panels,
      });
      expect(faysalMapped.fundName).toBe('Faysal Halal Amdani Fund');
      const faysalNav = faysalMapped.metrics.find((m) => m.metricKey === 'nav_pkr')?.numericValue;
      expect(faysalNav === undefined || faysalNav === null || faysalNav >= 1).toBe(true);

      const abl10 = await readOne('abl-asset-management/2024/ABL_FMR_DEC23-Conventional.pdf', 10);
      const ablMapped = mapFactsheetPanelsToOutputs({
        amc: 'ABL Asset Management',
        reportPeriod: '2023-12',
        sourceFile: 'abl-asset-management/2024/ABL_FMR_DEC23-Conventional.pdf',
        sourceSha256: '7'.repeat(64),
        pageNumber: 10,
        panels: splitPageIntoPanels(abl10).panels,
      });
      expect(ablMapped.fundName).toBe('ABL Financial Sector Fund - PLAN-1');

      const js2 = await readOne('js-investments/2026/JSIL_FMR_MAY_2026-1.pdf', 2);
      expect(classifyPage(js2).category).not.toBe('FUND_FACTSHEET');

      const nbpPath = path.join(
        corpusRoot,
        'nbp-fund-management/2025/Complete-FMR-Conventional-1.pdf',
      );
      const nbpGen = extractDocument(
        {
          rowNumber: 1,
          amc: 'NBP Fund Management',
          year: 2025,
          filename: 'Complete-FMR-Conventional-1.pdf',
          source_url: 'https://www.nbpfunds.com/Complete-FMR-Conventional-1.pdf',
          local_path: 'nbp-fund-management/2025/Complete-FMR-Conventional-1.pdf',
          absolutePath: nbpPath,
          bytes: 1000,
          sha256: '8'.repeat(64),
          http_status: '200',
          downloaded_at: '2026-10-02T00:00:00Z',
          reportPeriod: null,
        },
        { maxPages: 2 },
      );
      let nbpSummaryPeriod: string | null = null;
      while (true) {
        const step = await nbpGen.next();
        if (step.done) {
          nbpSummaryPeriod = step.value.reportPeriod;
          break;
        }
      }
      expect(nbpSummaryPeriod).toBe('2024-12');
    },
    30000,
  );

  describe('Phase 4 pre-ingestion surgical hardening regressions', () => {
    test('ignores bold key-value rows and date headers inside metric sections while keeping SHARIAH heading', () => {
      const boldKvLine = groupPanelIntoVisualLines([
        makeToken('Risk Profile', 24, 620, 50, 8, 'Arial-BoldMT', true),
        makeToken('Low', 120, 620, 20, 8, 'ArialMT', false),
      ])[0];
      const dateHeaderLine = groupPanelIntoVisualLines([
        makeToken('Jan-24', 320, 580, 30, 8, 'Arial-BoldMT', true),
        makeToken('Dec-23', 360, 580, 30, 8, 'Arial-BoldMT', true),
      ])[0];
      const shariahLine = groupPanelIntoVisualLines([
        makeToken('SHARIAH COMPLIANCE SCREENING', 24, 540, 180, 10, 'Helvetica-Bold', true),
      ])[0];

      expect(
        detectCustomHeading(boldKvLine, 8, { kind: 'CANONICAL', section: 'FUND_INFO' }),
      ).toBeNull();
      expect(
        detectCustomHeading(dateHeaderLine, 8, { kind: 'CANONICAL', section: 'ASSET_ALLOCATION' }),
      ).toBeNull();
      expect(
        detectCustomHeading(shariahLine, 8, { kind: 'CANONICAL', section: 'ASSET_ALLOCATION' }),
      ).toBe('SHARIAH COMPLIANCE SCREENING');
    });

    test('maps canonical heading variants and scales Fund Size (PKR) below 1M to PKR million', () => {
      const result = mapFactsheetPanelsToOutputs({
        amc: 'Test AMC',
        reportPeriod: '2025-10',
        sourceFile: 'test/2025/FMR-Oct-2025.pdf',
        sourceSha256: '9'.repeat(64),
        pageNumber: 14,
        panels: [
          {
            panelIndex: 0,
            role: 'COLUMN',
            xMin: 0,
            xMax: 300,
            tokens: [
              makeToken('Prosperity Fund', 24, 720, 110, 14, 'Arial-BoldMT', true),
              makeToken('Basic Information', 24, 680, 90, 9, 'Arial-BoldMT', true),
              makeToken('Fund Size (PKR) 679,435', 24, 665, 110, 8),
              makeToken("Fund's Basic Information", 24, 640, 110, 9, 'Arial-BoldMT', true),
              makeToken('F U N D F A C T S', 24, 610, 110, 9, 'Arial-BoldMT', true),
              makeToken('General Inform ation', 24, 580, 110, 9, 'Arial-BoldMT', true),
            ],
          },
        ],
      });

      expect(result.chunk.sections).toContain('FUND_INFO');
      expect(result.customHeadings).not.toContain('Basic Information');
      expect(result.customHeadings).not.toContain("Fund's Basic Information");
      expect(result.customHeadings).not.toContain('F U N D F A C T S');
      expect(result.customHeadings).not.toContain('General Inform ation');
      expect(
        result.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue,
      ).toBeCloseTo(0.6794, 4);
    });

    test('infers fundName from narrative subject or chart ticker when banner title is a raster image', () => {
      const narrative = mapFactsheetPanelsToOutputs({
        amc: 'HBL Asset Management',
        reportPeriod: '2024-01',
        sourceFile: 'hbl/2024/FMR-January-2024.pdf',
        sourceSha256: 'a'.repeat(64),
        pageNumber: 8,
        panels: [
          {
            panelIndex: 0,
            role: 'FULL_WIDTH_TOP',
            xMin: 0,
            xMax: 612,
            tokens: [
              makeToken('JANUARY, 2024', 450, 818, 90, 16, 'Arial-BoldMT', true),
              makeToken('INVESTMENT OBJECTIVE', 34, 785, 100, 9, 'Arial-BoldMT', true),
              makeToken("FUND MANAGER'S COMMENTS", 34, 744, 130, 9, 'Arial-BoldMT', true),
              makeToken(
                'HBL Income Fund earned an annualized return of 20.81% during the month.',
                34,
                734,
                280,
                8,
              ),
            ],
          },
        ],
      });
      expect(narrative.fundName).toBe('HBL Income Fund');

      const ticker = mapFactsheetPanelsToOutputs({
        amc: 'National Investment Trust',
        reportPeriod: '2025-01',
        sourceFile: 'nit/2025/01FMR - January-2025.pdf',
        sourceSha256: 'b'.repeat(64),
        pageNumber: 2,
        panels: [
          {
            panelIndex: 0,
            role: 'COLUMN',
            xMin: 0,
            xMax: 300,
            tokens: [
              makeToken('FUND MANAGER REPORT - JANUARY 25', 24, 715, 160, 7.7),
              makeToken('NI(U)T VS KSE-100', 24, 654, 110, 6.4, 'Arial-BoldMT', true),
            ],
          },
        ],
      });
      expect(ticker.fundName).toBe('NI(U)T');
    });

    test('classifies singular Risk Profile table and UBL disclaimer-only page out of FUND_FACTSHEET', () => {
      const singularRiskPage: ExtractedPage = {
        pageNumber: 2,
        width: 842,
        height: 1190,
        tokens: [
          makeToken('Risk Profile of Collective Investment Scheme / Plans', 40, 1100, 300, 18),
          makeToken('Fund Name Symbol Funds Category', 40, 1020, 220, 12),
          makeToken('Risk Profile Risk of Principal Erosion', 450, 1020, 220, 12),
          ...Array.from({ length: 18 }, (_, i) =>
            makeToken(`Meezan Fund ${i + 1} High High`, 40, 960 - i * 25),
          ),
        ],
      };
      expect(['MULTI_FUND_TABLE', 'BOILERPLATE']).toContain(
        classifyPage(singularRiskPage).category,
      );

      const ublDisclaimerPage: ExtractedPage = {
        pageNumber: 30,
        width: 595,
        height: 842,
        tokens: [
          makeToken('For periodic returns as per SECP SCD Circular No.', 43, 793, 250, 12),
          makeToken('16', 320, 793, 15, 12),
          makeToken('2014', 43, 775, 25, 12),
          makeToken('Disclaimer: This publication is for informational purpose only.', 43, 750, 280, 12),
          makeToken('Investment Objective', 43, 500, 120, 12),
          makeToken('Fund Performance', 43, 405, 120, 12),
          makeToken('Apr', 43, 527, 25, 12),
          makeToken('2026', 80, 527, 30, 12),
          ...Array.from({ length: 14 }, (_, i) =>
            makeToken('Disclaimer legal clause text without digits', 43, 720 - i * 15, 200, 10),
          ),
        ],
      };
      expect(classifyPage(ublDisclaimerPage).category).toBe('SCANNED_IMAGE');
    });

    runCorpusSmoke(
      'real corpus smoke: verifies Phase 4 pre-ingestion fixes on live failing pages',
      async () => {
        const readOne = async (rel: string, pageNumber: number) => {
          const full = path.join(corpusRoot, rel);
          for await (const page of streamPdfPages(full, {
            startPage: pageNumber,
            endPage: pageNumber,
          })) {
            return page;
          }
          throw new Error(`Missing page ${pageNumber} in ${rel}`);
        };

        const ubl11 = await readOne('ubl-fund-managers/2024/FMR-January-2024.pdf', 11);
        const ublMapped = mapFactsheetPanelsToOutputs({
          amc: 'UBL Fund Managers',
          reportPeriod: '2024-01',
          sourceFile: 'ubl-fund-managers/2024/FMR-January-2024.pdf',
          sourceSha256: '1'.repeat(64),
          pageNumber: 11,
          panels: splitPageIntoPanels(ubl11).panels,
        });
        expect(ublMapped.fundName).toContain('UBL Cash Fund');
        expect(ublMapped.metrics.length).toBeGreaterThanOrEqual(4);

        const hbl8 = await readOne('hbl-asset-management/2024/FMR-January-2024.pdf', 8);
        const hblMapped = mapFactsheetPanelsToOutputs({
          amc: 'HBL Asset Management',
          reportPeriod: '2024-01',
          sourceFile: 'hbl-asset-management/2024/FMR-January-2024.pdf',
          sourceSha256: '2'.repeat(64),
          pageNumber: 8,
          panels: splitPageIntoPanels(hbl8).panels,
        });
        expect(hblMapped.fundName).toBe('HBL Income Fund');
        expect(hblMapped.metrics.length).toBeGreaterThanOrEqual(5);

        const faysal23 = await readOne('faysal-asset-management/2026/FMR-April-2026.pdf', 23);
        const faysalMapped = mapFactsheetPanelsToOutputs({
          amc: 'Faysal Asset Management',
          reportPeriod: '2026-04',
          sourceFile: 'faysal-asset-management/2026/FMR-April-2026.pdf',
          sourceSha256: '3'.repeat(64),
          pageNumber: 23,
          panels: splitPageIntoPanels(faysal23).panels,
        });
        expect(faysalMapped.fundName).toBe('Faysal Islamic Asset Allocation Fund');
        expect(faysalMapped.metrics.length).toBeGreaterThanOrEqual(5);

        const alHabib8 = await readOne('al-habib-asset-management/2024/fmr_2024_Dec.pdf', 8);
        const alHabibMapped = mapFactsheetPanelsToOutputs({
          amc: 'AL Habib Asset Management',
          reportPeriod: '2024-12',
          sourceFile: 'al-habib-asset-management/2024/fmr_2024_Dec.pdf',
          sourceSha256: '4'.repeat(64),
          pageNumber: 8,
          panels: splitPageIntoPanels(alHabib8).panels,
        });
        expect(alHabibMapped.fundName).toBe('AL Habib Asset Allocation Fund');
        expect(alHabibMapped.metrics.length).toBeGreaterThanOrEqual(5);

        const alfalah22 = await readOne(
          'alfalah-asset-management/2024/Conventional Fund Manager Report – April 2024.pdf',
          22,
        );
        const alfalahMapped = mapFactsheetPanelsToOutputs({
          amc: 'Alfalah Asset Management',
          reportPeriod: '2024-04',
          sourceFile:
            'alfalah-asset-management/2024/Conventional Fund Manager Report – April 2024.pdf',
          sourceSha256: '5'.repeat(64),
          pageNumber: 22,
          panels: splitPageIntoPanels(alfalah22).panels,
        });
        expect(alfalahMapped.fundName).toBe('Alfalah GHP Prosperity Planning Fund');
        expect(alfalahMapped.metrics.length).toBeGreaterThanOrEqual(1);

        const ubl30 = await readOne(
          'ubl-fund-managers/2026/FMR-April-2026-Conventional.pdf',
          30,
        );
        expect(classifyPage(ubl30).category).toBe('SCANNED_IMAGE');

        const meezan2 = await readOne(
          'al-meezan-investment-management/2024/FMR-April-2024.pdf',
          2,
        );
        expect(['MULTI_FUND_TABLE', 'BOILERPLATE']).toContain(classifyPage(meezan2).category);

        const hbl21 = await readOne('hbl-asset-management/2024/FMR-January-2024.pdf', 21);
        const hbl21Mapped = mapFactsheetPanelsToOutputs({
          amc: 'HBL Asset Management',
          reportPeriod: '2024-01',
          sourceFile: 'hbl-asset-management/2024/FMR-January-2024.pdf',
          sourceSha256: '6'.repeat(64),
          pageNumber: 21,
          panels: splitPageIntoPanels(hbl21).panels,
        });
        expect(hbl21Mapped.fundName).toBe('HBL Mehfooz Munafa Fund Plan 1');
        expect(hbl21Mapped.metrics.length).toBeGreaterThanOrEqual(5);

        const hbl27 = await readOne('hbl-asset-management/2024/FMR-January-2024.pdf', 27);
        const hbl27Mapped = mapFactsheetPanelsToOutputs({
          amc: 'HBL Asset Management',
          reportPeriod: '2024-01',
          sourceFile: 'hbl-asset-management/2024/FMR-January-2024.pdf',
          sourceSha256: '7'.repeat(64),
          pageNumber: 27,
          panels: splitPageIntoPanels(hbl27).panels,
        });
        expect(hbl27Mapped.fundName).toMatch(/^HBL Islamic Asset Allocation Fund - Plan (?:1|I)$/);
        expect(hbl27Mapped.metrics.length).toBeGreaterThanOrEqual(8);

        const ubl9 = await readOne('ubl-fund-managers/2026/FMR-April-2026-Conventional.pdf', 9);
        const ubl9Mapped = mapFactsheetPanelsToOutputs({
          amc: 'UBL Fund Managers',
          reportPeriod: '2026-04',
          sourceFile: 'ubl-fund-managers/2026/FMR-April-2026-Conventional.pdf',
          sourceSha256: '8'.repeat(64),
          pageNumber: 9,
          panels: splitPageIntoPanels(ubl9).panels,
        });
        expect(ubl9Mapped.fundName).toBe('ULPF');
        expect(ubl9Mapped.metrics.length).toBeGreaterThanOrEqual(3);

        const firstCap1 = await readOne(
          'first-capital-investments/2026/Fund-Manager-Report-April-2026.pdf',
          1,
        );
        const firstCapMapped = mapFactsheetPanelsToOutputs({
          amc: 'First Capital Investments',
          reportPeriod: '2026-04',
          sourceFile: 'first-capital-investments/2026/Fund-Manager-Report-April-2026.pdf',
          sourceSha256: '9'.repeat(64),
          pageNumber: 1,
          panels: splitPageIntoPanels(firstCap1).panels,
        });
        expect(
          firstCapMapped.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue,
        ).toBeCloseTo(223.2643, 3);

        const faysal9 = await readOne('faysal-asset-management/2026/FMR-April-2026.pdf', 9);
        expect(classifyPage(faysal9).category).toBe('MULTI_FUND_TABLE');

        const alfalah16 = await readOne(
          'alfalah-asset-management/2025/Conventional Fund Manager Report – April 2025.pdf',
          16,
        );
        expect(classifyPage(alfalah16).category).toBe('MULTI_FUND_TABLE');
      },
      30000,
    );

    test('preserves nil-column dashes separately from percentages and keeps tight minus signs joined', () => {
      const nilColumn = mapFactsheetPanelsToOutputs({
        amc: 'UBL Fund Managers',
        reportPeriod: '2024-04',
        sourceFile: 'ubl/2024/AL-Ameen-Islamic-FMR-Apr-2024.pdf',
        sourceSha256: 'c'.repeat(64),
        pageNumber: 16,
        panels: [
          {
            panelIndex: 0,
            role: 'COLUMN',
            xMin: 0,
            xMax: 300,
            tokens: [
              makeToken('Al-Ameen Islamic Income Fund', 24, 720, 180, 14, 'Arial-BoldMT', true),
              makeToken('Asset Allocation', 24, 680, 90, 9, 'Arial-BoldMT', true),
              makeToken('GOP Ijarah Sukuk', 24, 665, 90, 8),
              makeToken('-', 200, 665, 4, 8),
              makeToken('98.81%', 250, 665, 30, 8),
              makeToken('Others', 24, 650, 40, 8),
              makeToken('-', 200, 650, 3, 8),
              makeToken('1.50%', 204, 650, 26, 8),
            ],
          },
        ],
      });
      expect(
        nilColumn.metrics.find((m) => m.metricKey === 'asset_allocation_gop_ijarah_sukuk')
          ?.numericValue,
      ).toBeCloseTo(98.81, 2);
      expect(
        nilColumn.metrics.find((m) => m.metricKey === 'asset_allocation_others')?.numericValue,
      ).toBeCloseTo(-1.5, 2);
    });

    test('scales unqualified Net Assets >= 1M, catches Plan I/Plan 1/ULPF names, and classifies SECP plan summary pages', () => {
      const firstCap = mapFactsheetPanelsToOutputs({
        amc: 'First Capital Investments',
        reportPeriod: '2026-04',
        sourceFile: 'first-capital/2026/FMR-Apr-2026.pdf',
        sourceSha256: 'd'.repeat(64),
        pageNumber: 1,
        panels: [
          {
            panelIndex: 0,
            role: 'COLUMN',
            xMin: 0,
            xMax: 300,
            tokens: [
              makeToken('First Capital Mutual Fund', 24, 720, 160, 13, 'Arial-BoldMT', true),
              makeToken('Fund Information', 24, 680, 90, 9, 'Arial-BoldMT', true),
              makeToken('Net Assets 223,264,281', 24, 665, 110, 8),
            ],
          },
        ],
      });
      expect(
        firstCap.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue,
      ).toBeCloseTo(223.2643, 4);

      const hblPlanI = mapFactsheetPanelsToOutputs({
        amc: 'HBL Asset Management',
        reportPeriod: '2024-01',
        sourceFile: 'hbl/2024/FMR-January-2024.pdf',
        sourceSha256: 'e'.repeat(64),
        pageNumber: 27,
        panels: [
          {
            panelIndex: 0,
            role: 'SINGLE',
            xMin: 0,
            xMax: 600,
            tokens: [
              makeToken(
                'HBL Islamic Asset Allocation Fund - Plan I posted a return of 1.84% during Jan.',
                24,
                730,
                340,
                8,
              ),
            ],
          },
        ],
      });
      expect(hblPlanI.fundName).toBe('HBL Islamic Asset Allocation Fund - Plan I');

      const hblPlan1 = mapFactsheetPanelsToOutputs({
        amc: 'HBL Asset Management',
        reportPeriod: '2024-01',
        sourceFile: 'hbl/2024/FMR-January-2024.pdf',
        sourceSha256: 'f'.repeat(64),
        pageNumber: 21,
        panels: [
          {
            panelIndex: 0,
            role: 'SINGLE',
            xMin: 0,
            xMax: 600,
            tokens: [
              makeToken('HBL Mehfooz Munafa Fund Plan 1 was newly introduced.', 24, 730, 260, 8),
            ],
          },
        ],
      });
      expect(hblPlan1.fundName).toBe('HBL Mehfooz Munafa Fund Plan 1');

      const ulpf = mapFactsheetPanelsToOutputs({
        amc: 'UBL Fund Managers',
        reportPeriod: '2026-04',
        sourceFile: 'ubl/2026/FMR-April-2026-Conventional.pdf',
        sourceSha256: '0'.repeat(64),
        pageNumber: 9,
        panels: [
          {
            panelIndex: 0,
            role: 'SINGLE',
            xMin: 0,
            xMax: 600,
            tokens: [
              makeToken('ULPF(p.a.) 8.61% 9.24% 9.92% 16.02%', 24, 770, 220, 7),
            ],
          },
        ],
      });
      expect(ulpf.fundName).toBe('ULPF');

      const planSummaryPage: ExtractedPage = {
        pageNumber: 16,
        width: 595,
        height: 842,
        tokens: [
          makeToken('Investment Plans Summary Report for April 2025', 24, 700, 240, 12),
          makeToken('CIS General Information', 24, 660, 140, 10),
          makeToken('Total Number of Investment Plans (Active & Matured)', 24, 630, 260, 9),
          ...Array.from({ length: 16 }, (_, i) =>
            makeToken(`Plan summary disclosure metric row ${i + 1}`, 24, 600 - i * 18, 220, 8),
          ),
        ],
      };
      expect(classifyPage(planSummaryPage).category).toBe('MULTI_FUND_TABLE');
    });
  });
});
