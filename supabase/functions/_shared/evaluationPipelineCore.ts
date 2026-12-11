// Unified job evaluation pipeline — core orchestration (Backend Integration Phase).
// No Supabase or provider code: every dependency is injected.
//
// One request, three cycles, each validated by its own contract:
//   1. Requirements (Cycle 1): parsed by the AI provider, or supplied by the
//      client from an earlier parse and re-validated verbatim against the posting.
//   2. Evidence + matches (Cycle 2): extracted and matched by the AI provider,
//      or supplied by the client and re-validated against the career profile
//      loaded server-side (excerpts verbatim, periods and years re-derived).
//   3. Evaluation (Cycle 3): the deterministic evaluateDecision. No AI.
//
// Rules this module enforces:
// - Identity comes only from the verified user id. The profile is loaded by that
//   id; the body can never carry a profile, a user id, or any unknown key.
// - The cheap checks (shape, kill switch, profile, client-supplied payloads)
//   run before quota is reserved or any provider is called.
// - Each AI cycle keeps its own kill switch, quota, timeouts, and telemetry: the
//   pipeline calls the existing cycle services, it does not bypass them.
// - Every failure is an explicit { stage, reason }; nothing throws out of here.
// - Data minimization is inherited: Cycle 1 sends only the posting, Cycle 2 only
//   the four evidence fields. Name, email, phone, and target roles never leave.
// - Persisted run records hold the evaluation result (the user's own data) and
//   counts / token usage; never the job description (only its SHA-256).

import {
  JobRequirementParseResult,
  validateJobDescriptionInput,
  validateJobRequirementParseResult,
} from "./jobRequirementContract.ts";
import {
  JobParseAttemptRecord,
  JobParseFailureReason,
  JobParseProvider,
  JobParseRepository,
  JobParseUsage,
  buildJobParseInput,
  orchestrateJobRequirementParse,
} from "./jobRequirementCore.ts";
import {
  CandidateEvidenceSet,
  CandidateProfile,
  EVIDENCE_SOURCE_FIELDS,
  RequirementMatchSet,
  validateCandidateEvidenceSet,
  validateRequirementMatchSet,
} from "./evidenceMatchingContract.ts";
import {
  EvidenceMatchingAttemptRecord,
  EvidenceMatchingFailureReason,
  EvidenceMatchingProvider,
  EvidenceMatchingRepository,
  InputError,
  readStoredProfile,
  runEvidenceMatchingForUser,
} from "./evidenceMatchingCore.ts";
import { evaluateDecision } from "./evaluationDecisionCore.ts";
import { EvaluationDecisionResult, EvaluationErrorCode } from "./evaluationDecisionContract.ts";
import { isYearMonth } from "./evidencePeriods.ts";

export type JobEvaluationLanguage = "ar" | "en";

/** Where a failure happened. "request" failures are the caller's to fix. */
export type JobEvaluationStage = "request" | "pipeline" | "requirements" | "evidence" | "evaluation";

export type JobEvaluationFailureReason =
  | "invalid_request"
  | "profile_incomplete"
  | "profile_unavailable"
  | "configuration_unavailable"
  | "disabled"
  | "quota_unavailable"
  | "quota_exceeded"
  | JobParseFailureReason
  | EvidenceMatchingFailureReason
  | EvaluationErrorCode;

export type JobEvaluationConfiguration = {
  mode: "off" | "on";
  supportOperationTimeoutMs: number;
};

export const DEFAULT_JOB_EVALUATION_CONFIGURATION: JobEvaluationConfiguration = {
  mode: "off",
  supportOperationTimeoutMs: 1_500,
};

/** 20,000-char posting (~40 KB Arabic UTF-8) + requirements + evidence + matches. */
export const JOB_EVALUATION_MAX_REQUEST_BYTES = 256 * 1024;

export type JobEvaluationUsage = JobParseUsage;
export type RequirementsSource = "server_parsed" | "client_supplied";
export type EvidenceSource = "server_matched" | "client_supplied";

