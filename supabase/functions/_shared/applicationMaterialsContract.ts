// Application Materials Contract — DRAFT v1, pending joint sign-off (Karim + Nesma).
// V1.5: tailored CV bullets, a cover letter, and interview preparation, built
// strictly on top of a persisted, verified evaluate-job-fit run.
//
// Grounding source: one job_evaluations row of the verified user, status
// "succeeded" — its Cycle 1 requirements checkpoint, its Cycle 2 evidence +
// matches checkpoint, and its Cycle 3 result (compensations = approved offsets).
// Nothing else about the candidate is used: not the live career profile, not
// the request body. The model may only rephrase what this record proves.
//
// This module holds the types, the limits, the reader that turns a stored
// evaluation into a GroundingContext, the strict shape validator for the
// provider's draft, and the deterministic assembly of the final materials.
// The anti-hallucination audit itself lives in applicationMaterialsCore.ts.

import { REQUIREMENT_PRIORITIES, RequirementPriority } from "./jobRequirementContract.ts";
import {
  EVIDENCE_SOURCE_FIELDS,
  EVIDENCE_TIERS,
  EvidenceSourceField,
  EvidenceTier,
  MATCH_STATUSES,
  MatchStatus,
  isSubstantiatedTier,
} from "./evidenceMatchingContract.ts";
import { DECISIONS, Decision, EVALUATION_DECISION_CONTRACT_VERSION } from "./evaluationDecisionContract.ts";

export const APPLICATION_MATERIALS_CONTRACT_VERSION = "application-materials.v1";
// v2: adds the posting-keyword guard (unverified_posting_keyword) and the claim
// meaning guard (inflated_scope, unsupported_outcome, unsupported_paraphrase).
export const APPLICATION_MATERIALS_AUDIT_VERSION = "application-materials-audit.v2";

export type MaterialsLanguage = "ar" | "en";

/**
 * How far the verified evaluation proves a requirement.
 * met = MET; offset = PARTIALLY_MET / MISSING offset by an approved compensation
 * (still not met as written); partial = PARTIALLY_MET; missing = MISSING;
 * unverified = UNKNOWN; not_applicable = a duty of the role, not a precondition.
 */
export const REQUIREMENT_COVERAGES = ["met", "partial", "offset", "missing", "unverified", "not_applicable"] as const;
export type RequirementCoverage = (typeof REQUIREMENT_COVERAGES)[number];

/** Coverages a CV bullet or a cover-letter paragraph may build on. */
export const CLAIMABLE_COVERAGES = ["met", "partial", "offset"] as const;
export type ClaimableCoverage = (typeof CLAIMABLE_COVERAGES)[number];

/** Coverages interview preparation targets: the requirements an interviewer will probe. */
export const INTERVIEW_FOCUSES = ["partial", "offset", "missing", "unverified"] as const;
export type InterviewFocus = (typeof INTERVIEW_FOCUSES)[number];

export const isClaimableCoverage = (coverage: RequirementCoverage): coverage is ClaimableCoverage =>
  (CLAIMABLE_COVERAGES as readonly string[]).includes(coverage);
export const isInterviewFocus = (coverage: RequirementCoverage): coverage is InterviewFocus =>
  (INTERVIEW_FOCUSES as readonly string[]).includes(coverage);

export const APPLICATION_MATERIALS_LIMITS = {
  cvBulletsMax: 12,
  cvBulletMinChars: 15,
  cvBulletMaxChars: 300,
  openingMaxChars: 700,
  closingMaxChars: 500,
  bodyParagraphsMin: 1,
  bodyParagraphsMax: 4,
  bodyParagraphMaxChars: 1_200,
  gapAcknowledgementMaxChars: 600,
  interviewItemsMax: 20,
  questionMaxChars: 300,
  talkingPointsMin: 1,
  talkingPointsMax: 3,
  talkingPointMaxChars: 400,
  honestFramingMaxChars: 500,
  idsPerSegmentMax: 8,
  segmentMinChars: 10,
  /** companyName / roleTitle supplied by the user. */
  optionMaxChars: 120,
  /** The rendered cover letter (column cover_letter). */
  coverLetterMaxChars: 12_000,
  auditViolationsMax: 50,
} as const;

