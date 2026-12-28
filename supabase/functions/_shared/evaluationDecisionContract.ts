// Evaluation & Decision Contract — DRAFT v1, pending joint sign-off (Karim + Nesma).
// Build Plan Cycle 3: deterministic multi-dimensional evaluation and an
// explainable decision, computed from validated Cycle 1 requirements and
// Cycle 2 evidence + matches. No AI is involved at this step.
//
// Dimensions are kept separate on purpose; none is folded into another:
// - Eligibility: only DISQUALIFIER requirements. Proven-missing -> INELIGIBLE;
//   not proven either way -> UNRESOLVED_CONDITIONS. Never a score.
// - Fit: weighted coverage of the non-barrier requirements (requirement weight
//   x EXPLICIT fulfillment degree; years requirements use verified work years,
//   plus applied years only where the posting itself accepts them).
// - Competitiveness: how convincingly the covered part is proven, relative to
//   what each requirement asks for, with compensation rules applied. Coverage
//   itself is Fit's job, so it is not counted twice.
// - Readiness: whether the remaining gaps block applying now, by severity and
//   resolution (compensated / bridgeable / non-bridgeable).
// - Compensation is never fulfillment: a compensated requirement stays
//   PARTIALLY_MET / MISSING. It only stops the gap from forcing IMPROVE_FIRST;
//   a compensated MANDATORY gap still rules out an unconditional APPLY_NOW.
// - Screening: ATS / knockout RISK on non-barrier requirements only. A proven
//   barrier is Eligibility's alone (INELIGIBLE -> DO_NOT_APPLY); screening never
//   rejects. UNKNOWN says why (form unavailable / condition unverified) and an
//   unresolved or at-risk likely knockout blocks APPLY_NOW.
// - Experience years are re-derived here from the verified evidence periods
//   (evidencePeriods.ts via computeMatchYears); a mismatch is rejected.
// - Decision: derived from the above, with grounded reasons, strengths, action
//   items, a gap analysis, and the linked evidence, all citing real ids only.

import type {
  ExperienceType,
  ExpectedEvidenceType,
  QualificationLevel,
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
import type { VerifiedPeriod, YearMonth } from "./evidencePeriods.ts";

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
  /**
   * For years requirements: years credited for COMPENSATION under the
   * PROVISIONAL policy discount, else null. Informs readiness and the decision
   * only; it never counts as fulfilling minYears.
   */
  effectiveYears: number | null;
  /** For years requirements: the shortfall and the tolerance it was judged against, else null. Absent in older results. */
  tolerance?: CompensationTolerance | null;
  text: string;
};

/**
 * Why a years shortfall was accepted as offset. The tolerance depends only on
 * what the posting says (priority, minYears, a stated alternative): no sector
 * or employer norms are assumed beyond the posting text.
 */
export type CompensationTolerance = {
  /** minYears minus compensation years, never negative. */
  shortfallYears: number;
  /** Largest shortfall tolerated for this requirement. */
  allowedShortfallYears: number;
  /** True when the posting itself states an accepted alternative for this requirement (widens the tolerance). */
  postingStatesAlternative: boolean;
};

export type CompetitivenessDimension = {
  /** Integer 0–100: requirement-relative strength of the proof behind what is covered (coverage itself is Fit). */
  score: number;
  band: CompetitivenessBand;
  /** Of the supported (MET / PARTIALLY_MET) requirements, the share backed by substantiated evidence, 0–1. */
  substantiatedRatio: number;
  transferabilityNotes: TransferabilityNote[];
  /** Gaps that count as offset: they no longer force IMPROVE_FIRST, but stay unmet. */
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
  /** Gaps offset by a compensation (still unmet). */
  compensatedGapIds: string[];
  /** Compensated MANDATORY gaps: the explicit requirement is not met, so readiness is at most NEEDS_TARGETED_PREP. */
  compensatedMandatoryGapIds: string[];
};

// ---------------------------------------------------------------------------
// Screening (ATS / knockout filters)
// ---------------------------------------------------------------------------
export const SCREENING_STATUSES = ["LIKELY_PASS", "AT_RISK", "LIKELY_FILTERED", "UNKNOWN"] as const;
export type ScreeningStatus = (typeof SCREENING_STATUSES)[number];

export const KNOCKOUT_OUTCOMES = ["PASS", "AT_RISK", "FAIL", "UNKNOWN"] as const;
export type KnockoutOutcome = (typeof KNOCKOUT_OUTCOMES)[number];

