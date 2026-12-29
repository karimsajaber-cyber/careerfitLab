// Evaluation & Decision — deterministic core (Cycle 3).
//
// Pure functions only: no AI provider, no Supabase, no clock, no randomness,
// nothing asynchronous. The same inputs always give the same result, down to
// the serialized JSON. Every input from Cycle 1 and Cycle 2 is re-validated
// with that cycle's own contract before anything is computed, so a hand-edited
// or round-tripped payload cannot smuggle in an invented requirement,
// evidence item, alternative, or MET claim.
//
// Hard rules (tested):
// - A DISQUALIFIER matched MISSING -> INELIGIBLE -> DO_NOT_APPLY.
// - A DISQUALIFIER matched UNKNOWN / PARTIALLY_MET -> UNRESOLVED_CONDITIONS,
//   which can never produce APPLY_NOW and never produces DO_NOT_APPLY.
// - A gap blocks by its severity and resolution, not by its priority alone:
//   an uncompensated CRITICAL gap -> IMPROVE_FIRST; a MINOR / nice-to-have gap
//   never does on its own.
// - Experience years are re-derived here from the verified evidence periods
//   (computeMatchYears); a match whose years differ is rejected. Undated
//   evidence proves 0 years and overlapping periods count once.
// - Fulfillment and compensation are separate. Fit and MET use only explicit
//   fulfillment (work years, plus applied years where the posting accepts
//   them). Compensation (PROVISIONAL credits) only decides whether a gap still
//   forces IMPROVE_FIRST: a compensated requirement stays unmet, and a
//   compensated MANDATORY gap caps the decision at APPLY_WITH_CONDITIONS.
//   A qualification gap is compensated only through an alternative the posting
//   states. Barriers are never compensated.
// - Screening is risk, never rejection: it ignores DISQUALIFIERs (Eligibility
//   owns them), never produces DO_NOT_APPLY, and an at-risk or unresolved likely
//   knockout blocks APPLY_NOW.
// - A gap's cause, its defensibility, and its closure are separate: closure
//   says what closes it (profile update, learning, a credential, time in a
//   role, or nothing), a PROVISIONAL time estimate, and whether that fits the
//   caller's application window. With a window, a MANDATORY gap that cannot
//   close in time lowers the decision (IMPROVE_FIRST if nothing argues for it,
//   else at most APPLY_WITH_CONDITIONS); it never produces DO_NOT_APPLY.
// - Strengths cite only substantiated evidence the match cited. Action items,
//   gap analysis, reasons, and linked evidence cite only real requirement and
//   evidence ids, and carry the Cycle 2 gapNote verbatim: no generic advice.

import {
  isDisqualifier,
  isVerbatimSnippet,
  JobRequirement,
  normalizeForSnippetMatch,
  RequirementPriority,
  validateJobDescriptionInput,
  validateJobRequirementParseResult,
} from "./jobRequirementContract.ts";
import {
  APPLIED_YEAR_TIERS,
  CandidateEvidenceItem,
  CandidateProfile,
  computeMatchYears,
  EVIDENCE_TIERS,
  EvidenceTier,
  explicitFulfillmentYears,
  GapSeverity,
  RequirementMatchItem,
  validateCandidateEvidenceSet,
  validateRequirementMatchSet,
  WORK_YEAR_TIERS,
} from "./evidenceMatchingContract.ts";
import {
  ActionItemKind,
  APPLICATION_WINDOW_MAX_DAYS,
  ApplicationFormInput,
  ApplicationWindowAssessment,
  Compensation,
  CompensationBasis,
  CompensationTolerance,
  CompetitivenessBand,
  CompetitivenessDimension,
  Decision,
  DecisionActionItem,
  DecisionReason,
  DecisionReasonCode,
  DecisionStrength,
  EligibilityDimension,
  EVALUATION_DECISION_CONTRACT_VERSION,
  EVALUATION_POLICY,
  EvaluationDecisionResult,
  EvaluationInputError,
  EvaluationLanguage,
  EvaluationOutcome,
  ExperienceGapCause,
  ExplainableDecision,
  GapClosure,
  GapClosurePath,
  GapDefensibility,
  FitBand,
  FitDimension,
  GapAnalysisEntry,
  GapStatus,
  KnockoutCheck,
  KnockoutOutcome,
  LinkedEvidence,
  PostingDetail,
  PostingDetailKind,
  ReadinessDimension,
  ScreeningAssessment,
  ScreeningStatus,
  ScreeningUnknownReason,
  TransferabilityBasis,
  TransferabilityNote,
  WindowFit,
} from "./evaluationDecisionContract.ts";

export type EvaluationDecisionInput = {
  language: unknown;
  jobDescription: unknown;
  /** Cycle 1 JobRequirementParseResult; re-validated against jobDescription. */
  requirementParseResult: unknown;
  /** Cycle 2 CandidateProfile (camelCase); evidence excerpts are re-checked against it. */
  profile: unknown;
  /** Cycle 2 CandidateEvidenceSet. */
  evidence: unknown;
  /** Cycle 2 RequirementMatchSet. */
  matches: unknown;
  /** Optional: what the application form screens on. Absent / null -> screening UNKNOWN. */
  applicationForm?: unknown;
  /**
   * Optional: whole days left before the posting closes (0 = closes today).
   * Absent / null -> closure is estimated but not compared to a window. The
   * caller computes it; this module has no clock.
   */
  applicationWindowDays?: unknown;
};

/** A requirement joined with its single validated match and the evidence it cites. */
export type AssessedRequirement = {
  requirement: JobRequirement;
  match: RequirementMatchItem;
  cited: CandidateEvidenceItem[];
};
type Assessed = AssessedRequirement;
type GapEntry = Assessed & { match: RequirementMatchItem & { status: GapStatus; gapNote: string } };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const prefix = (stage: string, errors: Array<{ path: string; code: string }>): EvaluationInputError[] =>
  errors.map((error) => ({ path: `${stage}${error.path.startsWith("$") ? error.path.slice(1) : `.${error.path}`}`, code: error.code }));

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------
const PROFILE_TEXT_KEYS = ["professionalSummary", "experienceSummary", "educationSummary"] as const;
const PROFILE_LIST_KEYS = ["targetRoles", "skills"] as const;
/** Optional list keys: absent (a profile read before languages were evidence) means empty. */
const PROFILE_OPTIONAL_LIST_KEYS = ["languages"] as const;

function validateProfile(value: unknown): { ok: true; value: CandidateProfile } | { ok: false; errors: EvaluationInputError[] } {
  if (!isObject(value)) return { ok: false, errors: [{ path: "profile", code: "not_an_object" }] };
  const errors: EvaluationInputError[] = [];
  const allowed: readonly string[] = [...PROFILE_TEXT_KEYS, ...PROFILE_LIST_KEYS, ...PROFILE_OPTIONAL_LIST_KEYS];
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push({ path: `profile.${key}`, code: "unknown_key" });
  for (const key of PROFILE_TEXT_KEYS) {
    if (typeof value[key] !== "string") errors.push({ path: `profile.${key}`, code: "wrong_type" });
  }
  for (const key of PROFILE_LIST_KEYS) {
    const list = value[key];
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) errors.push({ path: `profile.${key}`, code: "wrong_type" });
  }
  for (const key of PROFILE_OPTIONAL_LIST_KEYS) {
    const list = value[key];
    if (list !== undefined && (!Array.isArray(list) || list.some((item) => typeof item !== "string"))) errors.push({ path: `profile.${key}`, code: "wrong_type" });
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      professionalSummary: value.professionalSummary as string,
      targetRoles: [...(value.targetRoles as string[])],
      skills: [...(value.skills as string[])],
      languages: [...((value.languages as string[] | undefined) ?? [])],
      experienceSummary: value.experienceSummary as string,
      educationSummary: value.educationSummary as string,
    },
  };
}

function validateApplicationForm(
  value: unknown,
  requirementIds: ReadonlySet<string>,
): { ok: true; value: ApplicationFormInput | null } | { ok: false; errors: EvaluationInputError[] } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (!isObject(value)) return { ok: false, errors: [{ path: "applicationForm", code: "not_an_object" }] };
  const errors: EvaluationInputError[] = [];
  for (const key of Object.keys(value)) if (key !== "knockoutRequirementIds") errors.push({ path: `applicationForm.${key}`, code: "unknown_key" });
  const ids = value.knockoutRequirementIds;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
    errors.push({ path: "applicationForm.knockoutRequirementIds", code: "wrong_type" });
  } else {
    if (new Set(ids).size !== ids.length) errors.push({ path: "applicationForm.knockoutRequirementIds", code: "duplicate_id" });
    ids.forEach((id, index) => {
      if (!requirementIds.has(id as string)) errors.push({ path: `applicationForm.knockoutRequirementIds[${index}]`, code: "unknown_requirement_id" });
    });
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { knockoutRequirementIds: [...(ids as string[])] } };
}

function validateApplicationWindow(value: unknown): { ok: true; value: number | null } | { ok: false; errors: EvaluationInputError[] } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isInteger(value)) return { ok: false, errors: [{ path: "applicationWindowDays", code: "wrong_type" }] };
  if (value < 0 || value > APPLICATION_WINDOW_MAX_DAYS) return { ok: false, errors: [{ path: "applicationWindowDays", code: "out_of_range" }] };
  return { ok: true, value };
}

type ValidatedInput = {
  language: EvaluationLanguage;
  /** Trimmed, validated job description: posting details are read from it. */
  jobDescription: string;
  asOf: string;
  requirements: JobRequirement[];
  evidence: CandidateEvidenceItem[];
  matches: RequirementMatchItem[];
  applicationForm: ApplicationFormInput | null;
  applicationWindowDays: number | null;
};

