// Unified job evaluation pipeline — core orchestration (Backend Integration Phase).
// No Supabase or provider code: every dependency is injected.
//
// One request, three cycles, each validated by its own contract:
//   1. Requirements (Cycle 1): parsed by the AI provider, resumed from this
//      run's server-side checkpoint, or replayed by the client WITH a valid
//      server signature.
//   2. Evidence + matches (Cycle 2): same three sources, the replay signature
//      also bound to the requirement set and the career profile.
//   3. Evaluation (Cycle 3): the deterministic evaluateDecision. No AI.
//
// Rules this module enforces:
// - Identity comes only from the verified user id. The profile is loaded by that
//   id; the body can never carry a profile, a user id, or any unknown key.
// - Replayed Cycle 1 / 2 payloads must carry the server's HMAC signature, bound
//   to this user, this posting, and (for evidence) these requirements and this
//   profile. Unsigned or altered payloads are rejected before any quota is used.
// - Idempotency: every request has a deterministic key (user, posting, profile,
//   language, form, application window, replayed payloads, policy, optional
//   client idempotencyKey).
//   A completed run for that key is returned as stored: no quota, no AI. An
//   interrupted ON run is resumed from its checkpoints: no new charge, and no
//   completed AI step runs again. A lease token stops two requests from
//   working on the same run at once.
// - Quota: charged once per run, atomically, inside PostgreSQL
//   (begin_job_evaluation for ON, begin_test_job_evaluation for TEST).
//   TEST uses a separate lifetime cap and never resumes paid work.
//   AI attempts inside a run are registered under the run (capped per run) and
//   do not draw on the standalone Cycle 1 / 2 quotas.
// - Persistence is strict: a checkpoint or completion the database does not
//   confirm is a hard failure, never a silent success.
// - Every failure is an explicit { stage, reason }; nothing throws out of here.
// - Data minimization is inherited: Cycle 1 sends only the posting, Cycle 2 only
//   the four evidence fields. Name, email, phone, and target roles never leave.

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
import {
  APPLICATION_WINDOW_MAX_DAYS,
  EVALUATION_DECISION_CONTRACT_VERSION,
  EVALUATION_POLICY,
  EvaluationDecisionResult,
  EvaluationErrorCode,
} from "./evaluationDecisionContract.ts";
import { isYearMonth } from "./evidencePeriods.ts";
import {
  ReplaySigner,
  canonicalSha256,
  evidenceReplayMaterial,
  requirementsReplayMaterial,
  sha256Hex,
} from "./evaluationReplaySignature.ts";

export { sha256Hex } from "./evaluationReplaySignature.ts";

export type JobEvaluationLanguage = "ar" | "en";

/** Where a failure happened. "request" failures are the caller's to fix. */
export type JobEvaluationStage = "request" | "pipeline" | "requirements" | "evidence" | "evaluation";

export type JobEvaluationFailureReason =
  | "invalid_request"
  | "profile_incomplete"
  | "profile_unavailable"
  | "configuration_unavailable"
  | "signing_unconfigured"
  | "disabled"
  | "quota_unavailable"
  | "quota_exceeded"
  | "in_progress"
  | "lease_lost"
  | "cycle_attempts_exhausted"
  | "persistence_failed"
  | JobParseFailureReason
  | EvidenceMatchingFailureReason
  | EvaluationErrorCode;

/** Runtime settings only. Daily limits are NOT here: PostgreSQL owns and enforces them. */
export type JobEvaluationConfiguration = {
  mode: "off" | "on" | "test";
  supportOperationTimeoutMs: number;
};

export const DEFAULT_JOB_EVALUATION_CONFIGURATION: JobEvaluationConfiguration = {
  mode: "off",
  supportOperationTimeoutMs: 1_500,
};

/** 20,000-char posting (~40 KB Arabic UTF-8) + requirements + evidence + matches + signatures. */
export const JOB_EVALUATION_MAX_REQUEST_BYTES = 256 * 1024;

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export type JobEvaluationUsage = JobParseUsage;
export type RequirementsSource = "server_parsed" | "signed_replay";
export type EvidenceSource = "server_matched" | "signed_replay";
export type CycleStep = "requirements" | "evidence";

