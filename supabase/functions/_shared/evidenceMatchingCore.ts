// Evidence extraction + requirement matching — core logic (Cycle 2).
// Pure and provider-agnostic: the provider is injected, every call is bounded
// by its own time limit and aborted on timeout, and all provider output goes
// through the deterministic contracts before it is returned.
//
// Two provider steps, each validated before the next runs:
//   1. extractEvidence: profile fields -> evidence items (server assigns ev_N
//      and derives isSubstantiated from the tier).
//   2. matchRequirements: requirements + validated evidence -> one match each.
// No scoring here: fit / competitiveness / readiness belong to Phase 4.

import {
  JobRequirement,
  validateJobDescriptionInput,
  validateJobRequirementParseResult,
} from "./jobRequirementContract.ts";
import {
  CANDIDATE_EVIDENCE_CONTRACT_VERSION,
  CandidateEvidenceItem,
  CandidateEvidenceSet,
  CandidateProfile,
  EVIDENCE_MATCHING_LIMITS,
  EVIDENCE_SOURCE_FIELDS,
  EVIDENCE_TIERS,
  EvidenceSourceField,
  EvidenceTier,
  isSubstantiatedTier,
  MatchStatus,
  REQUIREMENT_MATCH_CONTRACT_VERSION,
  RequirementMatchItem,
  RequirementMatchSet,
  validateCandidateEvidenceSet,
  validateRequirementMatchSet,
  computeMatchYears,
} from "./evidenceMatchingContract.ts";
import { derivePeriod, isYearMonth, YearMonth } from "./evidencePeriods.ts";

export type EvidenceMatchingLanguage = "ar" | "en";

export type EvidenceMatchingFailureReason =
  | "invalid_request"
  | "profile_incomplete"
  | "no_requirements"
  | "disabled"
  | "provider_unconfigured"
  | "evidence_timeout"
  | "matching_timeout"
  | "provider_failure"
  | "malformed_evidence_response"
  | "unverified_evidence_excerpt"
  | "malformed_match_response"
  | "invalid_evidence_reference"
  | "unsupported_match_claim"
  // Server-side service steps (runEvidenceMatchingForUser)
  | "configuration_unavailable"
  | "profile_unavailable"
  | "quota_unavailable"
  | "quota_exceeded";

export type EvidenceMatchingConfiguration = {
  mode: "off" | "on";
  extractionTimeoutMs: number;
  matchingTimeoutMs: number;
  supportOperationTimeoutMs: number;
  providerId: string;
  providerModel: string;
};

export const DEFAULT_EVIDENCE_MATCHING_CONFIGURATION: EvidenceMatchingConfiguration = {
  mode: "off",
  extractionTimeoutMs: 30_000,
  matchingTimeoutMs: 45_000,
  supportOperationTimeoutMs: 1_500,
  providerId: "openrouter_responses",
  providerModel: "openai/gpt-5-mini",
};

export type InputError = { path: string; code: string };

export type EvidenceMatchingInput = {
  profile: CandidateProfile;
  jobDescription: string;
  requirements: JobRequirement[];
  language: EvidenceMatchingLanguage;
  /** Month "present" in an evidence date resolves to ("YYYY-MM", UTC). Fixed per request. */
  asOf: YearMonth;
};

export type EvidenceMatchingInputBuild =
  | { ok: true; input: EvidenceMatchingInput }
  | { ok: false; reason: "invalid_request" | "profile_incomplete" | "no_requirements"; errors: InputError[] };

/** Only the evidence-bearing fields go to the provider: no name, email, phone, or target roles. */
export type EvidenceExtractionRequest = {
  language: EvidenceMatchingLanguage;
  profile: Pick<CandidateProfile, EvidenceSourceField>;
  providerId: string;
  providerModel: string;
};

/** Requirement metadata for matching. The requirement's own sourceSnippet is not resent; alternative snippets are, so a match can quote one. */
export type MatchRequirementView = Pick<
  JobRequirement,
  "id" | "category" | "text" | "priority" | "weight" | "expectedEvidence" | "experience" | "qualification" | "acceptedAlternatives"
>;

export type EvidenceMatchRequest = {
  language: EvidenceMatchingLanguage;
  requirements: MatchRequirementView[];
  evidence: CandidateEvidenceItem[];
  providerId: string;
  providerModel: string;
};

