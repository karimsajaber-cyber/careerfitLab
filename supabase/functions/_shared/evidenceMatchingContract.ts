// Candidate Evidence + Requirement Match Contracts — DRAFT v1, pending joint
// sign-off (Karim + Nesma). Build Plan §6 Phases 2–3, §7 "Requirement Match
// Contract", Cycle 2.
//
// Rules enforced deterministically here (never left to the AI):
// - Every evidence item quotes its own profile field word for word.
// - isSubstantiated is derived from the tier, not chosen by the AI. A skills-list
//   or languages-list entry is always a CLAIMED_SKILL: listing a skill or a
//   language is not proof of it.
// - Every requirement gets exactly one match; nothing is dropped silently.
// - Matches may only cite evidence ids that exist.
// - MET requires at least one substantiated evidence item. A claim is never MET.
// - MISSING and UNKNOWN cite no evidence and must explain the gap.
// - An eligibility barrier (DISQUALIFIER) can never be waved off as
//   NOT_APPLICABLE, and can never be compensated or transferred.
// - requirementSpecificStrength is the AI's reading of how well the cited
//   evidence proves THIS requirement, capped by what was cited: no
//   substantiated evidence, no MODERATE / STRONG.
// - gapSeverity is capped by the requirement's priority (a NICE_TO_HAVE gap is
//   at most MINOR; only MANDATORY / DISQUALIFIER gaps can be CRITICAL). A
//   proven-missing DISQUALIFIER is always CRITICAL + NON_BRIDGEABLE.
// - TRANSFERABLE / COMPENSABLE need cited substantiated evidence; an UNKNOWN
//   gap is always BRIDGEABLE (missing information, not a missing qualification).
// - Years are never supplied by the AI. The AI may only quote an item's start /
//   end date text verbatim from its excerpt; the server derives a VerifiedPeriod
//   from it (evidencePeriods.ts) against the evidence set's asOf month. Missing,
//   unreadable or future dates prove 0 years — nothing is guessed.
// - actualWorkYears = merged cited DIRECT_WORK periods; equivalentAppliedYears =
//   merged cited APPLIED_PROJECT / HANDS_ON_PRACTICE periods outside the work
//   months. Overlaps are counted once. Any other value is years_mismatch.
// - MET on a years requirement must clear minYears from explicit fulfillment
//   only: work years, plus applied years when the posting accepts RELEVANT
//   experience or the match cites an alternative the posting itself states.
//   Compensation (COMPENSABLE) can never turn a years requirement into MET.
// - MET on a qualification requirement needs FORMAL_TRAINING evidence or an
//   accepted alternative the posting itself states, quoted verbatim.

import { JobRequirement, normalizeForSnippetMatch } from "./jobRequirementContract.ts";
import { derivePeriod, EvidenceDateText, experienceYearsFromPeriods, isYearMonth, VerifiedPeriod, YearMonth } from "./evidencePeriods.ts";

export const CANDIDATE_EVIDENCE_CONTRACT_VERSION = "candidate-evidence.v1";
export const REQUIREMENT_MATCH_CONTRACT_VERSION = "requirement-match.v1";

// ---------------------------------------------------------------------------
// Candidate profile (the server-loaded career profile, never the request body)
// ---------------------------------------------------------------------------
export type CandidateProfile = {
  professionalSummary: string;
  /** Aspirations, not evidence: never a sourceField. */
  targetRoles: string[];
  skills: string[];
  /** Languages the candidate lists; each entry is a claim, like a skill. */
  languages: string[];
  experienceSummary: string;
  educationSummary: string;
};

export const EVIDENCE_SOURCE_FIELDS = ["professionalSummary", "skills", "languages", "experienceSummary", "educationSummary"] as const;
/** List fields: each entry is one claim, matched within a single entry. */
export const EVIDENCE_LIST_SOURCE_FIELDS = ["skills", "languages"] as const;
const isListSourceField = (field: string): field is (typeof EVIDENCE_LIST_SOURCE_FIELDS)[number] =>
  (EVIDENCE_LIST_SOURCE_FIELDS as readonly string[]).includes(field);
export type EvidenceSourceField = (typeof EVIDENCE_SOURCE_FIELDS)[number];

export const EVIDENCE_TIERS = [
  "DIRECT_WORK", // paid or formal employment, or freelance with described output
  "APPLIED_PROJECT", // a built/delivered project with a concrete artifact or result
  "FORMAL_TRAINING", // degree, certified course, bootcamp
  "HANDS_ON_PRACTICE", // internship, volunteering, practice, apprenticeship with described activity
  "CLAIMED_SKILL", // stated skill with no described use
  "UNVERIFIED", // self-description without specifics
] as const;
export type EvidenceTier = (typeof EVIDENCE_TIERS)[number];