/** One persisted run. No posting text and no profile beyond what the result itself cites. */
export type JobEvaluationRunRecord = {
  succeeded: boolean;
  outcome: "succeeded" | JobEvaluationFailureReason;
  failedStage: JobEvaluationStage | null;
  validationErrorCodes: string[];
  language: JobEvaluationLanguage;
  jobDescriptionSha256: string;
  requirementsSource: RequirementsSource;
  evidenceSource: EvidenceSource;
  /** Links to the Cycle 1 / Cycle 2 attempt rows; null when that cycle did not run. */
  jobRequirementParseAttemptId: string | null;
  evidenceMatchingAttemptId: string | null;
  requirementCount: number | null;
  evidenceCount: number | null;
  result: EvaluationDecisionResult | null;
  requirementParsingUsage: JobEvaluationUsage | null;
  evidenceMatchingUsage: JobEvaluationUsage | null;
  requirementParsingModel: string | null;
  evidenceMatchingModel: string | null;
  latencyMs: number;
};

export type JobEvaluationRepository = {
  readConfiguration(): Promise<JobEvaluationConfiguration>;
  /** Run id, or null when the user's evaluation quota is exhausted. */
  reserveEvaluation(userId: string): Promise<string | null>;
  /** Completes a reserved run once. Failed runs are released from the quota. */
  completeEvaluation(evaluationId: string, record: JobEvaluationRunRecord): Promise<void>;
};

export type JobEvaluationDependencies = {
  repository: JobEvaluationRepository;
  jobParsing: { repository: JobParseRepository; provider: JobParseProvider };
  /** Its repository also loads the stored career profile (by verified user id). */
  evidenceMatching: { repository: EvidenceMatchingRepository; provider: EvidenceMatchingProvider };
  now?: () => number;
};

export type CandidateEvidencePayload = { evidence: CandidateEvidenceSet; matches: RequirementMatchSet };

export type JobEvaluationSuccess = {
  ok: true;
  evaluationId: string;
  /** False when the run could not be written; the result is still valid. */
  persisted: boolean;
  result: EvaluationDecisionResult;
  /** Returned so the client can re-evaluate later without new AI calls. */
  requirementParseResult: JobRequirementParseResult;
  candidateEvidence: CandidateEvidencePayload;
  sources: { requirements: RequirementsSource; evidence: EvidenceSource };
};

export type JobEvaluationFailure = {
  ok: false;
  stage: JobEvaluationStage;
  reason: JobEvaluationFailureReason;
  /** Field errors; only meaningful (and only exposed) for stage "request". */
  errors?: InputError[];
  /** Internal validation codes, for telemetry only. */
  validationErrorCodes?: string[];
};

export type JobEvaluationOutcome = JobEvaluationSuccess | JobEvaluationFailure;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (stage: JobEvaluationStage, reason: JobEvaluationFailureReason, extra: Partial<JobEvaluationFailure> = {}): JobEvaluationFailure =>
  ({ ok: false, stage, reason, ...extra });

const uniqueCodes = (errors: Array<{ code: string }>) => [...new Set(errors.map((error) => error.code))].sort().slice(0, 20);

const prefixed = (stage: string, errors: Array<{ path: string; code: string }>): InputError[] =>
  errors.map((error) => ({ path: `${stage}${error.path.startsWith("$") ? error.path.slice(1) : `.${error.path}`}`, code: error.code }));

class SupportTimeout extends Error {}

function bounded<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new SupportTimeout("support operation timed out")), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// Request: untrusted. Only known keys; the profile is never accepted from it.
// ---------------------------------------------------------------------------
const REQUEST_KEYS = new Set(["language", "jobDescription", "requirementParseResult", "candidateEvidence", "applicationForm"]);
const CANDIDATE_EVIDENCE_KEYS = ["evidence", "matches"];

type ParsedRequest = {
  language: JobEvaluationLanguage;
  jobDescription: string;
  requirementParseResult: unknown | null;
  candidateEvidence: { evidence: unknown; matches: unknown } | null;
  applicationForm: unknown;
};