function validateInput(input: EvaluationDecisionInput): { ok: true; value: ValidatedInput } | Extract<EvaluationOutcome, { ok: false }> {
  if (!isObject(input)) return { ok: false, reason: "invalid_requirements", errors: [{ path: "$", code: "not_an_object" }] };
  if (input.language !== "ar" && input.language !== "en") {
    return { ok: false, reason: "invalid_language", errors: [{ path: "language", code: "invalid_enum" }] };
  }
  const description = validateJobDescriptionInput(input.jobDescription);
  if (!description.ok) return { ok: false, reason: "invalid_job_description", errors: description.errors };

  const parsed = validateJobRequirementParseResult(input.requirementParseResult, description.value);
  if (!parsed.ok) return { ok: false, reason: "invalid_requirements", errors: prefix("requirementParseResult", parsed.errors) };
  if (!parsed.value.requirements.length) {
    return { ok: false, reason: "no_requirements", errors: [{ path: "requirementParseResult.requirements", code: "empty" }] };
  }

  const profile = validateProfile(input.profile);
  if (!profile.ok) return { ok: false, reason: "invalid_profile", errors: profile.errors };

  const evidence = validateCandidateEvidenceSet(input.evidence, profile.value);
  if (!evidence.ok) return { ok: false, reason: "invalid_evidence", errors: prefix("evidence", evidence.errors) };

  const matches = validateRequirementMatchSet(input.matches, parsed.value.requirements, evidence.value.evidence);
  if (!matches.ok) return { ok: false, reason: "invalid_matches", errors: prefix("matches", matches.errors) };

  const form = validateApplicationForm(input.applicationForm, new Set(parsed.value.requirements.map((requirement) => requirement.id)));
  if (!form.ok) return { ok: false, reason: "invalid_application_form", errors: form.errors };

  const window = validateApplicationWindow(input.applicationWindowDays);
  if (!window.ok) return { ok: false, reason: "invalid_application_window", errors: window.errors };

  return {
    ok: true,
    value: {
      language: input.language,
      jobDescription: description.value,
      asOf: evidence.value.asOf,
      requirements: parsed.value.requirements,
      evidence: evidence.value.evidence,
      matches: matches.value.matches,
      applicationForm: form.value,
      applicationWindowDays: window.value,
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const P = EVALUATION_POLICY;
const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;
const toScore = (ratio: number) => Math.max(0, Math.min(100, Math.round(ratio * 100)));
const tierRank = (tier: EvidenceTier) => EVIDENCE_TIERS.indexOf(tier); // lower = stronger
const SEVERITY_RANK: Record<GapSeverity, number> = { CRITICAL: 0, MODERATE: 1, MINOR: 2, NONE: 3 };
const PRIORITY_RANK: Record<RequirementPriority, number> = { DISQUALIFIER: 0, MANDATORY: 1, PREFERRED: 2, NICE_TO_HAVE: 3 };

const isSupported = (entry: Assessed) => entry.match.status === "MET" || entry.match.status === "PARTIALLY_MET";
const isGap = (entry: Assessed): entry is GapEntry =>
  entry.match.status === "PARTIALLY_MET" || entry.match.status === "MISSING" || entry.match.status === "UNKNOWN";
const proofOf = (entry: Assessed) => entry.cited.filter((item) => item.isSubstantiated);
const unique = (ids: string[]) => [...new Set(ids)];

function weightedAverage(entries: readonly Assessed[], value: (entry: Assessed) => number): number | null {
  const total = entries.reduce((sum, entry) => sum + entry.requirement.weight, 0);
  if (!total) return null;
  return entries.reduce((sum, entry) => sum + entry.requirement.weight * value(entry), 0) / total;
}

const quote = (language: EvaluationLanguage, text: string) => (language === "ar" ? `«${text}»` : `“${text}”`);
const listOf = (language: EvaluationLanguage, items: string[]) => items.join(language === "ar" ? "، " : "; ");

// Counted nouns. English: only exactly 1 is singular ("0.5 years", "1 year").
// Arabic: 1 and 2 have their own forms, 3–10 take the plural, the rest the
// singular accusative; a fractional count reads as the plain singular.
const enCount = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const arCount = (n: number, forms: { one: string; two: string; few: string; many: string }) =>
  !Number.isInteger(n) ? `${n} ${forms.one}`
    : n === 1 ? `${forms.one} واحد${forms.one.endsWith("ة") ? "ة" : ""}`
      : n === 2 ? forms.two
        : n >= 3 && n <= 10 ? `${n} ${forms.few}` : `${n} ${forms.many}`;
const AR_YEAR = { one: "سنة", two: "سنتين", few: "سنوات", many: "سنة" };
const AR_DAY = { one: "يوم", two: "يومين", few: "أيام", many: "يوماً" };
/** "1 year" / "3 years" / "سنة واحدة" / "3 سنوات". */
const yearsText = (language: EvaluationLanguage, n: number) => (language === "ar" ? arCount(n, AR_YEAR) : enCount(n, "year", "years"));
/** "1 day" / "5 days" / "يوم واحد" / "5 أيام". */
const daysText = (language: EvaluationLanguage, n: number) => (language === "ar" ? arCount(n, AR_DAY) : enCount(n, "day", "days"));

/**
 * Years that EXPLICITLY fulfill minYears: verified work years, plus verified
 * applied years only where the posting accepts them (experienceType RELEVANT,
 * or an alternative the posting states and the match cites). No policy credit.
 * Null when the requirement has no stated years or the match carries none.
 */
export function fulfilledYears(entry: AssessedRequirement): number | null {
  const years = explicitFulfillmentYears(entry.requirement, entry.match);
  return years === null ? null : round(years);
}

/**
 * Years credited for COMPENSATION only (PROVISIONAL policy): verified work
 * years in full, applied years at the experienceType's credit, or in full when
 * the match cites an alternative the posting states. Never used for MET or Fit.
 */
export function compensationYears(entry: AssessedRequirement): number | null {
  const experience = entry.requirement.experience;
  const { actualWorkYears: actual, equivalentAppliedYears: equivalent } = entry.match;
  if (!experience || actual === null || equivalent === null) return null;
  const credit = entry.match.acceptedAlternativeSnippet !== null ? 1 : P.compensationYearsCredit[experience.experienceType];
  return round(actual + equivalent * credit);
}

/** Explicit fulfillment degree 0–1 of one applicable requirement (compensation is not fulfillment). */
export function fulfillmentDegree(entry: AssessedRequirement): number {
  const status = entry.match.status;
  if (status === "MET") return 1;
  if (status === "NOT_APPLICABLE") return 0;
  const years = fulfilledYears(entry);
  if (status === "PARTIALLY_MET" && years !== null) {
    return round(Math.min(P.partialYearsFulfillmentCap, years / entry.requirement.experience!.minYears));
  }
  return P.statusFulfillment[status];
}

/**
 * The years shortfall left after compensation, and the shortfall this posting
 * tolerates (PROVISIONAL, context-aware; replaces v1's fixed 75% share): a
 * share of minYears by priority, widened when the posting states an accepted
 * alternative, then clamped to an absolute floor and cap in years. Null for a
 * barrier or a requirement without stated years.
 */
export function compensationTolerance(entry: AssessedRequirement): CompensationTolerance | null {
  const { requirement } = entry;
  const experience = requirement.experience;
  const years = compensationYears(entry);
  if (!experience || years === null || requirement.priority === "DISQUALIFIER") return null;
  const T = P.compensationShortfallTolerance;
  const postingStatesAlternative = requirement.acceptedAlternatives.length > 0;
  const share = T.share[requirement.priority] + (postingStatesAlternative ? T.postingAlternativeShare : 0);
  const allowed = Math.max(T.minYearsShort, Math.min(T.maxYearsShort[requirement.priority], experience.minYears * share));
  return {
    shortfallYears: round(Math.max(0, experience.minYears - years)),
    allowedShortfallYears: round(allowed),
    postingStatesAlternative,
  };
}

/**
 * Whether a gap is offset, and on what basis. Only PARTIALLY_MET non-barrier
 * gaps graded COMPENSABLE / TRANSFERABLE with enough proof (policy) qualify;
 * then a years requirement's shortfall must be within the tolerance this
 * posting allows (compensationTolerance), and qualification requirements need
 * an alternative the posting states. An offset gap is still unmet: the match
 * status is never changed.
 */
export function compensationFor(entry: AssessedRequirement, language: EvaluationLanguage): Compensation | null {
  const { requirement, match } = entry;
  if (isDisqualifier(requirement) || match.status !== "PARTIALLY_MET") return null;
  if (match.gapResolution !== "COMPENSABLE" && match.gapResolution !== "TRANSFERABLE") return null;
  const strengths: readonly string[] = P.compensatingStrengths[match.gapResolution];
  if (!strengths.includes(match.requirementSpecificStrength)) return null;
  const proof = proofOf(entry);
  if (!proof.length) return null;

  const alternative = match.acceptedAlternativeSnippet;
  let basis: CompensationBasis;
  let years: number | null = null;
  let tolerance: CompensationTolerance | null = null;
  if (requirement.experience) {
    years = compensationYears(entry);
    tolerance = compensationTolerance(entry);
    if (years === null || !tolerance || tolerance.shortfallYears > tolerance.allowedShortfallYears) return null;
    basis = alternative !== null ? "POSTING_ALTERNATIVE" : "APPLIED_EXPERIENCE";
  } else if (requirement.qualification) {
    // A degree or certificate is not offset by projects unless the posting says so.
    if (alternative === null) return null;
    basis = "POSTING_ALTERNATIVE";
  } else {
    basis = alternative !== null ? "POSTING_ALTERNATIVE" : "TRANSFERABLE_EVIDENCE";
  }
  return {
    requirementId: requirement.id,
    basis,
    evidenceIds: proof.map((item) => item.id),
    acceptedAlternativeSnippet: alternative,
    effectiveYears: years,
    tolerance,
    text: compensationText(language, basis, requirement, years, tolerance, alternative, experienceGapCause(entry, language)),
  };
}

// ---------------------------------------------------------------------------
// Posting details: lines that describe the job, not the candidate (pay offered,
// openings, deadline, how to apply). Read word for word from the job
// description with no AI step, so they are shown even when Cycle 1 (told not to
// return them) leaves them out. A Cycle 1 "other" requirement that is one of
// these anyway is set aside from every assessment. A barrier is never set
// aside (Eligibility owns it), and a line Cycle 1 read as a requirement about
// the candidate is never listed as a posting detail.
// ---------------------------------------------------------------------------
const POSTING_DETAIL_PATTERNS: ReadonlyArray<readonly [PostingDetailKind, RegExp]> = [
  ["PAY_OFFERED", /\b(salary|salaries|pay range|compensation package|wages?|stipend|per (hour|month|annum|year)|benefits package)\b|راتب|الراتب|رواتب|الأجر|مكافأة شهرية/i],
  ["OPENINGS", /\b(\d+\s+(open\s+)?(positions?|openings?|vacanc(y|ies)|seats?)|number of (positions|openings|vacancies|hires))\b|عدد الشواغر|عدد الوظائف|شواغر/i],
  // "deadline-driven" describes the work, not the posting.
  ["DEADLINE", /\b(deadline(?!-)|closing date|apply (by|before)|applications? (close|closes|are due)|last (date|day) to apply)\b|آخر موعد|الموعد النهائي|تاريخ الإغلاق/i],
  ["APPLICATION_METHOD", /\b(how to apply|send (your |a )?(cv|resume|cover letter)|submit (your |an? )?(cv|resume|application)|email (your )?(cv|resume)|apply (via|through|online))\b|طريقة التقديم|للتقديم|أرسل سيرتك|إرسال السيرة/i],
];
const detailKindOf = (text: string): PostingDetailKind | null => POSTING_DETAIL_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;

/** A posting line is read as one line; a longer block is prose, not a posting fact. */
const POSTING_LINE_MAX_CHARS = 240;
/** List markers removed from the start of a line; what remains is still the employer's words. */
const LINE_MARKER = /^[\s\-–—*•·▪●◦]+/;
/** A requirement excerpt this long or longer, found inside a line, makes the line a requirement line. */
const REQUIREMENT_EXCERPT_MIN_CHARS = 12;

/**
 * A posting line the employer itself labels as application instructions
 * ("How to apply: …", "To apply, …", "طريقة التقديم: …"). The label must open
 * the excerpt and be followed by punctuation, so a requirement that only
 * mentions applying is not caught.
 */
const APPLICATION_LABEL = /^(how to apply|to apply|application (process|instructions|method)|طريقة التقديم|للتقديم)\s*[:：,،\-–—]/i;
/**
 * The only categories a labelled line can be set aside from. Education,
 * experience, language, location and eligibility are about the candidate and
 * are always assessed, even under an application label.
 */
const PROCEDURAL_CATEGORIES: ReadonlySet<string> = new Set(["tool", "skill", "responsibility", "other"]);
/** Cycle 1's wording of a procedural step: what to send, and how. */
const SUBMISSION_STEP = /\b(submit|submission|send|email|e-mail|upload|attach|apply|application|cv|resume|résumé|cover letter|portfolio|github|link|portal|form)\b|أرسل|إرسال|ارفع|رفع|إرفاق|السيرة الذاتية|سيرتك|رسالة تغطية|البوابة|الرابط|نموذج/i;
/** Wording of a candidate requirement: a line that has any of these stays assessed. */
const CANDIDATE_QUALIFICATION = /\b(degree|bachelor'?s?|master'?s?|diploma|phd|doctorate|graduate|years?|experience|experienced|certifi(ed|cate|cation)|licen[cs]ed?|qualif(ied|ication)|must (have|hold|be)|required|requires?|proficien(t|cy)|fluent|fluency|at least|minimum)\b|شهادة|بكالوريوس|ماجستير|دكتوراه|دبلوم|سنوات|سنة|سنتين|خبرة|مؤهل|رخصة|ترخيص|يشترط|يجب|إجادة|حد أدنى|على الأقل/i;

/**
 * True when a requirement is a procedural application step the employer
 * labelled as such, not something about the candidate: an opening application
 * label on its excerpt, a procedural category, and Cycle 1's own wording names
 * a submission step and no qualification. Judged per requirement, so on a
 * mixed line ("How to apply: send your CV; a bachelor's degree is required")
 * the CV step is set aside and the degree is still assessed.
 */
function isLabelledApplicationStep(requirement: JobRequirement): boolean {
  return PROCEDURAL_CATEGORIES.has(requirement.category) &&
    APPLICATION_LABEL.test(normalizeForSnippetMatch(requirement.sourceSnippet).replace(LINE_MARKER, "")) &&
    SUBMISSION_STEP.test(requirement.text) &&
    !CANDIDATE_QUALIFICATION.test(requirement.text);
}

/** The posting-detail kind of a requirement, or null when it is about the candidate. Exported: re-run by the grounding check. */
export function postingDetailKind(requirement: JobRequirement): PostingDetailKind | null {
  if (isDisqualifier(requirement)) return null;
  // Cycle 1 sometimes files labelled application instructions under another
  // category (e.g. "tool"). A barrier, or a candidate requirement on the same
  // labelled line, is never set aside.
  if (isLabelledApplicationStep(requirement)) return "APPLICATION_METHOD";
  if (requirement.category !== "other") return null;
  const kind = detailKindOf(`${requirement.text}\n${requirement.sourceSnippet}`);
  // An "other" requirement whose own wording names a qualification may share its
  // line with posting facts ("Send your CV; must hold a teaching certificate"):
  // it stays assessed unless its own wording is the posting detail, and it is
  // never an application step.
  if (kind && CANDIDATE_QUALIFICATION.test(requirement.text) && (kind === "APPLICATION_METHOD" || detailKindOf(requirement.text) !== kind)) return null;
  return kind;
}

/**
 * Posting details of one posting, in posting order: each line of the job
 * description that names pay, openings, a deadline, or how to apply, word for
 * word, unless Cycle 1 read that line as a requirement about the candidate. A
 * set-aside requirement whose excerpt is on no listed line is listed by its
 * excerpt, so nothing set aside is dropped. Pure; exported and re-run by the
 * grounding check.
 */
export function extractPostingDetails(jobDescription: string, requirements: readonly JobRequirement[]): PostingDetail[] {
  const setAside = requirements.filter((requirement) => postingDetailKind(requirement) !== null);
  const candidateExcerpts = requirements
    .filter((requirement) => postingDetailKind(requirement) === null)
    .map((requirement) => normalizeForSnippetMatch(requirement.sourceSnippet));
  const overlaps = (line: string, excerpt: string) =>
    excerpt.includes(line) || (excerpt.length >= REQUIREMENT_EXCERPT_MIN_CHARS && line.includes(excerpt));

  const details: PostingDetail[] = [];
  const seen = new Set<string>();
  for (const raw of jobDescription.split(/\r?\n/)) {
    const text = raw.replace(LINE_MARKER, "").trim();
    if (!text || text.length > POSTING_LINE_MAX_CHARS || !isVerbatimSnippet(text, jobDescription)) continue;
    const kind = detailKindOf(text);
    const line = normalizeForSnippetMatch(text);
    if (!kind || seen.has(line) || candidateExcerpts.some((excerpt) => overlaps(line, excerpt))) continue;
    seen.add(line);
    details.push({ kind, text, requirementIds: [] });
  }
  for (const requirement of setAside) {
    const excerpt = normalizeForSnippetMatch(requirement.sourceSnippet);
    const listed = details.find((detail) => overlaps(normalizeForSnippetMatch(detail.text), excerpt));
    if (listed) listed.requirementIds.push(requirement.id);
    else details.push({ kind: postingDetailKind(requirement)!, text: requirement.sourceSnippet, requirementIds: [requirement.id] });
  }
  return details;
}

// ---------------------------------------------------------------------------
// Experience gap cause: the underlying reason a years requirement is short,
// read from the cited evidence only (tier, verified period, verbatim excerpt).
// ---------------------------------------------------------------------------
const normalizeForMatch = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, " ").trim();

/** Whether any excerpt names the domain (case- and whitespace-insensitive substring). */
const namesDomain = (items: readonly CandidateEvidenceItem[], domain: string) => {
  const needle = normalizeForMatch(domain);
  return needle.length > 0 && items.some((item) => normalizeForMatch(item.sourceExcerpt).includes(needle));
};

/**
 * Cause of a PARTIALLY_MET years requirement, or null when the cited evidence
 * does not show one (the Cycle 2 gapNote then stands alone). Exported: pure and
 * re-run by the grounding check.
 */
export function experienceGapCause(entry: AssessedRequirement, language: EvaluationLanguage): ExperienceGapCause | null {
  const { requirement, match, cited } = entry;
  const experience = requirement.experience;
  if (!experience || match.status !== "PARTIALLY_MET") return null;
  const work = cited.filter((item) => WORK_YEAR_TIERS.has(item.tier));
  const applied = cited.filter((item) => APPLIED_YEAR_TIERS.has(item.tier));
  const ar = language === "ar";
  const req = quote(language, requirement.text);
  const min = experience.minYears;
  const workYears = round(match.actualWorkYears ?? 0, 1);
  const ids = (items: readonly CandidateEvidenceItem[]) => items.map((item) => item.id);

  if (!work.length) {
    if (!applied.length) return null;
    const appliedYears = round(match.equivalentAppliedYears ?? 0, 1);
    const yearsNote = appliedYears > 0 ? ` (${yearsText(language, appliedYears)})` : "";
    return {
      code: "APPLIED_ONLY",
      evidenceIds: ids(applied),
      text: ar
        ? `يظهر ${req} في ملفك من خلال المشاريع أو الممارسة التطبيقية فقط${yearsNote}، لا من خلال عمل مدفوع أو رسمي.`
        : `Your profile shows ${req} only through projects or hands-on practice${yearsNote}, not through paid or formal work.`,
    };
  }

  if (workYears < min) {
    const undated = work.filter((item) => item.period === null);
    if (undated.length) {
      const one = undated.length === 1;
      return {
        code: "WORK_UNDATED",
        evidenceIds: ids(undated),
        text: ar
          ? `${one ? "خبرة عمل مذكورة" : "خبرات عمل مذكورة"} لـ ${req} بلا تاريخ بداية ونهاية، فلا تُحتسب لها سنوات موثّقة (${workYears} من ${yearsText(language, min)} موثّقة). أضف التواريخ إلى ${one ? "هذه الخبرة" : "هذه الخبرات"}.`
          : `${one ? "A work entry cited for" : "Some work entries cited for"} ${req} ${one ? "has" : "have"} no start and end dates, so ${one ? "it adds" : "they add"} no verified years (${workYears} of the ${min} required ${min === 1 ? "year is" : "years are"} verified). Add the dates to ${one ? "that entry" : "those entries"}.`,
      };
    }
    return {
      code: "WORK_TOO_SHORT",
      evidenceIds: ids(work),
      text: ar
        ? `سجل عملك الموثّق بالتواريخ يُظهر ${workYears} من ${yearsText(language, min)} يتطلبها ${req}.`
        : `Your dated work history shows ${workYears} of the ${yearsText(language, min)} required by ${req}.`,
    };
  }

  // The years are there; what the evidence does not show is the domain.
  const domain = experience.domain;
  if (domain !== null && namesDomain(work, domain)) return null;
  const covers = ar
    ? `سجل عملك يغطي الحد الأدنى من ${yearsText(language, min)} في ${req} (${yearsText(language, workYears)})`
    : `Your work history covers the ${min}-year minimum for ${req} (${yearsText(language, workYears)})`;
  return {
    code: "WORK_DOMAIN_NOT_NAMED",
    evidenceIds: ids(work),
    text: domain !== null
      ? ar
        ? `${covers}، لكن خبرة العمل لا تذكر ${quote(language, domain)} صراحةً. إن كان ذلك الدور يشمل ${quote(language, domain)} فعلاً، فاذكره في وصفه.`
        : `${covers}, but the work entry doesn't name ${quote(language, domain)} explicitly. If that role really involved ${quote(language, domain)}, say so in its description.`
      : ar
        ? `${covers}، لكن خبرة العمل لا توضّح أنها في المجال المطلوب. إن كانت كذلك فعلاً، فوضّح صلة ذلك الدور به.`
        : `${covers}, but the work entry doesn't show this work was in the area the posting asks for. If it was, describe how that role relates to it.`,
  };
}

function compensationText(
  language: EvaluationLanguage,
  basis: CompensationBasis,
  requirement: JobRequirement,
  years: number | null,
  tolerance: CompensationTolerance | null,
  alternative: string | null,
  cause: ExperienceGapCause | null,
): string {
  const req = quote(language, requirement.text);
  // The cause explains the gap; the compensation adds what the cited projects do about it.
  if (basis === "APPLIED_EXPERIENCE" && cause) {
    // The years are covered: the projects support the domain, nothing is "not met" about the years.
    if (cause.code === "WORK_DOMAIN_NOT_NAMED") {
      return language === "ar"
        ? `${cause.text} مشاريعك المذكورة تدعم ذلك، فوضّحه في طلبك.`
        : `${cause.text} Your cited projects back it up; point to them in your application.`;
    }
    return language === "ar"
      ? `${cause.text} مشاريعك وخبرتك التطبيقية تعوّض جزئياً نقص سنوات الخبرة الرسمية، لكن الشرط نفسه غير مستوفى؛ وضّح ذلك في طلبك.`
      : `${cause.text} Your applied projects and hands-on experience offset, but do not meet, the formal years required; make that case in your application.`;
  }
  const yearsPart = years === null || !requirement.experience || !tolerance
    ? ""
    : language === "ar"
      ? ` (${years} من ${yearsText(language, requirement.experience.minYears)} محتسبة للتعويض؛ النقص ${yearsText(language, tolerance.shortfallYears)} ضمن الحد المقبول لهذا الشرط وهو ${yearsText(language, tolerance.allowedShortfallYears)}، وفق سياسة مبدئية)`
      : ` (${years} of ${yearsText(language, requirement.experience.minYears)} credited for compensation; ${yearsText(language, tolerance.shortfallYears)} short, within the ${tolerance.allowedShortfallYears}-year tolerance for this requirement under a provisional policy)`;
  if (language === "ar") {
    switch (basis) {
      case "POSTING_ALTERNATIVE": return `الإعلان يقبل بديلاً عن ${req}: ${quote(language, alternative!)}، وأدلتك تقترب منه دون أن تستوفيه كاملاً${yearsPart}.`;
      case "APPLIED_EXPERIENCE": return `مشاريعك وخبرتك التطبيقية تعوّض جزئياً نقص سنوات الخبرة الرسمية في ${req}، لكن الشرط نفسه غير مستوفى${yearsPart}.`;
      case "TRANSFERABLE_EVIDENCE": return `أدلتك من سياق آخر تعوّض ${req}، لكن الشرط نفسه غير مستوفى كما ورد.`;
    }
  }
  switch (basis) {
    case "POSTING_ALTERNATIVE": return `The posting accepts an alternative to ${req}: ${quote(language, alternative!)}; your evidence comes close to it without fully meeting it${yearsPart}.`;
    case "APPLIED_EXPERIENCE": return `Your applied projects and hands-on experience offset, but do not meet, the formal years required by ${req}${yearsPart}.`;
    case "TRANSFERABLE_EVIDENCE": return `Your evidence from another context offsets ${req}, but the requirement itself is not met as written.`;
  }
}

// ---------------------------------------------------------------------------
// Gap closure: the cause says WHY a gap exists; closure says whether it can be
// defended today, what closes it (and whether learning can), how long that
// takes, and whether that fits the days left to apply. Validated inputs only.
// ---------------------------------------------------------------------------
const DAYS_PER_YEAR = 365;

type ClosureRoute = {
  path: GapClosurePath;
  days: readonly [number, number] | null;
  shortYears: number | null;
  /** Learnable, but Cycle 2 judged it beyond short, targeted effort (NON_BRIDGEABLE). */
  slow: boolean;
};

/** Personal circumstances: where the candidate is, or may work. They are stated, never learned. */
const isPersonalCircumstance = (requirement: JobRequirement) =>
  requirement.expectedEvidence === "self_declaration" || requirement.category === "location" || requirement.category === "eligibility";

/** One severity step up, for a learnable gap Cycle 2 judged NON_BRIDGEABLE. */
const SLOWER_SEVERITY: Record<Exclude<GapSeverity, "NONE">, Exclude<GapSeverity, "NONE">> = { MINOR: "MODERATE", MODERATE: "CRITICAL", CRITICAL: "CRITICAL" };

function closureRoute(entry: AssessedRequirement): ClosureRoute {
  const { requirement, match } = entry;
  const C = P.closureDays;
  const route = (path: GapClosurePath, days: readonly [number, number] | null, shortYears: number | null = null, slow = false): ClosureRoute => ({ path, days, shortYears, slow });
  // Not stated is missing information, not a missing capability.
  if (match.status === "UNKNOWN") return route("PROFILE_UPDATE", C.PROFILE_UPDATE);
  if (isDisqualifier(requirement)) {
    // A proven-missing barrier is final; a partly shown one is a condition to confirm.
    return match.status === "MISSING" ? route("NOT_CLOSEABLE", null) : route("PROFILE_UPDATE", C.PROFILE_UPDATE);
  }
  if (requirement.experience) {
    // The years may already be there, only unstated: dates or the domain missing from the entry.
    const cause = experienceGapCause(entry, "en");
    if (cause?.code === "WORK_UNDATED" || cause?.code === "WORK_DOMAIN_NOT_NAMED") return route("PROFILE_UPDATE", C.PROFILE_UPDATE);
    const shortYears = round(Math.max(0, requirement.experience.minYears - (fulfilledYears(entry) ?? 0)), 2);
    if (shortYears === 0) return route("PROFILE_UPDATE", C.PROFILE_UPDATE);
    // Calendar time in such a role: study cannot compress it.
    const days = Math.ceil(shortYears * DAYS_PER_YEAR);
    return route("EXPERIENCE_TIME", [days, days], shortYears);
  }
  if (requirement.qualification) return route("CREDENTIAL", C.CREDENTIAL[requirement.qualification.level]);
  // A personal circumstance (location, authorization) is not learned.
  if (isPersonalCircumstance(requirement)) return route("NOT_CLOSEABLE", null);
  // Claimed but never shown in use: describing a real use closes it.
  if (match.status === "PARTIALLY_MET" && entry.cited.length > 0 && proofOf(entry).length === 0) return route("PROFILE_UPDATE", C.PROFILE_UPDATE);
  // NON_BRIDGEABLE means "not closable before applying with short effort", not
  // "unlearnable": a skill, tool, language, or duty is still learned and shown,
  // only on the slower estimate.
  const slow = match.gapResolution === "NON_BRIDGEABLE";
  if (requirement.category === "language" || requirement.expectedEvidence === "language_proficiency") return route("SKILL_BUILDING", C.LANGUAGE, null, slow);
  const severity = match.gapSeverity === "NONE" ? "MINOR" : match.gapSeverity;
  return route("SKILL_BUILDING", C.SKILL_BUILDING[slow ? SLOWER_SEVERITY[severity] : severity], null, slow);
}

function gapDefensibility(entry: AssessedRequirement, compensated: boolean): GapDefensibility {
  if (compensated) return "DEFENSIBLE";
  if (isDisqualifier(entry.requirement)) return "NOT_DEFENSIBLE";
  const resolution = entry.match.gapResolution;
  return (resolution === "COMPENSABLE" || resolution === "TRANSFERABLE") && proofOf(entry).length > 0 ? "ARGUABLE" : "NOT_DEFENSIBLE";
}

function windowFitOf(days: readonly [number, number] | null, windowDays: number | null): WindowFit {
  if (!days) return "NOT_CLOSEABLE";
  if (windowDays === null) return "NO_WINDOW";
  if (days[1] <= windowDays) return "WITHIN_WINDOW";
  if (days[0] <= windowDays) return "TIGHT";
  return "EXCEEDS_WINDOW";
}

/**
 * What the profile itself shows for a gap, for the explanation text only:
 * UNSTATED (status UNKNOWN: the profile is silent, not proven lacking),
 * CLAIM_ONLY (cited, but no substantiated use), PARTIAL_PROOF (some
 * substantiated evidence), NONE (nothing cited).
 */
type EvidenceBasis = "UNSTATED" | "CLAIM_ONLY" | "PARTIAL_PROOF" | "NONE";

function evidenceBasisOf(entry: AssessedRequirement): EvidenceBasis {
  if (entry.match.status === "UNKNOWN") return "UNSTATED";
  if (!entry.cited.length) return "NONE";
  return proofOf(entry).length ? "PARTIAL_PROOF" : "CLAIM_ONLY";
}

function closureText(
  language: EvaluationLanguage,
  defensibility: GapDefensibility,
  route: ClosureRoute,
  fit: WindowFit,
  windowDays: number | null,
  basis: EvidenceBasis,
): string {
  const ar = language === "ar";
  const days = route.days;
  const span = !days ? "" : days[0] === days[1] ? daysText(language, days[0]) : ar ? `${days[0]}–${days[1]} يوماً` : `${days[0]}–${days[1]} days`;
  const notYet = {
    UNSTATED: ar ? "ملفك لا يذكر هذه النقطة: هي غير مؤكدة، وليست فجوة مثبتة." : "Your profile doesn't say either way: this is unconfirmed, not a proven gap.",
    CLAIM_ONLY: ar ? "ملفك يذكر هذه النقطة، لكنه لا يُظهر استخدامها فعلياً بعد." : "Your profile mentions this, but doesn't show it in use yet.",
    PARTIAL_PROOF: ar ? "ملفك يُظهر جزءاً من ذلك، لكن ليس بما يكفي للدفاع عنه بعد." : "Your profile shows part of this, but not enough to argue it yet.",
    NONE: ar ? "لا شيء في ملفك يدعم هذه النقطة بعد." : "Nothing in your profile argues for this yet.",
  }[basis];
  const defend = {
    DEFENSIBLE: ar ? "يمكنك الدفاع عن هذه الفجوة الآن: أدلتك المذكورة تعوّضها." : "You can defend this gap now: your cited evidence offsets it.",
    ARGUABLE: ar ? "لديك أدلة قريبة يمكنك ذكرها، لكنها لا تكفي لتغطية هذا الشرط." : "You have related evidence you can raise, but it does not carry this requirement.",
    NOT_DEFENSIBLE: notYet,
  }[defensibility];
  let close = "";
  switch (route.path) {
    case "PROFILE_UPDATE": {
      const within = daysText(language, days![1]);
      close = basis === "CLAIM_ONLY"
        ? ar ? `إن كنت قد استخدمتها فعلاً، فوصف مثال حقيقي في ملفك يسدّ الفجوة سريعاً (خلال ${within} تقريباً).` : `If you have used it, describing a real example in your profile closes this quickly (within about ${within}).`
        : ar ? `إن كان ذلك صحيحاً، فذِكره في ملفك يسدّ الفجوة سريعاً (خلال ${within} تقريباً).` : `If it is true, stating it in your profile closes this quickly (within about ${within}).`;
      break;
    }
    case "SKILL_BUILDING":
      close = route.slow
        ? ar ? `يمكن تعلّمها، لكن ليس بجهد قصير: نحو ${span} من العمل المركّز لاكتسابها وإظهارها.` : `Learnable, but not with short effort: about ${span} of focused work to learn it and show it.`
        : ar ? `يمكن تعلّمها: نحو ${span} من العمل المركّز لاكتسابها وإظهارها.` : `Learnable: about ${span} of focused work to learn it and show it.`;
      break;
    case "CREDENTIAL":
      close = ar ? `لا يسدّها إلا الحصول على المؤهل نفسه: نحو ${span}.` : `Only obtaining the credential closes this: about ${span}.`;
      break;
    case "EXPERIENCE_TIME":
      close = ar
        ? `لا يسدّها التعلّم: تحتاج نحو ${yearsText(language, route.shortYears!)} إضافية من العمل الموثّق (${span}).`
        : `Study can't close this: it needs about ${route.shortYears} more ${route.shortYears === 1 ? "year" : "years"} of verified work (${span}).`;
      break;
    case "NOT_CLOSEABLE":
      close = ar ? "هذا ظرف شخصي أو شرط قائم، لا يُسدّ بالتعلّم." : "This is a personal circumstance or a fixed condition, not something learning closes.";
      break;
  }
  const left = windowDays === null ? "" : daysText(language, windowDays);
  const fitText = windowDays === null || fit === "NO_WINDOW" || fit === "NOT_CLOSEABLE"
    ? ""
    : {
      WITHIN_WINDOW: ar ? `وهذا يناسب ${left} المتبقية للتقديم.` : `That fits the ${left} left to apply.`,
      TIGHT: ar ? `وهذا ضيّق مقارنةً بـ ${left} المتبقية للتقديم.` : `That is tight for the ${left} left to apply.`,
      EXCEEDS_WINDOW: ar ? `وهذا يتجاوز ${left} المتبقية للتقديم.` : `That does not fit the ${left} left to apply.`,
    }[fit];
  return [defend, close, fitText].filter(Boolean).join(" ");
}

/**
 * Defensibility, closure path, and time-to-close vs. the application window of
 * one gap. Exported: pure and re-run by the grounding check.
 */
export function gapClosure(
  entry: AssessedRequirement,
  compensated: boolean,
  applicationWindowDays: number | null,
  language: EvaluationLanguage,
): GapClosure {
  const route = closureRoute(entry);
  const defensibility = gapDefensibility(entry, compensated);
  const windowFit = windowFitOf(route.days, applicationWindowDays);
  return {
    defensibility,
    path: route.path,
    learnable: route.path === "SKILL_BUILDING" || route.path === "CREDENTIAL",
    estimatedDays: route.days ? { min: route.days[0], max: route.days[1] } : null,
    windowFit,
    text: closureText(language, defensibility, route, windowFit, applicationWindowDays, evidenceBasisOf(entry)),
  };
}

/**
 * Gaps that matter (uncompensated, non-barrier, MODERATE / CRITICAL) and cannot
 * close in the window, and what that does to the decision. Decisive gaps are
 * the MANDATORY ones: one that nothing argues for (NOT_DEFENSIBLE) means
 * IMPROVE_FIRST; if every decisive gap is ARGUABLE the decision is capped at
 * APPLY_WITH_CONDITIONS. No window, or nothing decisive out of reach: NONE.
 */
export function assessApplicationWindow(gapAnalysis: readonly GapAnalysisEntry[], applicationWindowDays: number | null): ApplicationWindowAssessment {
  if (applicationWindowDays === null) return { daysRemaining: null, notCloseableInWindowIds: [], decisiveGapIds: [], effect: "NONE" };
  const late = gapAnalysis.filter((entry) =>
    entry.priority !== "DISQUALIFIER" && !entry.compensated &&
    (entry.gapSeverity === "MODERATE" || entry.gapSeverity === "CRITICAL") &&
    (entry.closure?.windowFit === "EXCEEDS_WINDOW" || entry.closure?.windowFit === "NOT_CLOSEABLE"));
  const decisive = late.filter((entry) => entry.priority === "MANDATORY");
  return {
    daysRemaining: applicationWindowDays,
    notCloseableInWindowIds: late.map((entry) => entry.requirementId),
    decisiveGapIds: decisive.map((entry) => entry.requirementId),
    effect: !decisive.length
      ? "NONE"
      : decisive.some((entry) => entry.closure?.defensibility === "NOT_DEFENSIBLE") ? "IMPROVE_FIRST" : "CAPPED_AT_CONDITIONS",
  };
}

/** Strength of the cited proof relative to what the requirement asks for (0–1). */
export function evidenceStrength(entry: AssessedRequirement, compensated: boolean): number {
  if (!entry.cited.length) return 0;
  if (compensated) return P.compensatedTierStrength;
  const natural: readonly EvidenceTier[] = P.naturalProofTiers[entry.requirement.expectedEvidence];
  return Math.max(...entry.cited.map((item) => (natural.includes(item.tier) ? 1 : P.tierStrength[item.tier])));
}

// ---------------------------------------------------------------------------
// Dimensions (exported: each is deterministic and independently testable)
// ---------------------------------------------------------------------------
export function evaluateEligibility(disqualifiers: readonly AssessedRequirement[], language: EvaluationLanguage): EligibilityDimension {
  const blocking = disqualifiers.filter((entry) => entry.match.status === "MISSING");
  // PARTIALLY_MET on a barrier is still not proven: it stays unresolved, never a rejection.
  const unresolved = disqualifiers.filter((entry) => entry.match.status === "UNKNOWN" || entry.match.status === "PARTIALLY_MET");
  const texts = (entries: readonly Assessed[]) => listOf(language, entries.map((entry) => quote(language, entry.requirement.text)));

  if (blocking.length) {
    return {
      status: "INELIGIBLE",
      blockingRequirementIds: blocking.map((entry) => entry.requirement.id),
      unresolvedRequirementIds: unresolved.map((entry) => entry.requirement.id),
      explanation:
        language === "ar"
          ? `يشترط الإعلان صراحةً ما يلي ولا يستوفيه ملفك: ${texts(blocking)}.`
          : `The posting explicitly requires the following, which your profile does not meet: ${texts(blocking)}.`,
    };
  }
  if (unresolved.length) {
    return {
      status: "UNRESOLVED_CONDITIONS",
      blockingRequirementIds: [],
      unresolvedRequirementIds: unresolved.map((entry) => entry.requirement.id),
      explanation:
        language === "ar"
          ? `شروط صريحة في الإعلان لم يثبتها ملفك بعد: ${texts(unresolved)}.`
          : `Explicit conditions in the posting that your profile does not yet confirm: ${texts(unresolved)}.`,
    };
  }
  return {
    status: "ELIGIBLE",
    blockingRequirementIds: [],
    unresolvedRequirementIds: [],
    explanation: disqualifiers.length
      ? language === "ar"
        ? "ملفك يثبت استيفاء جميع الشروط الصريحة في الإعلان."
        : "Your profile confirms every explicit condition in the posting."
      : language === "ar"
        ? "لا يتضمن الإعلان شروطاً إقصائية صريحة."
        : "The posting states no explicit eligibility barriers.",
  };
}

function fitBand(score: number): FitBand {
  if (score >= P.fitBandMin.HIGH) return "HIGH";
  if (score >= P.fitBandMin.MODERATE) return "MODERATE";
  return "LOW";
}

/** Weighted coverage: Σ(weight x fulfillment) / Σ weight over the assessed requirements. */
export function evaluateFit(assessed: readonly AssessedRequirement[]): FitDimension {
  const coverage = (priority: RequirementPriority) => {
    const value = weightedAverage(assessed.filter((entry) => entry.requirement.priority === priority), fulfillmentDegree);
    return value === null ? null : round(value);
  };
  const score = toScore(weightedAverage(assessed, fulfillmentDegree) ?? 0);
  return {
    score,
    band: fitBand(score),
    assessedWeight: assessed.reduce((sum, entry) => sum + entry.requirement.weight, 0),
    mandatoryCoverage: coverage("MANDATORY"),
    preferredCoverage: coverage("PREFERRED"),
    niceToHaveCoverage: coverage("NICE_TO_HAVE"),
  };
}

function transferabilityText(language: EvaluationLanguage, basis: TransferabilityBasis, requirementText: string): string {
  const req = quote(language, requirementText);
  if (language === "ar") {
    switch (basis) {
      case "DIRECT_WORK": return `دليلك على ${req} خبرة عمل في سياق مختلف عمّا يطلبه الشرط.`;
      case "APPLIED_PROJECT": return `دليلك على ${req} مشروع منجز وليس النوع المعتاد من الإثبات.`;
      case "FORMAL_TRAINING": return `دليلك على ${req} تعليم أو تدريب رسمي وليس خبرة عملية.`;
      case "HANDS_ON_PRACTICE": return `دليلك على ${req} تدريب عملي أو تطوع وليس خبرة عمل رسمية.`;
      case "CLAIM_ONLY": return `${req} مذكور كمهارة فقط دون استخدام موصوف يثبتها.`;
    }
  }
  switch (basis) {
    case "DIRECT_WORK": return `Your evidence for ${req} is work in a different context than the requirement asks for.`;
    case "APPLIED_PROJECT": return `Your evidence for ${req} is a delivered project, not the usual kind of proof.`;
    case "FORMAL_TRAINING": return `Your evidence for ${req} is formal education or training, not practical experience.`;
    case "HANDS_ON_PRACTICE": return `Your evidence for ${req} is an internship, practice, or volunteering, not formal work.`;
    case "CLAIM_ONLY": return `${req} is only listed as a skill, with no described use that proves it.`;
  }
}

function competitivenessBand(score: number, substantiatedRatio: number): CompetitivenessBand {
  if (substantiatedRatio === 0) return "WEAK";
  let band: CompetitivenessBand =
    score >= P.competitivenessBandMin.STRONG
      ? "STRONG"
      : score >= P.competitivenessBandMin.COMPETITIVE
        ? "COMPETITIVE"
        : score >= P.competitivenessBandMin.DEVELOPING
          ? "DEVELOPING"
          : "WEAK";
  // Mostly-claimed coverage cannot read as competitive, whatever the score.
  if (substantiatedRatio < P.substantiatedRatioForCompetitive && (band === "STRONG" || band === "COMPETITIVE")) band = "DEVELOPING";
  return band;
}

/**
 * How convincingly the covered part of the posting is proven (coverage itself
 * is Fit, so it is not counted twice): Σ(w x f x s) / Σ(w x f), where w is the
 * requirement weight, f its fulfillment degree, and s = requirement-relative
 * evidence strength x the Cycle 2 requirementSpecificStrength factor. Evidence
 * that is the natural proof for the requirement counts in full, other tiers at
 * their policy strength, and a compensated gap's proof in full.
 */
export function evaluateCompetitiveness(assessed: readonly AssessedRequirement[], language: EvaluationLanguage): CompetitivenessDimension {
  const compensations = assessed.flatMap((entry) => compensationFor(entry, language) ?? []);
  const compensated = new Set(compensations.map((item) => item.requirementId));
  let covered = 0;
  let proven = 0;
  for (const entry of assessed) {
    const share = entry.requirement.weight * fulfillmentDegree(entry);
    covered += share;
    proven += share * evidenceStrength(entry, compensated.has(entry.requirement.id)) * P.requirementStrengthFactor[entry.match.requirementSpecificStrength];
  }
  const score = toScore(covered ? proven / covered : 0);

  const supported = assessed.filter(isSupported);
  const substantiated = supported.filter((entry) => proofOf(entry).length > 0);
  const substantiatedRatio = supported.length ? round(substantiated.length / supported.length) : 0;

  const transferabilityNotes: TransferabilityNote[] = [];
  for (const entry of supported) {
    const natural: readonly EvidenceTier[] = P.naturalProofTiers[entry.requirement.expectedEvidence];
    if (!entry.cited.length || entry.cited.some((item) => natural.includes(item.tier))) continue;
    const strongest = entry.cited.reduce((best, item) => (tierRank(item.tier) < tierRank(best) ? item.tier : best), entry.cited[0].tier);
    const basis: TransferabilityBasis = strongest === "CLAIMED_SKILL" || strongest === "UNVERIFIED" ? "CLAIM_ONLY" : strongest;
    transferabilityNotes.push({
      requirementId: entry.requirement.id,
      evidenceIds: entry.cited.filter((item) => item.tier === strongest).map((item) => item.id),
      strongestTier: strongest,
      basis,
      text: transferabilityText(language, basis, entry.requirement.text),
    });
  }

  return { score, band: competitivenessBand(score, substantiatedRatio), substantiatedRatio, transferabilityNotes, compensations };
}

/**
 * Readiness from the non-barrier gaps: compensated gaps never block; an
 * uncompensated CRITICAL + NON_BRIDGEABLE gap, a high weighted gap load, or
 * several uncompensated CRITICAL gaps mean SIGNIFICANT_GAPS.
 */
export function evaluateReadiness(
  eligibility: EligibilityDimension,
  fit: FitDimension,
  competitiveness: CompetitivenessDimension,
  assessed: readonly AssessedRequirement[],
): ReadinessDimension {
  const compensated = new Set(competitiveness.compensations.map((item) => item.requirementId));
  const gaps = assessed.filter(isGap);
  // Not stated is missing information, not a missing capability: an UNKNOWN item adds no
  // gap load and is never a critical gap. It still blocks READY_NOW (unknownMandatory below).
  const open = gaps.filter((entry) => !compensated.has(entry.requirement.id) && entry.match.status !== "UNKNOWN");
  const load = fit.assessedWeight
    ? open.reduce((sum, entry) => sum + entry.requirement.weight * P.severityLoad[entry.match.gapSeverity], 0) / fit.assessedWeight
    : 0;
  const gapLoad = round(load);
  const critical = open.filter((entry) => entry.match.gapSeverity === "CRITICAL");
  const nonBridgeable = open.filter((entry) => entry.match.gapResolution === "NON_BRIDGEABLE");
  const ids = (entries: readonly Assessed[]) => entries.map((entry) => entry.requirement.id);
  const compensatedGaps = gaps.filter((entry) => compensated.has(entry.requirement.id));
  const base = {
    gapLoad,
    criticalGapIds: ids(critical),
    nonBridgeableGapIds: ids(nonBridgeable),
    compensatedGapIds: ids(compensatedGaps),
    compensatedMandatoryGapIds: ids(compensatedGaps.filter((entry) => entry.requirement.priority === "MANDATORY")),
  };

  if (eligibility.status === "INELIGIBLE") return { status: "BLOCKED", ...base };
  const severeNonBridgeable = nonBridgeable.some((entry) => entry.match.gapSeverity !== "MINOR");
  if (fit.band === "LOW" || severeNonBridgeable || gapLoad >= P.significantGapLoad || critical.length >= P.significantCriticalGapCount) {
    return { status: "SIGNIFICANT_GAPS", ...base };
  }
  const unknownMandatory = gaps.some((entry) => entry.match.status === "UNKNOWN" && entry.requirement.priority === "MANDATORY");
  // A compensated mandatory requirement is still not met as written: never READY_NOW.
  if (fit.band === "HIGH" && open.every((entry) => entry.match.gapSeverity === "MINOR") && !unknownMandatory && !base.compensatedMandatoryGapIds.length) {
    return { status: "READY_NOW", ...base };
  }
  return { status: "NEEDS_TARGETED_PREP", ...base };
}

/** Compensation never makes a knockout PASS: a screener reads the requirement as written. */
function knockoutOutcome(entry: Assessed): KnockoutOutcome {
  switch (entry.match.status) {
    case "MET":
    case "NOT_APPLICABLE":
      return "PASS";
    case "MISSING":
      return "FAIL";
    case "UNKNOWN":
      return "UNKNOWN";
    case "PARTIALLY_MET":
      return "AT_RISK";
  }
}

/**
 * Knockout / ATS screening RISK. DISQUALIFIERs are not screening checks: a
 * proven barrier is Eligibility's (INELIGIBLE -> DO_NOT_APPLY), an unverified
 * one is listed as unresolved. Without the form, status is UNKNOWN
 * (FORM_UNAVAILABLE) and the likely knockouts are the mandatory years /
 * qualification conditions. Screening never rejects.
 */
export function evaluateScreening(
  all: readonly AssessedRequirement[],
  eligibility: EligibilityDimension,
  applicationForm: ApplicationFormInput | null,
  language: EvaluationLanguage,
): ScreeningAssessment {
  const formIds = applicationForm ? new Set(applicationForm.knockoutRequirementIds) : null;
  const inScope = formIds ? all.filter((entry) => formIds.has(entry.requirement.id)) : all;
  const candidates = inScope.filter((entry) =>
    !isDisqualifier(entry.requirement) &&
    (formIds !== null || (entry.requirement.priority === "MANDATORY" && (entry.requirement.experience !== null || entry.requirement.qualification !== null)))
  );
  const knockoutChecks: KnockoutCheck[] = candidates.map((entry) => ({
    requirementId: entry.requirement.id,
    outcome: knockoutOutcome(entry),
    confirmedByForm: formIds !== null,
  }));
  const eligibilityConditionIds = inScope.filter((entry) => isDisqualifier(entry.requirement)).map((entry) => entry.requirement.id);
  const unverifiedConditions = new Set(eligibility.unresolvedRequirementIds);
  const checkIds = (...outcomes: KnockoutOutcome[]) => knockoutChecks.filter((check) => outcomes.includes(check.outcome)).map((check) => check.requirementId);
  const riskRequirementIds = checkIds("AT_RISK", "FAIL");
  const unresolvedRequirementIds = [...checkIds("UNKNOWN"), ...eligibilityConditionIds.filter((id) => unverifiedConditions.has(id))];

  const unknownReasons: ScreeningUnknownReason[] = [];
  if (!applicationForm) unknownReasons.push("FORM_UNAVAILABLE");
  if (unresolvedRequirementIds.length) unknownReasons.push("CONDITION_UNVERIFIED");
  const status: ScreeningStatus = !applicationForm
    ? "UNKNOWN"
    : checkIds("FAIL").length
      ? "LIKELY_FILTERED"
      : unresolvedRequirementIds.length
        ? "UNKNOWN"
        : riskRequirementIds.length
          ? "AT_RISK"
          : "LIKELY_PASS";

  const ar = language === "ar";
  const parts: string[] = [];
  if (!applicationForm) {
    parts.push(ar
      ? "أسئلة الفرز في نموذج التقديم غير متوفرة، لذا نتيجة الفرز غير معروفة؛ هذا ليس رفضاً. الشروط المدرجة هي الأكثر احتمالاً أن تُفرز عليها الطلبات."
      : "The application form's screening questions are not available, so the screening outcome is unknown; this is not a rejection. The listed requirements are the most likely knockout filters.");
  } else {
    parts.push({
      LIKELY_PASS: ar ? "من المرجح أن يجتاز طلبك أسئلة الفرز في النموذج." : "Your application is likely to pass the form's screening questions.",
      AT_RISK: ar ? "قد تُفرز بعض إجاباتك في النموذج؛ وضّح كيف تستوفي هذه الشروط." : "Some answers on the form may be screened out; make clear how you meet these conditions.",
      LIKELY_FILTERED: ar ? "من المرجح أن يُستبعد الطلب عند أحد أسئلة الفرز في النموذج، لكن هذا خطر فرز وليس شرطاً إقصائياً مثبتاً." : "The application is likely to be filtered out on one of the form's screening questions; this is a screening risk, not a proven disqualifier.",
      UNKNOWN: ar ? "لا يمكن تقدير نتيجة الفرز لأن ملفك لا يؤكد بعض ما يسأل عنه النموذج؛ هذا ليس رفضاً." : "The screening outcome cannot be assessed because your profile does not confirm some of what the form asks; this is not a rejection.",
    }[status]);
  }
  if (unresolvedRequirementIds.length) {
    parts.push(ar ? "أكّد الشروط غير المذكورة في ملفك قبل التقديم." : "Confirm the conditions your profile does not state before applying.");
  }
  if (eligibilityConditionIds.length) {
    parts.push(ar ? "الشروط الإقصائية تُقيَّم في الأهلية وليس هنا." : "Eligibility barriers are assessed under Eligibility, not here.");
  }
  return {
    status,
    applicationFormKnown: applicationForm !== null,
    unknownReasons,
    knockoutChecks,
    riskRequirementIds,
    unresolvedRequirementIds,
    eligibilityConditionIds,
    explanation: parts.join(" "),
  };
}

type DecisionContext = {
  eligibility: EligibilityDimension;
  competitiveness: CompetitivenessDimension;
  readiness: ReadinessDimension;
  screening: ScreeningAssessment;
  /** Optional: absent (or effect NONE) leaves the decision exactly as without a window. */
  applicationWindow?: ApplicationWindowAssessment;
};

/**
 * The decision.
 * - DO_NOT_APPLY only from a proven barrier (Eligibility INELIGIBLE). Neither
 *   screening nor any non-barrier gap can produce it.
 * - IMPROVE_FIRST through severity and resolution (uncompensated CRITICAL, or
 *   SIGNIFICANT_GAPS), never merely because a gap is MANDATORY.
 * - APPLY_NOW needs everything explicit: eligible, READY_NOW, competitive, no
 *   compensated MANDATORY gap, and no at-risk or unresolved likely knockout.
 * - Gap-closure feasibility (only with a window): a MANDATORY gap that cannot
 *   close before the posting does -> IMPROVE_FIRST when nothing argues for it,
 *   otherwise at most APPLY_WITH_CONDITIONS (assessApplicationWindow). It can
 *   only lower the decision, and never to DO_NOT_APPLY.
 * - Otherwise APPLY_WITH_CONDITIONS (unresolved conditions, compensated gaps,
 *   screening risk, targeted gaps).
 */
export function decide({ eligibility, competitiveness, readiness, screening, applicationWindow }: DecisionContext): Decision {
  if (eligibility.status === "INELIGIBLE") return "DO_NOT_APPLY";
  if (readiness.status === "SIGNIFICANT_GAPS" || competitiveness.band === "WEAK" || readiness.criticalGapIds.length > 0) return "IMPROVE_FIRST";
  const windowEffect = applicationWindow?.effect ?? "NONE";
  if (windowEffect === "IMPROVE_FIRST") return "IMPROVE_FIRST";
  const screeningClear = screening.riskRequirementIds.length === 0 && screening.unresolvedRequirementIds.length === 0;
  if (
    windowEffect === "NONE" &&
    eligibility.status === "ELIGIBLE" &&
    readiness.status === "READY_NOW" &&
    readiness.compensatedMandatoryGapIds.length === 0 &&
    (competitiveness.band === "STRONG" || competitiveness.band === "COMPETITIVE") &&
    screeningClear
  ) {
    return "APPLY_NOW";
  }
  return "APPLY_WITH_CONDITIONS";
}

// ---------------------------------------------------------------------------
// Explanation (grounded: ids come from validated inputs, text from templates,
// requirement text, verbatim evidence excerpts, and verbatim gap notes only)
// ---------------------------------------------------------------------------
function buildStrengths(assessed: readonly Assessed[], language: EvaluationLanguage): DecisionStrength[] {
  const rows = assessed
    .filter(isSupported)
    .map((entry) => ({ entry, proof: proofOf(entry) }))
    .filter((row) => row.proof.length > 0);
  // MET before PARTIALLY_MET, then by priority, then heavier first; posting order otherwise (stable sort).
  rows.sort((a, b) =>
    (a.entry.match.status === "MET" ? 0 : 1) - (b.entry.match.status === "MET" ? 0 : 1) ||
    PRIORITY_RANK[a.entry.requirement.priority] - PRIORITY_RANK[b.entry.requirement.priority] ||
    b.entry.requirement.weight - a.entry.requirement.weight
  );
  return rows.map(({ entry, proof }) => {
    const excerpts = listOf(language, proof.map((item) => quote(language, item.sourceExcerpt)));
    const req = quote(language, entry.requirement.text);
    const met = entry.match.status === "MET";
    return {
      requirementId: entry.requirement.id,
      evidenceIds: proof.map((item) => item.id),
      text:
        language === "ar"
          ? `${met ? "تستوفي" : "تستوفي جزئياً"} ${req}، والدليل: ${excerpts}`
          : `${met ? "Meets" : "Partly meets"} ${req}, shown by: ${excerpts}`,
    };
  });
}

const STATUS_LABEL: Record<EvaluationLanguage, Record<GapStatus | "COMPENSATED", string>> = {
  en: { MISSING: "missing", PARTIALLY_MET: "partly met", UNKNOWN: "not stated", COMPENSATED: "offset, not met" },
  ar: { MISSING: "غير مستوفى", PARTIALLY_MET: "مستوفى جزئياً", UNKNOWN: "غير مذكور", COMPENSATED: "معوَّض وغير مستوفى" },
};

/** One remediation step per gap, bound to its requirementId, verbatim gapNote, and cited evidence. */
export function buildActionItems(
  all: readonly AssessedRequirement[],
  eligibility: EligibilityDimension,
  competitiveness: CompetitivenessDimension,
  language: EvaluationLanguage,
  applicationWindowDays: number | null = null,
): DecisionActionItem[] {
  const blocking = new Set(eligibility.blockingRequirementIds);
  const compensated = new Set(competitiveness.compensations.map((item) => item.requirementId));
  // When the posting excludes the candidate, other gaps are moot: only the barrier is listed.
  const rows = all.filter(isGap).filter((entry) => eligibility.status !== "INELIGIBLE" || blocking.has(entry.requirement.id));
  const rank = (entry: GapEntry) =>
    isDisqualifier(entry.requirement) ? 0 : compensated.has(entry.requirement.id) ? 10 : 1 + SEVERITY_RANK[entry.match.gapSeverity];
  rows.sort((a, b) => rank(a) - rank(b) || b.requirement.weight - a.requirement.weight);

  return rows.map((entry) => {
    const { status, gapNote } = entry.match;
    const isCompensated = compensated.has(entry.requirement.id);
    const kind: ActionItemKind = isDisqualifier(entry.requirement)
      ? "RESOLVE_CONDITION"
      : status === "UNKNOWN"
        ? "CLARIFY"
        : isCompensated
          ? "FRAME_COMPENSATION"
          : status === "PARTIALLY_MET" && proofOf(entry).length === 0
            ? "PROVE_CLAIM"
            : "CLOSE_GAP";
    const label = STATUS_LABEL[language][isCompensated ? "COMPENSATED" : status];
    const gapCause = experienceGapCause(entry, language);
    const closure = gapClosure(entry, isCompensated, applicationWindowDays, language);
    return {
      requirementId: entry.requirement.id,
      status,
      kind,
      priority: entry.requirement.priority,
      weight: entry.requirement.weight,
      gapSeverity: entry.match.gapSeverity,
      gapResolution: entry.match.gapResolution,
      compensated: isCompensated,
      gapNote,
      linkedEvidenceIds: [...entry.match.matchedEvidenceIds],
      ...(gapCause ? { gapCause } : {}),
      closure,
      text: `${quote(language, entry.requirement.text)} (${label}): ${gapNote}`,
    };
  });
}

function buildGapAnalysis(
  all: readonly Assessed[],
  competitiveness: CompetitivenessDimension,
  language: EvaluationLanguage,
  applicationWindowDays: number | null,
): GapAnalysisEntry[] {
  const compensated = new Set(competitiveness.compensations.map((item) => item.requirementId));
  return all.filter(isGap).map((entry) => {
    const gapCause = experienceGapCause(entry, language);
    const closure = gapClosure(entry, compensated.has(entry.requirement.id), applicationWindowDays, language);
    return {
      requirementId: entry.requirement.id,
      priority: entry.requirement.priority,
      weight: entry.requirement.weight,
      status: entry.match.status,
      gapSeverity: entry.match.gapSeverity,
      gapResolution: entry.match.gapResolution,
      requirementSpecificStrength: entry.match.requirementSpecificStrength,
      postingSnippet: entry.requirement.sourceSnippet,
      gapNote: entry.match.gapNote,
      linkedEvidenceIds: [...entry.match.matchedEvidenceIds],
      minYears: entry.requirement.experience?.minYears ?? null,
      experienceType: entry.requirement.experience?.experienceType ?? null,
      actualWorkYears: entry.match.actualWorkYears,
      equivalentAppliedYears: entry.match.equivalentAppliedYears,
      fulfilledYears: fulfilledYears(entry),
      compensated: compensated.has(entry.requirement.id),
      ...(gapCause ? { gapCause } : {}),
      closure,
    };
  });
}

function buildLinkedEvidence(all: readonly Assessed[], evidence: readonly CandidateEvidenceItem[]): LinkedEvidence[] {
  return evidence.flatMap((item) => {
    const requirementIds = all.filter((entry) => entry.match.matchedEvidenceIds.includes(item.id)).map((entry) => entry.requirement.id);
    if (!requirementIds.length) return [];
    return [{
      evidenceId: item.id,
      tier: item.tier,
      sourceField: item.sourceField,
      sourceExcerpt: item.sourceExcerpt,
      isSubstantiated: item.isSubstantiated,
      period: item.period,
      requirementIds,
    }];
  });
}

const REASON_TEXT: Record<EvaluationLanguage, Record<DecisionReasonCode, (items: string, windowDays: number | null) => string>> = {
  en: {
    BARRIER_NOT_MET: (items) => `The posting excludes candidates who do not meet: ${items}.`,
    CONDITION_UNRESOLVED: (items) => `Explicit conditions your profile does not yet confirm: ${items}. This is missing information, not a rejection.`,
    CRITICAL_GAP: (items) => `Critical gaps that nothing in your profile offsets: ${items}.`,
    NON_BRIDGEABLE_GAP: (items) => `Gaps that short, targeted effort won't close before applying: ${items}.`,
    HIGH_GAP_LOAD: (items) => `Too many weighted gaps remain open: ${items}.`,
    LOW_FIT: (items) => `Your profile covers too little of what the role asks for; the largest open gaps: ${items}.`,
    WEAK_EVIDENCE: (items) => `These are supported only by claims, not by described use: ${items}.`,
    GAP_COMPENSATED: (items) => `Not met as written, but offset by other proof in your profile: ${items}. Make the case for it explicitly in your application.`,
    SCREENING_RISK: (items) => `A screening filter may stop the application on: ${items}. This is a risk, not a disqualification.`,
    SCREENING_UNRESOLVED: (items) => `Likely screening questions your profile does not answer yet: ${items}.`,
    TARGETED_GAPS: (items) => `Address these in your application: ${items}.`,
    NOT_CLOSEABLE_IN_WINDOW: (items, days) => `Gaps that cannot realistically be closed in the ${daysText("en", days!)} left to apply: ${items}. Apply on your current evidence, or treat this posting as a longer-term target.`,
    CORE_REQUIREMENTS_PROVEN: (items) => `You meet the core requirements with proven evidence: ${items}.`,
  },
  ar: {
    BARRIER_NOT_MET: (items) => `يستبعد الإعلان من لا يستوفي: ${items}.`,
    CONDITION_UNRESOLVED: (items) => `شروط صريحة لم يؤكدها ملفك بعد: ${items}. هذه معلومات ناقصة وليست رفضاً.`,
    CRITICAL_GAP: (items) => `فجوات جوهرية لا يعوّضها شيء في ملفك: ${items}.`,
    NON_BRIDGEABLE_GAP: (items) => `فجوات لا يسدّها جهد قصير ومركّز قبل التقديم: ${items}.`,
    HIGH_GAP_LOAD: (items) => `ما زالت فجوات كثيرة مفتوحة: ${items}.`,
    LOW_FIT: (items) => `يغطي ملفك قدراً قليلاً مما تطلبه الوظيفة؛ أكبر الفجوات: ${items}.`,
    WEAK_EVIDENCE: (items) => `هذه مدعومة بادعاءات فقط دون استخدام موصوف: ${items}.`,
    GAP_COMPENSATED: (items) => `غير مستوفاة كما وردت، لكنها معوَّضة بأدلة أخرى في ملفك: ${items}. وضّح ذلك صراحةً في طلبك.`,
    SCREENING_RISK: (items) => `قد يوقف الفرز الأولي طلبك عند: ${items}. هذا خطر وليس استبعاداً.`,
    SCREENING_UNRESOLVED: (items) => `أسئلة فرز محتملة لا يجيب عنها ملفك بعد: ${items}.`,
    TARGETED_GAPS: (items) => `عالج هذه النقاط في طلبك: ${items}.`,
    NOT_CLOSEABLE_IN_WINDOW: (items, days) => `فجوات لا يمكن سدّها واقعياً خلال ${daysText("ar", days!)} المتبقية للتقديم: ${items}. قدّم بأدلتك الحالية، أو اعتبر هذه الوظيفة هدفاً على المدى الأطول.`,
    CORE_REQUIREMENTS_PROVEN: (items) => `تستوفي المتطلبات الأساسية بأدلة مثبتة: ${items}.`,
  },
};

function buildReasons(
  decision: Decision,
  context: DecisionContext & { fit: FitDimension; applicationWindow: ApplicationWindowAssessment },
  all: readonly Assessed[],
  language: EvaluationLanguage,
): DecisionReason[] {
  const byId = new Map(all.map((entry) => [entry.requirement.id, entry]));
  const reasons: DecisionReason[] = [];
  const add = (code: DecisionReasonCode, requirementIds: string[], evidenceIds?: string[]) => {
    if (!requirementIds.length) return;
    const items = listOf(language, requirementIds.map((id) => quote(language, byId.get(id)!.requirement.text)));
    reasons.push({
      code,
      requirementIds,
      evidenceIds: evidenceIds ?? unique(requirementIds.flatMap((id) => byId.get(id)!.match.matchedEvidenceIds)),
      text: REASON_TEXT[language][code](items, context.applicationWindow.daysRemaining),
    });
  };
  const { eligibility, competitiveness, readiness, screening, fit, applicationWindow } = context;

  if (eligibility.status === "INELIGIBLE") {
    add("BARRIER_NOT_MET", eligibility.blockingRequirementIds);
    return reasons;
  }
  add("CONDITION_UNRESOLVED", eligibility.unresolvedRequirementIds);
  add("CRITICAL_GAP", readiness.criticalGapIds);
  add("NON_BRIDGEABLE_GAP", readiness.nonBridgeableGapIds.filter((id) => !readiness.criticalGapIds.includes(id)));
  // Only with a window: the same gap is not repeated when Cycle 2 already judged it non-bridgeable.
  add("NOT_CLOSEABLE_IN_WINDOW", applicationWindow.notCloseableInWindowIds.filter((id) => !readiness.nonBridgeableGapIds.includes(id)));

  const compensatedIds = new Set(readiness.compensatedGapIds);
  const openSevere = all
    .filter((entry) => !isDisqualifier(entry.requirement) && isGap(entry) && !compensatedIds.has(entry.requirement.id))
    // UNKNOWN is a detail to confirm, never listed as an open gap.
    .filter((entry) => entry.match.status !== "UNKNOWN" && (entry.match.gapSeverity === "MODERATE" || entry.match.gapSeverity === "CRITICAL"))
    .map((entry) => entry.requirement.id);
  if (readiness.gapLoad >= P.significantGapLoad) add("HIGH_GAP_LOAD", openSevere);
  if (fit.band === "LOW") add("LOW_FIT", openSevere);
  if (competitiveness.band === "WEAK" || competitiveness.substantiatedRatio < P.substantiatedRatioForCompetitive) {
    add("WEAK_EVIDENCE", all.filter((entry) => !isDisqualifier(entry.requirement) && isSupported(entry) && proofOf(entry).length === 0).map((entry) => entry.requirement.id));
  }
  for (const compensation of competitiveness.compensations) {
    add("GAP_COMPENSATED", [compensation.requirementId], compensation.evidenceIds);
  }
  add("SCREENING_RISK", screening.riskRequirementIds);
  // Unverified barriers are already CONDITION_UNRESOLVED (Eligibility): not repeated as screening.
  add("SCREENING_UNRESOLVED", screening.unresolvedRequirementIds.filter((id) => !eligibility.unresolvedRequirementIds.includes(id)));
  if (decision === "APPLY_WITH_CONDITIONS") {
    add("TARGETED_GAPS", openSevere.filter((id) => !readiness.criticalGapIds.includes(id) && !readiness.nonBridgeableGapIds.includes(id)));
  }
  if (decision === "APPLY_NOW") {
    const core = all.filter((entry) => entry.requirement.priority === "MANDATORY" && entry.match.status === "MET" && proofOf(entry).length > 0);
    add("CORE_REQUIREMENTS_PROVEN", core.map((entry) => entry.requirement.id), unique(core.flatMap((entry) => proofOf(entry).map((item) => item.id))));
  }
  return reasons;
}

function buildHeadline(
  decision: Decision,
  eligibility: EligibilityDimension,
  readiness: ReadinessDimension,
  actionItems: readonly DecisionActionItem[],
  requirementsById: ReadonlyMap<string, JobRequirement>,
  language: EvaluationLanguage,
  applicationWindow: ApplicationWindowAssessment = { daysRemaining: null, notCloseableInWindowIds: [], decisiveGapIds: [], effect: "NONE" },
): string {
  const ar = language === "ar";
  const textOf = (id: string) => quote(language, requirementsById.get(id)!.text);
  const openItems = actionItems.filter((item) => item.priority !== "DISQUALIFIER" && !item.compensated);
  const open = openItems.length;
  // Not stated is not missing: UNKNOWN items are counted as details to confirm, apart from gaps.
  const toConfirm = openItems.filter((item) => item.status === "UNKNOWN").length;
  const toWork = open - toConfirm;
  const offset = readiness.compensatedGapIds.length;
  const left = applicationWindow.daysRemaining === null ? "" : daysText(language, applicationWindow.daysRemaining);
  switch (decision) {
    case "DO_NOT_APPLY":
      return ar
        ? `لا يُنصح بالتقديم: الإعلان يستبعد من لا يستوفي ${textOf(eligibility.blockingRequirementIds[0])}.`
        : `Do not apply: the posting excludes candidates who do not meet ${textOf(eligibility.blockingRequirementIds[0])}.`;
    case "IMPROVE_FIRST": {
      const late = applicationWindow.notCloseableInWindowIds.length;
      // "Improve first" is not honest advice for this posting when the gaps cannot close before it does.
      if (applicationWindow.daysRemaining !== null && late) {
        return ar
          ? `حسّن ملفك أولاً: لا يمكن واقعياً سدّ ${late} من متطلبات الوظيفة خلال ${left} المتبقية للتقديم، فاعتبر هذه الوظيفة هدفاً على المدى الأطول.`
          : `Improve first: ${late} of the job's requirements can't realistically be closed in the ${left} left to apply, so treat this posting as a longer-term target.`;
      }
      if (!toWork) {
        return ar
          ? `حسّن ملفك أولاً: أكّد ${toConfirm} من متطلبات الوظيفة في ملفك قبل التقديم.`
          : `Improve first: confirm ${toConfirm} of the job's requirements in your profile before you apply.`;
      }
      const confirmPart = !toConfirm ? "" : ar
        ? `؛ و${toConfirm} أخرى تحتاج إلى تأكيد في ملفك`
        : `; ${toConfirm} more ${toConfirm === 1 ? "needs" : "need"} confirming in your profile`;
      return ar
        ? `حسّن ملفك أولاً: ${toWork} من متطلبات الوظيفة تحتاج إلى معالجة قبل التقديم${confirmPart}.`
        : `Improve first: ${toWork} of the job's requirements ${toWork === 1 ? "needs" : "need"} work before you apply${confirmPart}.`;
    }
    case "APPLY_WITH_CONDITIONS":
      if (eligibility.status === "UNRESOLVED_CONDITIONS") {
        return ar
          ? `قدّم بعد التأكد من الشرط: ${textOf(eligibility.unresolvedRequirementIds[0])}.`
          : `Apply once you confirm the condition: ${textOf(eligibility.unresolvedRequirementIds[0])}.`;
      }
      if (applicationWindow.effect === "CAPPED_AT_CONDITIONS") {
        return ar
          ? `يمكنك التقديم بشروط: لا يمكن سدّ ${textOf(applicationWindow.decisiveGapIds[0])} خلال ${left} المتبقية، لكن لديك أدلة قريبة؛ اعرضها بصراحة في طلبك.`
          : `You can apply with conditions: ${textOf(applicationWindow.decisiveGapIds[0])} can't be closed in the ${left} left, but you have related evidence; present it honestly in your application.`;
      }
      if (readiness.compensatedMandatoryGapIds.length) {
        return ar
          ? `يمكنك التقديم بشروط: لا تستوفي ${textOf(readiness.compensatedMandatoryGapIds[0])} كما ورد، لكن أدلتك تعوّضه؛ وضّح ذلك في طلبك.`
          : `You can apply with conditions: you do not meet ${textOf(readiness.compensatedMandatoryGapIds[0])} as written, but your evidence offsets it; make that case in your application.`;
      }
      // Gaps to address and details to confirm are counted apart: not stated is not missing.
      if (!toWork) {
        return ar
          ? `يمكنك التقديم بعد تأكيد ${toConfirm} من التفاصيل في ملفك.`
          : `You can apply once you confirm ${enCount(toConfirm, "detail", "details")} in your profile.`;
      }
      return ar
        ? `يمكنك التقديم مع معالجة ${toWork} من الفجوات في طلبك${toConfirm ? `، وتأكيد ${toConfirm} من التفاصيل في ملفك` : ""}.`
        : `You can apply; address ${enCount(toWork, "gap", "gaps")} in your application${toConfirm ? ` and confirm ${enCount(toConfirm, "detail", "details")} in your profile` : ""}.`;
    case "APPLY_NOW":
      if (offset) {
        return ar
          ? `قدّم الآن: تستوفي المتطلبات الأساسية، وأدلتك تعوّض ${offset} من الفجوات.`
          : `Apply now: you meet the core requirements, and your evidence offsets ${enCount(offset, "gap", "gaps")}.`;
      }
      return ar ? "قدّم الآن: تستوفي المتطلبات الأساسية بأدلة مثبتة." : "Apply now: you meet the core requirements with proven evidence.";
  }
}

// ---------------------------------------------------------------------------
// Output self-check: every id in the result must trace back to the inputs.
// Run on every result; a violation is a bug in this module, never shipped.
// ---------------------------------------------------------------------------
export function findGroundingViolations(
  result: EvaluationDecisionResult,
  requirements: readonly JobRequirement[],
  evidence: readonly CandidateEvidenceItem[],
  matches: readonly RequirementMatchItem[],
  /** The validated job description. When given, posting details are re-derived from it and checked word for word. */
  jobDescription?: string,
): string[] {
  const violations: string[] = [];
  const requirementsById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const matchById = new Map(matches.map((match) => [match.requirementId, match]));
  const cites = (requirementId: string, evidenceId: string) => matchById.get(requirementId)?.matchedEvidenceIds.includes(evidenceId) ?? false;
  const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

  for (const id of [...result.eligibility.blockingRequirementIds, ...result.eligibility.unresolvedRequirementIds]) {
    if (requirementsById.get(id)?.priority !== "DISQUALIFIER") violations.push(`eligibility:${id}`);
  }
  for (const strength of result.decision.strengths) {
    const match = matchById.get(strength.requirementId);
    if (!match || (match.status !== "MET" && match.status !== "PARTIALLY_MET") || !strength.evidenceIds.length) violations.push(`strength:${strength.requirementId}`);
    for (const id of strength.evidenceIds) {
      if (!cites(strength.requirementId, id) || !evidenceById.get(id)?.isSubstantiated) violations.push(`strength:${strength.requirementId}:${id}`);
    }
  }
  for (const item of result.decision.actionItems) {
    const match = matchById.get(item.requirementId);
    if (!match || match.status !== item.status || match.gapNote === null || match.gapNote !== item.gapNote || !sameIds(item.linkedEvidenceIds, match.matchedEvidenceIds)) {
      violations.push(`action:${item.requirementId}`);
    }
  }
  for (const entry of result.gapAnalysis) {
    const match = matchById.get(entry.requirementId);
    const requirement = requirementsById.get(entry.requirementId);
    if (
      !match || !requirement || match.status !== entry.status || match.gapNote !== entry.gapNote ||
      requirement.sourceSnippet !== entry.postingSnippet || !sameIds(entry.linkedEvidenceIds, match.matchedEvidenceIds)
    ) {
      violations.push(`gap:${entry.requirementId}`);
    }
  }
  for (const note of result.competitiveness.transferabilityNotes) {
    if (!matchById.get(note.requirementId) || !note.evidenceIds.length || note.evidenceIds.some((id) => !cites(note.requirementId, id))) {
      violations.push(`transferability:${note.requirementId}`);
    }
  }
  for (const compensation of result.competitiveness.compensations) {
    const requirement = requirementsById.get(compensation.requirementId);
    if (!requirement || requirement.priority === "DISQUALIFIER" || !compensation.evidenceIds.length) violations.push(`compensation:${compensation.requirementId}`);
    for (const id of compensation.evidenceIds) {
      if (!cites(compensation.requirementId, id) || !evidenceById.get(id)?.isSubstantiated) violations.push(`compensation:${compensation.requirementId}:${id}`);
    }
    if (compensation.acceptedAlternativeSnippet !== null && matchById.get(compensation.requirementId)?.acceptedAlternativeSnippet !== compensation.acceptedAlternativeSnippet) {
      violations.push(`compensation:${compensation.requirementId}:alternative`);
    }
  }
  for (const reason of result.decision.reasons) {
    if (!reason.requirementIds.length || reason.requirementIds.some((id) => !requirementsById.has(id))) violations.push(`reason:${reason.code}`);
    for (const id of reason.evidenceIds) {
      if (!reason.requirementIds.some((requirementId) => cites(requirementId, id))) violations.push(`reason:${reason.code}:${id}`);
    }
  }
  for (const check of result.screeningAssessment.knockoutChecks) {
    if (!requirementsById.has(check.requirementId)) violations.push(`screening:${check.requirementId}`);
  }
  for (const linked of result.linkedEvidence) {
    const item = evidenceById.get(linked.evidenceId);
    if (!item || item.sourceExcerpt !== linked.sourceExcerpt || !linked.requirementIds.length || linked.requirementIds.some((id) => !cites(id, linked.evidenceId))) {
      violations.push(`linkedEvidence:${linked.evidenceId}`);
    }
  }
  // Years: re-derived from the verified periods of the cited evidence, independently of Cycle 2.
  for (const match of matches) {
    const requirement = requirementsById.get(match.requirementId);
    if (!requirement) continue;
    const cited = match.matchedEvidenceIds.flatMap((id) => evidenceById.get(id) ?? []);
    const expected = computeMatchYears(requirement, match.status, cited);
    if (expected.actualWorkYears !== match.actualWorkYears || expected.equivalentAppliedYears !== match.equivalentAppliedYears) {
      violations.push(`years:${match.requirementId}`);
    }
  }
  for (const entry of result.gapAnalysis) {
    const match = matchById.get(entry.requirementId);
    if (match && (entry.actualWorkYears !== match.actualWorkYears || entry.equivalentAppliedYears !== match.equivalentAppliedYears)) {
      violations.push(`gap:${entry.requirementId}:years`);
    }
  }
  // Gap causes: re-derived from the cited evidence; a cause the evidence does not show is a violation.
  for (const item of [...result.gapAnalysis, ...result.decision.actionItems]) {
    const requirement = requirementsById.get(item.requirementId);
    const match = matchById.get(item.requirementId);
    if (!requirement || !match) continue;
    const cited = match.matchedEvidenceIds.flatMap((id) => evidenceById.get(id) ?? []);
    const expected = experienceGapCause({ requirement, match, cited }, result.language);
    const actual = item.gapCause ?? null;
    if (
      (expected === null) !== (actual === null) ||
      (expected && actual && (expected.code !== actual.code || expected.text !== actual.text || !sameIds(expected.evidenceIds, actual.evidenceIds))) ||
      (actual && actual.evidenceIds.some((id) => !cites(item.requirementId, id)))
    ) {
      violations.push(`gapCause:${item.requirementId}`);
    }
  }
  // Closure: re-derived from the same inputs, the compensations, and the window.
  const windowDays = result.applicationWindow?.daysRemaining ?? null;
  const compensatedIds = new Set(result.competitiveness.compensations.map((compensation) => compensation.requirementId));
  for (const item of [...result.gapAnalysis, ...result.decision.actionItems]) {
    const requirement = requirementsById.get(item.requirementId);
    const match = matchById.get(item.requirementId);
    if (!requirement || !match) continue;
    const cited = match.matchedEvidenceIds.flatMap((id) => evidenceById.get(id) ?? []);
    const expected = gapClosure({ requirement, match, cited }, compensatedIds.has(item.requirementId), windowDays, result.language);
    if (JSON.stringify(expected) !== JSON.stringify(item.closure)) violations.push(`closure:${item.requirementId}`);
  }
  if (result.applicationWindow) {
    const gapIds = new Set(result.gapAnalysis.map((entry) => entry.requirementId));
    for (const id of result.applicationWindow.notCloseableInWindowIds) {
      if (!gapIds.has(id) || compensatedIds.has(id) || windowDays === null) violations.push(`applicationWindow:${id}`);
    }
    // The decision effect is re-derived from the gap analysis: it cannot be forged either way.
    if (JSON.stringify(assessApplicationWindow(result.gapAnalysis, windowDays)) !== JSON.stringify(result.applicationWindow)) {
      violations.push("applicationWindow:assessment");
    }
  }
  for (const compensation of result.competitiveness.compensations) {
    const tolerance = compensation.tolerance;
    if (tolerance && tolerance.shortfallYears > tolerance.allowedShortfallYears) violations.push(`compensation:${compensation.requirementId}:tolerance`);
  }
  // Posting details: a set-aside requirement is never assessed; the list is re-derived
  // from the posting itself, and every line must be the employer's words.
  const setAsideIds = new Set(requirements.filter((requirement) => postingDetailKind(requirement) !== null).map((requirement) => requirement.id));
  const assessedIds = [
    ...result.gapAnalysis.map((entry) => entry.requirementId),
    ...result.decision.actionItems.map((item) => item.requirementId),
    ...result.decision.strengths.map((strength) => strength.requirementId),
    ...result.decision.reasons.flatMap((reason) => reason.requirementIds),
    ...result.screeningAssessment.knockoutChecks.map((check) => check.requirementId),
    ...result.linkedEvidence.flatMap((linked) => linked.requirementIds),
  ];
  for (const id of assessedIds) if (setAsideIds.has(id)) violations.push(`postingDetails:${id}:assessed`);
  if (result.postingDetails) {
    const listedIds = result.postingDetails.flatMap((detail) => detail.requirementIds);
    if (listedIds.length !== setAsideIds.size || listedIds.some((id) => !setAsideIds.has(id))) violations.push("postingDetails:requirements");
    if (jobDescription !== undefined) {
      for (const detail of result.postingDetails) {
        if (!isVerbatimSnippet(detail.text, jobDescription)) violations.push("postingDetails:not_verbatim");
      }
      if (JSON.stringify(extractPostingDetails(jobDescription, requirements)) !== JSON.stringify(result.postingDetails)) violations.push("postingDetails");
    }
  }
  // Screening never carries a barrier as a knockout check.
  for (const check of result.screeningAssessment.knockoutChecks) {
    if (requirementsById.get(check.requirementId)?.priority === "DISQUALIFIER") violations.push(`screening:${check.requirementId}:barrier`);
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export function evaluateDecision(input: EvaluationDecisionInput): EvaluationOutcome {
  const validated = validateInput(input);
  if (!validated.ok) return validated;
  const { language, jobDescription, asOf, requirements, evidence, matches, applicationForm, applicationWindowDays } = validated.value;

  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const matchById = new Map(matches.map((match) => [match.requirementId, match]));
  const requirementsById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  // Posting details describe the job, not the candidate: read word for word from the
  // posting, and any requirement that is one is set aside before any dimension sees it.
  const postingDetails = extractPostingDetails(jobDescription, requirements);
  const detailIds = new Set(postingDetails.flatMap((detail) => detail.requirementIds));
  // The match contract guarantees exactly one match per requirement and only known evidence ids.
  const all: Assessed[] = requirements.filter((requirement) => !detailIds.has(requirement.id)).map((requirement) => {
    const match = matchById.get(requirement.id)!;
    return { requirement, match, cited: match.matchedEvidenceIds.map((id) => evidenceById.get(id)!) };
  });

  const disqualifiers = all.filter((entry) => isDisqualifier(entry.requirement));
  // Fit / competitiveness / readiness ignore barriers (eligibility owns them) and NOT_APPLICABLE duties.
  const assessed = all.filter((entry) => !isDisqualifier(entry.requirement) && entry.match.status !== "NOT_APPLICABLE");
  if (!assessed.length) {
    return { ok: false, reason: "no_assessable_requirements", errors: [{ path: "matches", code: "no_assessable_requirements" }] };
  }

  const eligibility = evaluateEligibility(disqualifiers, language);
  const fit = evaluateFit(assessed);
  const competitiveness = evaluateCompetitiveness(assessed, language);
  const readiness = evaluateReadiness(eligibility, fit, competitiveness, assessed);
  const screeningAssessment = evaluateScreening(all, eligibility, applicationForm, language);
  const gapAnalysis = buildGapAnalysis(all, competitiveness, language, applicationWindowDays);
  const applicationWindow = assessApplicationWindow(gapAnalysis, applicationWindowDays);
  const context = { eligibility, competitiveness, readiness, screening: screeningAssessment, applicationWindow };
  const decision = decide(context);
  const actionItems = buildActionItems(all, eligibility, competitiveness, language, applicationWindowDays);
  const explainable: ExplainableDecision = {
    decision,
    headline: buildHeadline(decision, eligibility, readiness, actionItems, requirementsById, language, applicationWindow),
    reasons: buildReasons(decision, { ...context, fit, applicationWindow }, all, language),
    strengths: eligibility.status === "INELIGIBLE" ? [] : buildStrengths(assessed, language),
    actionItems,
  };

  const result: EvaluationDecisionResult = {
    contractVersion: EVALUATION_DECISION_CONTRACT_VERSION,
    language,
    policy: { version: P.version, calibrationStatus: P.calibrationStatus },
    experienceAsOf: asOf,
    eligibility,
    fit,
    competitiveness,
    readiness,
    screeningAssessment,
    gapAnalysis,
    decision: explainable,
    linkedEvidence: buildLinkedEvidence(all, evidence),
    applicationWindow,
    postingDetails,
  };
  const violations = findGroundingViolations(result, requirements, evidence, matches, jobDescription);
  if (violations.length) {
    return { ok: false, reason: "grounding_violation", errors: violations.map((path) => ({ path, code: "grounding_violation" })) };
  }
  return { ok: true, result };
}