export const SUBSTANTIATED_TIERS: ReadonlySet<EvidenceTier> = new Set(["DIRECT_WORK", "APPLIED_PROJECT", "FORMAL_TRAINING", "HANDS_ON_PRACTICE"]);
export const isSubstantiatedTier = (tier: EvidenceTier) => SUBSTANTIATED_TIERS.has(tier);

export type CandidateEvidenceItem = {
  /** Server-assigned: "ev_1", "ev_2", ... */
  id: string;
  sourceField: EvidenceSourceField;
  tier: EvidenceTier;
  /** Verbatim excerpt of profile[sourceField]. */
  sourceExcerpt: string;
  /** Derived from tier: true only for DIRECT_WORK / APPLIED_PROJECT / FORMAL_TRAINING / HANDS_ON_PRACTICE. */
  isSubstantiated: boolean;
  /**
   * Start / end date text quoted verbatim from sourceExcerpt, or null when the
   * excerpt states no period. Only on DATED_TIERS.
   */
  dateText: EvidenceDateText | null;
  /** Server-derived from dateText + asOf; null when dateText is null or proves no period. */
  period: VerifiedPeriod | null;
};

export type CandidateEvidenceSet = {
  contractVersion: typeof CANDIDATE_EVIDENCE_CONTRACT_VERSION;
  /** Month "present" resolves to, fixed when evidence is extracted ("YYYY-MM", UTC). */
  asOf: YearMonth;
  evidence: CandidateEvidenceItem[];
};

/** Tiers whose duration can count as experience, and so may carry dates. */
export const DATED_TIERS: ReadonlySet<EvidenceTier> = new Set(["DIRECT_WORK", "APPLIED_PROJECT", "HANDS_ON_PRACTICE"]);

// ---------------------------------------------------------------------------
// Requirement matches
// ---------------------------------------------------------------------------
export const MATCH_STATUSES = ["MET", "PARTIALLY_MET", "MISSING", "UNKNOWN", "NOT_APPLICABLE"] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

/** How well the cited evidence proves this specific requirement (not the tier alone). */
export const REQUIREMENT_STRENGTHS = ["STRONG", "MODERATE", "WEAK", "NONE"] as const;
export type RequirementSpecificStrength = (typeof REQUIREMENT_STRENGTHS)[number];

export const GAP_SEVERITIES = ["NONE", "MINOR", "MODERATE", "CRITICAL"] as const;
export type GapSeverity = (typeof GAP_SEVERITIES)[number];

/**
 * TRANSFERABLE: the same capability is shown in another context.
 * BRIDGEABLE: closable with targeted, short effort (or a clarification).
 * COMPENSABLE: the shortfall is offset by other proof (e.g. applied projects for years).
 * NON_BRIDGEABLE: cannot reasonably be closed before applying.
 */
export const GAP_RESOLUTIONS = ["NONE", "TRANSFERABLE", "BRIDGEABLE", "COMPENSABLE", "NON_BRIDGEABLE"] as const;
export type GapResolution = (typeof GAP_RESOLUTIONS)[number];

export type RequirementMatchItem = {
  requirementId: string;
  status: MatchStatus;
  matchedEvidenceIds: string[];
  requirementSpecificStrength: RequirementSpecificStrength;
  gapSeverity: GapSeverity;
  gapResolution: GapResolution;
  /**
   * Server-computed (computeMatchYears), never from the AI: verified paid / formal
   * work years in the cited evidence. Numbers only on a requirement with stated
   * minYears; null otherwise or when UNKNOWN / NOT_APPLICABLE.
   */
  actualWorkYears: number | null;
  /** Server-computed: verified project / internship / hands-on years outside the work months. Same presence rule. */
  equivalentAppliedYears: number | null;
  /** Verbatim copy of one of the requirement's acceptedAlternatives snippets this match relies on, or null. */
  acceptedAlternativeSnippet: string | null;
  /** Why this status: user-facing, in the user's language. */
  rationale: string;
  /** What is missing and how it could be shown. Required for PARTIALLY_MET / MISSING / UNKNOWN; null otherwise. */
  gapNote: string | null;
};