// ---------------------------------------------------------------------------
// Grounding context: what the verified evaluation proves.
// ---------------------------------------------------------------------------
export type GroundedRequirement = {
  id: string;
  text: string;
  sourceSnippet: string;
  priority: RequirementPriority;
  status: MatchStatus;
  coverage: RequirementCoverage;
  /** Evidence the match cites, plus evidence carrying an approved compensation. */
  linkedEvidenceIds: string[];
  /** Whole verified years the server derived for this requirement (never model-computed). */
  verifiedYears: number[];
  /** The Cycle 2 gapNote, verbatim (evaluation language), or null. */
  gapNote: string | null;
};

export type GroundedEvidence = {
  id: string;
  tier: EvidenceTier;
  sourceField: EvidenceSourceField;
  /** Verbatim excerpt of the candidate's own profile. */
  sourceExcerpt: string;
  isSubstantiated: boolean;
  /** Requirements (posting order) this evidence is linked to. */
  requirementIds: string[];
};

export type GroundingContext = {
  evaluationId: string;
  evaluationLanguage: MaterialsLanguage;
  decision: Decision;
  /** Posting order. */
  requirements: GroundedRequirement[];
  evidence: GroundedEvidence[];
  requirementsById: Map<string, GroundedRequirement>;
  evidenceById: Map<string, GroundedEvidence>;
};

/** The job_evaluations columns this feature reads (service role, filtered by the verified user id). */
export type StoredEvaluationRecord = {
  id: string;
  userId: string;
  status: string;
  result: unknown;
  requirementsCheckpoint: unknown;
  evidenceCheckpoint: unknown;
};

export type GroundingReadResult = { ok: true; value: GroundingContext } | { ok: false; codes: string[] };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const REQUIREMENT_ID = /^req_[1-9][0-9]*$/;
const EVIDENCE_ID = /^ev_[1-9][0-9]*$/;

/**
 * Reads a stored (server-written) evaluation into a GroundingContext. The row
 * is trusted only as far as it is consistent: every id the result or the
 * matches cite must exist, every requirement has exactly one match, and a
 * compensation may only offset a gap. Anything else is "unreadable".
 */
