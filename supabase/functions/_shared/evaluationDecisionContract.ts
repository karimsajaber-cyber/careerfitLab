// Evaluation & Decision Contract — DRAFT v1, pending joint sign-off (Karim + Nesma).
// Build Plan Cycle 3: deterministic multi-dimensional evaluation and an
// explainable decision, computed from validated Cycle 1 requirements and
// Cycle 2 evidence + matches. No AI is involved at this step.
//
// Dimensions are kept separate on purpose; none is folded into another:
// - Eligibility: only DISQUALIFIER requirements. Proven-missing -> INELIGIBLE;
//   not proven either way -> UNRESOLVED_CONDITIONS. Never a score.
// - Fit: weighted coverage of the non-barrier requirements (requirement weight
//   x fulfillment degree; years requirements use work vs applied years).
// - Competitiveness: how convincingly the covered part is proven, relative to
//   what each requirement asks for, with compensation rules applied. Coverage
//   itself is Fit's job, so it is not counted twice.
// - Readiness: whether the remaining gaps block applying now, by severity and
//   resolution (compensated / bridgeable / non-bridgeable).
// - Screening: likely outcome of knockout filters; UNKNOWN unless the
//   application form's knockout questions are supplied.
// - Decision: derived from the above, with grounded reasons, strengths, action
//   items, a gap analysis, and the linked evidence, all citing real ids only.

import type {
  ExperienceType,
  ExpectedEvidenceType,
  RequirementPriority,
} from "./jobRequirementContract.ts";
import type {
  EvidenceSourceField,
  EvidenceTier,
  GapResolution,
  GapSeverity,
  MatchStatus,
  RequirementSpecificStrength,
} from "./evidenceMatchingContract.ts";

export const EVALUATION_DECISION_CONTRACT_VERSION = "evaluation-decision.v1";

export type EvaluationLanguage = "ar" | "en";

/** Statuses that describe a gap: everything except MET and NOT_APPLICABLE. */
export type GapStatus = Extract<MatchStatus, "PARTIALLY_MET" | "MISSING" | "UNKNOWN">;

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------
export const ELIGIBILITY_STATUSES = ["ELIGIBLE", "UNRESOLVED_CONDITIONS", "INELIGIBLE"] as const;
export type EligibilityStatus = (typeof ELIGIBILITY_STATUSES)[number];

export type EligibilityDimension = {
  status: EligibilityStatus;
  /** DISQUALIFIER requirements matched MISSING: the posting excludes this candidate. */
  blockingRequirementIds: string[];
  /** DISQUALIFIER requirements matched UNKNOWN or PARTIALLY_MET: not proven either way. */
  unresolvedRequirementIds: string[];
  explanation: string;
};

// ---------------------------------------------------------------------------
// Fit
// ---------------------------------------------------------------------------
export const FIT_BANDS = ["HIGH", "MODERATE", "LOW"] as const;
export type FitBand = (typeof FIT_BANDS)[number];

export type FitDimension = {
  /** Integer 0–100: weighted coverage. */
  score: number;
  band: FitBand;
  /** Sum of weights of the assessed (non-barrier, applicable) requirements. */
  assessedWeight: number;
  /** Weighted coverage within each priority, 0–1; null when that priority has no assessed requirement. */
  mandatoryCoverage: number | null;
  preferredCoverage: number | null;
  niceToHaveCoverage: number | null;
};

// ---------------------------------------------------------------------------
// Competitiveness
// ---------------------------------------------------------------------------
export const COMPETITIVENESS_BANDS = ["STRONG", "COMPETITIVE", "DEVELOPING", "WEAK"] as const;
export type CompetitivenessBand = (typeof COMPETITIVENESS_BANDS)[number];

/** Evidence that supports a requirement from an adjacent context rather than its natural proof. */
export const TRANSFERABILITY_BASES = ["DIRECT_WORK", "APPLIED_PROJECT", "FORMAL_TRAINING", "HANDS_ON_PRACTICE", "CLAIM_ONLY"] as const;
export type TransferabilityBasis = (typeof TRANSFERABILITY_BASES)[number];