/** Highest severity a gap may have, by requirement priority. */
export const MAX_GAP_SEVERITY_BY_PRIORITY = {
  DISQUALIFIER: "CRITICAL",
  MANDATORY: "CRITICAL",
  PREFERRED: "MODERATE",
  NICE_TO_HAVE: "MINOR",
} as const satisfies Record<JobRequirement["priority"], GapSeverity>;

export const WORK_YEAR_TIERS: ReadonlySet<EvidenceTier> = new Set(["DIRECT_WORK"]);
export const APPLIED_YEAR_TIERS: ReadonlySet<EvidenceTier> = new Set(["APPLIED_PROJECT", "HANDS_ON_PRACTICE"]);

/**
 * Share of equivalentAppliedYears that counts as EXPLICIT fulfillment (MET), by
 * the posting's experienceType. Not a calibration knob: a posting that asks for
 * professional / unqualified years is only fulfilled by work, unless it states an
 * accepted alternative itself (then applied years count in full).
 */
export const MET_EQUIVALENT_YEARS_SHARE = { PROFESSIONAL: 0, UNSPECIFIED: 0, RELEVANT: 1 } as const;

/**
 * Years a requirement is explicitly fulfilled by (no compensation): work years
 * plus the applied years the posting itself accepts.
 */
export function explicitFulfillmentYears(
  requirement: JobRequirement,
  match: Pick<RequirementMatchItem, "actualWorkYears" | "equivalentAppliedYears" | "acceptedAlternativeSnippet">,
): number | null {
  if (requirement.experience === null || match.actualWorkYears === null || match.equivalentAppliedYears === null) return null;
  const share = match.acceptedAlternativeSnippet !== null ? 1 : MET_EQUIVALENT_YEARS_SHARE[requirement.experience.experienceType];
  return match.actualWorkYears + match.equivalentAppliedYears * share;
}

/**
 * The only valid years for a match: derived from the verified periods of the
 * cited evidence. Cycle 2 fills them; Cycle 3 recomputes them independently.
 */
export function computeMatchYears(
  requirement: JobRequirement,
  status: MatchStatus,
  cited: readonly CandidateEvidenceItem[],
): { actualWorkYears: number | null; equivalentAppliedYears: number | null } {
  if (requirement.experience === null || status === "UNKNOWN" || status === "NOT_APPLICABLE") {
    return { actualWorkYears: null, equivalentAppliedYears: null };
  }
  const periodsOf = (tiers: ReadonlySet<EvidenceTier>) =>
    cited.filter((item) => tiers.has(item.tier) && item.period !== null).map((item) => item.period as VerifiedPeriod);
  return experienceYearsFromPeriods(periodsOf(WORK_YEAR_TIERS), periodsOf(APPLIED_YEAR_TIERS));
}

export type RequirementMatchSet = {
  contractVersion: typeof REQUIREMENT_MATCH_CONTRACT_VERSION;
  matches: RequirementMatchItem[];
};

export const EVIDENCE_MATCHING_LIMITS = {
  narrativeMaxChars: 6_000,
  skillsMaxItems: 60,
  skillMaxChars: 120,
  maxEvidenceItems: 80,
  excerptMaxChars: 400,
  narrativeExcerptMinChars: 3,
  rationaleMaxChars: 400,
  gapNoteMaxChars: 400,
  dateTextMaxChars: 40,
  yearsMax: 80,
} as const;

export type EvidenceContractErrorCode =
  | "not_an_object"
  | "unknown_key"
  | "missing_field"
  | "wrong_type"
  | "invalid_enum"
  | "too_long"
  | "too_short"
  | "too_many_items"
  | "invalid_id"
  | "duplicate_id"
  | "wrong_contract_version"
  | "excerpt_not_in_source_field"
  | "substantiation_mismatch"
  | "skills_entry_must_be_claimed"
  | "languages_entry_must_be_claimed"
  | "unknown_requirement_id"
  | "duplicate_requirement_match"
  | "requirement_not_matched"
  | "unknown_evidence_id"
  | "duplicate_evidence_reference"
  | "met_without_substantiated_evidence"
  | "partial_without_evidence"
  | "evidence_on_missing_or_unknown"
  | "evidence_on_not_applicable"
  | "gap_note_required"
  | "gap_note_not_allowed"
  | "disqualifier_not_applicable"
  | "out_of_range"
  | "strength_status_mismatch"
  | "strength_exceeds_evidence"
  | "severity_status_mismatch"
  | "severity_exceeds_priority"
  | "resolution_severity_mismatch"
  | "resolution_without_evidence"
  | "unknown_gap_must_be_bridgeable"
  | "disqualifier_gap_mismatch"
  | "disqualifier_not_compensable"
  | "invalid_as_of"
  | "dates_not_allowed"
  | "date_text_not_in_excerpt"
  | "period_mismatch"
  | "years_mismatch"
  | "met_below_min_years"
  | "met_without_credential_evidence"
  | "unknown_alternative"
  | "alternative_without_evidence";

