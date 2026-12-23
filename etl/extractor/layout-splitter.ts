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

const DEFAULT_OPTIONS: Required<LayoutSplitOptions> = {
  binWidth: 2,
  maxTokenWidthRatio: 0.45,
  topMarginRatio: 0.88,
  bottomMarginRatio: 0.12,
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

/**
 * Splits a two-column PDF page into ordered reading panels using an O(N) x-coordinate gap histogram.
 * Excludes wide banners during gutter detection and rejects numeric table gaps via panel balance checks.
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
  const numBins = Math.ceil(page.width / config.binWidth);
  const maxBinIndex = numBins - 1;
  const histogram = new Uint16Array(numBins);
  const bodyTokens: TextToken[] = [];

  for (const token of page.tokens) {
    if (token.width > maxTokenWidth) {
      continue;
    }
    if (token.y > bodyTopY || token.y < bodyBottomY) {
      continue;
    }

    bodyTokens.push(token);
    const rightEdge = token.width > 0 ? token.x + token.width - 1e-6 : token.x;
    const startBin = clampBin(Math.floor(token.x / config.binWidth), maxBinIndex);
    const endBin = clampBin(Math.floor(rightEdge / config.binWidth), maxBinIndex);
    for (let b = startBin; b <= endBin; b++) {
      histogram[b]++;
    }
  }

  if (bodyTokens.length < config.minPanelTokenCount * 2) {
    return buildSinglePanelResult(page);
  }

  const searchMinBin = clampBin(Math.floor(numBins * config.searchXMinRatio), maxBinIndex);
  const searchMaxBin = clampBin(Math.floor(numBins * config.searchXMaxRatio), maxBinIndex);

  const thresholds: number[] = [];
  for (let t = 0; t <= config.maxValleyOccupancy; t++) {
    thresholds.push(t);
  }
  let bestSplitX: number | null = null;
  let bestScore = -1;

  for (const threshold of thresholds) {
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
        page.width,
        config,
      );
      const weightedScore = metrics.score * occupancyWeight;
      if (metrics.valid && weightedScore > bestScore) {
        bestScore = weightedScore;
        bestSplitX = valley.splitX;
      }
    }
  }

  if (bestSplitX === null) {
    return buildSinglePanelResult(page);
  }

  // Derive vertical body bounds from right-column body tokens so banners stay unsplit.
  let bodyMaxY = Number.NEGATIVE_INFINITY;
  let bodyMinY = Number.POSITIVE_INFINITY;
  for (const token of bodyTokens) {
    if (token.x >= bestSplitX) {
      if (token.y > bodyMaxY) {
        bodyMaxY = token.y;
      }
      if (token.y < bodyMinY) {
        bodyMinY = token.y;
      }
    }
  }

  if (!Number.isFinite(bodyMaxY) || !Number.isFinite(bodyMinY)) {
    bodyMaxY = bodyTopY;
    bodyMinY = bodyBottomY;
  }

  const midBodyY = (bodyMaxY + bodyMinY) / 2;
  const topBanner: TextToken[] = [];
  const leftColumn: TextToken[] = [];
  const rightColumn: TextToken[] = [];
  const bottomFooter: TextToken[] = [];

  for (const token of page.tokens) {
    if (token.y > bodyMaxY + 4) {
      topBanner.push(token);
      continue;
    }
    if (token.y < bodyMinY - 4) {
      bottomFooter.push(token);
      continue;
    }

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
