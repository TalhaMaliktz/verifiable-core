import { ExtractedPage, LayoutPanel, LayoutSplitResult, TextToken } from './extractor.schema';

export interface LayoutSplitOptions {
  readonly binWidth?: number;
  readonly maxTokenWidthRatio?: number;
  readonly topMarginRatio?: number;
  readonly bottomMarginRatio?: number;
  readonly searchXMinRatio?: number;
  readonly searchXMaxRatio?: number;
  readonly minGutterWidthPt?: number;
  readonly maxValleyOccupancy?: number;
  readonly minPanelTokenCount?: number;
  readonly minPanelTokenRatio?: number;
  readonly minLeftAlphabeticRatio?: number;
  readonly minRightAlphabeticRatio?: number;
  readonly maxStraddleRatio?: number;
}

interface GutterValley {
  readonly startBin: number;
  readonly endBin: number;
  readonly widthPt: number;
  readonly splitX: number;
}

interface CandidateMetrics {
  readonly leftCount: number;
  readonly rightCount: number;
  readonly valid: boolean;
  readonly score: number;
}

interface TokenRow {
  readonly anchorY: number;
  readonly tokens: TextToken[];
}

const DEFAULT_OPTIONS: Required<LayoutSplitOptions> = {
  binWidth: 2,
  maxTokenWidthRatio: 0.45,
  topMarginRatio: 0.94,
  bottomMarginRatio: 0.06,
  searchXMinRatio: 0.25,
  searchXMaxRatio: 0.75,
  minGutterWidthPt: 4,
  maxValleyOccupancy: 2,
  minPanelTokenCount: 15,
  minPanelTokenRatio: 0.18,
  minLeftAlphabeticRatio: 0.25,
  minRightAlphabeticRatio: 0.25,
  maxStraddleRatio: 0.15,
};

const ALPHABETIC_WORD_PATTERN = /[A-Za-z]{2,}/;
const MAX_CANDIDATES_TO_CHECK = 12;

function clampBin(value: number, maxBinIndex: number): number {
  if (value < 0) {
    return 0;
  }
  if (value > maxBinIndex) {
    return maxBinIndex;
  }
  return value;
}

function groupTokensIntoRows(tokens: readonly TextToken[], yTolerancePt = 3): TokenRow[] {
  if (tokens.length === 0) {
    return [];
  }
  const sorted = [...tokens].sort((a, b) => (b.y !== a.y ? b.y - a.y : a.x - b.x));
  const rows: TokenRow[] = [];

  for (const token of sorted) {
    const active = rows[rows.length - 1];
    if (active && Math.abs(token.y - active.anchorY) <= yTolerancePt) {
      active.tokens.push(token);
    } else {
      rows.push({ anchorY: token.y, tokens: [token] });
    }
  }
  return rows;
}

function rowCrossesSplitWithWideToken(
  row: TokenRow,
  splitX: number,
  pageWidth: number,
): boolean {
  const wideThreshold = pageWidth * 0.3;
  const minOverhangPt = 20;
  for (const token of row.tokens) {
    const rightEdge = token.x + token.width;
    if (
      token.width > wideThreshold &&
      splitX - token.x >= minOverhangPt &&
      rightEdge - splitX >= minOverhangPt
    ) {
      return true;
    }
  }
  return false;
}

function isFullWidthBandSeparatorRow(
  row: TokenRow,
  pageWidth: number,
  maxTokenWidth: number,
  minGutterWidthPt: number,
): boolean {
  const centerMin = pageWidth * 0.3;
  const centerMax = pageWidth * 0.7;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;

  for (const token of row.tokens) {
    const rightEdge = token.x + token.width;
    if (token.width > maxTokenWidth) {
      return true;
    }
    if (token.x < pageWidth * 0.45 && rightEdge > pageWidth * 0.55 && token.width > pageWidth * 0.12) {
      return true;
    }
    if (token.x < minX) {
      minX = token.x;
    }
    if (rightEdge > maxX) {
      maxX = rightEdge;
    }
  }

  if (row.tokens.length >= 4 && maxX - minX >= pageWidth * 0.55) {
    const sorted = [...row.tokens].sort((a, b) => a.x - b.x);
    let maxCenterGap = 0;
    for (let i = 1; i < sorted.length; i++) {
      const prevEnd = sorted[i - 1].x + sorted[i - 1].width;
      const gap = sorted[i].x - prevEnd;
      if (prevEnd >= centerMin && sorted[i].x <= centerMax && gap > maxCenterGap) {
        maxCenterGap = gap;
      }
    }
    if (maxCenterGap < minGutterWidthPt) {
      return true;
    }
  }

  return false;
}

