const MONTH_PATTERNS: ReadonlyArray<readonly [string, string]> = [
  ['january|jan', '01'],
  ['february|feb', '02'],
  ['march|mar', '03'],
  ['april|apr', '04'],
  ['may', '05'],
  ['june|jun', '06'],
  ['july|jul', '07'],
  ['august|aug', '08'],
  ['september|sept|sep', '09'],
  ['october|oct', '10'],
  ['november|nov', '11'],
  ['december|dec', '12'],
];

const ALL_MONTHS_PATTERN =
  'january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec';

const MONTH_NAME_TO_NUMBER: Readonly<Record<string, string>> = {
  january: '01',
  jan: '01',
  february: '02',
  feb: '02',
  march: '03',
  mar: '03',
  april: '04',
  apr: '04',
  may: '05',
  june: '06',
  jun: '06',
  july: '07',
  jul: '07',
  august: '08',
  aug: '08',
  september: '09',
  sept: '09',
  sep: '09',
  october: '10',
  oct: '10',
  november: '11',
  nov: '11',
  december: '12',
  dec: '12',
};

const VALID_YEAR_PATTERN = '(202\\d|203[0-5])';

const REPORT_ANCHOR_BEFORE_DATE_PATTERN = new RegExp(
  `(?:fund\\s+manager(?:'s|s'|s)?\\s+report|\\bfmr\\b|in\\s+touch\\s+monthly).{0,40}?\\b(${ALL_MONTHS_PATTERN})[^a-z0-9]{1,6}${VALID_YEAR_PATTERN}\\b`,
  'i',
);

const DATE_BEFORE_REPORT_ANCHOR_PATTERN = new RegExp(
  `\\b(${ALL_MONTHS_PATTERN})[^a-z0-9]{1,6}${VALID_YEAR_PATTERN}\\b.{0,40}?(?:fund\\s+manager(?:'s|s'|s)?\\s+report|\\bfmr\\b|in\\s+touch\\s+monthly)`,
  'i',
);

const STANDALONE_MONTH_YEAR_PATTERNS: readonly RegExp[] = [
  new RegExp(`\\b(${ALL_MONTHS_PATTERN})[-\\s,]+${VALID_YEAR_PATTERN}\\b`, 'i'),
  new RegExp(`\\b(${ALL_MONTHS_PATTERN})\\s+\\d{1,2},?\\s+${VALID_YEAR_PATTERN}\\b`, 'i'),
  new RegExp(`\\b\\d{1,2}[-\\s](${ALL_MONTHS_PATTERN})[-\\s,]+${VALID_YEAR_PATTERN}\\b`, 'i'),
];

function isValidReportYear(year: number): boolean {
  return year >= 2020 && year <= 2035;
}

/**
 * Extracts a normalized YYYY-MM reporting period from a Fund Manager Report filename.
 * Falls back to `fallbackYear` only when the filename contains a month without an explicit year.
 * Returns null if no month token is present in the filename.
 */
export function parseReportPeriod(
  filename: string,
  fallbackYear: number,
): string | null {
  const lower = filename.toLowerCase();

  let matchedMonth: string | null = null;
  let matchedMonthPattern: string | null = null;
  for (const [pattern, monthNumber] of MONTH_PATTERNS) {
    // Match delimited month tokens as well as concatenated AMC prefixes (e.g. AKDIMLJuly2024, AKDIMLFMRAPRIL2026).
    const regex = new RegExp(`(?:^|[^a-z]|fmr|akdiml|pm)(?:${pattern})(?:[^a-z]|$)`);
    if (regex.test(lower)) {
      matchedMonth = monthNumber;
      matchedMonthPattern = pattern;
      break;
    }
  }

  if (!matchedMonth || !matchedMonthPattern) {
    return null;
  }

  const fourDigitYearMatch = filename.match(/(202\d|203[0-5])/);
  if (fourDigitYearMatch) {
    return `${fourDigitYearMatch[1]}-${matchedMonth}`;
  }

  // Handle compact month+2-digit year tokens such as ABL_FMR_DEC23-Conventional.pdf -> 2023-12.
  const compactTwoDigitRegex = new RegExp(
    `(?:^|[^a-z]|fmr|akdiml|pm)(?:${matchedMonthPattern})[-_\\s']?(2\\d)(?!\\d)`,
  );
  const compactTwoDigitMatch = lower.match(compactTwoDigitRegex);
  if (compactTwoDigitMatch) {
    const year = 2000 + Number.parseInt(compactTwoDigitMatch[1], 10);
    if (isValidReportYear(year)) {
      return `${year}-${matchedMonth}`;
    }
  }

  const twoDigitYearMatch = filename.match(/[-_\s](2\d)(?=[-_\s.]|$)/);
  if (twoDigitYearMatch) {
    const year = 2000 + Number.parseInt(twoDigitYearMatch[1], 10);
    if (isValidReportYear(year)) {
      return `${year}-${matchedMonth}`;
    }
  }

  return `${fallbackYear}-${matchedMonth}`;
}

/**
 * Infers a YYYY-MM reporting period from PDF cover or header text when the filename omits a month.
 * Requires an explicit four-digit year (2020..2035) to avoid false matches on day numbers.
 */
export function parseReportPeriodFromText(text: string): string | null {
  const normalized = text
    .normalize('NFKC')
    .replace(/[’‘`]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.length === 0) {
    return null;
  }

  const anchoredPatterns = [
    DATE_BEFORE_REPORT_ANCHOR_PATTERN,
    REPORT_ANCHOR_BEFORE_DATE_PATTERN,
  ];
  for (const pattern of anchoredPatterns) {
    const match = pattern.exec(normalized);
    if (match) {
      const month = MONTH_NAME_TO_NUMBER[match[1].toLowerCase()];
      const year = Number.parseInt(match[2], 10);
      if (month !== undefined && isValidReportYear(year)) {
        return `${year}-${month}`;
      }
    }
  }

  for (const pattern of STANDALONE_MONTH_YEAR_PATTERNS) {
    const match = pattern.exec(normalized);
    if (match) {
      const month = MONTH_NAME_TO_NUMBER[match[1].toLowerCase()];
      const year = Number.parseInt(match[2], 10);
      if (month !== undefined && isValidReportYear(year)) {
        return `${year}-${month}`;
      }
    }
  }

  return null;
}