export type KnockoutCheck = {
  /** Never a DISQUALIFIER: barriers belong to Eligibility. */
  requirementId: string;
  /** MET / NOT_APPLICABLE -> PASS; PARTIALLY_MET (compensated or not) -> AT_RISK; MISSING -> FAIL; UNKNOWN -> UNKNOWN. */
  outcome: KnockoutOutcome;
  /** True when the application form is known to screen on this requirement. */
  confirmedByForm: boolean;
};

/**
 * Why screening is UNKNOWN (both can apply):
 * FORM_UNAVAILABLE — the form's knockout questions were not supplied;
 * CONDITION_UNVERIFIED — a likely knockout or eligibility condition is not stated in the profile.
 */
export const SCREENING_UNKNOWN_REASONS = ["FORM_UNAVAILABLE", "CONDITION_UNVERIFIED"] as const;
export type ScreeningUnknownReason = (typeof SCREENING_UNKNOWN_REASONS)[number];

export type ScreeningAssessment = {
  /**
   * Risk only, never a rejection. UNKNOWN without the form; with it:
   * FAIL -> LIKELY_FILTERED, else unresolved -> UNKNOWN, else AT_RISK, else LIKELY_PASS.
   */
  status: ScreeningStatus;
  applicationFormKnown: boolean;
  /** Empty unless status is UNKNOWN, or a condition is unverified. */
  unknownReasons: ScreeningUnknownReason[];
  /** Likely knockouts among non-barrier requirements (mandatory years / qualification conditions), or the form's own list. */
  knockoutChecks: KnockoutCheck[];
  /** Knockout checks that are AT_RISK or FAIL: surfaced, and they block APPLY_NOW. */
  riskRequirementIds: string[];
  /** Knockout checks that are UNKNOWN, plus unverified eligibility conditions: they block APPLY_NOW. */
  unresolvedRequirementIds: string[];
  /** DISQUALIFIER requirements in screening scope (the form's, or all): assessed by Eligibility, never as a screening outcome. */
  eligibilityConditionIds: string[];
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
/**
 * Why a PARTIALLY_MET years requirement is short, derived only from the cited
 * evidence (tier, verified period, verbatim excerpt), never from AI text:
 * WORK_UNDATED          — a cited work entry states no start/end dates, so it proves 0 years;
 * WORK_DOMAIN_NOT_NAMED — dated work reaches minYears, but no cited work excerpt names the
 *                         posting's domain (or, with no domain stated, the match is still partial);
 * WORK_TOO_SHORT        — all cited work is dated and its verified years are below minYears;
 * APPLIED_ONLY          — only projects / hands-on practice are cited, no paid or formal work.
 */
export const EXPERIENCE_GAP_CAUSES = ["WORK_UNDATED", "WORK_DOMAIN_NOT_NAMED", "WORK_TOO_SHORT", "APPLIED_ONLY"] as const;
export type ExperienceGapCauseCode = (typeof EXPERIENCE_GAP_CAUSES)[number];

export type ExperienceGapCause = {
  code: ExperienceGapCauseCode;
  /** The cited evidence the cause is about (a subset of the match's matchedEvidenceIds). */
  evidenceIds: string[];
  /** Template text: requirement text, the posting's domain, and server-verified years only. */
  text: string;
};

/**
 * The cause (gapCause) says WHY a gap exists. Closure answers two separate
 * questions about it, also from validated inputs only (no AI text):
 *
 * Defensibility — can the candidate argue the gap today with existing proof?
 *   DEFENSIBLE     — an approved compensation offsets it;
 *   ARGUABLE       — Cycle 2 graded it TRANSFERABLE / COMPENSABLE with
 *                    substantiated evidence, but it falls short of the
 *                    compensation policy: worth raising, it won't carry it;
 *   NOT_DEFENSIBLE — nothing in the profile argues for it yet.
 *
 * Closure path — what actually closes it, which decides whether it can be
 * learned at all:
 *   PROFILE_UPDATE  — information to state (dates, the domain, a condition,
 *                     a described use): only if it is true;
 *   SKILL_BUILDING  — a skill, tool, language, or duty to learn and show
 *                     (learnable); one Cycle 2 graded NON_BRIDGEABLE is still
 *                     learnable, on the next slower estimate;
 *   CREDENTIAL      — a certificate / license / degree to obtain (learnable, slow);
 *   EXPERIENCE_TIME — missing years: only time in such a role closes it;
 *                     study cannot compress it (not learnable);
 *   NOT_CLOSEABLE   — a proven barrier, or a personal circumstance (location,
 *                     work authorization, any self-declared condition).
 */
export const GAP_DEFENSIBILITIES = ["DEFENSIBLE", "ARGUABLE", "NOT_DEFENSIBLE"] as const;
export type GapDefensibility = (typeof GAP_DEFENSIBILITIES)[number];

export const GAP_CLOSURE_PATHS = ["PROFILE_UPDATE", "SKILL_BUILDING", "CREDENTIAL", "EXPERIENCE_TIME", "NOT_CLOSEABLE"] as const;
export type GapClosurePath = (typeof GAP_CLOSURE_PATHS)[number];

/**
 * Estimated closing time against the days left to apply:
 * WITHIN_WINDOW — even the slow estimate fits; TIGHT — only the fast one does;
 * EXCEEDS_WINDOW — not even the fast one does; NOT_CLOSEABLE — no estimate;
 * NO_WINDOW — the caller gave no application window.
 */
export const WINDOW_FITS = ["WITHIN_WINDOW", "TIGHT", "EXCEEDS_WINDOW", "NOT_CLOSEABLE", "NO_WINDOW"] as const;
export type WindowFit = (typeof WINDOW_FITS)[number];

export type GapClosure = {
  defensibility: GapDefensibility;
  path: GapClosurePath;
  /** SKILL_BUILDING and CREDENTIAL only: closeable by learning, given time. */
  learnable: boolean;
  /** PROVISIONAL calendar-day estimate to close; null when NOT_CLOSEABLE. */
  estimatedDays: { min: number; max: number } | null;
  windowFit: WindowFit;
  /** Template text: requirement text, verified years, the estimate, and the window only. */
  text: string;
};

/**
 * What the window does to the decision (only with a window):
 * NONE                 — no decisive gap is out of reach in time;
 * CAPPED_AT_CONDITIONS — a decisive gap cannot close in time, but every such
 *                        gap is ARGUABLE: at most APPLY_WITH_CONDITIONS;
 * IMPROVE_FIRST        — a decisive gap cannot close in time and nothing in the
 *                        profile argues for it (NOT_DEFENSIBLE).
 */
export const WINDOW_DECISION_EFFECTS = ["NONE", "CAPPED_AT_CONDITIONS", "IMPROVE_FIRST"] as const;
export type WindowDecisionEffect = (typeof WINDOW_DECISION_EFFECTS)[number];

/** The days left to apply, as the caller supplied them, and the gaps that cannot close in time. */
export type ApplicationWindowAssessment = {
  /** Whole days until the posting closes; null when not supplied. */
  daysRemaining: number | null;
  /**
   * Uncompensated, non-barrier MODERATE / CRITICAL gaps whose closure is
   * EXCEEDS_WINDOW or NOT_CLOSEABLE. Empty when no window was supplied.
   */
  notCloseableInWindowIds: string[];
  /** The MANDATORY ones among notCloseableInWindowIds: they decide the effect. */
  decisiveGapIds: string[];
  effect: WindowDecisionEffect;
};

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
  /** Server-verified years (from the cited evidence's dated periods). */
  actualWorkYears: number | null;
  equivalentAppliedYears: number | null;
  /** Years that explicitly fulfill minYears (no compensation credit). */
  fulfilledYears: number | null;
  /** Offset by compensation: still not met as written. */
  compensated: boolean;
  /** Present only for a PARTIALLY_MET years requirement whose cause the cited evidence shows. Absent in older results. */
  gapCause?: ExperienceGapCause;
  /** Defensibility, closure path, and time-to-close vs. the window. Absent in older results. */
  closure?: GapClosure;
};

