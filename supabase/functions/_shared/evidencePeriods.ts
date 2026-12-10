// Evidence periods — deterministic date verification and experience years.
//
// Pure: no clock, no AI, no I/O. "Present" resolves to an explicit asOf month
// passed in by the caller, so the same inputs always give the same years.
//
// Rules:
// - Dates are only ever read from text the provider quoted verbatim from an
//   evidence excerpt. The provider never supplies a duration or a normalized date.
// - A date the parser cannot read unambiguously (no year, two years, two months,
//   a bare "كانون"), a start after its end, or a date after asOf is UNVERIFIED:
//   the period is null and contributes 0 proven years. Nothing is guessed.
// - Year-only dates take the shortest span they can prove: a year-only start is
//   read as December of that year, a year-only end as January of that year.
// - Month-precision periods count both stated months (CV convention: Jan–Dec = 12).
// - Overlapping or adjacent periods are merged before counting, so concurrent
//   roles and parallel projects are never double-counted. Applied months that
//   overlap work months are counted once, as work.

export type YearMonth = string; // "YYYY-MM"

export type EvidenceDateText = {
  /** Verbatim from the evidence excerpt, e.g. "March 2022", "آذار 2024". */
  start: string;
  /** Verbatim from the evidence excerpt, e.g. "February 2024", "present", "حتى الآن". */
  end: string;
};

export type VerifiedPeriod = {
  /** Resolved start month (conservative for year-only dates). */
  start: YearMonth;
  /** Resolved end month; "present" resolves to asOf. */
  end: YearMonth;
  /** Inclusive month count, >= 1. */
  months: number;
};

type ParsedDate = { year: number; month: number | null } | "PRESENT" | null;

const YEAR_MIN = 1950;
const YEAR_MAX = 2100;
const YEAR_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

const ENGLISH_MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
  june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sept: 9, sep: 9,
  october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};
// Gregorian transliterations and Levantine (Syriac) names, with common hamza variants.
const ARABIC_MONTHS: Record<string, number> = {
  "يناير": 1, "فبراير": 2, "مارس": 3, "أبريل": 4, "ابريل": 4, "إبريل": 4, "مايو": 5,
  "يونيو": 6, "يونيه": 6, "يوليو": 7, "يوليه": 7, "أغسطس": 8, "اغسطس": 8, "سبتمبر": 9,
  "أكتوبر": 10, "اكتوبر": 10, "نوفمبر": 11, "ديسمبر": 12,
  "شباط": 2, "آذار": 3, "اذار": 3, "نيسان": 4, "أيار": 5, "ايار": 5, "حزيران": 6,
  "تموز": 7, "آب": 8, "اب": 8, "أيلول": 9, "ايلول": 9,
};
// Two-word Levantine months: كانون / تشرين + الأول / الثاني.
const ARABIC_PAIRED: Record<string, Record<string, number>> = {
  "كانون": { "الثاني": 1, "الثانى": 1, "الأول": 12, "الاول": 12 },
  "تشرين": { "الأول": 10, "الاول": 10, "الثاني": 11, "الثانى": 11 },
};
const PRESENT_PATTERNS = [/\bpresent\b/i, /\bnow\b/i, /\bcurrent(ly)?\b/i, /\bto date\b/i, /\btoday\b/i, /\bongoing\b/i, /حتى الآن/, /حتى الان/, /حتى اليوم/, /حالياً|حاليا/, /الآن/];

function normalizeDateText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/ـ/g, "") // tatweel
    .replace(/[ً-ْ]/g, ""); // harakat
}

/** Month named in the text: a number, null when none, or NaN when ambiguous. */
function namedMonth(text: string): number | null {
  const tokens = text.match(/\p{L}+/gu) ?? [];
  const found = new Set<number>();
  tokens.forEach((token, index) => {
    const english = ENGLISH_MONTHS[token.toLowerCase()];
    if (english) found.add(english);
    const arabic = ARABIC_MONTHS[token];
    if (arabic) found.add(arabic);
    const paired = ARABIC_PAIRED[token];
    if (paired) found.add(paired[tokens[index + 1] ?? ""] ?? NaN);
  });
  if (found.size === 0) return null;
  if (found.size > 1 || found.has(NaN)) return NaN;
  return [...found][0];
}