export type BeginEvaluationResult =
  | { state: "disabled" }
  | { state: "quota_exceeded" }
  /** Another request holds this run's lease. */
  | { state: "in_progress" }
  | { state: "completed"; evaluationId: string; result: unknown; requirementsCheckpoint: unknown; evidenceCheckpoint: unknown }
  /** started: a new charge was taken. resumed: an interrupted run, no new charge. */
  | { state: "started" | "resumed"; evaluationId: string; leaseToken: string; requirementsCheckpoint: unknown | null; evidenceCheckpoint: unknown | null };

export type CycleAttemptReservation =
  | { state: "reserved"; attemptId: string }
  /** This run already used its allowed AI attempts for the step. */
  | { state: "exhausted" }
  | { state: "lease_lost" };

export type JobEvaluationCheckpoint = {
  step: CycleStep;
  payload: JobRequirementParseResult | CandidateEvidencePayload;
  source: RequirementsSource | EvidenceSource;
  attemptId: string | null;
  usage: JobEvaluationUsage | null;
  providerModel: string | null;
};

/** Final state of a run. "interrupted" keeps the charge and checkpoints so a retry resumes. */
export type JobEvaluationRunRecord = {
  status: "succeeded" | "failed" | "interrupted";
  outcome: "succeeded" | JobEvaluationFailureReason;
  failedStage: JobEvaluationStage | null;
  validationErrorCodes: string[];
  language: JobEvaluationLanguage;
  jobDescriptionSha256: string;
  requirementsSource: RequirementsSource | null;
  evidenceSource: EvidenceSource | null;
  requirementCount: number | null;
  evidenceCount: number | null;
  result: EvaluationDecisionResult | null;
  latencyMs: number;
};

export type JobEvaluationRepository = {
  readConfiguration(): Promise<JobEvaluationConfiguration>;
  /** Atomic: finds / resumes / creates the run for (user, requestKey) and charges quota at most once. */
  beginEvaluation(userId: string, requestKey: string, test: boolean): Promise<BeginEvaluationResult>;
  /** Registers one AI attempt (a Cycle 1 / 2 attempt row) under the run, within the per-run cap. */
  reserveCycleAttempt(evaluationId: string, leaseToken: string, step: CycleStep, test: boolean): Promise<CycleAttemptReservation>;
  authorizeTestMatching(evaluationId: string, leaseToken: string): Promise<boolean>;
  /** True only when the database confirmed the write. */
  saveCheckpoint(evaluationId: string, leaseToken: string, checkpoint: JobEvaluationCheckpoint): Promise<boolean>;
  /** True only when the database confirmed the write. */
  completeEvaluation(evaluationId: string, leaseToken: string, record: JobEvaluationRunRecord): Promise<boolean>;
};

type EvaluationCycles = {
  jobParsing: { repository: JobParseRepository; provider: JobParseProvider };
  evidenceMatching: { repository: EvidenceMatchingRepository; provider: EvidenceMatchingProvider };
};

export type JobEvaluationDependencies = {
  repository: JobEvaluationRepository;
  /** Null when JOB_EVALUATION_SIGNING_KEY is missing: the pipeline then fails closed. */
  signer: ReplaySigner | null;
  now?: () => number;
} & (EvaluationCycles | { cyclesForMode(mode: "on" | "test"): EvaluationCycles | null });

export type CandidateEvidencePayload = { evidence: CandidateEvidenceSet; matches: RequirementMatchSet };