export type TransferabilityNote = {
  requirementId: string;
  /** The cited evidence ids behind this note (subset of the match's matchedEvidenceIds). */
  evidenceIds: string[];
  /** The strongest tier among evidenceIds. */
  strongestTier: EvidenceTier;
  basis: TransferabilityBasis;
  text: string;
};

export const COMPENSATION_BASES = ["POSTING_ALTERNATIVE", "APPLIED_EXPERIENCE", "TRANSFERABLE_EVIDENCE"] as const;
export type CompensationBasis = (typeof COMPENSATION_BASES)[number];

export type Compensation = {
  requirementId: string;
  basis: CompensationBasis;
  /** Substantiated evidence ids cited by the match that carry the compensation. */
  evidenceIds: string[];
  /** The posting's own words allowing it, when basis is POSTING_ALTERNATIVE. */
  acceptedAlternativeSnippet: string | null;
  /** For years requirements: years credited after the policy discount, else null. */
  effectiveYears: number | null;
  text: string;
};

export type CompetitivenessDimension = {
  /** Integer 0–100: requirement-relative strength of the proof behind what is covered (coverage itself is Fit). */
  score: number;
  band: CompetitivenessBand;
  /** Of the supported (MET / PARTIALLY_MET) requirements, the share backed by substantiated evidence, 0–1. */
  substantiatedRatio: number;
  transferabilityNotes: TransferabilityNote[];
  /** Gaps that count as offset (they no longer block readiness or the decision). */
  compensations: Compensation[];
};

// ---------------------------------------------------------------------------
// Readiness
// ---------------------------------------------------------------------------
export const READINESS_STATUSES = ["READY_NOW", "NEEDS_TARGETED_PREP", "SIGNIFICANT_GAPS", "BLOCKED"] as const;
export type ReadinessStatus = (typeof READINESS_STATUSES)[number];

export type ReadinessDimension = {
  status: ReadinessStatus;
  /** Σ(weight x severity load) of uncompensated gaps / assessedWeight, 0–1. */
  gapLoad: number;
  /** Uncompensated CRITICAL gaps (non-barrier). */
  criticalGapIds: string[];
  /** Uncompensated NON_BRIDGEABLE gaps (non-barrier). */
  nonBridgeableGapIds: string[];
  /** Gaps offset by a compensation. */
  compensatedGapIds: string[];
};

// ---------------------------------------------------------------------------
// Screening (ATS / knockout filters)
// ---------------------------------------------------------------------------
export const SCREENING_STATUSES = ["LIKELY_PASS", "AT_RISK", "LIKELY_FILTERED", "UNKNOWN"] as const;
export type ScreeningStatus = (typeof SCREENING_STATUSES)[number];

export const KNOCKOUT_OUTCOMES = ["PASS", "AT_RISK", "FAIL", "UNKNOWN"] as const;
export type KnockoutOutcome = (typeof KNOCKOUT_OUTCOMES)[number];

export type KnockoutCheck = {
  requirementId: string;
  outcome: KnockoutOutcome;
  /** True when the application form is known to screen on this requirement. */
  confirmedByForm: boolean;
};

export type ScreeningAssessment = {
  /** UNKNOWN whenever the application form details are not supplied. */
  status: ScreeningStatus;
  applicationFormKnown: boolean;
  /** Likely knockout requirements (barriers, and mandatory years / qualification conditions), or the form's own list. */
  knockoutChecks: KnockoutCheck[];
  explanation: string;
};

/** Optional caller input: what the application form is known to screen on. */
export type ApplicationFormInput = {
  /** Requirement ids the form asks knockout questions about. May be empty. */
  knockoutRequirementIds: string[];
};