/** Numeric month written next to the year ("03/2022", "2022-03"): a number, null, or NaN when contradictory. */
function numericMonth(text: string, year: number): number | null {
  const months = new Set<number>();
  for (const match of text.matchAll(/(?<!\d)(\d{1,2})\s*[/.\-]\s*(\d{4})(?!\d)/g)) if (Number(match[2]) === year) months.add(Number(match[1]));
  for (const match of text.matchAll(/(?<!\d)(\d{4})\s*[/.\-]\s*(\d{1,2})(?!\d)/g)) if (Number(match[1]) === year) months.add(Number(match[2]));
  if (months.size === 0) return null;
  const [month] = [...months];
  return months.size === 1 && month >= 1 && month <= 12 ? month : NaN;
}

/** Deterministic, conservative reading of one verbatim date text. */
export function parseDateText(text: string): ParsedDate {
  const normalized = normalizeDateText(text);
  const years = [...normalized.matchAll(/(?<!\d)(\d{4})(?!\d)/g)].map((match) => Number(match[1])).filter((year) => year >= YEAR_MIN && year <= YEAR_MAX);
  if (years.length === 0) return PRESENT_PATTERNS.some((pattern) => pattern.test(normalized)) ? "PRESENT" : null;
  if (new Set(years).size !== 1) return null;
  const year = years[0];
  const byName = namedMonth(normalized);
  const byNumber = numericMonth(normalized, year);
  if (Number.isNaN(byName) || Number.isNaN(byNumber)) return null;
  if (byName !== null && byNumber !== null && byName !== byNumber) return null;
  return { year, month: byName ?? byNumber };
}

export function isYearMonth(value: unknown): value is YearMonth {
  if (typeof value !== "string") return false;
  const match = YEAR_MONTH.exec(value);
  return match !== null && Number(match[1]) >= YEAR_MIN && Number(match[1]) <= YEAR_MAX;
}

const toIndex = (value: YearMonth) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1;
const fromIndex = (index: number): YearMonth => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;

/** The verified period a pair of verbatim date texts proves, or null when it proves none. */
export function derivePeriod(dateText: EvidenceDateText, asOf: YearMonth): VerifiedPeriod | null {
  if (!isYearMonth(asOf)) return null;
  const asOfIndex = toIndex(asOf);
  const start = parseDateText(dateText.start);
  const end = parseDateText(dateText.end);
  if (start === null || start === "PRESENT" || end === null) return null;

  let startIndex = start.year * 12 + (start.month ?? 12) - 1;
  let endIndex = end === "PRESENT" ? asOfIndex : end.year * 12 + (end.month ?? 1) - 1;
  // Both year-only, same year: only one month is provable.
  if (end !== "PRESENT" && start.month === null && end.month === null && start.year === end.year) {
    startIndex = start.year * 12 + 11;
    endIndex = startIndex;
  }
  if (startIndex > endIndex || endIndex > asOfIndex) return null;
  return { start: fromIndex(startIndex), end: fromIndex(endIndex), months: endIndex - startIndex + 1 };
}

type Interval = [number, number]; // inclusive month indices

function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Interval[] = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

const monthsIn = (intervals: readonly Interval[]) => intervals.reduce((sum, [start, end]) => sum + end - start + 1, 0);

/** Months of `intervals` not covered by `cover` (both merged). */
function monthsOutside(intervals: readonly Interval[], cover: readonly Interval[]): number {
  let total = 0;
  for (const [start, end] of intervals) {
    let overlap = 0;
    for (const [coverStart, coverEnd] of cover) {
      const from = Math.max(start, coverStart);
      const to = Math.min(end, coverEnd);
      if (from <= to) overlap += to - from + 1;
    }
    total += end - start + 1 - overlap;
  }
  return total;
}

const toInterval = (period: VerifiedPeriod): Interval => [toIndex(period.start), toIndex(period.end)];
const toYears = (months: number) => Math.round((months / 12) * 10_000) / 10_000;

/**
 * Proven years from verified periods: work = union of work periods; applied =
 * union of applied periods minus anything already counted as work.
 */
export function experienceYearsFromPeriods(
  workPeriods: readonly VerifiedPeriod[],
  appliedPeriods: readonly VerifiedPeriod[],
): { actualWorkYears: number; equivalentAppliedYears: number } {
  const work = mergeIntervals(workPeriods.map(toInterval));
  const applied = mergeIntervals(appliedPeriods.map(toInterval));
  return { actualWorkYears: toYears(monthsIn(work)), equivalentAppliedYears: toYears(monthsOutside(applied, work)) };
}
