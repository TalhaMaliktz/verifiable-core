import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ExtractedPage, TextToken } from './extractor.schema';
import { splitPageIntoPanels } from './layout-splitter';
import { classifyPage } from './page-classifier';
import { streamPdfPages } from './pdf-coordinates';
import {
  buildMarketCommentaryChunk,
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
        makeToken('Total 11.20%', 24, 670, 70, 8),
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
  });
});