export function parseJobEvaluationRequest(body: unknown, serverMonth: string): { ok: true; value: ParsedRequest } | { ok: false; errors: InputError[] } {
  if (!isObject(body)) return { ok: false, errors: [{ path: "$", code: "not_an_object" }] };
  const errors: InputError[] = [];
  for (const key of Object.keys(body)) if (!REQUEST_KEYS.has(key)) errors.push({ path: key, code: "unknown_key" });
  if (body.language !== "ar" && body.language !== "en") errors.push({ path: "language", code: "invalid_enum" });
  const description = validateJobDescriptionInput(body.jobDescription);
  if (!description.ok) errors.push(...description.errors);

  const hasRequirements = body.requirementParseResult !== undefined && body.requirementParseResult !== null;
  let candidateEvidence: ParsedRequest["candidateEvidence"] = null;
  if (body.candidateEvidence !== undefined && body.candidateEvidence !== null) {
    const supplied = body.candidateEvidence;
    if (!isObject(supplied)) {
      errors.push({ path: "candidateEvidence", code: "not_an_object" });
    } else {
      for (const key of Object.keys(supplied)) if (!CANDIDATE_EVIDENCE_KEYS.includes(key)) errors.push({ path: `candidateEvidence.${key}`, code: "unknown_key" });
      // Matches cite requirement ids, so they are only meaningful with the requirements they were made for.
      if (!hasRequirements) errors.push({ path: "candidateEvidence", code: "requires_requirement_parse_result" });
      // "present" may never resolve past the server's month: that would inflate verified years.
      const asOf = isObject(supplied.evidence) ? supplied.evidence.asOf : undefined;
      if (isYearMonth(asOf) && asOf > serverMonth) errors.push({ path: "candidateEvidence.evidence.asOf", code: "as_of_in_future" });
      candidateEvidence = { evidence: supplied.evidence, matches: supplied.matches };
    }
  }
  if (errors.length || !description.ok) return { ok: false, errors };
  return {
    ok: true,
    value: {
      language: body.language as JobEvaluationLanguage,
      jobDescription: description.value,
      requirementParseResult: hasRequirements ? body.requirementParseResult : null,
      candidateEvidence,
      applicationForm: body.applicationForm ?? null,
    },
  };
}

function hasEvidenceFields(profile: CandidateProfile): boolean {
  return EVIDENCE_SOURCE_FIELDS.some((field) => (field === "skills" ? profile.skills.length > 0 : profile[field].length > 0));
}

// ---------------------------------------------------------------------------
// Observing wrappers: capture each cycle's attempt id and telemetry record
// without changing what the cycle does.
// ---------------------------------------------------------------------------
function observeJobParsing(inner: JobParseRepository) {
  const seen: { attemptId: string | null; record: JobParseAttemptRecord | null } = { attemptId: null, record: null };
  const repository: JobParseRepository = {
    readConfiguration: () => inner.readConfiguration(),
    async reserveParse(userId) {
      seen.attemptId = await inner.reserveParse(userId);
      return seen.attemptId;
    },
    completeParse(attemptId, record) {
      seen.record = record;
      return inner.completeParse(attemptId, record);
    },
  };
  return { seen, repository };
}