export type LinkedEvidence = {
  evidenceId: string;
  tier: EvidenceTier;
  sourceField: EvidenceSourceField;
  /** Verbatim profile excerpt. */
  sourceExcerpt: string;
  isSubstantiated: boolean;
  /** The verified period behind this item's experience years, or null (counts as 0 years). */
  period: VerifiedPeriod | null;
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
  "SCREENING_UNRESOLVED",
  "TARGETED_GAPS",
  "NOT_CLOSEABLE_IN_WINDOW",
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
  /** Same as the gap analysis entry's gapCause. Absent in older results. */
  gapCause?: ExperienceGapCause;
  /** Same as the gap analysis entry's closure. Absent in older results. */
  closure?: GapClosure;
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
  /** Which policy produced this result, and that its numbers are not yet calibrated. */
  policy: { version: string; calibrationStatus: PolicyCalibrationStatus };
  /** The month "present" in evidence dates resolved to (from the evidence set). */
  experienceAsOf: YearMonth;
  eligibility: EligibilityDimension;
  fit: FitDimension;
  competitiveness: CompetitivenessDimension;
  readiness: ReadinessDimension;
  screeningAssessment: ScreeningAssessment;
  gapAnalysis: GapAnalysisEntry[];
  decision: ExplainableDecision;
  linkedEvidence: LinkedEvidence[];
  /** Absent in older results. */
  applicationWindow?: ApplicationWindowAssessment;
  /**
   * Absent in older results. Lines of the posting that describe the job, not
   * the candidate (pay offered, openings, deadline, how to apply), taken word
   * for word from the job description with no AI step. Shown as posting facts;
   * they take no part in any score, gap, or reason.
   */
  postingDetails?: PostingDetail[];
};