export function readGroundingContext(record: StoredEvaluationRecord): GroundingReadResult {
  const codes = new Set<string>();
  const bad = (code: string): GroundingReadResult => ({ ok: false, codes: [...codes.add(code)].sort() });

  if (record.status !== "succeeded") return bad("evaluation_not_succeeded");
  const result = record.result;
  if (!isObject(result) || result.contractVersion !== EVALUATION_DECISION_CONTRACT_VERSION) return bad("result_unreadable");
  if (result.language !== "ar" && result.language !== "en") return bad("result_unreadable");
  const decision = isObject(result.decision) ? result.decision.decision : undefined;
  if (!(DECISIONS as readonly unknown[]).includes(decision)) return bad("result_unreadable");

  // Cycle 1 requirements checkpoint.
  const requirementsCheckpoint = record.requirementsCheckpoint;
  if (!isObject(requirementsCheckpoint) || !Array.isArray(requirementsCheckpoint.requirements) || !requirementsCheckpoint.requirements.length) {
    return bad("requirements_unreadable");
  }
  const requirementRows: Array<{ id: string; text: string; sourceSnippet: string; priority: RequirementPriority }> = [];
  for (const item of requirementsCheckpoint.requirements) {
    if (
      !isObject(item) || !isString(item.id) || !REQUIREMENT_ID.test(item.id) || !isString(item.text) || !item.text.trim() ||
      !isString(item.sourceSnippet) || !(REQUIREMENT_PRIORITIES as readonly unknown[]).includes(item.priority)
    ) return bad("requirements_unreadable");
    requirementRows.push({ id: item.id, text: item.text, sourceSnippet: item.sourceSnippet, priority: item.priority as RequirementPriority });
  }
  if (new Set(requirementRows.map((row) => row.id)).size !== requirementRows.length) return bad("requirements_unreadable");

  // Cycle 2 evidence + matches checkpoint.
  const evidenceCheckpoint = record.evidenceCheckpoint;
  const evidenceSet = isObject(evidenceCheckpoint) ? evidenceCheckpoint.evidence : undefined;
  const matchSet = isObject(evidenceCheckpoint) ? evidenceCheckpoint.matches : undefined;
  if (!isObject(evidenceSet) || !Array.isArray(evidenceSet.evidence) || !isObject(matchSet) || !Array.isArray(matchSet.matches)) {
    return bad("evidence_unreadable");
  }
  const evidenceRows: Array<Omit<GroundedEvidence, "requirementIds">> = [];
  for (const item of evidenceSet.evidence) {
    if (
      !isObject(item) || !isString(item.id) || !EVIDENCE_ID.test(item.id) ||
      !(EVIDENCE_TIERS as readonly unknown[]).includes(item.tier) ||
      !(EVIDENCE_SOURCE_FIELDS as readonly unknown[]).includes(item.sourceField) ||
      !isString(item.sourceExcerpt) || !item.sourceExcerpt.trim() ||
      item.isSubstantiated !== isSubstantiatedTier(item.tier as EvidenceTier)
    ) return bad("evidence_unreadable");
    evidenceRows.push({
      id: item.id,
      tier: item.tier as EvidenceTier,
      sourceField: item.sourceField as EvidenceSourceField,
      sourceExcerpt: item.sourceExcerpt,
      isSubstantiated: item.isSubstantiated,
    });
  }
  const evidenceIds = new Set(evidenceRows.map((row) => row.id));
  if (evidenceIds.size !== evidenceRows.length) return bad("evidence_unreadable");

  type MatchRow = { status: MatchStatus; matchedEvidenceIds: string[]; years: number[]; gapNote: string | null };
  const matchById = new Map<string, MatchRow>();
  const requirementIds = new Set(requirementRows.map((row) => row.id));
  for (const item of matchSet.matches) {
    if (
      !isObject(item) || !isString(item.requirementId) || !requirementIds.has(item.requirementId) || matchById.has(item.requirementId) ||
      !(MATCH_STATUSES as readonly unknown[]).includes(item.status) ||
      !Array.isArray(item.matchedEvidenceIds) || item.matchedEvidenceIds.some((id) => !isString(id) || !evidenceIds.has(id)) ||
      !(item.gapNote === null || isString(item.gapNote))
    ) return bad("matches_unreadable");
    const years = [item.actualWorkYears, item.equivalentAppliedYears]
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 1);
    const work = typeof item.actualWorkYears === "number" ? item.actualWorkYears : 0;
    const applied = typeof item.equivalentAppliedYears === "number" ? item.equivalentAppliedYears : 0;
    matchById.set(item.requirementId, {
      status: item.status as MatchStatus,
      matchedEvidenceIds: item.matchedEvidenceIds as string[],
      // Whole years only, rounded down: never more than the server verified.
      years: [...new Set([...years, work + applied].filter((value) => value >= 1).map((value) => Math.floor(value)))],
      gapNote: item.gapNote as string | null,
    });
  }
  if (matchById.size !== requirementRows.length) return bad("matches_unreadable");

  // Cycle 3 result: approved offsets (compensations) and cross-references.
  const competitiveness = result.competitiveness;
  const compensations = isObject(competitiveness) && Array.isArray(competitiveness.compensations) ? competitiveness.compensations : null;
  if (!compensations) return bad("result_unreadable");
  const offsetEvidence = new Map<string, string[]>();
  for (const item of compensations) {
    if (
      !isObject(item) || !isString(item.requirementId) || !requirementIds.has(item.requirementId) ||
      !Array.isArray(item.evidenceIds) || item.evidenceIds.some((id) => !isString(id) || !evidenceIds.has(id))
    ) return bad("result_unreadable");
    const status = matchById.get(item.requirementId)!.status;
    // Compensation is never fulfillment, and only a gap can be offset.
    if (status !== "PARTIALLY_MET" && status !== "MISSING") return bad("result_inconsistent");
    offsetEvidence.set(item.requirementId, [...(offsetEvidence.get(item.requirementId) ?? []), ...(item.evidenceIds as string[])]);
  }
  for (const key of ["gapAnalysis", "linkedEvidence"] as const) {
    if (!Array.isArray(result[key])) return bad("result_unreadable");
  }
  for (const entry of result.gapAnalysis as unknown[]) {
    if (!isObject(entry) || !isString(entry.requirementId) || !requirementIds.has(entry.requirementId)) return bad("result_inconsistent");
    if (entry.compensated === true && !offsetEvidence.has(entry.requirementId)) return bad("result_inconsistent");
  }
  for (const entry of result.linkedEvidence as unknown[]) {
    if (!isObject(entry) || !isString(entry.evidenceId) || !evidenceIds.has(entry.evidenceId)) return bad("result_inconsistent");
  }

  const coverageOf = (id: string, status: MatchStatus): RequirementCoverage => {
    if (status === "MET") return "met";
    if (status === "NOT_APPLICABLE") return "not_applicable";
    if (offsetEvidence.has(id)) return "offset";
    if (status === "PARTIALLY_MET") return "partial";
    return status === "MISSING" ? "missing" : "unverified";
  };

  const requirements: GroundedRequirement[] = requirementRows.map((row) => {
    const match = matchById.get(row.id)!;
    const coverage = coverageOf(row.id, match.status);
    // A missing / unverified requirement is never linked to evidence, whatever the match lists.
    const linked = coverage === "missing" || coverage === "unverified" || coverage === "not_applicable"
      ? []
      : [...new Set([...match.matchedEvidenceIds, ...(offsetEvidence.get(row.id) ?? [])])];
    return { ...row, status: match.status, coverage, linkedEvidenceIds: linked, verifiedYears: match.years, gapNote: match.gapNote };
  });
  const evidence: GroundedEvidence[] = evidenceRows.map((row) => ({
    ...row,
    requirementIds: requirements.filter((requirement) => requirement.linkedEvidenceIds.includes(row.id)).map((requirement) => requirement.id),
  }));

  return {
    ok: true,
    value: {
      evaluationId: record.id,
      evaluationLanguage: result.language,
      decision: decision as Decision,
      requirements,
      evidence,
      requirementsById: new Map(requirements.map((requirement) => [requirement.id, requirement])),
      evidenceById: new Map(evidence.map((item) => [item.id, item])),
    },
  };
}