export type EvidenceContractError = { path: string; code: EvidenceContractErrorCode };
export type EvidenceContractValidation<T> = { ok: true; value: T } | { ok: false; errors: EvidenceContractError[] };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);
const EVIDENCE_ID = /^ev_[1-9]\d{0,2}$/;

function checkKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, errors: EvidenceContractError[]) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push({ path: `${path}.${key}`, code: "unknown_key" });
  for (const key of allowed) if (!(key in value)) errors.push({ path: `${path}.${key}`, code: "missing_field" });
}

function checkText(value: unknown, path: string, min: number, max: number, errors: EvidenceContractError[]): value is string {
  if (typeof value !== "string") {
    errors.push({ path, code: "wrong_type" });
    return false;
  }
  const length = value.trim().length;
  if (length < min) errors.push({ path, code: "too_short" });
  else if (length > max) errors.push({ path, code: "too_long" });
  return length >= min && length <= max;
}

/**
 * Verbatim check against ONE profile field. Narratives: contiguous excerpt.
 * Skills and languages: must sit inside a single list entry (no stitching
 * entries together); short entries such as "R", "QA", "C#" are allowed.
 */
export function isVerbatimEvidenceExcerpt(excerpt: string, sourceField: EvidenceSourceField, profile: CandidateProfile): boolean {
  const needle = normalizeForSnippetMatch(excerpt);
  if (!needle) return false;
  if (isListSourceField(sourceField)) {
    return profile[sourceField].some((entry) => normalizeForSnippetMatch(entry).includes(needle));
  }
  if (needle.length < EVIDENCE_MATCHING_LIMITS.narrativeExcerptMinChars) return false;
  return normalizeForSnippetMatch(profile[sourceField]).includes(needle);
}

// ---------------------------------------------------------------------------
// Evidence validation
// ---------------------------------------------------------------------------
const EVIDENCE_KEYS = ["id", "sourceField", "tier", "sourceExcerpt", "isSubstantiated", "dateText", "period"] as const;

const isSamePeriod = (a: unknown, b: VerifiedPeriod | null) =>
  b === null
    ? a === null
    : isObject(a) && Object.keys(a).length === 3 && a.start === b.start && a.end === b.end && a.months === b.months;

/**
 * dateText must be quoted from the item's own excerpt and only on a dated tier;
 * period must be exactly what the server derives from it. Returns the clean
 * dateText, or undefined after pushing errors.
 */
function checkDates(
  item: Record<string, unknown>,
  tier: EvidenceTier | null,
  asOf: YearMonth | null,
  path: string,
  errors: EvidenceContractError[],
): EvidenceDateText | null | undefined {
  const raw = item.dateText;
  if (raw === null) {
    if (item.period !== null) errors.push({ path: `${path}.period`, code: "period_mismatch" });
    return null;
  }
  if (!isObject(raw)) {
    errors.push({ path: `${path}.dateText`, code: "wrong_type" });
    return undefined;
  }
  const before = errors.length;
  checkKeys(raw, ["start", "end"], `${path}.dateText`, errors);
  const startOk = checkText(raw.start, `${path}.dateText.start`, 1, EVIDENCE_MATCHING_LIMITS.dateTextMaxChars, errors);
  const endOk = checkText(raw.end, `${path}.dateText.end`, 1, EVIDENCE_MATCHING_LIMITS.dateTextMaxChars, errors);
  if (errors.length !== before || !startOk || !endOk) return undefined;
  const dateText = { start: (raw.start as string).trim(), end: (raw.end as string).trim() };
  if (tier !== null && !DATED_TIERS.has(tier)) {
    errors.push({ path: `${path}.dateText`, code: "dates_not_allowed" });
    return undefined;
  }
  const excerpt = typeof item.sourceExcerpt === "string" ? normalizeForSnippetMatch(item.sourceExcerpt) : "";
  for (const side of ["start", "end"] as const) {
    if (!excerpt.includes(normalizeForSnippetMatch(dateText[side]))) errors.push({ path: `${path}.dateText.${side}`, code: "date_text_not_in_excerpt" });
  }
  if (errors.length !== before) return undefined;
  if (asOf !== null && !isSamePeriod(item.period, derivePeriod(dateText, asOf))) {
    errors.push({ path: `${path}.period`, code: "period_mismatch" });
    return undefined;
  }
  return dateText;
}