export const POSTING_DETAIL_KINDS = ["PAY_OFFERED", "OPENINGS", "DEADLINE", "APPLICATION_METHOD"] as const;
export type PostingDetailKind = (typeof POSTING_DETAIL_KINDS)[number];

export type PostingDetail = {
  kind: PostingDetailKind;
  /** One line of the job description, word for word (bullet marker removed). */
  text: string;
  /**
   * Cycle 1 requirements this line accounts for: lines the parser returned as
   * "other" requirements anyway, now set aside from every assessment. Usually empty.
   */
  requirementIds: string[];
};

// ---------------------------------------------------------------------------
// Policy. PROVISIONAL: every number below is an experimental engineering
// default pending calibration on labelled outcomes (Karim + Nesma). They shape
// scores, bands and compensation only; none of them can make a requirement MET
// or bypass an explicit condition — those rules are fixed in the contracts.
// Every number the engine uses lives here; changing one needs a test update.
// ---------------------------------------------------------------------------
export const POLICY_CALIBRATION_STATUSES = ["PROVISIONAL", "CALIBRATED"] as const;
export type PolicyCalibrationStatus = (typeof POLICY_CALIBRATION_STATUSES)[number];

export const EVALUATION_POLICY = {
  // v2: the fixed 75% compensation share became a context-aware shortfall
  // tolerance, and gap closure estimates were added.
  version: "evaluation-policy.v2-draft",
  /** PROVISIONAL until calibrated; surfaced on every result. */
  calibrationStatus: "PROVISIONAL" as PolicyCalibrationStatus,
  /** The experimental values (all of the numeric keys below). */
  provisionalKeys: [
    "statusFulfillment",
    "partialYearsFulfillmentCap",
    "compensationYearsCredit",
    "compensationShortfallTolerance",
    "compensatingStrengths",
    "closureDays",
    "fitBandMin",
    "requirementStrengthFactor",
    "tierStrength",
    "compensatedTierStrength",
    "competitivenessBandMin",
    "substantiatedRatioForCompetitive",
    "severityLoad",
    "significantGapLoad",
    "significantCriticalGapCount",
  ],
  /** PROVISIONAL. Fulfillment credit per match status (non-years requirements). UNKNOWN is never credited. */
  statusFulfillment: { MET: 1, PARTIALLY_MET: 0.5, MISSING: 0, UNKNOWN: 0 },
  /** PROVISIONAL. A PARTIALLY_MET years requirement earns its explicitly fulfilled years / minYears, capped here. */
  partialYearsFulfillmentCap: 0.9,
  /**
   * PROVISIONAL (0.5 / 0.75 / 1.0). Share of verified applied years credited for
   * COMPENSATION ONLY, by experienceType. Explicit fulfillment never uses it.
   * An alternative the posting states always credits applied years in full.
   */
  compensationYearsCredit: { PROFESSIONAL: 0.5, UNSPECIFIED: 0.75, RELEVANT: 1 } satisfies Record<ExperienceType, number>,
  /**
   * PROVISIONAL. Replaces v1's single fixed rule ("compensation years >= 75% of
   * minYears"). A years gap is offset when the shortfall left after
   * compensation (minYears - compensation years) is within a tolerance set by
   * what THIS posting says:
   * - share: the tolerated share of minYears, by priority (a MANDATORY
   *   requirement tolerates less than a PREFERRED or NICE_TO_HAVE one);
   * - postingAlternativeShare: added when the posting itself states an
   *   accepted alternative for the requirement ("or equivalent experience");
   * - maxYearsShort: an absolute cap, so a large requirement is not offset by
   *   the share alone (8 of 10 years is still 2 years short);
   * - minYearsShort: an absolute floor, so a few months short of a small
   *   requirement are tolerated.
   * Assumptions NOT made: sector or employer norms, seniority conventions, or
   * how flexible an employer is in practice beyond the posting text. Those
   * would need labelled outcomes (calibration) and are out of scope here.
   */
  compensationShortfallTolerance: {
    share: { MANDATORY: 0.2, PREFERRED: 0.35, NICE_TO_HAVE: 0.5 } satisfies Record<Exclude<RequirementPriority, "DISQUALIFIER">, number>,
    postingAlternativeShare: 0.15,
    maxYearsShort: { MANDATORY: 1.5, PREFERRED: 2, NICE_TO_HAVE: 3 } satisfies Record<Exclude<RequirementPriority, "DISQUALIFIER">, number>,
    minYearsShort: 0.25,
  },
  /** PROVISIONAL. Requirement-specific strengths that can carry a compensation, by Cycle 2 gapResolution. */
  compensatingStrengths: {
    COMPENSABLE: ["STRONG", "MODERATE"],
    TRANSFERABLE: ["STRONG"],
  } satisfies Record<"COMPENSABLE" | "TRANSFERABLE", RequirementSpecificStrength[]>,

  /** PROVISIONAL. */
  fitBandMin: { HIGH: 75, MODERATE: 50 },

  /** PROVISIONAL. Requirement-relative strength factor (from Cycle 2). */
  requirementStrengthFactor: { STRONG: 1, MODERATE: 0.75, WEAK: 0.4, NONE: 0 } satisfies Record<RequirementSpecificStrength, number>,
  /** PROVISIONAL. Tier strength when the tier is NOT the natural proof for the requirement. */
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
  /** PROVISIONAL. A compensated gap's evidence counts at this strength, whatever its tier. */
  compensatedTierStrength: 1,
  /** PROVISIONAL. */
  competitivenessBandMin: { STRONG: 70, COMPETITIVE: 50, DEVELOPING: 30 },
  /** PROVISIONAL. Below this substantiatedRatio, competitiveness is capped at DEVELOPING. */
  substantiatedRatioForCompetitive: 0.5,

  /** PROVISIONAL. Load each uncompensated gap adds, by severity, before weighting. */
  severityLoad: { NONE: 0, MINOR: 0.15, MODERATE: 0.5, CRITICAL: 1 } satisfies Record<GapSeverity, number>,
  /** PROVISIONAL. gapLoad at or above which readiness is SIGNIFICANT_GAPS. */
  significantGapLoad: 0.35,
  /** PROVISIONAL. This many uncompensated CRITICAL gaps (or more) make readiness SIGNIFICANT_GAPS. */
  significantCriticalGapCount: 2,

  /**
   * PROVISIONAL calendar-day ranges [min, max] to close a gap, by closure path.
   * Engineering defaults pending calibration: they rank gaps against a window,
   * they are not a promise. EXPERIENCE_TIME is computed from the verified
   * shortfall instead (365 days per missing year), and NOT_CLOSEABLE has none.
   */
  closureDays: {
    /** Stating something already true (dates, the domain, a condition, a described use). */
    PROFILE_UPDATE: [0, 2],
    /** Learning and showing a skill or tool, by Cycle 2 gapSeverity. */
    SKILL_BUILDING: { MINOR: [7, 21], MODERATE: [21, 60], CRITICAL: [60, 180] } satisfies Record<Exclude<GapSeverity, "NONE">, readonly [number, number]>,
    /** Reaching a stated language proficiency. */
    LANGUAGE: [90, 365],
    CREDENTIAL: {
      CERTIFICATION: [30, 180],
      LICENSE: [90, 365],
      HIGH_SCHOOL: [180, 730],
      DIPLOMA: [365, 730],
      BACHELOR: [1095, 1460],
      MASTER: [365, 730],
      DOCTORATE: [1095, 1825],
    } satisfies Record<QualificationLevel, readonly [number, number]>,
  },
} as const;

/** Largest application window accepted, in days (an input limit, not a policy number). */
export const APPLICATION_WINDOW_MAX_DAYS = 365;

export type EvaluationErrorCode =
  | "invalid_language"
  | "invalid_profile"
  | "invalid_job_description"
  | "invalid_requirements"
  | "no_requirements"
  | "invalid_evidence"
  | "invalid_matches"
  | "invalid_application_form"
  | "invalid_application_window"
  | "no_assessable_requirements"
  | "grounding_violation";

export type EvaluationInputError = { path: string; code: string };

export type EvaluationOutcome =
  | { ok: true; result: EvaluationDecisionResult }
  | { ok: false; reason: EvaluationErrorCode; errors: EvaluationInputError[] };