function findValleys(
  histogram: Uint16Array,
  minBin: number,
  maxBin: number,
  binWidth: number,
  minGutterWidthPt: number,
  threshold: number,
): GutterValley[] {
  const valleys: GutterValley[] = [];
  let start = -1;

  for (let b = minBin; b <= maxBin; b++) {
    if (histogram[b] <= threshold) {
      if (start === -1) {
        start = b;
      }
    } else if (start !== -1) {
      const widthPt = (b - start) * binWidth;
      if (widthPt >= minGutterWidthPt) {
        valleys.push({
          startBin: start,
          endBin: b,
          widthPt,
          splitX: ((start + b) / 2) * binWidth,
        });
      }
      start = -1;
    }
  }

  if (start !== -1) {
    const end = maxBin + 1;
    const widthPt = (end - start) * binWidth;
    if (widthPt >= minGutterWidthPt) {
      valleys.push({
        startBin: start,
        endBin: end,
        widthPt,
        splitX: ((start + end) / 2) * binWidth,
      });
    }
  }

  valleys.sort((a, b) => b.widthPt - a.widthPt);
  return valleys.slice(0, MAX_CANDIDATES_TO_CHECK);
}

function evaluateCandidate(
  bodyTokens: readonly TextToken[],
  splitX: number,
  valleyWidthPt: number,
  pageWidth: number,
  config: Required<LayoutSplitOptions>,
): CandidateMetrics {
  let leftCount = 0;
  let rightCount = 0;
  let leftAlphaCount = 0;
  let rightAlphaCount = 0;
  let straddleCount = 0;

  for (const token of bodyTokens) {
    const rightEdge = token.x + token.width;
    if (token.x < splitX - 1 && rightEdge > splitX + 1) {
      straddleCount++;
    }

    const centerX = token.x + token.width / 2;
    const isAlpha = ALPHABETIC_WORD_PATTERN.test(token.text);

    if (centerX < splitX) {
      leftCount++;
      if (isAlpha) {
        leftAlphaCount++;
      }
    } else {
      rightCount++;
      if (isAlpha) {
        rightAlphaCount++;
      }
    }
  }

  const total = leftCount + rightCount;
  if (
    total === 0 ||
    leftCount < config.minPanelTokenCount ||
    rightCount < config.minPanelTokenCount
  ) {
    return { leftCount, rightCount, valid: false, score: -1 };
  }

  const leftRatio = leftCount / total;
  const rightRatio = rightCount / total;
  const leftAlphaRatio = leftAlphaCount / leftCount;
  const rightAlphaRatio = rightAlphaCount / rightCount;
  const straddleRatio = straddleCount / total;

  const valid =
    leftRatio >= config.minPanelTokenRatio &&
    rightRatio >= config.minPanelTokenRatio &&
    leftAlphaRatio >= config.minLeftAlphabeticRatio &&
    rightAlphaRatio >= config.minRightAlphabeticRatio &&
    straddleRatio <= config.maxStraddleRatio;

  // Prefer balanced center gutters over wide off-center label-to-value gaps inside one panel.
  const centerDistanceRatio = Math.abs(splitX - pageWidth / 2) / (pageWidth / 2);
  const centerWeight = Math.max(0.1, 1 - 1.6 * centerDistanceRatio);
  const balanceWeight = Math.max(0.1, 1 - Math.abs(leftRatio - 0.5) * 2);
  const cappedWidth = Math.min(valleyWidthPt, 16);
  const score = cappedWidth * centerWeight * balanceWeight;

  return { leftCount, rightCount, valid, score };
}

function buildSinglePanelResult(page: ExtractedPage): LayoutSplitResult {
  return {
    splitXs: [],
    panels: [
      {
        panelIndex: 0,
        role: 'SINGLE',
        xMin: 0,
        xMax: page.width,
        tokens: page.tokens,
      },
    ],
  };
}

