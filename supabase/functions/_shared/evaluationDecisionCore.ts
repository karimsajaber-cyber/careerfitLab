// Evaluation & Decision — deterministic core (Cycle 3).
//
// Pure functions only: no AI provider, no Supabase, no clock, no randomness.
// The same inputs always give the same result. Every input from Cycle 1 and
// Cycle 2 is re-validated with that cycle's own contract before anything is
// computed, so a hand-edited or round-tripped payload cannot smuggle in an
// invented requirement, evidence item, or MET claim.
//
// Hard rules (tested):
// - A disqualifier matched MISSING -> INELIGIBLE -> DO_NOT_APPLY.
// - A disqualifier matched UNKNOWN / PARTIALLY_MET -> UNRESOLVED_CONDITIONS,
//   which can never produce APPLY_NOW.
// - Coverage proven only by CLAIMED_SKILL / UNVERIFIED evidence scores lower
//   on competitiveness than the same coverage proven by DIRECT_WORK or
//   APPLIED_PROJECT.
// - Strengths cite only substantiated evidence ids actually cited by the match.
//   Action items exist only for MISSING / PARTIALLY_MET / UNKNOWN requirement
//   ids, and carry that match's gapNote verbatim: no generic advice.

import {
  JobRequirement,
  validateJobDescriptionInput,
  validateJobRequirementParseResult,
} from "./jobRequirementContract.ts";
import {
  CandidateEvidenceItem,
  CandidateProfile,
  EVIDENCE_TIERS,
  EvidenceTier,
  MatchStatus,
  RequirementMatchItem,
  validateCandidateEvidenceSet,
  validateRequirementMatchSet,
} from "./evidenceMatchingContract.ts";
import {
  ActionItemKind,
  ActionItemStatus,
  CompetitivenessBand,
  CompetitivenessDimension,
  Decision,
  DecisionActionItem,
  DecisionStrength,
  EligibilityDimension,
  EVALUATION_DECISION_CONTRACT_VERSION,
  EVALUATION_POLICY,
  EvaluationDecisionResult,
  EvaluationInputError,
  EvaluationLanguage,
  EvaluationOutcome,
  ExplainableDecision,
  FitBand,
  FitDimension,
  ReadinessDimension,
  TransferabilityBasis,
  TransferabilityNote,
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
};

/** A requirement joined with its single validated match and the evidence it cites. */
type Assessed = {
  requirement: JobRequirement;
  match: RequirementMatchItem;
  cited: CandidateEvidenceItem[];
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const prefix = (stage: string, errors: Array<{ path: string; code: string }>): EvaluationInputError[] =>
  errors.map((error) => ({ path: `${stage}${error.path.startsWith("$") ? error.path.slice(1) : `.${error.path}`}`, code: error.code }));

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------
const PROFILE_TEXT_KEYS = ["professionalSummary", "experienceSummary", "educationSummary"] as const;
const PROFILE_LIST_KEYS = ["targetRoles", "skills"] as const;

function validateProfile(value: unknown): { ok: true; value: CandidateProfile } | { ok: false; errors: EvaluationInputError[] } {
  if (!isObject(value)) return { ok: false, errors: [{ path: "profile", code: "not_an_object" }] };
  const errors: EvaluationInputError[] = [];
  const allowed: readonly string[] = [...PROFILE_TEXT_KEYS, ...PROFILE_LIST_KEYS];
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push({ path: `profile.${key}`, code: "unknown_key" });
  for (const key of PROFILE_TEXT_KEYS) {
    if (typeof value[key] !== "string") errors.push({ path: `profile.${key}`, code: "wrong_type" });
  }
  for (const key of PROFILE_LIST_KEYS) {
    const list = value[key];
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) errors.push({ path: `profile.${key}`, code: "wrong_type" });
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      professionalSummary: value.professionalSummary as string,
      targetRoles: [...(value.targetRoles as string[])],
      skills: [...(value.skills as string[])],
      experienceSummary: value.experienceSummary as string,
      educationSummary: value.educationSummary as string,
    },
  };
}