export function validateCandidateEvidenceSet(value: unknown, profile: CandidateProfile): EvidenceContractValidation<CandidateEvidenceSet> {
  if (!isObject(value)) return { ok: false, errors: [{ path: "$", code: "not_an_object" }] };
  const errors: EvidenceContractError[] = [];
  checkKeys(value, ["contractVersion", "asOf", "evidence"], "$", errors);
  if (value.contractVersion !== CANDIDATE_EVIDENCE_CONTRACT_VERSION) errors.push({ path: "$.contractVersion", code: "wrong_contract_version" });
  const asOf = isYearMonth(value.asOf) ? value.asOf : null;
  if (asOf === null) errors.push({ path: "$.asOf", code: "invalid_as_of" });

  const evidence: CandidateEvidenceItem[] = [];
  if (!Array.isArray(value.evidence)) {
    errors.push({ path: "$.evidence", code: "wrong_type" });
  } else if (value.evidence.length > EVIDENCE_MATCHING_LIMITS.maxEvidenceItems) {
    errors.push({ path: "$.evidence", code: "too_many_items" });
  } else {
    const seen = new Set<string>();
    value.evidence.forEach((item, index) => {
      const path = `$.evidence[${index}]`;
      if (!isObject(item)) {
        errors.push({ path, code: "not_an_object" });
        return;
      }
      const before = errors.length;
      checkKeys(item, EVIDENCE_KEYS, path, errors);
      if (typeof item.id !== "string" || !EVIDENCE_ID.test(item.id)) errors.push({ path: `${path}.id`, code: "invalid_id" });
      else if (seen.has(item.id)) errors.push({ path: `${path}.id`, code: "duplicate_id" });
      const fieldOk = isOneOf(EVIDENCE_SOURCE_FIELDS, item.sourceField);
      if (!fieldOk) errors.push({ path: `${path}.sourceField`, code: "invalid_enum" });
      const tierOk = isOneOf(EVIDENCE_TIERS, item.tier);
      if (!tierOk) errors.push({ path: `${path}.tier`, code: "invalid_enum" });
      if (
        checkText(item.sourceExcerpt, `${path}.sourceExcerpt`, 1, EVIDENCE_MATCHING_LIMITS.excerptMaxChars, errors) &&
        fieldOk &&
        !isVerbatimEvidenceExcerpt(item.sourceExcerpt, item.sourceField as EvidenceSourceField, profile)
      ) {
        errors.push({ path: `${path}.sourceExcerpt`, code: "excerpt_not_in_source_field" });
      }
      if (typeof item.isSubstantiated !== "boolean") errors.push({ path: `${path}.isSubstantiated`, code: "wrong_type" });
      else if (tierOk && item.isSubstantiated !== isSubstantiatedTier(item.tier as EvidenceTier)) {
        errors.push({ path: `${path}.isSubstantiated`, code: "substantiation_mismatch" });
      }
      if (item.sourceField === "skills" && tierOk && item.tier !== "CLAIMED_SKILL") {
        errors.push({ path: `${path}.tier`, code: "skills_entry_must_be_claimed" });
      }
      if (item.sourceField === "languages" && tierOk && item.tier !== "CLAIMED_SKILL") {
        errors.push({ path: `${path}.tier`, code: "languages_entry_must_be_claimed" });
      }
      const dateText = "dateText" in item && "period" in item
        ? checkDates(item, tierOk ? (item.tier as EvidenceTier) : null, asOf, path, errors)
        : undefined;
      if (errors.length !== before || dateText === undefined) return;
      seen.add(item.id as string);
      evidence.push({
        id: item.id as string,
        sourceField: item.sourceField as EvidenceSourceField,
        tier: item.tier as EvidenceTier,
        sourceExcerpt: (item.sourceExcerpt as string).trim(),
        isSubstantiated: item.isSubstantiated as boolean,
        dateText,
        period: dateText === null || asOf === null ? null : derivePeriod(dateText, asOf),
      });
    });
  }
  if (errors.length || asOf === null) return { ok: false, errors };
  return { ok: true, value: { contractVersion: CANDIDATE_EVIDENCE_CONTRACT_VERSION, asOf, evidence } };
}