/** Token counts; costUsd is the provider-reported (actual) charge, present only when the provider returns one. */
export type EvidenceMatchingUsage = { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; costUsd?: number };
export type EvidenceMatchingProviderResponse = { result: unknown; usage?: Partial<EvidenceMatchingUsage> | null };

export type EvidenceMatchingProvider = {
  preflight?(configuration: EvidenceMatchingConfiguration): EvidenceMatchingFailureReason | null;
  /** Must return { evidence: [{ sourceField, tier, sourceExcerpt }] }. */
  extractEvidence(request: EvidenceExtractionRequest, signal: AbortSignal): Promise<EvidenceMatchingProviderResponse>;
  /** Must return { matches: [RequirementMatchItem fields] }, one per requirement. */
  matchRequirements(request: EvidenceMatchRequest, signal: AbortSignal): Promise<EvidenceMatchingProviderResponse>;
};

export type EvidenceMatchingDependencies = {
  provider: EvidenceMatchingProvider;
  configuration: EvidenceMatchingConfiguration;
};

export type MatchSummary = {
  counts: Record<MatchStatus, number>;
  /** Only MET. PARTIALLY_MET, UNKNOWN, and NOT_APPLICABLE are never "satisfied". */
  metRequirementIds: string[];
  /** Eligibility barriers not proven MET, including UNKNOWN ones. */
  unresolvedDisqualifierIds: string[];
  /** Matches whose gapSeverity is CRITICAL. */
  criticalGapRequirementIds: string[];
};

export type EvidenceMatchingResult = {
  evidence: CandidateEvidenceSet;
  matches: RequirementMatchSet;
  summary: MatchSummary;
};

export type EvidenceMatchingOutcome =
  | { ok: true; result: EvidenceMatchingResult; usage: { extraction: EvidenceMatchingUsage | null; matching: EvidenceMatchingUsage | null } }
  | {
    ok: false;
    reason: EvidenceMatchingFailureReason;
    errors?: InputError[];
    validationErrorCodes?: string[];
    /** Usage of the provider calls that were answered (and billed) before the failure. */
    usage?: EvidenceMatchingUsage | null;
  };