/** Requirements a CV bullet can honestly build on: claimable and linked to substantiated evidence. */
export function groundableRequirements(context: GroundingContext): GroundedRequirement[] {
  return context.requirements.filter((requirement) =>
    isClaimableCoverage(requirement.coverage) &&
    requirement.linkedEvidenceIds.some((id) => context.evidenceById.get(id)?.isSubstantiated)
  );
}

/** DISQUALIFIER / MANDATORY gaps that interview preparation must cover (posting order, capped). */
export function requiredInterviewRequirementIds(context: GroundingContext): string[] {
  return context.requirements
    .filter((requirement) => isInterviewFocus(requirement.coverage) && (requirement.priority === "DISQUALIFIER" || requirement.priority === "MANDATORY"))
    .map((requirement) => requirement.id)
    .slice(0, APPLICATION_MATERIALS_LIMITS.interviewItemsMax);
}

// ---------------------------------------------------------------------------
// Provider draft (after snake_case -> camelCase mapping) and its strict shape.
// Server-owned fields (bullet ids, greeting, sign-off, rendered text) are never
// accepted from the provider.
// ---------------------------------------------------------------------------
export type DraftCvBullet = { requirementId: string; evidenceItemId: string; coverage: ClaimableCoverage; text: string };
export type CoverLetterParagraph = { text: string; requirementIds: string[]; evidenceItemIds: string[] };
export type GapAcknowledgement = { text: string; requirementIds: string[] };
export type DraftCoverLetter = {
  opening: string;
  body: CoverLetterParagraph[];
  gapAcknowledgement: GapAcknowledgement | null;
  closing: string;
};
export type TalkingPoint = { text: string; evidenceItemIds: string[] };
export type InterviewPrepItem = {
  requirementId: string;
  focus: InterviewFocus;
  question: string;
  talkingPoints: TalkingPoint[];
  honestFraming: string;
};
export type MaterialsDraft = {
  tailoredCvBullets: DraftCvBullet[];
  coverLetter: DraftCoverLetter;
  interviewPrep: InterviewPrepItem[];
};