function findBestSplitX(
  bodyTokens: readonly TextToken[],
  pageWidth: number,
  config: Required<LayoutSplitOptions>,
  minPanelTokensOverride?: number,
): number | null {
  const effectiveMinPanel = minPanelTokensOverride ?? config.minPanelTokenCount;
  if (bodyTokens.length < effectiveMinPanel * 2) {
    return null;
  }

  const numBins = Math.ceil(pageWidth / config.binWidth);
  const maxBinIndex = numBins - 1;
  const histogram = new Uint16Array(numBins);

  for (const token of bodyTokens) {
    const rightEdge = token.width > 0 ? token.x + token.width - 1e-6 : token.x;
    const startBin = clampBin(Math.floor(token.x / config.binWidth), maxBinIndex);
    const endBin = clampBin(Math.floor(rightEdge / config.binWidth), maxBinIndex);
    for (let b = startBin; b <= endBin; b++) {
      histogram[b]++;
    }
  }

  const searchMinBin = clampBin(Math.floor(numBins * config.searchXMinRatio), maxBinIndex);
  const searchMaxBin = clampBin(Math.floor(numBins * config.searchXMaxRatio), maxBinIndex);
  const localConfig: Required<LayoutSplitOptions> =
    minPanelTokensOverride === undefined
      ? config
      : { ...config, minPanelTokenCount: minPanelTokensOverride };

  let bestSplitX: number | null = null;
  let bestScore = -1;

  for (let threshold = 0; threshold <= config.maxValleyOccupancy; threshold++) {
    const valleys = findValleys(
      histogram,
      searchMinBin,
      searchMaxBin,
      config.binWidth,
      config.minGutterWidthPt,
      threshold,
    );

    const occupancyWeight = 1 - threshold * 0.1;
    for (const valley of valleys) {
      const metrics = evaluateCandidate(
        bodyTokens,
        valley.splitX,
        valley.widthPt,
        pageWidth,
        localConfig,
      );
      const weightedScore = metrics.score * occupancyWeight;
      if (metrics.valid && weightedScore > bestScore) {
        bestScore = weightedScore;
        bestSplitX = valley.splitX;
      }
    }
  }

  return bestSplitX;
}

function splitViaHorizontalBands(
  page: ExtractedPage,
  maxTokenWidth: number,
  config: Required<LayoutSplitOptions>,
): LayoutSplitResult | null {
  const rows = groupTokensIntoRows(page.tokens);
  if (rows.length === 0) {
    return null;
  }

  interface Band {
    readonly isFullWidth: boolean;
    readonly tokens: TextToken[];
  }

  const bands: Band[] = [];
  for (const row of rows) {
    const fullWidth = isFullWidthBandSeparatorRow(
      row,
      page.width,
      maxTokenWidth,
      config.minGutterWidthPt,
    );
    const active = bands[bands.length - 1];
    if (active && active.isFullWidth === fullWidth) {
      active.tokens.push(...row.tokens);
    } else {
      bands.push({ isFullWidth: fullWidth, tokens: [...row.tokens] });
    }
  }

  const bandMinTokens = Math.min(config.minPanelTokenCount, 10);
  const bandSplits: Array<number | null> = bands.map((band) => {
    if (band.isFullWidth || band.tokens.length < bandMinTokens * 2) {
      return null;
    }
    const narrowTokens = band.tokens.filter((token) => token.width <= maxTokenWidth);
    return findBestSplitX(narrowTokens, page.width, config, bandMinTokens);
  });

  const firstSplitBand = bandSplits.findIndex((split) => split !== null);
  if (firstSplitBand === -1) {
    return null;
  }

  let lastSplitBand = firstSplitBand;
  for (let i = bandSplits.length - 1; i >= 0; i--) {
    if (bandSplits[i] !== null) {
      lastSplitBand = i;
      break;
    }
  }

  const panels: LayoutPanel[] = [];
  const splitXs: number[] = [];
  const seenSplits = new Set<number>();

  for (let i = 0; i < bands.length; i++) {
    const band = bands[i];
    const splitX = bandSplits[i];
    if (splitX !== null) {
      if (!seenSplits.has(splitX)) {
        seenSplits.add(splitX);
        splitXs.push(splitX);
      }
      const leftTokens: TextToken[] = [];
      const rightTokens: TextToken[] = [];
      for (const token of band.tokens) {
        if (token.x + token.width / 2 < splitX) {
          leftTokens.push(token);
        } else {
          rightTokens.push(token);
        }
      }
      if (leftTokens.length > 0) {
        panels.push({
          panelIndex: panels.length,
          role: 'COLUMN',
          xMin: 0,
          xMax: splitX,
          tokens: leftTokens,
        });
      }
      if (rightTokens.length > 0) {
        panels.push({
          panelIndex: panels.length,
          role: 'COLUMN',
          xMin: splitX,
          xMax: page.width,
          tokens: rightTokens,
        });
      }
    } else if (band.tokens.length > 0) {
      const role: LayoutPanel['role'] =
        i < firstSplitBand
          ? 'FULL_WIDTH_TOP'
          : i > lastSplitBand
            ? 'FULL_WIDTH_BOTTOM'
            : 'SINGLE';
      panels.push({
        panelIndex: panels.length,
        role,
        xMin: 0,
        xMax: page.width,
        tokens: band.tokens,
      });
    }
  }

  return { splitXs, panels };
}