export class EvidenceMatchingFailure extends Error {
  /** Usage of a provider call that was answered (and billed) but then failed; null when unknown. */
  usage: Partial<EvidenceMatchingUsage> | null = null;
  constructor(public readonly reason: EvidenceMatchingFailureReason, public readonly validationErrorCodes: string[] = []) {
    super(reason);
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// ---------------------------------------------------------------------------
// Input: the stored career profile (snake_case, as save-career-profile writes it)
// plus a requirement parse result that is re-validated against its posting.
// ---------------------------------------------------------------------------
const NARRATIVE_FIELDS = [
  ["professional_summary", "professionalSummary"],
  ["experience_summary", "experienceSummary"],
  ["education_summary", "educationSummary"],
] as const;
const LIST_FIELDS = [
  ["target_roles", "targetRoles"],
  ["skills", "skills"],
  ["languages", "languages"],
] as const;

/** Reads the stored (snake_case) career profile; problems go to errors. Also used by the evaluation pipeline. */
export function readStoredProfile(stored: unknown, errors: InputError[]): CandidateProfile | null {
  if (!isObject(stored)) {
    errors.push({ path: "profile", code: "not_an_object" });
    return null;
  }
  const profile: CandidateProfile = { professionalSummary: "", targetRoles: [], skills: [], languages: [], experienceSummary: "", educationSummary: "" };
  for (const [storedKey, key] of NARRATIVE_FIELDS) {
    const value = stored[storedKey];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") errors.push({ path: `profile.${storedKey}`, code: "wrong_type" });
    else if (value.trim().length > EVIDENCE_MATCHING_LIMITS.narrativeMaxChars) errors.push({ path: `profile.${storedKey}`, code: "too_long" });
    else profile[key] = value.trim();
  }
  for (const [storedKey, key] of LIST_FIELDS) {
    const value = stored[storedKey];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      errors.push({ path: `profile.${storedKey}`, code: "wrong_type" });
      continue;
    }
    const items = (value as string[]).map((item) => item.trim()).filter(Boolean);
    if (items.length > EVIDENCE_MATCHING_LIMITS.skillsMaxItems || items.some((item) => item.length > EVIDENCE_MATCHING_LIMITS.skillMaxChars)) {
      errors.push({ path: `profile.${storedKey}`, code: "too_long" });
    } else {
      profile[key] = [...new Set(items)];
    }
  }
  return profile;
}

export function buildEvidenceMatchingInput(value: {
  storedProfile: unknown;
  jobDescription: unknown;
  requirementParseResult: unknown;
  language: unknown;
  asOf: unknown;
}): EvidenceMatchingInputBuild {
  const errors: InputError[] = [];
  if (value.language !== "ar" && value.language !== "en") errors.push({ path: "language", code: "invalid_enum" });
  if (!isYearMonth(value.asOf)) errors.push({ path: "asOf", code: "invalid_as_of" });
  const profile = readStoredProfile(value.storedProfile, errors);
  const description = validateJobDescriptionInput(value.jobDescription);
  if (!description.ok) errors.push(...description.errors);
  let requirements: JobRequirement[] = [];
  if (description.ok) {
    // Requirements may round-trip through the client, so they are re-validated
    // against the posting: every snippet must still be verbatim.
    const parsed = validateJobRequirementParseResult(value.requirementParseResult, description.value);
    if (parsed.ok) requirements = parsed.value.requirements;
    else errors.push(...parsed.errors.map((error) => ({ path: `requirementParseResult${error.path.slice(1)}`, code: error.code })));
  }
  if (errors.length || !profile || !description.ok) return { ok: false, reason: "invalid_request", errors };

  // Listed languages alone are not enough to evaluate a profile.
  if (!EVIDENCE_SOURCE_FIELDS.some((field) => field !== "languages" && profile[field].length > 0)) {
    return { ok: false, reason: "profile_incomplete", errors: [{ path: "profile", code: "no_evidence_fields" }] };
  }
  if (!requirements.length) return { ok: false, reason: "no_requirements", errors: [{ path: "requirements", code: "empty" }] };
  return { ok: true, input: { profile, jobDescription: description.value, requirements, language: value.language as EvidenceMatchingLanguage, asOf: value.asOf as YearMonth } };
}

// ---------------------------------------------------------------------------
// Provider output normalization. Server-owned fields (id, isSubstantiated,
// period, years, contractVersion) are never accepted from the provider.
// ---------------------------------------------------------------------------
const uniqueCodes = (errors: Array<{ code: string }>) => [...new Set(errors.map((error) => error.code))].sort();

/**
 * The provider returns { sourceField, tier, sourceExcerpt, dateText }. The
 * server assigns the id, derives isSubstantiated from the tier and the verified
 * period from the quoted dates; the contract then re-checks every one of them.
 */
export function normalizeProviderEvidence(raw: unknown, profile: CandidateProfile, asOf: YearMonth): CandidateEvidenceSet {
  if (!isObject(raw) || !Array.isArray(raw.evidence) || Object.keys(raw).some((key) => key !== "evidence")) {
    throw new EvidenceMatchingFailure("malformed_evidence_response", ["provider_shape"]);
  }
  if (raw.evidence.some((item) => isObject(item) && ("id" in item || "isSubstantiated" in item || "period" in item))) {
    throw new EvidenceMatchingFailure("malformed_evidence_response", ["provider_supplied_server_field"]);
  }
  const evidence = raw.evidence.map((item, index) => {
    if (!isObject(item)) return item;
    const tier = item.tier;
    const derived = (EVIDENCE_TIERS as readonly unknown[]).includes(tier) ? isSubstantiatedTier(tier as EvidenceTier) : false;
    const dateText = item.dateText;
    const period = isObject(dateText) && typeof dateText.start === "string" && typeof dateText.end === "string"
      ? derivePeriod({ start: dateText.start.trim(), end: dateText.end.trim() }, asOf)
      : null;
    return { id: `ev_${index + 1}`, ...item, isSubstantiated: derived, period };
  });
  const validation = validateCandidateEvidenceSet({ contractVersion: CANDIDATE_EVIDENCE_CONTRACT_VERSION, asOf, evidence }, profile);
  if (validation.ok) return validation.value;
  const codes = uniqueCodes(validation.errors);
  const reason = codes.length === 1 && codes[0] === "excerpt_not_in_source_field" ? "unverified_evidence_excerpt" : "malformed_evidence_response";
  throw new EvidenceMatchingFailure(reason, codes);
}

export function normalizeProviderMatches(
  raw: unknown,
  requirements: readonly JobRequirement[],
  evidence: readonly CandidateEvidenceItem[],
): RequirementMatchSet {
  if (!isObject(raw) || !Array.isArray(raw.matches) || Object.keys(raw).some((key) => key !== "matches")) {
    throw new EvidenceMatchingFailure("malformed_match_response", ["provider_shape"]);
  }
  if (raw.matches.some((item) => isObject(item) && ("actualWorkYears" in item || "equivalentAppliedYears" in item))) {
    throw new EvidenceMatchingFailure("malformed_match_response", ["provider_supplied_server_field"]);
  }
  // Years come only from the verified periods of the evidence each match cites.
  const requirementsById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const matches = raw.matches.map((item) => {
    if (!isObject(item)) return item;
    const requirement = typeof item.requirementId === "string" ? requirementsById.get(item.requirementId) : undefined;
    const ids = Array.isArray(item.matchedEvidenceIds) ? item.matchedEvidenceIds : [];
    const cited = ids.map((id) => (typeof id === "string" ? evidenceById.get(id) : undefined)).filter((found): found is CandidateEvidenceItem => !!found);
    const years = requirement && typeof item.status === "string"
      ? computeMatchYears(requirement, item.status as MatchStatus, cited)
      : { actualWorkYears: null, equivalentAppliedYears: null };
    return { ...item, ...years };
  });
  const validation = validateRequirementMatchSet({ contractVersion: REQUIREMENT_MATCH_CONTRACT_VERSION, matches }, requirements, evidence);
  if (validation.ok) return validation.value;
  const codes = uniqueCodes(validation.errors);
  const reason = codes.includes("unknown_evidence_id") || codes.includes("unknown_alternative")
    ? "invalid_evidence_reference"
    : codes.some((code) => OVERCLAIM_CODES.has(code))
    ? "unsupported_match_claim"
    : "malformed_match_response";
  throw new EvidenceMatchingFailure(reason, codes);
}

/** The provider asserted more than the cited evidence proves. */
const OVERCLAIM_CODES: ReadonlySet<string> = new Set([
  "met_without_substantiated_evidence",
  "strength_exceeds_evidence",
  "resolution_without_evidence",
  "met_below_min_years",
  "met_without_credential_evidence",
  "alternative_without_evidence",
]);

export function summarizeMatches(matches: readonly RequirementMatchItem[], requirements: readonly JobRequirement[]): MatchSummary {
  const counts: Record<MatchStatus, number> = { MET: 0, PARTIALLY_MET: 0, MISSING: 0, UNKNOWN: 0, NOT_APPLICABLE: 0 };
  const statusById = new Map<string, MatchStatus>();
  for (const match of matches) {
    counts[match.status] += 1;
    statusById.set(match.requirementId, match.status);
  }
  return {
    counts,
    metRequirementIds: matches.filter((match) => match.status === "MET").map((match) => match.requirementId),
    unresolvedDisqualifierIds: requirements
      .filter((requirement) => requirement.priority === "DISQUALIFIER" && statusById.get(requirement.id) !== "MET")
      .map((requirement) => requirement.id),
    criticalGapRequirementIds: matches.filter((match) => match.gapSeverity === "CRITICAL").map((match) => match.requirementId),
  };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------
function bounded<T>(promise: Promise<T>, timeoutMs: number, reason: EvidenceMatchingFailureReason): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new EvidenceMatchingFailure(reason)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function boundedCall<T>(call: (signal: AbortSignal) => Promise<T>, timeoutMs: number, timeoutReason: EvidenceMatchingFailureReason): Promise<T> {
  const controller = new AbortController();
  try {
    return await bounded(call(controller.signal), timeoutMs, timeoutReason);
  } catch (error) {
    controller.abort();
    if (error instanceof EvidenceMatchingFailure) throw error;
    throw new EvidenceMatchingFailure("provider_failure");
  }
}

function safeUsage(value: Partial<EvidenceMatchingUsage> | null | undefined): EvidenceMatchingUsage | null {
  if (!value) return null;
  const count = (item: unknown) => (typeof item === "number" && Number.isInteger(item) && item >= 0 ? item : null);
  const cost = typeof value.costUsd === "number" && Number.isFinite(value.costUsd) && value.costUsd >= 0 ? value.costUsd : null;
  const usage: EvidenceMatchingUsage = { inputTokens: count(value.inputTokens), outputTokens: count(value.outputTokens), totalTokens: count(value.totalTokens) };
  if (cost !== null) usage.costUsd = cost;
  return usage.inputTokens === null && usage.outputTokens === null && usage.totalTokens === null && cost === null ? null : usage;
}

export async function orchestrateEvidenceMatching(
  build: EvidenceMatchingInputBuild,
  dependencies: EvidenceMatchingDependencies,
): Promise<EvidenceMatchingOutcome> {
  if (!build.ok) return { ok: false, reason: build.reason, errors: build.errors };
  const { configuration, provider } = dependencies;
  if (configuration.mode !== "on") return { ok: false, reason: "disabled" };
  const preflight = provider.preflight?.(configuration);
  if (preflight) return { ok: false, reason: preflight };

  const { profile, requirements, language, asOf } = build.input;
  // Billed usage so far: if matching fails, the extraction call was still paid for.
  let extractionUsage: EvidenceMatchingUsage | null = null;
  let matchingUsage: EvidenceMatchingUsage | null = null;
  try {
    const extraction = await boundedCall(
      (signal) =>
        provider.extractEvidence(
          {
            language,
            profile: {
              professionalSummary: profile.professionalSummary,
              skills: profile.skills,
              languages: profile.languages,
              experienceSummary: profile.experienceSummary,
              educationSummary: profile.educationSummary,
            },
            providerId: configuration.providerId,
            providerModel: configuration.providerModel,
          },
          signal,
        ),
      configuration.extractionTimeoutMs,
      "evidence_timeout",
    );
    extractionUsage = safeUsage(extraction.usage);
    const evidence = normalizeProviderEvidence(extraction.result, profile, asOf);

    const matching = await boundedCall(
      (signal) =>
        provider.matchRequirements(
          {
            language,
            requirements: requirements.map(
              ({ id, category, text, priority, weight, expectedEvidence, experience, qualification, acceptedAlternatives }) => ({
                id, category, text, priority, weight, expectedEvidence, experience, qualification, acceptedAlternatives,
              }),
            ),
            evidence: evidence.evidence,
            providerId: configuration.providerId,
            providerModel: configuration.providerModel,
          },
          signal,
        ),
      configuration.matchingTimeoutMs,
      "matching_timeout",
    );
    matchingUsage = safeUsage(matching.usage);
    const matches = normalizeProviderMatches(matching.result, requirements, evidence.evidence);

    return {
      ok: true,
      result: { evidence, matches, summary: summarizeMatches(matches.matches, requirements) },
      usage: { extraction: extractionUsage, matching: matchingUsage },
    };
  } catch (error) {
    const failure = error instanceof EvidenceMatchingFailure ? error : new EvidenceMatchingFailure("provider_failure");
    return {
      ok: false,
      reason: failure.reason,
      validationErrorCodes: failure.validationErrorCodes,
      // failure.usage is set only when the failing call itself was answered, so nothing is counted twice.
      usage: addUsage(addUsage(extractionUsage, matchingUsage), safeUsage(failure.usage)),
    };
  }
}

// ---------------------------------------------------------------------------
// Service: the full server-side request for one authenticated user. The
// profile is loaded server-side by the verified user id; the request body only
// carries the job posting, its parsed requirements, and the UI language.
// ---------------------------------------------------------------------------

/** Telemetry only: counts and timings, never profile or posting text. */
export type EvidenceMatchingAttemptRecord = {
  succeeded: boolean;
  outcome: "succeeded" | EvidenceMatchingFailureReason;
  validationErrorCodes: string[];
  requirementCount: number;
  evidenceCount: number | null;
  statusCounts: Record<MatchStatus, number> | null;
  latencyMs: number;
  usage: EvidenceMatchingUsage | null;
  providerId: string;
  providerModel: string;
};

export type EvidenceMatchingRepository = {
  readConfiguration(): Promise<EvidenceMatchingConfiguration>;
  /** The stored career profile (profile_data), or null when the user has none. */
  loadProfile(userId: string): Promise<unknown | null>;
  /** Attempt id, or null when the user's quota is exhausted. */
  reserveAttempt(userId: string): Promise<string | null>;
  /** Completes the attempt once. Every attempt, failed ones included, counts toward the quota (quota hardening). */
  completeAttempt(attemptId: string, record: EvidenceMatchingAttemptRecord): Promise<void>;
};

export type EvidenceMatchingServiceDependencies = {
  repository: EvidenceMatchingRepository;
  provider: EvidenceMatchingProvider;
  now?: () => number;
};

const REQUEST_KEYS = new Set(["jobDescription", "requirementParseResult", "language"]);

function addUsage(a: EvidenceMatchingUsage | null, b: EvidenceMatchingUsage | null): EvidenceMatchingUsage | null {
  if (!a) return b;
  if (!b) return a;
  const sum = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
  const usage: EvidenceMatchingUsage = { inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens), totalTokens: sum(a.totalTokens, b.totalTokens) };
  // An actual cost is reported only when every answered call reported one: a partial sum would understate it.
  if (a.costUsd !== undefined && b.costUsd !== undefined) usage.costUsd = a.costUsd + b.costUsd;
  return usage;
}

export async function runEvidenceMatchingForUser(
  userId: string,
  body: unknown,
  dependencies: EvidenceMatchingServiceDependencies,
): Promise<EvidenceMatchingOutcome> {
  if (!isObject(body)) return { ok: false, reason: "invalid_request", errors: [{ path: "$", code: "not_an_object" }] };
  const unknownKeys = Object.keys(body).filter((key) => !REQUEST_KEYS.has(key));
  if (unknownKeys.length) {
    return { ok: false, reason: "invalid_request", errors: unknownKeys.map((key) => ({ path: key, code: "unknown_key" })) };
  }

  const now = dependencies.now || Date.now;
  const started = now();
  const { repository } = dependencies;

  let configuration: EvidenceMatchingConfiguration;
  try {
    configuration = await bounded(repository.readConfiguration(), DEFAULT_EVIDENCE_MATCHING_CONFIGURATION.supportOperationTimeoutMs, "configuration_unavailable");
  } catch {
    return { ok: false, reason: "configuration_unavailable" };
  }
  if (configuration.mode !== "on") return { ok: false, reason: "disabled" };

  const { provider } = dependencies;
  let storedProfile: unknown;
  try {
    storedProfile = await bounded(repository.loadProfile(userId), configuration.supportOperationTimeoutMs, "profile_unavailable");
  } catch {
    return { ok: false, reason: "profile_unavailable" };
  }
  if (storedProfile === null || storedProfile === undefined) {
    return { ok: false, reason: "profile_incomplete", errors: [{ path: "profile", code: "not_found" }] };
  }

  const build = buildEvidenceMatchingInput({
    storedProfile,
    jobDescription: body.jobDescription,
    requirementParseResult: body.requirementParseResult,
    language: body.language,
    // Fixed once per request; every later period check uses this month, never the clock.
    asOf: new Date(started).toISOString().slice(0, 7),
  });
  if (!build.ok) return { ok: false, reason: build.reason, errors: build.errors };

  const preflight = provider.preflight?.(configuration);
  if (preflight) return { ok: false, reason: preflight };

  let attemptId: string | null;
  try {
    attemptId = await bounded(repository.reserveAttempt(userId), configuration.supportOperationTimeoutMs, "quota_unavailable");
  } catch {
    return { ok: false, reason: "quota_unavailable" };
  }
  if (!attemptId) return { ok: false, reason: "quota_exceeded" };

  const outcome = await orchestrateEvidenceMatching(build, { provider, configuration });

  try {
    await bounded(
      repository.completeAttempt(attemptId, {
        succeeded: outcome.ok,
        outcome: outcome.ok ? "succeeded" : outcome.reason,
        validationErrorCodes: outcome.ok ? [] : outcome.validationErrorCodes ?? [],
        requirementCount: build.input.requirements.length,
        evidenceCount: outcome.ok ? outcome.result.evidence.evidence.length : null,
        statusCounts: outcome.ok ? outcome.result.summary.counts : null,
        latencyMs: Math.max(0, now() - started),
        usage: outcome.ok ? addUsage(outcome.usage.extraction, outcome.usage.matching) : outcome.usage ?? null,
        providerId: configuration.providerId,
        providerModel: configuration.providerModel,
      }),
      configuration.supportOperationTimeoutMs,
      "provider_failure",
    );
  } catch {
    /* telemetry is non-critical; an unreleased reservation fails closed */
  }
  return outcome;
}
