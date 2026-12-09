// Evaluation & Decision Contract — DRAFT v0, pending joint sign-off (Karim + Nesma).
// Build Plan Cycle 3: deterministic multi-dimensional evaluation and an
// explainable decision, computed from validated Cycle 1 requirements and
// Cycle 2 evidence + matches. No AI is involved at this step.
//
// Dimensions are kept separate on purpose; none is folded into another:
// - Eligibility: only explicit barriers (isDisqualifier). Never a score.
// - Fit: how much of the posting's non-barrier requirements the matches cover.
// - Competitiveness: how well that coverage is proven (evidence tiers).
// - Readiness: whether the remaining gaps block applying now.
// - Decision: derived from the four above, with strengths and action items
//   that cite real evidence ids and real requirement ids only.

import type { EvidenceTier } from "./evidenceMatchingContract.ts";

export const EVALUATION_DECISION_CONTRACT_VERSION = "evaluation-decision.v0";

export type EvaluationLanguage = "ar" | "en";

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------
export const ELIGIBILITY_STATUSES = ["ELIGIBLE", "UNRESOLVED_CONDITIONS", "INELIGIBLE"] as const;
export type EligibilityStatus = (typeof ELIGIBILITY_STATUSES)[number];

export type EligibilityDimension = {
  status: EligibilityStatus;
  /** Disqualifiers matched MISSING: the posting excludes this candidate. */
  blockingRequirementIds: string[];
  /** Disqualifiers matched UNKNOWN or PARTIALLY_MET: not proven either way. */
  unresolvedRequirementIds: string[];
  explanation: string;
};

// ---------------------------------------------------------------------------
// Fit
// ---------------------------------------------------------------------------
export const FIT_BANDS = ["HIGH", "MODERATE", "LOW"] as const;
export type FitBand = (typeof FIT_BANDS)[number];

export type FitDimension = {
  /** Integer 0–100. */
  score: number;
  band: FitBand;
  /** Share of assessed must-have (non-disqualifier) requirements covered, 0–1; null when there are none. */
  mandatoryCoverage: number | null;
  /** Share of assessed nice-to-have requirements covered, 0–1; null when there are none. */
  preferredCoverage: number | null;
};

// ---------------------------------------------------------------------------
// Competitiveness
// ---------------------------------------------------------------------------
export const COMPETITIVENESS_BANDS = ["STRONG", "COMPETITIVE", "DEVELOPING", "WEAK"] as const;
export type CompetitivenessBand = (typeof COMPETITIVENESS_BANDS)[number];

/** Evidence that supports a requirement from an adjacent context rather than direct work. */
export const TRANSFERABILITY_BASES = ["APPLIED_PROJECT", "FORMAL_TRAINING", "HANDS_ON_PRACTICE", "CLAIM_ONLY"] as const;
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

export type CompetitivenessDimension = {
  /** Integer 0–100: coverage weighted by the strength of the strongest cited evidence. */
  score: number;
  band: CompetitivenessBand;
  /** Of the supported (MET / PARTIALLY_MET) requirements, the share backed by substantiated evidence, 0–1. */
  substantiatedRatio: number;
  transferabilityNotes: TransferabilityNote[];
};

// ---------------------------------------------------------------------------
// Readiness
// ---------------------------------------------------------------------------
export const READINESS_STATUSES = ["READY_NOW", "NEEDS_TARGETED_PREP", "SIGNIFICANT_GAPS", "BLOCKED"] as const;
export type ReadinessStatus = (typeof READINESS_STATUSES)[number];

export type ReadinessDimension = {
  status: ReadinessStatus;
};

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------
export const DECISIONS = ["APPLY_NOW", "APPLY_WITH_CONDITIONS", "IMPROVE_FIRST", "DO_NOT_APPLY"] as const;
export type Decision = (typeof DECISIONS)[number];

export type DecisionStrength = {
  requirementId: string;
  /** Substantiated evidence ids cited by a MET / PARTIALLY_MET match. Never empty. */
  evidenceIds: string[];
  text: string;
};

export const ACTION_ITEM_KINDS = ["RESOLVE_CONDITION", "CLOSE_GAP", "PROVE_CLAIM", "CLARIFY"] as const;
export type ActionItemKind = (typeof ACTION_ITEM_KINDS)[number];

export const ACTION_ITEM_STATUSES = ["MISSING", "PARTIALLY_MET", "UNKNOWN"] as const;
export type ActionItemStatus = (typeof ACTION_ITEM_STATUSES)[number];

export type DecisionActionItem = {
  requirementId: string;
  status: ActionItemStatus;
  kind: ActionItemKind;
  importance: "must_have" | "nice_to_have";
  isDisqualifier: boolean;
  /** The Cycle 2 gapNote for this requirement, verbatim. No advice is invented here. */
  gapNote: string;
  text: string;
};

export type ExplainableDecision = {
  decision: Decision;
  headline: string;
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
  decision: ExplainableDecision;
};

// ---------------------------------------------------------------------------
// Fixed policy (tunable only by changing this file, with tests).
// ---------------------------------------------------------------------------
export const EVALUATION_POLICY = {
  /** Coverage credit per match status. UNKNOWN is never credited. */
  statusCredit: { MET: 1, PARTIALLY_MET: 0.5, MISSING: 0, UNKNOWN: 0 },
  /** Weight of must-have vs nice-to-have coverage when both groups exist. */
  mandatoryWeight: 0.8,
  preferredWeight: 0.2,
  fitBandMin: { HIGH: 75, MODERATE: 50 },
  /** Strength of the strongest cited evidence tier. */
  tierStrength: {
    DIRECT_WORK: 1,
    APPLIED_PROJECT: 0.9,
    FORMAL_TRAINING: 0.75,
    HANDS_ON_PRACTICE: 0.65,
    CLAIMED_SKILL: 0.25,
    UNVERIFIED: 0.1,
  } satisfies Record<EvidenceTier, number>,
  competitivenessBandMin: { STRONG: 70, COMPETITIVE: 50, DEVELOPING: 30 },
  /** Below this substantiatedRatio, competitiveness is capped at DEVELOPING. */
  substantiatedRatioForCompetitive: 0.5,
  /** Share of must-haves MISSING at or above which readiness is SIGNIFICANT_GAPS. */
  significantMissingShare: 1 / 3,
} as const;

export type EvaluationErrorCode =
  | "invalid_language"
  | "invalid_profile"
  | "invalid_job_description"
  | "invalid_requirements"
  | "no_requirements"
  | "invalid_evidence"
  | "invalid_matches"
  | "no_assessable_requirements";

export type EvaluationInputError = { path: string; code: string };

export type EvaluationOutcome =
  | { ok: true; result: EvaluationDecisionResult }
  | { ok: false; reason: EvaluationErrorCode; errors: EvaluationInputError[] };