type ValidatedInput = {
  language: EvaluationLanguage;
  requirements: JobRequirement[];
  evidence: CandidateEvidenceItem[];
  matches: RequirementMatchItem[];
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

  return {
    ok: true,
    value: {
      language: input.language,
      requirements: parsed.value.requirements,
      evidence: evidence.value.evidence,
      matches: matches.value.matches,
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;
const toScore = (ratio: number) => Math.max(0, Math.min(100, Math.round(ratio * 100)));
const isSupported = (status: MatchStatus) => status === "MET" || status === "PARTIALLY_MET";
const credit = (status: MatchStatus) => (status === "NOT_APPLICABLE" ? 0 : EVALUATION_POLICY.statusCredit[status]);
const tierRank = (tier: EvidenceTier) => EVIDENCE_TIERS.indexOf(tier); // lower = stronger

function strongestTier(cited: readonly CandidateEvidenceItem[]): EvidenceTier | null {
  let best: EvidenceTier | null = null;
  for (const item of cited) if (best === null || tierRank(item.tier) < tierRank(best)) best = item.tier;
  return best;
}

/** Same weighting for fit and competitiveness, so the two are directly comparable. */
function weightedAverage(mandatory: number[], preferred: number[]): { raw: number | null; mandatory: number | null; preferred: number | null } {
  const avg = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
  const m = avg(mandatory);
  const p = avg(preferred);
  const raw = m !== null && p !== null ? EVALUATION_POLICY.mandatoryWeight * m + EVALUATION_POLICY.preferredWeight * p : (m ?? p);
  return { raw, mandatory: m, preferred: p };
}

const quote = (language: EvaluationLanguage, text: string) => (language === "ar" ? `«${text}»` : `“${text}”`);
const listOf = (language: EvaluationLanguage, items: string[]) => items.join(language === "ar" ? "، " : "; ");

// ---------------------------------------------------------------------------
// Dimensions
// ---------------------------------------------------------------------------
function evaluateEligibility(disqualifiers: Assessed[], language: EvaluationLanguage): EligibilityDimension {
  const blocking = disqualifiers.filter((entry) => entry.match.status === "MISSING");
  // PARTIALLY_MET on a barrier is still not proven: it stays unresolved.
  const unresolved = disqualifiers.filter((entry) => entry.match.status === "UNKNOWN" || entry.match.status === "PARTIALLY_MET");
  const texts = (entries: Assessed[]) => listOf(language, entries.map((entry) => quote(language, entry.requirement.text)));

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
  if (score >= EVALUATION_POLICY.fitBandMin.HIGH) return "HIGH";
  if (score >= EVALUATION_POLICY.fitBandMin.MODERATE) return "MODERATE";
  return "LOW";
}

function evaluateFit(mandatory: Assessed[], preferred: Assessed[]): FitDimension {
  const coverage = weightedAverage(
    mandatory.map((entry) => credit(entry.match.status)),
    preferred.map((entry) => credit(entry.match.status)),
  );
  const score = toScore(coverage.raw ?? 0);
  return {
    score,
    band: fitBand(score),
    mandatoryCoverage: coverage.mandatory === null ? null : round(coverage.mandatory),
    preferredCoverage: coverage.preferred === null ? null : round(coverage.preferred),
  };
}

function transferabilityText(language: EvaluationLanguage, basis: TransferabilityBasis, requirementText: string): string {
  const req = quote(language, requirementText);
  if (language === "ar") {
    switch (basis) {
      case "APPLIED_PROJECT": return `دليلك على ${req} مشروع منجز وليس خبرة عمل مباشرة.`;
      case "FORMAL_TRAINING": return `دليلك على ${req} تعليم أو تدريب رسمي وليس خبرة عمل مباشرة.`;
      case "HANDS_ON_PRACTICE": return `دليلك على ${req} ممارسة عملية أو تطوع وليس خبرة عمل مباشرة.`;
      case "CLAIM_ONLY": return `${req} مذكور كمهارة فقط دون استخدام موصوف يثبتها.`;
    }
  }
  switch (basis) {
    case "APPLIED_PROJECT": return `Your evidence for ${req} is a delivered project, not direct work.`;
    case "FORMAL_TRAINING": return `Your evidence for ${req} is formal education or training, not direct work.`;
    case "HANDS_ON_PRACTICE": return `Your evidence for ${req} is hands-on practice or volunteering, not direct work.`;
    case "CLAIM_ONLY": return `${req} is only listed as a skill, with no described use that proves it.`;
  }
}

function competitivenessBand(score: number, substantiatedRatio: number): CompetitivenessBand {
  if (substantiatedRatio === 0) return "WEAK";
  let band: CompetitivenessBand =
    score >= EVALUATION_POLICY.competitivenessBandMin.STRONG
      ? "STRONG"
      : score >= EVALUATION_POLICY.competitivenessBandMin.COMPETITIVE
        ? "COMPETITIVE"
        : score >= EVALUATION_POLICY.competitivenessBandMin.DEVELOPING
          ? "DEVELOPING"
          : "WEAK";
  // Mostly-claimed coverage cannot read as competitive, whatever the score.
  if (substantiatedRatio < EVALUATION_POLICY.substantiatedRatioForCompetitive && (band === "STRONG" || band === "COMPETITIVE")) band = "DEVELOPING";
  return band;
}

function evaluateCompetitiveness(mandatory: Assessed[], preferred: Assessed[], language: EvaluationLanguage): CompetitivenessDimension {
  const strengthOf = (entry: Assessed) => {
    const tier = strongestTier(entry.cited);
    return tier === null ? 0 : credit(entry.match.status) * EVALUATION_POLICY.tierStrength[tier];
  };
  const weighted = weightedAverage(mandatory.map(strengthOf), preferred.map(strengthOf));
  const score = toScore(weighted.raw ?? 0);

  const supported = [...mandatory, ...preferred].filter((entry) => isSupported(entry.match.status));
  const substantiated = supported.filter((entry) => entry.cited.some((item) => item.isSubstantiated));
  const substantiatedRatio = supported.length ? round(substantiated.length / supported.length) : 0;

  const transferabilityNotes: TransferabilityNote[] = [];
  for (const entry of supported) {
    const tier = strongestTier(entry.cited);
    if (tier === null || tier === "DIRECT_WORK") continue;
    const basis: TransferabilityBasis = tier === "CLAIMED_SKILL" || tier === "UNVERIFIED" ? "CLAIM_ONLY" : tier;
    transferabilityNotes.push({
      requirementId: entry.requirement.id,
      evidenceIds: entry.cited.filter((item) => item.tier === tier).map((item) => item.id),
      strongestTier: tier,
      basis,
      text: transferabilityText(language, basis, entry.requirement.text),
    });
  }

  return { score, band: competitivenessBand(score, substantiatedRatio), substantiatedRatio, transferabilityNotes };
}

function evaluateReadiness(
  eligibility: EligibilityDimension,
  fit: FitDimension,
  mandatory: Assessed[],
): ReadinessDimension & { missingMandatory: number } {
  const missingMandatory = mandatory.filter((entry) => entry.match.status === "MISSING").length;
  const unknownMandatory = mandatory.filter((entry) => entry.match.status === "UNKNOWN").length;
  if (eligibility.status === "INELIGIBLE") return { status: "BLOCKED", missingMandatory };
  const missingShare = mandatory.length ? missingMandatory / mandatory.length : 0;
  if (fit.band === "LOW" || missingShare >= EVALUATION_POLICY.significantMissingShare) return { status: "SIGNIFICANT_GAPS", missingMandatory };
  if (fit.band === "HIGH" && missingMandatory === 0 && unknownMandatory === 0) return { status: "READY_NOW", missingMandatory };
  return { status: "NEEDS_TARGETED_PREP", missingMandatory };
}

function decide(
  eligibility: EligibilityDimension,
  competitiveness: CompetitivenessDimension,
  readiness: ReadinessDimension,
  missingMandatory: number,
): Decision {
  if (eligibility.status === "INELIGIBLE") return "DO_NOT_APPLY";
  if (readiness.status === "SIGNIFICANT_GAPS" || competitiveness.band === "WEAK" || missingMandatory > 0) return "IMPROVE_FIRST";
  if (
    eligibility.status === "ELIGIBLE" &&
    readiness.status === "READY_NOW" &&
    (competitiveness.band === "STRONG" || competitiveness.band === "COMPETITIVE")
  ) {
    return "APPLY_NOW";
  }
  // Includes every UNRESOLVED_CONDITIONS case that is otherwise ready.
  return "APPLY_WITH_CONDITIONS";
}

// ---------------------------------------------------------------------------
// Explanation (grounded: ids come from validated inputs, text from templates,
// requirement text, verbatim evidence excerpts, and verbatim gap notes only)
// ---------------------------------------------------------------------------
function buildStrengths(assessed: Assessed[], language: EvaluationLanguage): DecisionStrength[] {
  const rows = assessed
    .filter((entry) => isSupported(entry.match.status))
    .map((entry) => ({ entry, proof: entry.cited.filter((item) => item.isSubstantiated) }))
    .filter((row) => row.proof.length > 0);
  // MET before PARTIALLY_MET, must-have before nice-to-have; posting order otherwise (stable sort).
  const rank = (row: (typeof rows)[number]) =>
    (row.entry.match.status === "MET" ? 0 : 2) + (row.entry.requirement.importance === "must_have" ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b));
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

const STATUS_LABEL: Record<EvaluationLanguage, Record<ActionItemStatus, string>> = {
  en: { MISSING: "missing", PARTIALLY_MET: "partly met", UNKNOWN: "not stated" },
  ar: { MISSING: "غير مستوفى", PARTIALLY_MET: "مستوفى جزئياً", UNKNOWN: "غير مذكور" },
};

function buildActionItems(all: Assessed[], eligibility: EligibilityDimension, language: EvaluationLanguage): DecisionActionItem[] {
  const blocking = new Set(eligibility.blockingRequirementIds);
  const rows = all.filter((entry): entry is Assessed & { match: { status: ActionItemStatus; gapNote: string } } => {
    const status = entry.match.status;
    if (status !== "MISSING" && status !== "PARTIALLY_MET" && status !== "UNKNOWN") return false;
    // When the posting excludes the candidate, other gaps are moot: only the barrier is listed.
    return eligibility.status !== "INELIGIBLE" || blocking.has(entry.requirement.id);
  });
  const statusRank: Record<ActionItemStatus, number> = { MISSING: 0, UNKNOWN: 1, PARTIALLY_MET: 2 };
  const rank = (entry: Assessed & { match: { status: ActionItemStatus } }) =>
    (entry.requirement.isDisqualifier ? 0 : entry.requirement.importance === "must_have" ? 10 : 20) + statusRank[entry.match.status];
  rows.sort((a, b) => rank(a) - rank(b));

  return rows.map((entry) => {
    const status = entry.match.status;
    const kind: ActionItemKind = entry.requirement.isDisqualifier
      ? "RESOLVE_CONDITION"
      : status === "UNKNOWN"
        ? "CLARIFY"
        : status === "PARTIALLY_MET" && !entry.cited.some((item) => item.isSubstantiated)
          ? "PROVE_CLAIM"
          : "CLOSE_GAP";
    const req = quote(language, entry.requirement.text);
    const label = STATUS_LABEL[language][status];
    return {
      requirementId: entry.requirement.id,
      status,
      kind,
      importance: entry.requirement.importance,
      isDisqualifier: entry.requirement.isDisqualifier,
      gapNote: entry.match.gapNote,
      text: language === "ar" ? `${req} (${label}): ${entry.match.gapNote}` : `${req} (${label}): ${entry.match.gapNote}`,
    };
  });
}

function buildHeadline(
  decision: Decision,
  eligibility: EligibilityDimension,
  actionItems: DecisionActionItem[],
  requirementsById: Map<string, JobRequirement>,
  language: EvaluationLanguage,
): string {
  const ar = language === "ar";
  const textOf = (id: string) => quote(language, requirementsById.get(id)!.text);
  const gaps = actionItems.filter((item) => !item.isDisqualifier).length;
  switch (decision) {
    case "DO_NOT_APPLY":
      return ar
        ? `لا يُنصح بالتقديم: الإعلان يستبعد من لا يستوفي ${textOf(eligibility.blockingRequirementIds[0])}.`
        : `Do not apply: the posting excludes candidates who do not meet ${textOf(eligibility.blockingRequirementIds[0])}.`;
    case "IMPROVE_FIRST":
      return ar ? `حسّن ملفك أولاً: ${gaps} من متطلبات الوظيفة تحتاج إلى معالجة قبل التقديم.` : `Improve first: ${gaps} of the job's requirements need work before you apply.`;
    case "APPLY_WITH_CONDITIONS":
      if (eligibility.status === "UNRESOLVED_CONDITIONS") {
        return ar
          ? `قدّم بعد التأكد من الشرط: ${textOf(eligibility.unresolvedRequirementIds[0])}.`
          : `Apply once you confirm the condition: ${textOf(eligibility.unresolvedRequirementIds[0])}.`;
      }
      return ar ? `يمكنك التقديم مع معالجة ${gaps} من الفجوات في طلبك.` : `You can apply; address ${gaps} gap(s) in your application.`;
    case "APPLY_NOW":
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
): string[] {
  const violations: string[] = [];
  const requirementsById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const matchById = new Map(matches.map((match) => [match.requirementId, match]));

  for (const id of [...result.eligibility.blockingRequirementIds, ...result.eligibility.unresolvedRequirementIds]) {
    if (!requirementsById.get(id)?.isDisqualifier) violations.push(`eligibility:${id}`);
  }
  for (const strength of result.decision.strengths) {
    const match = matchById.get(strength.requirementId);
    if (!match || !isSupported(match.status) || !strength.evidenceIds.length) violations.push(`strength:${strength.requirementId}`);
    for (const id of strength.evidenceIds) {
      if (!match?.matchedEvidenceIds.includes(id) || !evidenceById.get(id)?.isSubstantiated) violations.push(`strength:${strength.requirementId}:${id}`);
    }
  }
  for (const item of result.decision.actionItems) {
    const match = matchById.get(item.requirementId);
    if (!match || match.status !== item.status || match.gapNote === null || match.gapNote !== item.gapNote) {
      violations.push(`action:${item.requirementId}`);
    }
  }
  for (const note of result.competitiveness.transferabilityNotes) {
    const match = matchById.get(note.requirementId);
    if (!match || !note.evidenceIds.length || note.evidenceIds.some((id) => !match.matchedEvidenceIds.includes(id))) {
      violations.push(`transferability:${note.requirementId}`);
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export function evaluateDecision(input: EvaluationDecisionInput): EvaluationOutcome {
  const validated = validateInput(input);
  if (!validated.ok) return validated;
  const { language, requirements, evidence, matches } = validated.value;

  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const matchById = new Map(matches.map((match) => [match.requirementId, match]));
  const requirementsById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  // The match contract guarantees exactly one match per requirement and only known evidence ids.
  const all: Assessed[] = requirements.map((requirement) => {
    const match = matchById.get(requirement.id)!;
    return { requirement, match, cited: match.matchedEvidenceIds.map((id) => evidenceById.get(id)!) };
  });

  const disqualifiers = all.filter((entry) => entry.requirement.isDisqualifier);
  // Fit / competitiveness / readiness ignore barriers (eligibility owns them) and NOT_APPLICABLE duties.
  const assessed = all.filter((entry) => !entry.requirement.isDisqualifier && entry.match.status !== "NOT_APPLICABLE");
  const mandatory = assessed.filter((entry) => entry.requirement.importance === "must_have");
  const preferred = assessed.filter((entry) => entry.requirement.importance === "nice_to_have");
  if (!assessed.length) {
    return { ok: false, reason: "no_assessable_requirements", errors: [{ path: "matches", code: "no_assessable_requirements" }] };
  }

  const eligibility = evaluateEligibility(disqualifiers, language);
  const fit = evaluateFit(mandatory, preferred);
  const competitiveness = evaluateCompetitiveness(mandatory, preferred, language);
  const { missingMandatory, ...readiness } = evaluateReadiness(eligibility, fit, mandatory);
  const decision = decide(eligibility, competitiveness, readiness, missingMandatory);
  const actionItems = buildActionItems(all, eligibility, language);
  const explainable: ExplainableDecision = {
    decision,
    headline: buildHeadline(decision, eligibility, actionItems, requirementsById, language),
    strengths: eligibility.status === "INELIGIBLE" ? [] : buildStrengths(assessed, language),
    actionItems,
  };

  const result: EvaluationDecisionResult = {
    contractVersion: EVALUATION_DECISION_CONTRACT_VERSION,
    language,
    eligibility,
    fit,
    competitiveness,
    readiness,
    decision: explainable,
  };
  const violations = findGroundingViolations(result, requirements, evidence, matches);
  if (violations.length) {
    return { ok: false, reason: "invalid_matches", errors: violations.map((path) => ({ path, code: "grounding_violation" })) };
  }
  return { ok: true, result };
}