export type ShapeError = { path: string; code: string };
export type ShapeValidation<T> = { ok: true; value: T } | { ok: false; errors: ShapeError[] };

/** Whitespace is collapsed; control characters are refused (no hidden content). */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function checkKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, errors: ShapeError[]) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push({ path: `${path}.${key}`, code: "unknown_key" });
  for (const key of allowed) if (!(key in value)) errors.push({ path: `${path}.${key}`, code: "missing_field" });
}

function readText(value: unknown, path: string, max: number, errors: ShapeError[], min: number = APPLICATION_MATERIALS_LIMITS.segmentMinChars): string {
  if (!isString(value)) {
    errors.push({ path, code: "wrong_type" });
    return "";
  }
  if (CONTROL.test(value)) errors.push({ path, code: "control_character" });
  const text = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (text.length < min) errors.push({ path, code: "too_short" });
  if (text.length > max) errors.push({ path, code: "too_long" });
  return text;
}

function readIdList(value: unknown, path: string, errors: ShapeError[], { min }: { min: number }): string[] {
  if (!Array.isArray(value) || value.some((item) => !isString(item))) {
    errors.push({ path, code: "wrong_type" });
    return [];
  }
  const ids = (value as string[]).map((item) => item.trim());
  if (ids.length < min) errors.push({ path, code: "empty" });
  if (ids.length > APPLICATION_MATERIALS_LIMITS.idsPerSegmentMax) errors.push({ path, code: "too_many_items" });
  if (new Set(ids).size !== ids.length) errors.push({ path, code: "duplicate_id" });
  return ids;
}

function readId(value: unknown, path: string, errors: ShapeError[]): string {
  if (!isString(value) || !value.trim()) {
    errors.push({ path, code: "wrong_type" });
    return "";
  }
  return value.trim();
}

function readArray(value: unknown, path: string, max: number, errors: ShapeError[], min = 0): unknown[] {
  if (!Array.isArray(value)) {
    errors.push({ path, code: "wrong_type" });
    return [];
  }
  if (value.length < min) errors.push({ path, code: "empty" });
  if (value.length > max) errors.push({ path, code: "too_many_items" });
  return value;
}

/**
 * Strict shape of the provider's draft. Shape only: whether ids exist and
 * whether claims are grounded is the audit's job (applicationMaterialsCore.ts).
 */