/**
 * Splits a two-column PDF page into ordered reading panels using an O(N) x-coordinate gap histogram.
 * Falls back to horizontal band segmentation when mid-page full-width tables interrupt the center gutter.
 */
export function splitPageIntoPanels(
  page: ExtractedPage,
  options?: LayoutSplitOptions,
): LayoutSplitResult {
  const config: Required<LayoutSplitOptions> = { ...DEFAULT_OPTIONS, ...options };

  if (page.width <= 0 || page.height <= 0 || page.tokens.length < config.minPanelTokenCount * 2) {
    return buildSinglePanelResult(page);
  }

  const maxTokenWidth = page.width * config.maxTokenWidthRatio;
  const bodyTopY = page.height * config.topMarginRatio;
  const bodyBottomY = page.height * config.bottomMarginRatio;
  const bodyTokens: TextToken[] = [];

  for (const token of page.tokens) {
    if (token.width > maxTokenWidth) {
      continue;
    }
    if (token.y > bodyTopY || token.y < bodyBottomY) {
      continue;
    }
    bodyTokens.push(token);
  }

  if (bodyTokens.length < config.minPanelTokenCount * 2) {
    return buildSinglePanelResult(page);
  }

  const bestSplitX = findBestSplitX(bodyTokens, page.width, config);
  if (bestSplitX === null) {
    const banded = splitViaHorizontalBands(page, maxTokenWidth, config);
    return banded ?? buildSinglePanelResult(page);
  }

  // Derive vertical body bounds from BOTH columns so an early left-column heading never spills into FULL_WIDTH_TOP.
  let bodyMaxY = Number.NEGATIVE_INFINITY;
  let bodyMinY = Number.POSITIVE_INFINITY;
  for (const token of bodyTokens) {
    if (token.y > bodyMaxY) {
      bodyMaxY = token.y;
    }
    if (token.y < bodyMinY) {
      bodyMinY = token.y;
    }
  }

  if (!Number.isFinite(bodyMaxY) || !Number.isFinite(bodyMinY)) {
    bodyMaxY = bodyTopY;
    bodyMinY = bodyBottomY;
  }

  const rows = groupTokensIntoRows(page.tokens);
  const topZoneFloorY = page.height * 0.65;
  const bottomZoneCeilingY = page.height * 0.35;

  let lastTopBannerRowIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].anchorY <= topZoneFloorY) {
      break;
    }
    if (
      rows[i].anchorY > bodyMaxY + 4 ||
      rowCrossesSplitWithWideToken(rows[i], bestSplitX, page.width)
    ) {
      lastTopBannerRowIdx = i;
    }
  }

  let firstBottomBannerRowIdx = rows.length;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].anchorY >= bottomZoneCeilingY) {
      break;
    }
    if (
      rows[i].anchorY < bodyMinY - 4 ||
      rowCrossesSplitWithWideToken(rows[i], bestSplitX, page.width)
    ) {
      firstBottomBannerRowIdx = i;
    }
  }

  const midBodyY = (bodyMaxY + bodyMinY) / 2;
  const topBanner: TextToken[] = [];
  const leftColumn: TextToken[] = [];
  const rightColumn: TextToken[] = [];
  const bottomFooter: TextToken[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (i <= lastTopBannerRowIdx) {
      topBanner.push(...row.tokens);
      continue;
    }
    if (i >= firstBottomBannerRowIdx) {
      bottomFooter.push(...row.tokens);
      continue;
    }

    for (const token of row.tokens) {
      const crossesSplit = token.x < bestSplitX && token.x + token.width > bestSplitX;
      if (crossesSplit && token.width > maxTokenWidth) {
        if (token.y >= midBodyY) {
          topBanner.push(token);
        } else {
          bottomFooter.push(token);
        }
        continue;
      }

      if (token.x + token.width / 2 < bestSplitX) {
        leftColumn.push(token);
      } else {
        rightColumn.push(token);
      }
    }
  }

  const panels: LayoutPanel[] = [];
  const pushPanel = (
    role: LayoutPanel['role'],
    xMin: number,
    xMax: number,
    tokens: TextToken[],
  ): void => {
    if (tokens.length === 0) {
      return;
    }
    panels.push({
      panelIndex: panels.length,
      role,
      xMin,
      xMax,
      tokens,
    });
  };

  pushPanel('FULL_WIDTH_TOP', 0, page.width, topBanner);
  pushPanel('COLUMN', 0, bestSplitX, leftColumn);
  pushPanel('COLUMN', bestSplitX, page.width, rightColumn);
  pushPanel('FULL_WIDTH_BOTTOM', 0, page.width, bottomFooter);

  return {
    splitXs: [bestSplitX],
    panels,
  };
}