// ---------------------------------------------------------------------------
// Gap analysis + linked evidence (reusable by CV tailoring and interview prep)
// ---------------------------------------------------------------------------
export type GapAnalysisEntry = {
  requirementId: string;
  priority: RequirementPriority;
  weight: number;
  status: GapStatus;
  gapSeverity: GapSeverity;
  gapResolution: GapResolution;
  requirementSpecificStrength: RequirementSpecificStrength;
  /** The posting's own words for this requirement (Cycle 1 sourceSnippet). */
  postingSnippet: string;
  /** The Cycle 2 gapNote, verbatim. */
  gapNote: string;
  /** The match's matchedEvidenceIds, verbatim. */
  linkedEvidenceIds: string[];
  minYears: number | null;
  experienceType: ExperienceType | null;
  actualWorkYears: number | null;
  equivalentAppliedYears: number | null;
  compensated: boolean;
};

export type LinkedEvidence = {
  evidenceId: string;
  tier: EvidenceTier;
  sourceField: EvidenceSourceField;
  /** Verbatim profile excerpt. */
  sourceExcerpt: string;
  isSubstantiated: boolean;
  /** Requirements whose match cites this evidence, in posting order. */
  requirementIds: string[];
};

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------
export const DECISIONS = ["APPLY_NOW", "APPLY_WITH_CONDITIONS", "IMPROVE_FIRST", "DO_NOT_APPLY"] as const;
export type Decision = (typeof DECISIONS)[number];

export const DECISION_REASON_CODES = [
  "BARRIER_NOT_MET",
  "CONDITION_UNRESOLVED",
  "CRITICAL_GAP",
  "NON_BRIDGEABLE_GAP",
  "HIGH_GAP_LOAD",
  "LOW_FIT",
  "WEAK_EVIDENCE",
  "GAP_COMPENSATED",
  "SCREENING_RISK",
  "TARGETED_GAPS",
  "CORE_REQUIREMENTS_PROVEN",
] as const;
export type DecisionReasonCode = (typeof DECISION_REASON_CODES)[number];

export type DecisionReason = {
  code: DecisionReasonCode;
  requirementIds: string[];
  /** Evidence ids cited by the matches of requirementIds. */
  evidenceIds: string[];
  text: string;
};

export type DecisionStrength = {
  requirementId: string;
  /** Substantiated evidence ids cited by a MET / PARTIALLY_MET match. Never empty. */
  evidenceIds: string[];
  text: string;
};

export const ACTION_ITEM_KINDS = ["RESOLVE_CONDITION", "CLARIFY", "CLOSE_GAP", "PROVE_CLAIM", "FRAME_COMPENSATION"] as const;
export type ActionItemKind = (typeof ACTION_ITEM_KINDS)[number];

export type DecisionActionItem = {
  requirementId: string;
  status: GapStatus;
  kind: ActionItemKind;
  priority: RequirementPriority;
  weight: number;
  gapSeverity: GapSeverity;
  gapResolution: GapResolution;
  compensated: boolean;
  /** The Cycle 2 gapNote for this requirement, verbatim. No advice is invented here. */
  gapNote: string;
  /** The match's cited evidence ids. */
  linkedEvidenceIds: string[];
  text: string;
};

export type ExplainableDecision = {
  decision: Decision;
  headline: string;
  reasons: DecisionReason[];
  strengths: DecisionStrength[];
  actionItems: DecisionActionItem[];
};

export type EvaluationDecisionResult = {
  contractVersion: typeof EVALUATION_DECISION_CONTRACT_VERSION;
  language: EvaluationLanguage;
  eligibility: EligibilityDimension;
  fit: FitDimension;
  competitiveness: CompetitivenessDimension;
  readiness: ReadinessDimension;
  screeningAssessment: ScreeningAssessment;
  gapAnalysis: GapAnalysisEntry[];
  decision: ExplainableDecision;
  linkedEvidence: LinkedEvidence[];
};