export function validateMaterialsDraft(raw: unknown): ShapeValidation<MaterialsDraft> {
  const L = APPLICATION_MATERIALS_LIMITS;
  const errors: ShapeError[] = [];
  if (!isObject(raw)) return { ok: false, errors: [{ path: "$", code: "not_an_object" }] };
  checkKeys(raw, ["tailoredCvBullets", "coverLetter", "interviewPrep"], "$", errors);

  const tailoredCvBullets: DraftCvBullet[] = readArray(raw.tailoredCvBullets, "$.tailoredCvBullets", L.cvBulletsMax, errors).map((item, index) => {
    const path = `$.tailoredCvBullets[${index}]`;
    if (!isObject(item)) {
      errors.push({ path, code: "not_an_object" });
      return null;
    }
    checkKeys(item, ["requirementId", "evidenceItemId", "coverage", "text"], path, errors);
    if (!(CLAIMABLE_COVERAGES as readonly unknown[]).includes(item.coverage)) errors.push({ path: `${path}.coverage`, code: "invalid_enum" });
    return {
      requirementId: readId(item.requirementId, `${path}.requirementId`, errors),
      evidenceItemId: readId(item.evidenceItemId, `${path}.evidenceItemId`, errors),
      coverage: item.coverage as ClaimableCoverage,
      text: readText(item.text, `${path}.text`, L.cvBulletMaxChars, errors, L.cvBulletMinChars),
    };
  }).filter((item): item is DraftCvBullet => item !== null);

  let coverLetter: DraftCoverLetter = { opening: "", body: [], gapAcknowledgement: null, closing: "" };
  if (!isObject(raw.coverLetter)) {
    errors.push({ path: "$.coverLetter", code: "not_an_object" });
  } else {
    const letter = raw.coverLetter;
    checkKeys(letter, ["opening", "body", "gapAcknowledgement", "closing"], "$.coverLetter", errors);
    const body = readArray(letter.body, "$.coverLetter.body", L.bodyParagraphsMax, errors, L.bodyParagraphsMin).map((item, index) => {
      const path = `$.coverLetter.body[${index}]`;
      if (!isObject(item)) {
        errors.push({ path, code: "not_an_object" });
        return null;
      }
      checkKeys(item, ["text", "requirementIds", "evidenceItemIds"], path, errors);
      return {
        text: readText(item.text, `${path}.text`, L.bodyParagraphMaxChars, errors),
        requirementIds: readIdList(item.requirementIds, `${path}.requirementIds`, errors, { min: 1 }),
        evidenceItemIds: readIdList(item.evidenceItemIds, `${path}.evidenceItemIds`, errors, { min: 1 }),
      };
    }).filter((item): item is CoverLetterParagraph => item !== null);
    let gapAcknowledgement: GapAcknowledgement | null = null;
    if (letter.gapAcknowledgement !== null && letter.gapAcknowledgement !== undefined) {
      const path = "$.coverLetter.gapAcknowledgement";
      if (!isObject(letter.gapAcknowledgement)) {
        errors.push({ path, code: "not_an_object" });
      } else {
        checkKeys(letter.gapAcknowledgement, ["text", "requirementIds"], path, errors);
        gapAcknowledgement = {
          text: readText(letter.gapAcknowledgement.text, `${path}.text`, L.gapAcknowledgementMaxChars, errors),
          requirementIds: readIdList(letter.gapAcknowledgement.requirementIds, `${path}.requirementIds`, errors, { min: 1 }),
        };
      }
    }
    coverLetter = {
      opening: readText(letter.opening, "$.coverLetter.opening", L.openingMaxChars, errors),
      body,
      gapAcknowledgement,
      closing: readText(letter.closing, "$.coverLetter.closing", L.closingMaxChars, errors),
    };
  }

  const interviewPrep: InterviewPrepItem[] = readArray(raw.interviewPrep, "$.interviewPrep", L.interviewItemsMax, errors).map((item, index) => {
    const path = `$.interviewPrep[${index}]`;
    if (!isObject(item)) {
      errors.push({ path, code: "not_an_object" });
      return null;
    }
    checkKeys(item, ["requirementId", "focus", "question", "talkingPoints", "honestFraming"], path, errors);
    if (!(INTERVIEW_FOCUSES as readonly unknown[]).includes(item.focus)) errors.push({ path: `${path}.focus`, code: "invalid_enum" });
    const talkingPoints = readArray(item.talkingPoints, `${path}.talkingPoints`, L.talkingPointsMax, errors, L.talkingPointsMin).map((point, pointIndex) => {
      const pointPath = `${path}.talkingPoints[${pointIndex}]`;
      if (!isObject(point)) {
        errors.push({ path: pointPath, code: "not_an_object" });
        return null;
      }
      checkKeys(point, ["text", "evidenceItemIds"], pointPath, errors);
      return {
        text: readText(point.text, `${pointPath}.text`, L.talkingPointMaxChars, errors),
        evidenceItemIds: readIdList(point.evidenceItemIds, `${pointPath}.evidenceItemIds`, errors, { min: 1 }),
      };
    }).filter((point): point is TalkingPoint => point !== null);
    return {
      requirementId: readId(item.requirementId, `${path}.requirementId`, errors),
      focus: item.focus as InterviewFocus,
      question: readText(item.question, `${path}.question`, L.questionMaxChars, errors),
      talkingPoints,
      honestFraming: readText(item.honestFraming, `${path}.honestFraming`, L.honestFramingMaxChars, errors),
    };
  }).filter((item): item is InterviewPrepItem => item !== null);

  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { tailoredCvBullets, coverLetter, interviewPrep } };
}