export type JobEvaluationSuccess = {
  ok: true;
  evaluationId: string;
  /** True when a completed run was returned as stored (no quota, no AI). */
  idempotentReplay: boolean;
  result: EvaluationDecisionResult;
  /** Returned with signatures so the client can re-evaluate later without new AI calls. */
  requirementParseResult: JobRequirementParseResult;
  requirementParseResultSignature: string;
  candidateEvidence: CandidateEvidencePayload;
  candidateEvidenceSignature: string;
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

// ---------------------------------------------------------------------------
// Failure classification: HTTP mapping, and whether a run may be resumed.
// ---------------------------------------------------------------------------
export type FailureResponse = { status: number; error: string; retryable: boolean };

const UNAVAILABLE: FailureResponse = { status: 503, error: "job_evaluation_unavailable", retryable: true };

const FAILURE_RESPONSES: Partial<Record<JobEvaluationFailureReason, FailureResponse>> = {
  invalid_request: { status: 400, error: "invalid_request", retryable: false },
  profile_incomplete: { status: 422, error: "career_profile_incomplete", retryable: false },
  no_requirements: { status: 422, error: "no_requirements", retryable: false },
  no_assessable_requirements: { status: 422, error: "no_assessable_requirements", retryable: false },
  disabled: { status: 503, error: "job_evaluation_disabled", retryable: false },
  quota_exceeded: { status: 429, error: "job_evaluation_quota_exceeded", retryable: false },
  cycle_attempts_exhausted: { status: 429, error: "job_evaluation_attempts_exhausted", retryable: false },
  in_progress: { status: 409, error: "job_evaluation_in_progress", retryable: true },
  lease_lost: { status: 409, error: "job_evaluation_in_progress", retryable: true },
  provider_timeout: { status: 504, error: "job_evaluation_timeout", retryable: true },
  evidence_timeout: { status: 504, error: "job_evaluation_timeout", retryable: true },
  matching_timeout: { status: 504, error: "job_evaluation_timeout", retryable: true },
  provider_unconfigured: { ...UNAVAILABLE, retryable: false },
  signing_unconfigured: { ...UNAVAILABLE, retryable: false },
  // Everything else (provider failures, malformed / unverified AI output, store
  // outages, an internal Cycle 3 rejection) is "unavailable": details stay internal.
};

export function jobEvaluationFailureResponse(failure: Pick<JobEvaluationFailure, "stage" | "reason">): FailureResponse {
  // Cycle 3 is deterministic: rejecting server-produced data is an internal fault, and retrying cannot fix it.
  if (failure.stage === "evaluation" && failure.reason !== "no_assessable_requirements") return { ...UNAVAILABLE, retryable: false };
  return FAILURE_RESPONSES[failure.reason] ?? UNAVAILABLE;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Request: untrusted. Only known keys; the profile is never accepted from it.
// ---------------------------------------------------------------------------
const REQUEST_KEYS = new Set([
  "language",
  "jobDescription",
  "requirementParseResult",
  "requirementParseResultSignature",
  "candidateEvidence",
  "candidateEvidenceSignature",
  "applicationForm",
  "applicationWindowDays",
  "idempotencyKey",
]);
const CANDIDATE_EVIDENCE_KEYS = ["evidence", "matches"];

type ParsedRequest = {
  language: JobEvaluationLanguage;
  jobDescription: string;
  requirementParseResult: { payload: unknown; signature: unknown } | null;
  candidateEvidence: { payload: { evidence: unknown; matches: unknown }; signature: unknown } | null;
  applicationForm: unknown;
  /** Whole days until the posting closes, computed by the client; null when not given. */
  applicationWindowDays: number | null;
  idempotencyKey: string | null;
};

export function parseJobEvaluationRequest(body: unknown, serverMonth: string): { ok: true; value: ParsedRequest } | { ok: false; errors: InputError[] } {
  if (!isObject(body)) return { ok: false, errors: [{ path: "$", code: "not_an_object" }] };
  const errors: InputError[] = [];
  for (const key of Object.keys(body)) if (!REQUEST_KEYS.has(key)) errors.push({ path: key, code: "unknown_key" });
  if (body.language !== "ar" && body.language !== "en") errors.push({ path: "language", code: "invalid_enum" });
  const description = validateJobDescriptionInput(body.jobDescription);
  if (!description.ok) errors.push(...description.errors);

  const present = (value: unknown) => value !== undefined && value !== null;
  if (present(body.idempotencyKey) && (typeof body.idempotencyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(body.idempotencyKey))) {
    errors.push({ path: "idempotencyKey", code: "invalid_format" });
  }
  // Checked here, before any AI call: an invalid window must never cost quota.
  if (present(body.applicationWindowDays)) {
    const days = body.applicationWindowDays;
    if (typeof days !== "number" || !Number.isInteger(days)) errors.push({ path: "applicationWindowDays", code: "wrong_type" });
    else if (days < 0 || days > APPLICATION_WINDOW_MAX_DAYS) errors.push({ path: "applicationWindowDays", code: "out_of_range" });
  }

  const hasRequirements = present(body.requirementParseResult);
  if (hasRequirements && !present(body.requirementParseResultSignature)) errors.push({ path: "requirementParseResultSignature", code: "missing_signature" });
  if (!hasRequirements && present(body.requirementParseResultSignature)) errors.push({ path: "requirementParseResultSignature", code: "unexpected_signature" });

  let candidateEvidence: ParsedRequest["candidateEvidence"] = null;
  if (present(body.candidateEvidence)) {
    const supplied = body.candidateEvidence;
    if (!present(body.candidateEvidenceSignature)) errors.push({ path: "candidateEvidenceSignature", code: "missing_signature" });
    if (!isObject(supplied)) {
      errors.push({ path: "candidateEvidence", code: "not_an_object" });
    } else {
      for (const key of Object.keys(supplied)) if (!CANDIDATE_EVIDENCE_KEYS.includes(key)) errors.push({ path: `candidateEvidence.${key}`, code: "unknown_key" });
      // Matches cite requirement ids, so they are only meaningful with the requirements they were made for.
      if (!hasRequirements) errors.push({ path: "candidateEvidence", code: "requires_requirement_parse_result" });
      // "present" may never resolve past the server's month: that would inflate verified years.
      const asOf = isObject(supplied.evidence) ? supplied.evidence.asOf : undefined;
      if (isYearMonth(asOf) && asOf > serverMonth) errors.push({ path: "candidateEvidence.evidence.asOf", code: "as_of_in_future" });
      candidateEvidence = { payload: { evidence: supplied.evidence, matches: supplied.matches }, signature: body.candidateEvidenceSignature };
    }
  } else if (present(body.candidateEvidenceSignature)) {
    errors.push({ path: "candidateEvidenceSignature", code: "unexpected_signature" });
  }
  if (errors.length || !description.ok) return { ok: false, errors };
  return {
    ok: true,
    value: {
      language: body.language as JobEvaluationLanguage,
      jobDescription: description.value,
      requirementParseResult: hasRequirements ? { payload: body.requirementParseResult, signature: body.requirementParseResultSignature } : null,
      candidateEvidence,
      applicationForm: body.applicationForm ?? null,
      applicationWindowDays: present(body.applicationWindowDays) ? (body.applicationWindowDays as number) : null,
      idempotencyKey: present(body.idempotencyKey) ? (body.idempotencyKey as string) : null,
    },
  };
}

function hasEvidenceFields(profile: CandidateProfile): boolean {
  // Listed languages alone are not enough to evaluate a profile.
  return EVIDENCE_SOURCE_FIELDS.some((field) => field !== "languages" && profile[field].length > 0);
}

/** Deterministic per-request key: same inputs (and same optional idempotencyKey) -> same run. */
export async function jobEvaluationRequestKey(parts: {
  userId: string;
  jobDescriptionSha256: string;
  language: JobEvaluationLanguage;
  profileSha256: string;
  applicationForm: unknown;
  applicationWindowDays: number | null;
  replayedRequirementsSha256: string | null;
  replayedEvidenceSha256: string | null;
  idempotencyKey: string | null;
}): Promise<string> {
  return canonicalSha256({
    v: 1,
    ...parts,
    contractVersion: EVALUATION_DECISION_CONTRACT_VERSION,
    policyVersion: EVALUATION_POLICY.version,
  });
}

// ---------------------------------------------------------------------------
// Cycle repositories as seen from inside a run: AI attempts are registered
// under the run (one quota), telemetry still goes to the cycle's attempt row.
// ---------------------------------------------------------------------------
type RunContext = { repository: JobEvaluationRepository; evaluationId: string; leaseToken: string; timeoutMs: number; test: boolean };
type ReservationSeen = { attemptId: string | null; refusal: "exhausted" | "lease_lost" | null };

async function reserveUnderRun(run: RunContext, step: CycleStep, seen: ReservationSeen): Promise<string | null> {
  const reservation = await bounded(run.repository.reserveCycleAttempt(run.evaluationId, run.leaseToken, step, run.test), run.timeoutMs);
  if (reservation.state === "reserved") {
    seen.attemptId = reservation.attemptId;
    return reservation.attemptId;
  }
  seen.refusal = reservation.state;
  return null;
}

function jobParsingUnderRun(inner: JobParseRepository, run: RunContext) {
  const seen: ReservationSeen & { record: JobParseAttemptRecord | null } = { attemptId: null, refusal: null, record: null };
  const repository: JobParseRepository = {
    readConfiguration: () => inner.readConfiguration(),
    reserveParse: () => reserveUnderRun(run, "requirements", seen),
    completeParse(attemptId, record) {
      seen.record = record;
      return inner.completeParse(attemptId, record);
    },
  };
  return { seen, repository };
}

function evidenceMatchingUnderRun(inner: EvidenceMatchingRepository, run: RunContext, storedProfile: unknown) {
  const seen: ReservationSeen & { record: EvidenceMatchingAttemptRecord | null } = { attemptId: null, refusal: null, record: null };
  const repository: EvidenceMatchingRepository = {
    readConfiguration: () => inner.readConfiguration(),
    // The profile the pipeline already loaded and checked: one consistent snapshot, one read.
    loadProfile: async () => storedProfile,
    reserveAttempt: () => reserveUnderRun(run, "evidence", seen),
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

  const { repository, signer } = dependencies;
  let configuration: JobEvaluationConfiguration;
  try {
    configuration = await bounded(repository.readConfiguration(), DEFAULT_JOB_EVALUATION_CONFIGURATION.supportOperationTimeoutMs);
  } catch {
    return fail("pipeline", "configuration_unavailable");
  }
  if (configuration.mode !== "on" && configuration.mode !== "test") return fail("pipeline", "disabled");
  // Without the signing key nothing returned could be replayed safely: fail closed.
  if (!signer) return fail("pipeline", "signing_unconfigured");
  const test = configuration.mode === "test";
  const cycles = "cyclesForMode" in dependencies
    ? dependencies.cyclesForMode(configuration.mode)
    : test ? null : dependencies;
  if (!cycles) return fail("pipeline", "provider_unconfigured");
  const supportTimeout = configuration.supportOperationTimeoutMs;

  // Profile: loaded by the verified user id only.
  let storedProfile: unknown;
  try {
    storedProfile = await bounded(cycles.evidenceMatching.repository.loadProfile(userId), supportTimeout);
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

  const jobDescriptionSha256 = await sha256Hex(jobDescription);
  const profileSha256 = await canonicalSha256(profile);

  // Replayed cycle outputs: contract re-validation, then the server signature.
  let replayedRequirements: JobRequirementParseResult | null = null;
  let replayedEvidence: CandidateEvidencePayload | null = null;
  if (request.value.requirementParseResult) {
    const parsed = validateJobRequirementParseResult(request.value.requirementParseResult.payload, jobDescription);
    if (!parsed.ok) return fail("request", "invalid_request", { errors: prefixed("requirementParseResult", parsed.errors) });
    if (!parsed.value.requirements.length) {
      return fail("request", "no_requirements", { errors: [{ path: "requirementParseResult.requirements", code: "empty" }] });
    }
    const material = await requirementsReplayMaterial({ test, userId, jobDescriptionSha256, requirementParseResult: parsed.value });
    if (!(await signer.verify(material, request.value.requirementParseResult.signature))) {
      return fail("request", "invalid_request", { errors: [{ path: "requirementParseResultSignature", code: "invalid_signature" }] });
    }
    replayedRequirements = parsed.value;
  }
  if (request.value.candidateEvidence && replayedRequirements) {
    const { payload, signature } = request.value.candidateEvidence;
    const evidence = validateCandidateEvidenceSet(payload.evidence, profile);
    if (!evidence.ok) return fail("request", "invalid_request", { errors: prefixed("candidateEvidence.evidence", evidence.errors) });
    const matches = validateRequirementMatchSet(payload.matches, replayedRequirements.requirements, evidence.value.evidence);
    if (!matches.ok) return fail("request", "invalid_request", { errors: prefixed("candidateEvidence.matches", matches.errors) });
    const candidateEvidence = { evidence: evidence.value, matches: matches.value };
    const material = await evidenceReplayMaterial({ test, userId, jobDescriptionSha256, requirementParseResult: replayedRequirements, profileSha256, candidateEvidence });
    if (!(await signer.verify(material, signature))) {
      return fail("request", "invalid_request", { errors: [{ path: "candidateEvidenceSignature", code: "invalid_signature" }] });
    }
    replayedEvidence = candidateEvidence;
  }

  const requestKey = await jobEvaluationRequestKey({
    userId,
    jobDescriptionSha256,
    language,
    profileSha256,
    applicationForm,
    applicationWindowDays: request.value.applicationWindowDays,
    replayedRequirementsSha256: replayedRequirements ? await canonicalSha256(replayedRequirements) : null,
    replayedEvidenceSha256: replayedEvidence ? await canonicalSha256(replayedEvidence) : null,
    idempotencyKey: request.value.idempotencyKey,
  });

  const signRequirements = async (payload: JobRequirementParseResult) =>
    signer.sign(await requirementsReplayMaterial({ test, userId, jobDescriptionSha256, requirementParseResult: payload }));
  const signEvidence = async (requirements: JobRequirementParseResult, payload: CandidateEvidencePayload) =>
    signer.sign(await evidenceReplayMaterial({ test, userId, jobDescriptionSha256, requirementParseResult: requirements, profileSha256, candidateEvidence: payload }));

  // Validates a stored (server-written) checkpoint before it is trusted again.
  const checkpointRequirements = (value: unknown): JobRequirementParseResult | null => {
    if (value === null || value === undefined) return null;
    const parsed = validateJobRequirementParseResult(value, jobDescription);
    return parsed.ok && parsed.value.requirements.length ? parsed.value : null;
  };
  const checkpointEvidence = (value: unknown, requirements: JobRequirementParseResult): CandidateEvidencePayload | null => {
    if (!isObject(value)) return null;
    const evidence = validateCandidateEvidenceSet(value.evidence, profile);
    if (!evidence.ok || evidence.value.asOf > serverMonth) return null;
    const matches = validateRequirementMatchSet(value.matches, requirements.requirements, evidence.value.evidence);
    return matches.ok ? { evidence: evidence.value, matches: matches.value } : null;
  };

  let begin: BeginEvaluationResult;
  try {
    begin = await bounded(repository.beginEvaluation(userId, requestKey, test), supportTimeout);
  } catch {
    return fail("pipeline", "quota_unavailable");
  }
  if (begin.state === "disabled") return fail("pipeline", "disabled");
  if (begin.state === "quota_exceeded") return fail("pipeline", "quota_exceeded");
  if (begin.state === "in_progress") return fail("pipeline", "in_progress");

  if (begin.state === "completed") {
    // Idempotent replay of a finished run: the stored result, no quota, no AI.
    const requirements = checkpointRequirements(begin.requirementsCheckpoint);
    const evidence = requirements ? checkpointEvidence(begin.evidenceCheckpoint, requirements) : null;
    if (!requirements || !evidence || !isObject(begin.result) || begin.result.contractVersion !== EVALUATION_DECISION_CONTRACT_VERSION) {
      return fail("pipeline", "persistence_failed", { validationErrorCodes: ["stored_run_unreadable"] });
    }
    return {
      ok: true,
      evaluationId: begin.evaluationId,
      idempotentReplay: true,
      result: begin.result as EvaluationDecisionResult,
      requirementParseResult: requirements,
      requirementParseResultSignature: await signRequirements(requirements),
      candidateEvidence: evidence,
      candidateEvidenceSignature: await signEvidence(requirements, evidence),
      sources: { requirements: replayedRequirements ? "signed_replay" : "server_parsed", evidence: replayedEvidence ? "signed_replay" : "server_matched" },
    };
  }

  // TEST has no paid resume path, even if a write or provider response was lost.
  if (test && begin.state !== "started") return fail("pipeline", "quota_exceeded");
  const run: RunContext = { repository, evaluationId: begin.evaluationId, leaseToken: begin.leaseToken, timeoutMs: supportTimeout, test };
  const sources: { requirements: RequirementsSource | null; evidence: EvidenceSource | null } = { requirements: null, evidence: null };
  let requirementCount: number | null = null;
  let evidenceCount: number | null = null;

  const complete = async (record: Omit<JobEvaluationRunRecord, "language" | "jobDescriptionSha256" | "requirementsSource" | "evidenceSource" | "requirementCount" | "evidenceCount" | "latencyMs">) => {
    try {
      return await bounded(
        repository.completeEvaluation(run.evaluationId, run.leaseToken, {
          ...record,
          language,
          jobDescriptionSha256,
          requirementsSource: sources.requirements,
          evidenceSource: sources.evidence,
          requirementCount,
          evidenceCount,
          latencyMs: Math.max(0, now() - started),
        }),
        supportTimeout,
      );
    } catch {
      return false;
    }
  };
  // Only ON resumes interrupted runs. SQL never refunds TEST or paid attempts.
  // A lost lease belongs to another request.
  const stop = async (failure: JobEvaluationFailure): Promise<JobEvaluationFailure> => {
    if (failure.reason !== "lease_lost") {
      await complete({
        status: !test && jobEvaluationFailureResponse(failure).retryable ? "interrupted" : "failed",
        outcome: failure.reason,
        failedStage: failure.stage,
        validationErrorCodes: (failure.validationErrorCodes ?? []).slice(0, 20),
        result: null,
      });
    }
    return failure;
  };
  const checkpoint = async (value: JobEvaluationCheckpoint): Promise<boolean> => {
    try {
      return await bounded(repository.saveCheckpoint(run.evaluationId, run.leaseToken, value), supportTimeout);
    } catch {
      return false;
    }
  };
  const cycleRefusal = (stage: CycleStep, refusal: ReservationSeen["refusal"]): JobEvaluationFailure | null =>
    refusal === "exhausted" ? fail(stage, "cycle_attempts_exhausted") : refusal === "lease_lost" ? fail(stage, "lease_lost") : null;

  // Step 1 — requirements: replay, checkpoint, or Cycle 1.
  let requirementParseResult = replayedRequirements;
  if (requirementParseResult) {
    sources.requirements = "signed_replay";
  } else {
    requirementParseResult = checkpointRequirements(begin.requirementsCheckpoint);
    sources.requirements = "server_parsed";
  }
  const requirementsFromCheckpoint = !replayedRequirements && requirementParseResult !== null;
  if (!requirementParseResult) {
    const cycle = jobParsingUnderRun(cycles.jobParsing.repository, run);
    const parsed = await orchestrateJobRequirementParse(userId, buildJobParseInput({ jobDescription, language }), {
      repository: cycle.repository,
      provider: cycles.jobParsing.provider,
      now,
    });
    if (!parsed.ok) {
      const refusal = parsed.reason === "quota_exceeded" ? cycleRefusal("requirements", cycle.seen.refusal) : null;
      return stop(refusal ?? fail("requirements", parsed.reason, { validationErrorCodes: cycle.seen.record?.validationErrorCodes ?? [] }));
    }
    if (!parsed.result.requirements.length) return stop(fail("requirements", "no_requirements"));
    requirementParseResult = parsed.result;
    const saved = await checkpoint({
      step: "requirements",
      payload: requirementParseResult,
      source: "server_parsed",
      attemptId: cycle.seen.attemptId,
      usage: cycle.seen.record?.usage ?? null,
      providerModel: cycle.seen.record?.providerModel ?? null,
    });
    if (!saved) return stop(fail("pipeline", "persistence_failed"));
  } else if (!requirementsFromCheckpoint) {
    if (!(await checkpoint({ step: "requirements", payload: requirementParseResult, source: "signed_replay", attemptId: null, usage: null, providerModel: null }))) {
      return stop(fail("pipeline", "persistence_failed"));
    }
  }
  requirementCount = requirementParseResult.requirements.length;

  // Step 2 — evidence and matches: replay, checkpoint, or Cycle 2.
  let candidateEvidence = replayedEvidence;
  if (candidateEvidence) {
    sources.evidence = "signed_replay";
  } else {
    // A checkpoint is only valid for the requirement set it was matched against.
    candidateEvidence = requirementsFromCheckpoint ? checkpointEvidence(begin.evidenceCheckpoint, requirementParseResult) : null;
    sources.evidence = "server_matched";
  }
  const evidenceFromCheckpoint = !replayedEvidence && candidateEvidence !== null;
  if (!candidateEvidence) {
    const cycle = evidenceMatchingUnderRun(cycles.evidenceMatching.repository, run, storedProfile);
    const inner = cycles.evidenceMatching.provider;
    // One telemetry row covers two paid calls. Recheck expiry, grant, mode and
    // lease after extraction, inside the existing matching timeout.
    const provider: EvidenceMatchingProvider = !test ? inner : {
      ...inner,
      async matchRequirements(request, signal) {
        const allowed = await bounded(repository.authorizeTestMatching(run.evaluationId, run.leaseToken), supportTimeout);
        if (allowed !== true || signal.aborted) throw new Error("Test matching unavailable");
        return inner.matchRequirements(request, signal);
      },
    };
    const matched = await runEvidenceMatchingForUser(
      userId,
      { jobDescription, requirementParseResult, language },
      { repository: cycle.repository, provider, now },
    );
    if (!matched.ok) {
      const refusal = matched.reason === "quota_exceeded" ? cycleRefusal("evidence", cycle.seen.refusal) : null;
      return stop(refusal ?? fail("evidence", matched.reason, {
        validationErrorCodes: matched.validationErrorCodes ?? uniqueCodes(matched.errors ?? []),
      }));
    }
    candidateEvidence = { evidence: matched.result.evidence, matches: matched.result.matches };
    const saved = await checkpoint({
      step: "evidence",
      payload: candidateEvidence,
      source: "server_matched",
      attemptId: cycle.seen.attemptId,
      usage: cycle.seen.record?.usage ?? null,
      providerModel: cycle.seen.record?.providerModel ?? null,
    });
    if (!saved) return stop(fail("pipeline", "persistence_failed"));
  } else if (!evidenceFromCheckpoint) {
    if (!(await checkpoint({ step: "evidence", payload: candidateEvidence, source: "signed_replay", attemptId: null, usage: null, providerModel: null }))) {
      return stop(fail("pipeline", "persistence_failed"));
    }
  }
  evidenceCount = candidateEvidence.evidence.evidence.length;

  // Step 3 — deterministic evaluation (no AI). It re-validates everything again.
  const evaluated = evaluateDecision({
    language,
    jobDescription,
    requirementParseResult,
    profile,
    evidence: candidateEvidence.evidence,
    matches: candidateEvidence.matches,
    applicationForm,
    applicationWindowDays: request.value.applicationWindowDays,
  });
  if (!evaluated.ok) {
    // applicationForm is the only input not checked above, so its errors are the caller's.
    return stop(evaluated.reason === "invalid_application_form"
      ? fail("request", "invalid_request", { errors: evaluated.errors, validationErrorCodes: uniqueCodes(evaluated.errors) })
      : fail("evaluation", evaluated.reason, { validationErrorCodes: uniqueCodes(evaluated.errors) }));
  }

  const persisted = await complete({ status: "succeeded", outcome: "succeeded", failedStage: null, validationErrorCodes: [], result: evaluated.result });
  // Not confirmed by the database: a hard failure. The run keeps its charge and
  // both checkpoints, so a retry (after the lease) finishes with zero AI calls.
  if (!persisted) return fail("pipeline", "persistence_failed");

  return {
    ok: true,
    evaluationId: run.evaluationId,
    idempotentReplay: false,
    result: evaluated.result,
    requirementParseResult,
    requirementParseResultSignature: await signRequirements(requirementParseResult),
    candidateEvidence,
    candidateEvidenceSignature: await signEvidence(requirementParseResult, candidateEvidence),
    sources: { requirements: sources.requirements, evidence: sources.evidence as EvidenceSource },
  };
}