// ---------------------------------------------------------------------------
// Match validation
// ---------------------------------------------------------------------------
const MATCH_KEYS = [
  "requirementId",
  "status",
  "matchedEvidenceIds",
  "requirementSpecificStrength",
  "gapSeverity",
  "gapResolution",
  "actualWorkYears",
  "equivalentAppliedYears",
  "acceptedAlternativeSnippet",
  "rationale",
  "gapNote",
] as const;
const NEEDS_GAP_NOTE: ReadonlySet<MatchStatus> = new Set(["PARTIALLY_MET", "MISSING", "UNKNOWN"]);
const NO_STRENGTH_STATUSES: ReadonlySet<MatchStatus> = new Set(["MISSING", "UNKNOWN", "NOT_APPLICABLE"]);
const NO_GAP_STATUSES: ReadonlySet<MatchStatus> = new Set(["MET", "NOT_APPLICABLE"]);
const severityRank = (severity: GapSeverity) => GAP_SEVERITIES.indexOf(severity);

/**
 * Cross-field rules for one structurally valid match. Cycle 3 re-validates its
 * input through validateRequirementMatchSet, so these rules hold there too.
 */
function checkMatchSemantics(
  match: Omit<RequirementMatchItem, "rationale" | "gapNote">,
  requirement: JobRequirement,
  cited: readonly CandidateEvidenceItem[],
  path: string,
  errors: EvidenceContractError[],
) {
  const { status, requirementSpecificStrength: strength, gapSeverity: severity, gapResolution: resolution } = match;
  const disqualifier = requirement.priority === "DISQUALIFIER";
  const substantiated = cited.some((item) => item.isSubstantiated);

  // Strength: only supported statuses carry one, and it is capped by what was cited.
  if (NO_STRENGTH_STATUSES.has(status) !== (strength === "NONE")) {
    errors.push({ path: `${path}.requirementSpecificStrength`, code: "strength_status_mismatch" });
  } else if ((strength === "STRONG" || strength === "MODERATE") && !substantiated) {
    errors.push({ path: `${path}.requirementSpecificStrength`, code: "strength_exceeds_evidence" });
  }

  // Severity: present exactly when there is a gap, capped by priority.
  if (NO_GAP_STATUSES.has(status) !== (severity === "NONE")) {
    errors.push({ path: `${path}.gapSeverity`, code: "severity_status_mismatch" });
  } else if (severityRank(severity) > severityRank(MAX_GAP_SEVERITY_BY_PRIORITY[requirement.priority])) {
    errors.push({ path: `${path}.gapSeverity`, code: "severity_exceeds_priority" });
  }

  // Resolution.
  if ((severity === "NONE") !== (resolution === "NONE")) {
    errors.push({ path: `${path}.gapResolution`, code: "resolution_severity_mismatch" });
  } else if (disqualifier && (resolution === "COMPENSABLE" || resolution === "TRANSFERABLE")) {
    errors.push({ path: `${path}.gapResolution`, code: "disqualifier_not_compensable" });
  } else if ((resolution === "COMPENSABLE" || resolution === "TRANSFERABLE") && !substantiated) {
    errors.push({ path: `${path}.gapResolution`, code: "resolution_without_evidence" });
  } else if (status === "UNKNOWN" && resolution !== "BRIDGEABLE") {
    errors.push({ path: `${path}.gapResolution`, code: "unknown_gap_must_be_bridgeable" });
  }
  if (disqualifier && status === "MISSING" && (severity !== "CRITICAL" || resolution !== "NON_BRIDGEABLE")) {
    errors.push({ path: `${path}.gapSeverity`, code: "disqualifier_gap_mismatch" });
  }

  // Accepted alternative: must be one the posting states, and must be backed by proof.
  const alternative = match.acceptedAlternativeSnippet;
  let alternativeValid = alternative === null;
  if (alternative !== null) {
    const needle = normalizeForSnippetMatch(alternative);
    if (!requirement.acceptedAlternatives.some((item) => normalizeForSnippetMatch(item.sourceSnippet) === needle)) {
      errors.push({ path: `${path}.acceptedAlternativeSnippet`, code: "unknown_alternative" });
    } else if (!substantiated || (status !== "MET" && status !== "PARTIALLY_MET")) {
      errors.push({ path: `${path}.acceptedAlternativeSnippet`, code: "alternative_without_evidence" });
    } else {
      alternativeValid = true;
    }
  }

  // Years: exactly what the verified periods of the cited evidence prove.
  const expected = computeMatchYears(requirement, status, cited);
  if (match.actualWorkYears !== expected.actualWorkYears) errors.push({ path: `${path}.actualWorkYears`, code: "years_mismatch" });
  if (match.equivalentAppliedYears !== expected.equivalentAppliedYears) errors.push({ path: `${path}.equivalentAppliedYears`, code: "years_mismatch" });
  // MET only by explicit fulfillment; compensation never satisfies minYears.
  if (status === "MET" && requirement.experience !== null && alternativeValid) {
    const fulfilled = explicitFulfillmentYears(requirement, { ...expected, acceptedAlternativeSnippet: alternative });
    if (fulfilled !== null && fulfilled < requirement.experience.minYears) errors.push({ path: `${path}.status`, code: "met_below_min_years" });
  }

  // A degree / certificate is MET by a credential, or by an alternative the posting accepts.
  if (status === "MET" && requirement.qualification !== null && alternative === null && !cited.some((item) => item.tier === "FORMAL_TRAINING")) {
    errors.push({ path: `${path}.status`, code: "met_without_credential_evidence" });
  }
}