// ---------------------------------------------------------------------------
// Policy: initial engineering defaults, to be tuned jointly (Karim + Nesma).
// Every number the engine uses lives here; changing one needs a test update.
// ---------------------------------------------------------------------------
export const EVALUATION_POLICY = {
  /** Fulfillment credit per match status (non-years requirements). UNKNOWN is never credited. */
  statusFulfillment: { MET: 1, PARTIALLY_MET: 0.5, MISSING: 0, UNKNOWN: 0 },
  /** A PARTIALLY_MET years requirement earns its effective-years ratio, capped here. */
  partialYearsFulfillmentCap: 0.9,
  /** Share of equivalentAppliedYears credited toward minYears, by experienceType. */
  equivalentYearsCredit: { PROFESSIONAL: 0.5, UNSPECIFIED: 0.75, RELEVANT: 1 } satisfies Record<ExperienceType, number>,
  /** Credit for applied years when the match relies on an alternative the posting states. */
  postingAlternativeYearsCredit: 1,
  /** A years gap is compensated when effective years reach this share of minYears. */
  compensationMinYearsShare: 0.75,
  /** Requirement-specific strengths that can carry a compensation, by Cycle 2 gapResolution. */
  compensatingStrengths: {
    COMPENSABLE: ["STRONG", "MODERATE"],
    TRANSFERABLE: ["STRONG"],
  } satisfies Record<"COMPENSABLE" | "TRANSFERABLE", RequirementSpecificStrength[]>,

  fitBandMin: { HIGH: 75, MODERATE: 50 },

  /** Requirement-relative strength factor (from Cycle 2). */
  requirementStrengthFactor: { STRONG: 1, MODERATE: 0.75, WEAK: 0.4, NONE: 0 } satisfies Record<RequirementSpecificStrength, number>,
  /** Tier strength when the tier is NOT the natural proof for the requirement. */
  tierStrength: {
    DIRECT_WORK: 0.9,
    APPLIED_PROJECT: 0.8,
    FORMAL_TRAINING: 0.7,
    HANDS_ON_PRACTICE: 0.6,
    CLAIMED_SKILL: 0.25,
    UNVERIFIED: 0.1,
  } satisfies Record<EvidenceTier, number>,
  /** Tiers that are the natural proof for each kind of requirement (full strength, 1). */
  naturalProofTiers: {
    work_experience: ["DIRECT_WORK"],
    project: ["APPLIED_PROJECT", "DIRECT_WORK"],
    education_credential: ["FORMAL_TRAINING"],
    certification: ["FORMAL_TRAINING"],
    language_proficiency: ["DIRECT_WORK", "FORMAL_TRAINING"],
    portfolio_or_sample: ["APPLIED_PROJECT", "DIRECT_WORK"],
    self_declaration: ["DIRECT_WORK", "APPLIED_PROJECT", "FORMAL_TRAINING", "HANDS_ON_PRACTICE"],
    other: ["DIRECT_WORK", "APPLIED_PROJECT", "FORMAL_TRAINING", "HANDS_ON_PRACTICE"],
  } satisfies Record<ExpectedEvidenceType, EvidenceTier[]>,
  /** A compensated gap's evidence counts at this strength, whatever its tier. */
  compensatedTierStrength: 1,
  competitivenessBandMin: { STRONG: 70, COMPETITIVE: 50, DEVELOPING: 30 },
  /** Below this substantiatedRatio, competitiveness is capped at DEVELOPING. */
  substantiatedRatioForCompetitive: 0.5,

  /** Load each uncompensated gap adds, by severity, before weighting. */
  severityLoad: { NONE: 0, MINOR: 0.15, MODERATE: 0.5, CRITICAL: 1 } satisfies Record<GapSeverity, number>,
  /** gapLoad at or above which readiness is SIGNIFICANT_GAPS. */
  significantGapLoad: 0.35,
  /** This many uncompensated CRITICAL gaps (or more) make readiness SIGNIFICANT_GAPS. */
  significantCriticalGapCount: 2,
} as const;

export type EvaluationErrorCode =
  | "invalid_language"
  | "invalid_profile"
  | "invalid_job_description"
  | "invalid_requirements"
  | "no_requirements"
  | "invalid_evidence"
  | "invalid_matches"
  | "invalid_application_form"
  | "no_assessable_requirements"
  | "grounding_violation";

export type EvaluationInputError = { path: string; code: string };

export type EvaluationOutcome =
  | { ok: true; result: EvaluationDecisionResult }
  | { ok: false; reason: EvaluationErrorCode; errors: EvaluationInputError[] };