function observeEvidenceMatching(inner: EvidenceMatchingRepository, storedProfile: unknown) {
  const seen: { attemptId: string | null; record: EvidenceMatchingAttemptRecord | null } = { attemptId: null, record: null };
  const repository: EvidenceMatchingRepository = {
    readConfiguration: () => inner.readConfiguration(),
    // The profile the pipeline already loaded and checked: one consistent snapshot, one read.
    loadProfile: async () => storedProfile,
    async reserveAttempt(userId) {
      seen.attemptId = await inner.reserveAttempt(userId);
      return seen.attemptId;
    },
    completeAttempt(attemptId, record) {
      seen.record = record;
      return inner.completeAttempt(attemptId, record);
    },
  };
  return { seen, repository };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------
export async function runJobEvaluationForUser(
  userId: string,
  body: unknown,
  dependencies: JobEvaluationDependencies,
): Promise<JobEvaluationOutcome> {
  const now = dependencies.now || Date.now;
  const started = now();
  // Fixed once per request; Cycle 2 derives the same month from the same clock.
  const serverMonth = new Date(started).toISOString().slice(0, 7);

  if (typeof userId !== "string" || !userId) return fail("pipeline", "invalid_request");
  const request = parseJobEvaluationRequest(body, serverMonth);
  if (!request.ok) return fail("request", "invalid_request", { errors: request.errors });
  const { language, jobDescription, applicationForm } = request.value;

  const { repository } = dependencies;
  let configuration: JobEvaluationConfiguration;
  try {
    configuration = await bounded(repository.readConfiguration(), DEFAULT_JOB_EVALUATION_CONFIGURATION.supportOperationTimeoutMs);
  } catch {
    return fail("pipeline", "configuration_unavailable");
  }
  if (configuration.mode !== "on") return fail("pipeline", "disabled");
  const supportTimeout = configuration.supportOperationTimeoutMs;

  // Profile: loaded by the verified user id only.
  let storedProfile: unknown;
  try {
    storedProfile = await bounded(dependencies.evidenceMatching.repository.loadProfile(userId), supportTimeout);
  } catch {
    return fail("pipeline", "profile_unavailable");
  }
  if (storedProfile === null || storedProfile === undefined) {
    return fail("pipeline", "profile_incomplete", { errors: [{ path: "profile", code: "not_found" }] });
  }
  const profileErrors: InputError[] = [];
  const profile = readStoredProfile(storedProfile, profileErrors);
  if (!profile || profileErrors.length) {
    return fail("pipeline", "profile_incomplete", { errors: [{ path: "profile", code: "invalid_stored_profile" }], validationErrorCodes: uniqueCodes(profileErrors) });
  }
  if (!hasEvidenceFields(profile)) return fail("pipeline", "profile_incomplete", { errors: [{ path: "profile", code: "no_evidence_fields" }] });

  // Client-supplied cycle outputs are re-validated before quota or AI is spent.
  let suppliedRequirements: JobRequirementParseResult | null = null;
  let suppliedEvidence: CandidateEvidencePayload | null = null;
  if (request.value.requirementParseResult !== null) {
    const parsed = validateJobRequirementParseResult(request.value.requirementParseResult, jobDescription);
    if (!parsed.ok) return fail("request", "invalid_request", { errors: prefixed("requirementParseResult", parsed.errors) });
    if (!parsed.value.requirements.length) {
      return fail("request", "no_requirements", { errors: [{ path: "requirementParseResult.requirements", code: "empty" }] });
    }
    suppliedRequirements = parsed.value;
  }
  if (request.value.candidateEvidence !== null && suppliedRequirements) {
    const evidence = validateCandidateEvidenceSet(request.value.candidateEvidence.evidence, profile);
    if (!evidence.ok) return fail("request", "invalid_request", { errors: prefixed("candidateEvidence.evidence", evidence.errors) });
    const matches = validateRequirementMatchSet(request.value.candidateEvidence.matches, suppliedRequirements.requirements, evidence.value.evidence);
    if (!matches.ok) return fail("request", "invalid_request", { errors: prefixed("candidateEvidence.matches", matches.errors) });
    suppliedEvidence = { evidence: evidence.value, matches: matches.value };
  }

  const jobDescriptionSha256 = await sha256Hex(jobDescription);

  let evaluationId: string | null;
  try {
    evaluationId = await bounded(repository.reserveEvaluation(userId), supportTimeout);
  } catch {
    return fail("pipeline", "quota_unavailable");
  }
  if (!evaluationId) return fail("pipeline", "quota_exceeded");

  const jobParsing = observeJobParsing(dependencies.jobParsing.repository);
  const evidenceMatching = observeEvidenceMatching(dependencies.evidenceMatching.repository, storedProfile);
  const sources = {
    requirements: (suppliedRequirements ? "client_supplied" : "server_parsed") as RequirementsSource,
    evidence: (suppliedEvidence ? "client_supplied" : "server_matched") as EvidenceSource,
  };

  const complete = async (outcome: JobEvaluationOutcome, counts: { requirements: number | null; evidence: number | null }): Promise<boolean> => {
    const record: JobEvaluationRunRecord = {
      succeeded: outcome.ok,
      outcome: outcome.ok ? "succeeded" : outcome.reason,
      failedStage: outcome.ok ? null : outcome.stage,
      validationErrorCodes: outcome.ok ? [] : (outcome.validationErrorCodes ?? []).slice(0, 20),
      language,
      jobDescriptionSha256,
      requirementsSource: sources.requirements,
      evidenceSource: sources.evidence,
      jobRequirementParseAttemptId: jobParsing.seen.attemptId,
      evidenceMatchingAttemptId: evidenceMatching.seen.attemptId,
      requirementCount: counts.requirements,
      evidenceCount: counts.evidence,
      result: outcome.ok ? outcome.result : null,
      requirementParsingUsage: jobParsing.seen.record?.usage ?? null,
      evidenceMatchingUsage: evidenceMatching.seen.record?.usage ?? null,
      requirementParsingModel: jobParsing.seen.record?.providerModel ?? null,
      evidenceMatchingModel: evidenceMatching.seen.record?.providerModel ?? null,
      latencyMs: Math.max(0, now() - started),
    };
    try {
      await bounded(repository.completeEvaluation(evaluationId as string, record), supportTimeout);
      return true;
    } catch {
      return false; /* an unreleased reservation fails closed: it still counts toward the quota */
    }
  };

  // Step 1 — requirements.
  let requirementParseResult = suppliedRequirements;
  if (!requirementParseResult) {
    const parsed = await orchestrateJobRequirementParse(userId, buildJobParseInput({ jobDescription, language }), {
      repository: jobParsing.repository,
      provider: dependencies.jobParsing.provider,
      now,
    });
    if (!parsed.ok) {
      const failure = fail("requirements", parsed.reason, { validationErrorCodes: jobParsing.seen.record?.validationErrorCodes ?? [] });
      await complete(failure, { requirements: null, evidence: null });
      return failure;
    }
    if (!parsed.result.requirements.length) {
      const failure = fail("requirements", "no_requirements");
      await complete(failure, { requirements: 0, evidence: null });
      return failure;
    }
    requirementParseResult = parsed.result;
  }
  const requirementCount = requirementParseResult.requirements.length;

  // Step 2 — evidence and matches.
  let candidateEvidence = suppliedEvidence;
  if (!candidateEvidence) {
    const matched = await runEvidenceMatchingForUser(
      userId,
      { jobDescription, requirementParseResult, language },
      { repository: evidenceMatching.repository, provider: dependencies.evidenceMatching.provider, now },
    );
    if (!matched.ok) {
      const failure = fail("evidence", matched.reason, {
        validationErrorCodes: matched.validationErrorCodes ?? uniqueCodes(matched.errors ?? []),
      });
      await complete(failure, { requirements: requirementCount, evidence: null });
      return failure;
    }
    candidateEvidence = { evidence: matched.result.evidence, matches: matched.result.matches };
  }
  const evidenceCount = candidateEvidence.evidence.evidence.length;

  // Step 3 — deterministic evaluation (no AI). It re-validates everything again.
  const evaluated = evaluateDecision({
    language,
    jobDescription,
    requirementParseResult,
    profile,
    evidence: candidateEvidence.evidence,
    matches: candidateEvidence.matches,
    applicationForm,
  });
  if (!evaluated.ok) {
    // applicationForm is the only input not checked above, so its errors are the caller's.
    const failure = evaluated.reason === "invalid_application_form"
      ? fail("request", "invalid_request", { errors: evaluated.errors, validationErrorCodes: uniqueCodes(evaluated.errors) })
      : fail("evaluation", evaluated.reason, { validationErrorCodes: uniqueCodes(evaluated.errors) });
    await complete(failure, { requirements: requirementCount, evidence: evidenceCount });
    return failure;
  }

  const success: JobEvaluationSuccess = {
    ok: true,
    evaluationId,
    persisted: false,
    result: evaluated.result,
    requirementParseResult,
    candidateEvidence,
    sources,
  };
  success.persisted = await complete(success, { requirements: requirementCount, evidence: evidenceCount });
  return success;
}