// ---------------------------------------------------------------------------
// Final materials. Greeting and sign-off are fixed server text (no name, no
// unverifiable claim); the rendered letter is assembled deterministically.
// ---------------------------------------------------------------------------
export type CvBullet = DraftCvBullet & { id: string };
export type CoverLetter = DraftCoverLetter & { greeting: string; signOff: string; text: string };
export type ApplicationMaterials = {
  contractVersion: typeof APPLICATION_MATERIALS_CONTRACT_VERSION;
  language: MaterialsLanguage;
  evaluationId: string;
  tailoredCvBullets: CvBullet[];
  coverLetter: CoverLetter;
  interviewPrep: InterviewPrepItem[];
};

export type MaterialsOptions = { companyName: string | null; roleTitle: string | null };

export function coverLetterGreeting(language: MaterialsLanguage, options: MaterialsOptions): string {
  if (language === "ar") return options.companyName ? `السادة فريق التوظيف في ${options.companyName} المحترمين،` : "حضرة مسؤول التوظيف المحترم،";
  return options.companyName ? `Dear ${options.companyName} Hiring Team,` : "Dear Hiring Manager,";
}

export const coverLetterSignOff = (language: MaterialsLanguage) => (language === "ar" ? "مع خالص الاحترام،" : "Sincerely,");

export function assembleApplicationMaterials(
  draft: MaterialsDraft,
  context: { language: MaterialsLanguage; evaluationId: string; options: MaterialsOptions },
): ApplicationMaterials {
  const greeting = coverLetterGreeting(context.language, context.options);
  const signOff = coverLetterSignOff(context.language);
  const { opening, body, gapAcknowledgement, closing } = draft.coverLetter;
  const text = [greeting, opening, ...body.map((paragraph) => paragraph.text), ...(gapAcknowledgement ? [gapAcknowledgement.text] : []), closing, signOff]
    .join("\n\n");
  return {
    contractVersion: APPLICATION_MATERIALS_CONTRACT_VERSION,
    language: context.language,
    evaluationId: context.evaluationId,
    tailoredCvBullets: draft.tailoredCvBullets.map((bullet, index) => ({ id: `cvb_${index + 1}`, ...bullet })),
    coverLetter: { greeting, opening, body, gapAcknowledgement, closing, signOff, text },
    interviewPrep: draft.interviewPrep,
  };
}

/** The persisted form (columns of job_application_materials). */
export type StoredMaterials = {
  tailoredCvBullets: CvBullet[];
  coverLetter: string;
  coverLetterSections: Omit<CoverLetter, "text">;
  interviewPrep: InterviewPrepItem[];
};

export function toStoredMaterials(materials: ApplicationMaterials): StoredMaterials {
  const { text, ...sections } = materials.coverLetter;
  return { tailoredCvBullets: materials.tailoredCvBullets, coverLetter: text, coverLetterSections: sections, interviewPrep: materials.interviewPrep };
}

/** Back to the draft a stored row was assembled from; null when the row is not one this contract wrote. */
export function draftFromStoredMaterials(stored: { tailoredCvBullets: unknown; coverLetterSections: unknown; interviewPrep: unknown }): MaterialsDraft | null {
  if (!Array.isArray(stored.tailoredCvBullets) || !isObject(stored.coverLetterSections)) return null;
  const bullets = stored.tailoredCvBullets.map((bullet, index) => {
    if (!isObject(bullet) || bullet.id !== `cvb_${index + 1}`) return null;
    const { id: _id, ...rest } = bullet;
    return rest;
  });
  if (bullets.some((bullet) => bullet === null)) return null;
  const { greeting: _greeting, signOff: _signOff, ...letter } = stored.coverLetterSections;
  const parsed = validateMaterialsDraft({ tailoredCvBullets: bullets, coverLetter: letter, interviewPrep: stored.interviewPrep });
  return parsed.ok ? parsed.value : null;
}