function checkYears(value: unknown, path: string, errors: EvidenceContractError[]): boolean {
  if (value === null) return true;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    errors.push({ path, code: "wrong_type" });
    return false;
  }
  if (value < 0 || value > EVIDENCE_MATCHING_LIMITS.yearsMax) {
    errors.push({ path, code: "out_of_range" });
    return false;
  }
  return true;
}

export function validateRequirementMatchSet(
  value: unknown,
  requirements: readonly JobRequirement[],
  evidence: readonly CandidateEvidenceItem[],
): EvidenceContractValidation<RequirementMatchSet> {
  if (!isObject(value)) return { ok: false, errors: [{ path: "$", code: "not_an_object" }] };
  const errors: EvidenceContractError[] = [];
  checkKeys(value, ["contractVersion", "matches"], "$", errors);
  if (value.contractVersion !== REQUIREMENT_MATCH_CONTRACT_VERSION) errors.push({ path: "$.contractVersion", code: "wrong_contract_version" });

  const requirementsById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const matched = new Set<string>();
  const matches: RequirementMatchItem[] = [];

  if (!Array.isArray(value.matches)) {
    errors.push({ path: "$.matches", code: "wrong_type" });
  } else {
    value.matches.forEach((item, index) => {
      const path = `$.matches[${index}]`;
      if (!isObject(item)) {
        errors.push({ path, code: "not_an_object" });
        return;
      }
      const before = errors.length;
      checkKeys(item, MATCH_KEYS, path, errors);

      const requirement = typeof item.requirementId === "string" ? requirementsById.get(item.requirementId) : undefined;
      if (typeof item.requirementId !== "string") errors.push({ path: `${path}.requirementId`, code: "wrong_type" });
      else if (!requirement) errors.push({ path: `${path}.requirementId`, code: "unknown_requirement_id" });
      else if (matched.has(item.requirementId)) errors.push({ path: `${path}.requirementId`, code: "duplicate_requirement_match" });

      const statusOk = isOneOf(MATCH_STATUSES, item.status);
      if (!statusOk) errors.push({ path: `${path}.status`, code: "invalid_enum" });
      const status = item.status as MatchStatus;

      const cited: CandidateEvidenceItem[] = [];
      if (!Array.isArray(item.matchedEvidenceIds) || item.matchedEvidenceIds.some((id) => typeof id !== "string")) {
        errors.push({ path: `${path}.matchedEvidenceIds`, code: "wrong_type" });
      } else {
        const ids = item.matchedEvidenceIds as string[];
        if (new Set(ids).size !== ids.length) errors.push({ path: `${path}.matchedEvidenceIds`, code: "duplicate_evidence_reference" });
        ids.forEach((id, idIndex) => {
          const found = evidenceById.get(id);
          if (found) cited.push(found);
          else errors.push({ path: `${path}.matchedEvidenceIds[${idIndex}]`, code: "unknown_evidence_id" });
        });

        if (statusOk) {
          if (status === "MET" && !cited.some((entry) => entry.isSubstantiated)) {
            errors.push({ path: `${path}.status`, code: "met_without_substantiated_evidence" });
          }
          if (status === "PARTIALLY_MET" && ids.length === 0) errors.push({ path: `${path}.matchedEvidenceIds`, code: "partial_without_evidence" });
          if ((status === "MISSING" || status === "UNKNOWN") && ids.length > 0) {
            errors.push({ path: `${path}.matchedEvidenceIds`, code: "evidence_on_missing_or_unknown" });
          }
          if (status === "NOT_APPLICABLE" && ids.length > 0) errors.push({ path: `${path}.matchedEvidenceIds`, code: "evidence_on_not_applicable" });
          if (status === "NOT_APPLICABLE" && requirement?.priority === "DISQUALIFIER") {
            errors.push({ path: `${path}.status`, code: "disqualifier_not_applicable" });
          }
        }
      }

      const strengthOk = isOneOf(REQUIREMENT_STRENGTHS, item.requirementSpecificStrength);
      if (!strengthOk) errors.push({ path: `${path}.requirementSpecificStrength`, code: "invalid_enum" });
      const severityOk = isOneOf(GAP_SEVERITIES, item.gapSeverity);
      if (!severityOk) errors.push({ path: `${path}.gapSeverity`, code: "invalid_enum" });
      const resolutionOk = isOneOf(GAP_RESOLUTIONS, item.gapResolution);
      if (!resolutionOk) errors.push({ path: `${path}.gapResolution`, code: "invalid_enum" });
      const yearsOk = checkYears(item.actualWorkYears, `${path}.actualWorkYears`, errors) &&
        checkYears(item.equivalentAppliedYears, `${path}.equivalentAppliedYears`, errors);
      const alternativeOk = item.acceptedAlternativeSnippet === null ||
        checkText(item.acceptedAlternativeSnippet, `${path}.acceptedAlternativeSnippet`, 1, EVIDENCE_MATCHING_LIMITS.excerptMaxChars, errors);
      // Cross-field rules only run on a structurally sound item, so one bad field
      // doesn't cascade into a list of unrelated semantic errors.
      if (errors.length === before && requirement && statusOk && strengthOk && severityOk && resolutionOk && yearsOk && alternativeOk) {
        checkMatchSemantics(
          {
            requirementId: requirement.id,
            status,
            matchedEvidenceIds: item.matchedEvidenceIds as string[],
            requirementSpecificStrength: item.requirementSpecificStrength as RequirementSpecificStrength,
            gapSeverity: item.gapSeverity as GapSeverity,
            gapResolution: item.gapResolution as GapResolution,
            actualWorkYears: item.actualWorkYears as number | null,
            equivalentAppliedYears: item.equivalentAppliedYears as number | null,
            acceptedAlternativeSnippet: typeof item.acceptedAlternativeSnippet === "string" ? item.acceptedAlternativeSnippet.trim() : null,
          },
          requirement,
          cited,
          path,
          errors,
        );
      }

      checkText(item.rationale, `${path}.rationale`, 1, EVIDENCE_MATCHING_LIMITS.rationaleMaxChars, errors);
      if (statusOk && NEEDS_GAP_NOTE.has(status)) {
        if (item.gapNote === null || item.gapNote === undefined) errors.push({ path: `${path}.gapNote`, code: "gap_note_required" });
        else checkText(item.gapNote, `${path}.gapNote`, 1, EVIDENCE_MATCHING_LIMITS.gapNoteMaxChars, errors);
      } else if (statusOk && item.gapNote !== null) {
        errors.push({ path: `${path}.gapNote`, code: "gap_note_not_allowed" });
      }

      if (errors.length !== before) return;
      matched.add(item.requirementId as string);
      matches.push({
        requirementId: item.requirementId as string,
        status,
        matchedEvidenceIds: [...(item.matchedEvidenceIds as string[])],
        requirementSpecificStrength: item.requirementSpecificStrength as RequirementSpecificStrength,
        gapSeverity: item.gapSeverity as GapSeverity,
        gapResolution: item.gapResolution as GapResolution,
        actualWorkYears: item.actualWorkYears as number | null,
        equivalentAppliedYears: item.equivalentAppliedYears as number | null,
        acceptedAlternativeSnippet: typeof item.acceptedAlternativeSnippet === "string" ? item.acceptedAlternativeSnippet.trim() : null,
        rationale: (item.rationale as string).trim(),
        gapNote: typeof item.gapNote === "string" ? item.gapNote.trim() : null,
      });
    });

    // Coverage: every requirement must be answered. Only checked when the list
    // itself was well-formed, so one bad item doesn't produce N coverage errors.
    if (!errors.length) {
      for (const requirement of requirements) {
        if (!matched.has(requirement.id)) errors.push({ path: `$.matches<${requirement.id}>`, code: "requirement_not_matched" });
      }
    }
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { contractVersion: REQUIREMENT_MATCH_CONTRACT_VERSION, matches } };
}
