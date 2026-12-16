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
  for (const [pattern, monthNumber] of MONTH_PATTERNS) {
    // Match delimited month tokens as well as concatenated AMC prefixes (e.g. AKDIMLJuly2024, AKDIMLFMRAPRIL2026).
    const regex = new RegExp(`(?:^|[^a-z]|fmr|akdiml|pm)(?:${pattern})(?:[^a-z]|$)`);
    if (regex.test(lower)) {
      matchedMonth = monthNumber;
      break;
    }
  }

  if (!matchedMonth) {
    return null;
  }

  const fourDigitYearMatch = filename.match(/(202\d)/);
  if (fourDigitYearMatch) {
    return `${fourDigitYearMatch[1]}-${matchedMonth}`;
  }

  const twoDigitYearMatch = filename.match(/[-_\s](2\d)(?=[-_\s.]|$)/);
  if (twoDigitYearMatch) {
    return `20${twoDigitYearMatch[1]}-${matchedMonth}`;
  }

  return `${fallbackYear}-${matchedMonth}`;
}
