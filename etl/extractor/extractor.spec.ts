import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ExtractedPage, TextToken } from './extractor.schema';
import { splitPageIntoPanels } from './layout-splitter';
import { classifyPage } from './page-classifier';
import { streamPdfPages } from './pdf-coordinates';
import {
  buildMarketCommentaryChunk,
  deduplicateFirstSeen,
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
  fontName = 'g_d0_f1',
): TextToken {
  return { text, x, y, width, height, fontName };
}

function makeMinimalSinglePagePdf(text: string): Buffer {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamBody = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'latin1')} >>\nstream\n${streamBody}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += object;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

describe('WP2 deterministic PDF extraction pipeline', () => {
  describe('Stage 1: streamPdfPages', () => {
    let tempDir = '';
    let samplePdfPath = '';

    beforeAll(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verifiable-core-wp2-'));
      samplePdfPath = path.join(tempDir, 'sample.pdf');
      fs.writeFileSync(samplePdfPath, makeMinimalSinglePagePdf('NAV 10.52 PKR'));
    });

    afterAll(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('extracts positioned TextToken coordinates from a single-page PDF', async () => {
      const pages: ExtractedPage[] = [];
      for await (const page of streamPdfPages(samplePdfPath)) {
        pages.push(page);
      }

      expect(pages).toHaveLength(1);
      expect(pages[0].pageNumber).toBe(1);
      expect(pages[0].width).toBe(612);
      expect(pages[0].height).toBe(792);
      expect(pages[0].tokens.some((token) => token.text.includes('NAV 10.52 PKR'))).toBe(true);

      const navToken = pages[0].tokens.find((token) => token.text.includes('NAV 10.52 PKR'));
      expect(navToken?.x).toBeCloseTo(72, 0);
      expect(navToken?.y).toBeCloseTo(720, 0);
      expect(navToken?.height).toBeCloseTo(12, 0);
    });
  });

  describe('Stage 2: classifyPage', () => {
    it('routes blank or sparse pages to SCANNED_IMAGE', () => {
      const page: ExtractedPage = {
        pageNumber: 5,
        width: 595,
        height: 842,
        tokens: [makeToken('May 2026', 40, 800)],
      };

      const result = classifyPage(page);
      expect(result.category).toBe('SCANNED_IMAGE');
      expect(result.reasons).toContain('low_token_or_char_density');
    });

    it('routes heading-only raster-table pages to SCANNED_IMAGE', () => {
      const headings = [
        'Meezan Gold Fund',
        'Fund Review',
        'Investment Objective',
        'Fund Details',
        'Fund Net Assets',
        'Asset Allocation',
        'Expense Ratio',
        'Performance Cumulative Returns',
        'Annual Returns',
        'Portfolio Salient Features',
        'Risk Measures',
        'Shariah Advisor',
        'New Account Opening',
        'Trustee Details',
        'Auditors Information',
      ];
      const page: ExtractedPage = {
        pageNumber: 8,
        width: 900,
        height: 1165,
        tokens: headings.map((text, idx) => makeToken(text, 32, 1100 - idx * 40)),
      };

      const result = classifyPage(page);
      expect(result.category).toBe('SCANNED_IMAGE');
      expect(result.reasons).toContain('heading_only_raster_tables');
    });

    it('routes table of contents and complaint handling pages to BOILERPLATE', () => {
      const tocLines = Array.from({ length: 20 }, (_, i) =>
        makeToken(`Section Entry ${i + 1} Overview`, 40, 760 - i * 20),
      );
      const tocPage: ExtractedPage = {
        pageNumber: 1,
        width: 595,
        height: 842,
        tokens: [makeToken('Table of Contents', 40, 800), ...tocLines],
      };

      expect(classifyPage(tocPage).category).toBe('BOILERPLATE');

      const complaintPage: ExtractedPage = {
        pageNumber: 2,
        width: 595,
        height: 842,
        tokens: [
          makeToken('Complaint Handling Mechanism', 40, 800),
          ...Array.from({ length: 18 }, (_, i) =>
            makeToken(`Regulatory procedure clause ${i + 1}`, 40, 760 - i * 20),
          ),
        ],
      };

      expect(classifyPage(complaintPage).category).toBe('BOILERPLATE');
    });

    it('routes comparative summary grids to MULTI_FUND_TABLE', () => {
      const tokens: TextToken[] = [
        makeToken('Performance Summary', 40, 800),
        makeToken('S.No.', 40, 770),
        makeToken('Fund Category', 120, 770),
        makeToken('Risk of Principal Erosion', 260, 770),
        makeToken('Inception Date', 420, 770),
        ...Array.from({ length: 15 }, (_, i) =>
          makeToken(`Fund Row ${i + 1} Equity High 12.45%`, 40, 740 - i * 18),
        ),
      ];
      const page: ExtractedPage = { pageNumber: 5, width: 595, height: 842, tokens };

      expect(classifyPage(page).category).toBe('MULTI_FUND_TABLE');
    });

    it('routes CIO notes and economic reviews to MARKET_COMMENTARY', () => {
      const tokens: TextToken[] = [
        makeToken('Capital Markets Review', 40, 800),
        makeToken('Economic Review May 2026', 40, 775),
        ...Array.from({ length: 16 }, (_, i) =>
          makeToken(
            `Headline inflation CPI and SBP policy rate commentary line ${i + 1} with cement demand growth.`,
            40,
            740 - i * 18,
          ),
        ),
      ];
      const page: ExtractedPage = { pageNumber: 3, width: 595, height: 842, tokens };

      expect(classifyPage(page).category).toBe('MARKET_COMMENTARY');
    });

    it('routes single-fund factsheets to FUND_FACTSHEET', () => {
      const tokens: TextToken[] = [
        makeToken('Alpha Islamic Cash Fund', 40, 800),
        makeToken('Investment Objective', 40, 760),
        makeToken('Fund Information', 40, 720),
        makeToken('Asset Allocation', 320, 720),
        makeToken('Performance', 320, 620),
        makeToken('Benchmark 9.25%', 320, 600),
        ...Array.from({ length: 14 }, (_, i) =>
          makeToken(`Factsheet detail item ${i + 1} value ${i}.50%`, 40, 700 - i * 18),
        ),
      ];
      const page: ExtractedPage = { pageNumber: 6, width: 595, height: 842, tokens };

      expect(classifyPage(page).category).toBe('FUND_FACTSHEET');
    });
  });

  describe('Stage 3: splitPageIntoPanels', () => {
    it('isolates full-width banners and splits two columns across the vertical gutter', () => {
      const tokens: TextToken[] = [
        // Wide top banner crossing center gutter.
        makeToken('ALPHA ASSET MANAGEMENT MONTHLY FUND FACTSHEET REPORT', 30, 790, 520, 14),
        // Wide bottom disclaimer crossing center gutter.
        makeToken('Disclaimer: All investments in mutual funds are subject to market risks.', 30, 40, 520, 8),
      ];

      // Left column tokens (x: 30..250) and right column tokens (x: 330..550).
      for (let i = 0; i < 18; i++) {
        const y = 700 - i * 24;
        tokens.push(makeToken(`Left Label ${i}`, 30, y, 80, 8));
        tokens.push(makeToken(`Value ${i}.5%`, 160, y, 70, 8));
        tokens.push(makeToken(`Right Metric ${i}`, 330, y, 90, 8));
        tokens.push(makeToken(`Return ${i}.2%`, 470, y, 70, 8));
      }

      const page: ExtractedPage = { pageNumber: 6, width: 595, height: 842, tokens };
      const result = splitPageIntoPanels(page);

      expect(result.splitXs).toHaveLength(1);
      expect(result.splitXs[0]).toBeGreaterThan(250);
      expect(result.splitXs[0]).toBeLessThan(330);
      expect(result.panels.map((p) => p.role)).toEqual([
        'FULL_WIDTH_TOP',
        'COLUMN',
        'COLUMN',
        'FULL_WIDTH_BOTTOM',
      ]);
      expect(result.panels[0].tokens).toHaveLength(1);
      expect(result.panels[3].tokens).toHaveLength(1);
      expect(result.panels[1].tokens.every((t) => t.x < result.splitXs[0])).toBe(true);
      expect(result.panels[2].tokens.every((t) => t.x >= result.splitXs[0])).toBe(true);
    });

    it('rejects a wider numeric-only table gap and chooses the true panel gutter', () => {
      const tokens: TextToken[] = [];
      for (let i = 0; i < 18; i++) {
        const y = 700 - i * 24;
        // Left panel ends at x=296 (true 4pt gutter between 296 and 300).
        tokens.push(makeToken('Fund Info Label', 20, y, 100, 8));
        tokens.push(makeToken('Open End Value', 196, y, 100, 8));
        // Right panel has alphabetic label (300..420), wide 40pt gap, and numeric-only column (460..540).
        tokens.push(makeToken('Asset Class Row', 300, y, 120, 8));
        tokens.push(makeToken(`${i + 1}.50%`, 460, y, 36, 8));
        tokens.push(makeToken(`${i + 2}.25%`, 504, y, 36, 8));
      }

      const page: ExtractedPage = { pageNumber: 6, width: 595, height: 842, tokens };
      const result = splitPageIntoPanels(page);

      expect(result.splitXs).toHaveLength(1);
      // Should split near x=298, NOT inside the numeric gap around x=440.
      expect(result.splitXs[0]).toBeGreaterThan(290);
      expect(result.splitXs[0]).toBeLessThan(310);
    });

    it('returns a single panel for a single-column page', () => {
      const tokens = Array.from({ length: 20 }, (_, i) =>
        makeToken('Full width narrative paragraph spanning the entire page width', 40, 720 - i * 24, 500, 9),
      );
      const page: ExtractedPage = { pageNumber: 2, width: 595, height: 842, tokens };
      const result = splitPageIntoPanels(page);

      expect(result.splitXs).toEqual([]);
      expect(result.panels).toHaveLength(1);
      expect(result.panels[0].role).toBe('SINGLE');
    });
  });

  describe('Stage 4: row-mapper hybrid FSM and commentary chunk builder', () => {
    it('normalizes fragmented decimals and percentages when grouping visual lines', () => {
      const tokens: TextToken[] = [
        makeToken('FY-YTD (p.a.)', 59, 770, 55, 7),
        makeToken('9', 355, 770, 5, 7),
        makeToken('.', 362, 770, 2, 7),
        makeToken('81', 366, 770, 10, 7),
        makeToken('%', 378, 770, 7, 7),
        makeToken('17', 420, 770, 10, 7),
        makeToken('-Sep-', 432, 770, 20, 7),
        makeToken('12', 454, 770, 10, 7),
      ];

      const lines = groupPanelIntoVisualLines(tokens);
      expect(lines).toHaveLength(1);
      expect(lines[0].text).toContain('9.81%');
      expect(lines[0].text).toContain('17-Sep-12');
    });

    it('disambiguates repeated labels across sections and detects dynamic CUSTOM headings', () => {
      const topPanelTokens: TextToken[] = [
        makeToken('Alpha Islamic Cash Fund', 24, 800, 180, 16, 'Helvetica-Bold'),
        makeToken('Unit Price (31/05/2026): Rs. 10.2500', 24, 780, 160, 8),
      ];

      const bodyTokens: TextToken[] = [
        makeToken('General Information', 24, 740, 100, 9, 'Helvetica-Bold'),
        makeToken('Fund Size: Rs. 8,543 million', 24, 725, 130, 8),
        makeToken('Performance', 24, 700, 80, 9, 'Helvetica-Bold'),
        makeToken('YTD 9.81%', 24, 685, 70, 8),
        makeToken('Total Return 11.20%', 24, 670, 95, 8),
        makeToken('Total 100.00%', 24, 662, 70, 8),
        makeToken('Total Expense Ratio 2.15%', 24, 656, 110, 8),
        makeToken('Govt. Levies YTD 0.27%', 24, 651, 105, 8),
        makeToken('Management Fee 1.50%', 24, 648, 95, 8),
        makeToken('Asset Allocation', 24, 645, 95, 9, 'Helvetica-Bold'),
        makeToken('Cash 65.50%', 24, 630, 70, 8),
        makeToken('Total 100.00%', 24, 615, 70, 8),
        makeToken('SHARIAH COMPLIANCE SCREENING', 24, 585, 180, 10, 'Helvetica-Bold'),
        makeToken('Debt Ratio 12.40%', 24, 570, 90, 8),
      ];

      const result = mapFactsheetPanelsToOutputs({
        amc: 'test-amc',
        reportPeriod: '2026-05',
        sourceFile: 'test-amc/2026/FMR-May-2026.pdf',
        sourceSha256: 'a'.repeat(64),
        pageNumber: 6,
        panels: [
          { panelIndex: 0, role: 'FULL_WIDTH_TOP', xMin: 0, xMax: 595, tokens: topPanelTokens },
          { panelIndex: 1, role: 'COLUMN', xMin: 0, xMax: 295, tokens: bodyTokens },
        ],
      });

      expect(result.fundName).toBe('Alpha Islamic Cash Fund');
      expect(result.customHeadings).toEqual(['SHARIAH COMPLIANCE SCREENING']);

      const navMetric = result.metrics.find((m) => m.metricKey === 'nav_pkr');
      const sizeMetric = result.metrics.find((m) => m.metricKey === 'fund_size_pkr_million');
      const perfTotal = result.metrics.find(
        (m) => m.section === 'PERFORMANCE' && m.metricKey === 'return_total_percent',
      );
      const allocTotal = result.metrics.find(
        (m) => m.section === 'ASSET_ALLOCATION' && m.metricKey === 'asset_allocation_total',
      );
      const leakedCustomMetric = result.metrics.find((m) => m.rawLabel.includes('Debt Ratio'));

      expect(navMetric?.numericValue).toBeCloseTo(10.25);
      expect(sizeMetric?.numericValue).toBe(8543);
      expect(perfTotal?.numericValue).toBeCloseTo(11.2);
      expect(
        result.metrics.filter(
          (m) =>
            m.section === 'PERFORMANCE' &&
            /^(?:total$|total expense ratio|govt\. levies|management fee)/i.test(m.rawLabel),
        ),
      ).toHaveLength(0);
      expect(allocTotal?.numericValue).toBeCloseTo(100);
      // Dynamic CUSTOM heading must stop prior section metric capture.
      expect(leakedCustomMetric).toBeUndefined();

      // Chunk preserves canonical and CUSTOM sections verbatim.
      expect(result.chunk.chunkType).toBe('FUND_FACTSHEET');
      expect(result.chunk.sections).toContain('CUSTOM:SHARIAH COMPLIANCE SCREENING');
      expect(result.chunk.text).toContain('Debt Ratio 12.40%');
    });

    it('rejects numeric table rows in detectCustomHeading', () => {
      const numericLine = {
        y: 500,
        text: 'TOTAL EQUITY 74.50%',
        xMin: 24,
        xMax: 160,
        maxHeight: 11,
        isBoldHint: true,
        tokens: [],
      };
      expect(detectCustomHeading(numericLine, 8)).toBeNull();
    });

    it('emits a MARKET_COMMENTARY DocumentChunk with null fundName', () => {
      const page: ExtractedPage = {
        pageNumber: 3,
        width: 595,
        height: 842,
        tokens: [
          makeToken('CIO Note: May 2026', 40, 790, 140, 12, 'Helvetica-Bold'),
          makeToken('Cement dispatches grew 14% YoY during May 2026.', 40, 760, 260, 9),
        ],
      };

      const chunk = buildMarketCommentaryChunk({
        amc: 'test-amc',
        reportPeriod: '2026-05',
        sourceFile: 'test-amc/2026/FMR-May-2026.pdf',
        sourceSha256: 'b'.repeat(64),
        page,
      });

      expect(chunk.chunkType).toBe('MARKET_COMMENTARY');
      expect(chunk.fundName).toBeNull();
      expect(chunk.sections).toEqual(['MARKET_COMMENTARY']);
      expect(chunk.text).toContain('Cement dispatches grew 14% YoY');
    });

    it('deduplicates overlapping shadow bold tokens and overlaid accessibility headings', () => {
      const lines = groupPanelIntoVisualLines([
        makeToken('Fund Details', 27, 946.57, 67.6, 13.06, 'g_d0_f2'),
        makeToken('Fund Details', 30.95, 946.59, 72.18, 12.0, 'g_d0_f6'),
        makeToken('Top Ten Equity Holdings : (% of Total Assets)', 470, 672, 220, 13.1, 'g_d0_f2'),
        makeToken('Top Equity Holdings : (% of Total Assets)', 474, 672, 210, 12.0, 'g_d0_f6'),
      ]);

      expect(lines).toHaveLength(2);
      expect(lines[0].text).toBe('Fund Details');
      expect(lines[0].isBoldHint).toBe(true);
      expect(lines[0].maxHeight).toBeCloseTo(13.06, 2);
      expect(lines[1].text).toBe('Top Ten Equity Holdings : (% of Total Assets)');
      expect(lines[1].isBoldHint).toBe(true);
    });

    it('prevents key-value body rows from hijacking FUND_INFO section state', () => {
      const result = mapFactsheetPanelsToOutputs({
        amc: 'al-meezan',
        reportPeriod: '2026-05',
        sourceFile: 'al-meezan/2026/FMR-May-2026.pdf',
        sourceSha256: 'c'.repeat(64),
        pageNumber: 9,
        panels: [
          {
            panelIndex: 0,
            role: 'COLUMN',
            xMin: 0,
            xMax: 466,
            tokens: [
              makeToken('Fund Details', 27, 946, 68, 13, 'Helvetica-Bold'),
              makeToken('Risk Profile/Risk of Principal Erosion High', 27, 904, 180, 10),
              makeToken('Launch Date 08-Aug-2003', 27, 890, 120, 10),
              makeToken('Trustee Central Depository Company of Pakistan Limited', 27, 848, 220, 10),
              makeToken('Actual Rate of Management Fee 3.00%', 27, 674, 160, 10),
              makeToken('Investment Committee Imtiaz Gadar, CFA | Muhammad Asad', 27, 645, 220, 10),
            ],
          },
        ],
      });

      expect(result.chunk.sections).toEqual(['FUND_INFO']);
      expect(result.metrics.find((m) => m.metricKey === 'risk_profile')?.rawValue).toBe('High');
      expect(result.metrics.find((m) => m.metricKey === 'launch_date')?.rawValue).toBe('08-Aug-2003');
      expect(result.metrics.find((m) => m.metricKey === 'management_fee_percent')?.numericValue).toBeCloseTo(3.0);
    });

    it('extracts Al Meezan multi-column net assets, NAV, YTD TER, and horizontal performance tables', () => {
      const result = mapFactsheetPanelsToOutputs({
        amc: 'al-meezan',
        reportPeriod: '2026-05',
        sourceFile: 'al-meezan/2026/FMR-May-2026.pdf',
        sourceSha256: 'd'.repeat(64),
        pageNumber: 9,
        panels: [
          {
            panelIndex: 0,
            role: 'COLUMN',
            xMin: 0,
            xMax: 466,
            tokens: [
              makeToken('Fund Net Assets', 27, 572, 90, 13, 'Helvetica-Bold'),
              makeToken("Apr'26 May'26 MoM %", 27, 558, 130, 10),
              makeToken('Net Assets (Rs. mn) 62,338 67,132 7.69%', 27, 544, 190, 10),
              makeToken('NAV Per Unit (Rs.) 155.17 165.13 6.42%', 27, 530, 180, 10),
              makeToken('Performance - Cumulative Returns', 27, 269, 170, 13, 'Helvetica-Bold'),
              makeToken('1M 3M 6M FYTD', 27, 255, 130, 10),
              makeToken('MIF 6.42% 4.62% 1.44% 28.00%', 27, 241, 170, 10),
              makeToken('Benchmark 7.01% 6.45% 4.67% 35.49%', 27, 226, 180, 10),
              makeToken('Expense Ratio', 27, 190, 80, 13, 'Helvetica-Bold'),
              makeToken('Expense Ratio * Mtd | 4.30% Ytd | 4.23%', 27, 176, 180, 10),
            ],
          },
        ],
      });

      expect(result.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')?.numericValue).toBe(67132);
      expect(result.metrics.find((m) => m.metricKey === 'nav_pkr')?.numericValue).toBeCloseTo(165.13);
      expect(result.metrics.find((m) => m.metricKey === 'ter_percent')?.numericValue).toBeCloseTo(4.23);
      expect(result.metrics.find((m) => m.metricKey === 'return_1m_percent')?.numericValue).toBeCloseTo(6.42);
      expect(result.metrics.find((m) => m.metricKey === 'return_3m_percent')?.numericValue).toBeCloseTo(4.62);
      expect(result.metrics.find((m) => m.metricKey === 'return_6m_percent')?.numericValue).toBeCloseTo(1.44);
      expect(result.metrics.find((m) => m.metricKey === 'return_fytd_percent')?.numericValue).toBeCloseTo(28.0);
      // Benchmark row must not overwrite fund performance metrics.
      expect(result.metrics.filter((m) => m.metricKey === 'return_1m_percent')).toHaveLength(1);
    });

    it('handles 786 Investments compact factsheet layout, footer straddle, credit quality, and fund returns', () => {
      const tokens: TextToken[] = [];
      for (let i = 0; i < 16; i++) {
        const y = 580 - i * 16;
        tokens.push(makeToken(`Left Stat ${i}`, 25, y, 70, 7.5));
        tokens.push(makeToken(`Val ${i} Open`, 164, y, 90, 7.5));
        tokens.push(makeToken(`Right Class ${i}`, 358, y, 90, 7.5));
        tokens.push(makeToken(`${(i + 1).toFixed(2)}%`, 495, y, 30, 7.5));
      }
      // Two centered address/dispute lines crossing the gutter (occupancy = 2).
      tokens.push(makeToken('Registered Address Office', 240, 260, 120, 7.5));
      tokens.push(makeToken('Dispute Resolution Contact', 235, 220, 130, 7.5));

      const split = splitPageIntoPanels({ pageNumber: 1, width: 612, height: 792, tokens });
      expect(split.splitXs).toHaveLength(1);
      expect(split.splitXs[0]).toBeGreaterThan(254);
      expect(split.splitXs[0]).toBeLessThan(358);

      const mapped = mapFactsheetPanelsToOutputs({
        amc: '786 Investments',
        reportPeriod: '2025-10',
        sourceFile: '786-investments/2025/786-FMR-IMMF-Oct-2025.pdf',
        sourceSha256: 'e'.repeat(64),
        pageNumber: 1,
        panels: [
          {
            panelIndex: 0,
            role: 'COLUMN',
            xMin: 0,
            xMax: 330,
            tokens: [
              makeToken('Fund Statistics', 153, 593, 60, 8.4, 'Helvetica-Bold'),
              makeToken('Net Assets Value per unit PKR 103.5376', 25, 544, 180, 7.5),
              makeToken('Wt. average Time to maturity 0', 25, 535, 145, 7.5),
              makeToken('Total Expense Ratio* Ytd 0.79 | Mtd 0.80', 25, 445, 190, 7.5),
            ],
          },
          {
            panelIndex: 1,
            role: 'COLUMN',
            xMin: 330,
            xMax: 612,
            tokens: [
              makeToken('Asset Allocation (Credit Quality)', 358, 534, 120, 7.5, 'Helvetica-Bold'),
              makeToken('AA+ 98.65% 92.56%', 358, 515, 140, 7.5),
              makeToken('AA 0.27% 0.33%', 358, 504, 140, 7.5),
              makeToken('Fund Returns', 358, 465, 70, 7.5, 'Helvetica-Bold'),
              makeToken('Rolling 12 Months Oct. 2025 7.70% 9.69%', 358, 425, 190, 7.5),
              makeToken('Since Launch 7.70% 9.69%', 358, 377, 150, 7.5),
            ],
          },
        ],
      });

      expect(mapped.chunk.sections).toContain('CREDIT_QUALITY');
      expect(mapped.metrics.find((m) => m.metricKey === 'nav_pkr')?.numericValue).toBeCloseTo(103.5376);
      // "Net Assets Value per unit" must never emit fund_size_pkr_million.
      expect(mapped.metrics.find((m) => m.metricKey === 'fund_size_pkr_million')).toBeUndefined();
      expect(mapped.metrics.find((m) => m.metricKey === 'ter_percent')?.numericValue).toBeCloseTo(0.79);
      expect(mapped.metrics.find((m) => m.metricKey === 'wam_days')?.numericValue).toBe(0);
      expect(mapped.metrics.find((m) => m.section === 'CREDIT_QUALITY' && m.metricKey === 'credit_quality_aa_plus')?.numericValue).toBeCloseTo(98.65);
      expect(mapped.metrics.find((m) => m.section === 'CREDIT_QUALITY' && m.metricKey === 'credit_quality_aa')?.numericValue).toBeCloseTo(0.27);
      expect(mapped.metrics.find((m) => m.metricKey === 'return_1y_percent')?.numericValue).toBeCloseTo(7.7);
      expect(mapped.metrics.find((m) => m.metricKey === 'return_since_inception_percent')?.numericValue).toBeCloseTo(7.7);
    });

    it('deduplicateFirstSeen keeps the first item and records every dropped collision', () => {
      const items = [
        { key: 'ASSET_ALLOCATION::asset_allocation_cash', value: '37.8%' },
        { key: 'ASSET_ALLOCATION::asset_allocation_sukuk', value: '16.9%' },
        { key: 'ASSET_ALLOCATION::asset_allocation_cash', value: '0.5%' },
      ];

      const result = deduplicateFirstSeen(items, (item) => item.key);
      expect(result.unique).toEqual([items[0], items[1]]);
      expect(result.collisions).toEqual([
        {
          key: 'ASSET_ALLOCATION::asset_allocation_cash',
          kept: items[0],
          dropped: items[2],
        },
      ]);
    });

    it('deduplicates repeated page metrics in Stage 4 and audits collisions', () => {
      const result = mapFactsheetPanelsToOutputs({
        amc: 'test-amc',
        reportPeriod: '2026-05',
        sourceFile: 'test-amc/2026/FMR-May-2026.pdf',
        sourceSha256: 'f'.repeat(64),
        pageNumber: 6,
        panels: [
          {
            panelIndex: 0,
            role: 'COLUMN',
            xMin: 0,
            xMax: 295,
            tokens: [
              makeToken('Asset Allocation', 20, 700, 90, 10, 'Helvetica-Bold'),
              makeToken('Cash 37.8%', 20, 680, 60, 8),
            ],
          },
          {
            panelIndex: 1,
            role: 'COLUMN',
            xMin: 300,
            xMax: 595,
            tokens: [
              makeToken('Asset Allocation', 320, 700, 90, 10, 'Helvetica-Bold'),
              makeToken('Cash 0.5%', 320, 680, 55, 8),
            ],
          },
        ],
      });

      const cashMetrics = result.metrics.filter((m) => m.metricKey === 'asset_allocation_cash');
      expect(cashMetrics).toHaveLength(1);
      expect(cashMetrics[0].rawValue).toBe('37.8%');
      expect(result.metricCollisions).toEqual([
        {
          pageNumber: 6,
          section: 'ASSET_ALLOCATION',
          metricKey: 'asset_allocation_cash',
          keptValue: '37.8%',
          droppedValue: '0.5%',
        },
      ]);
    });

    it('blocks sentence-crossing percentage false matches on NBP Page 7 fund size lines', () => {
      const result = mapFactsheetPanelsToOutputs({
        amc: 'nbp-fund-management',
        reportPeriod: '2026-05',
        sourceFile: 'nbp-fund-management/2026/FMR-May-2026-Islamic.pdf',
        sourceSha256: '1'.repeat(64),
        pageNumber: 7,
        panels: [
          {
            panelIndex: 0,
            role: 'SINGLE',
            xMin: 0,
            xMax: 595,
            tokens: [
              makeToken('General Information', 20, 700, 100, 9, 'Helvetica-Bold'),
              makeToken('Fund Size: Rs. 22,509 million', 20, 644, 150, 8),
              makeToken('net assets. 0.72% of average net asset during the month', 20, 518, 220, 8),
            ],
          },
        ],
      });

      const fundSizes = result.metrics.filter((m) => m.metricKey === 'fund_size_pkr_million');
      expect(fundSizes).toHaveLength(1);
      expect(fundSizes[0].numericValue).toBe(22509);
      expect(result.metricCollisions).toEqual([]);
    });
  });
});
