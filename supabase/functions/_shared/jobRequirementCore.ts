// Job Requirement Parser — core logic (Cycle 1). No Supabase or provider code.
//
// Mirrors the semantic validation architecture: the orchestrator receives its
// repository (configuration + quota + telemetry) and provider as dependencies,
// bounds every external call with a timeout, and validates provider output
// against the Requirement Contract before anything is returned.
//
// Unlike semantic validation, a parse failure is NOT silent: the user asked for
// a result, so every failure returns an explicit reason the UI can show.

import {
  JOB_REQUIREMENT_CONTRACT_VERSION,
  JobRequirementParseResult,
  validateJobDescriptionInput,
  validateJobRequirementParseResult,
  ContractError,
} from "./jobRequirementContract.ts";

export type JobParseLanguage = "ar" | "en";

export type JobParseFailureReason =
  | "invalid_request"
  | "configuration_unavailable"
  | "disabled"
  | "provider_unconfigured"
  | "quota_unavailable"
  | "quota_exceeded"
  | "provider_timeout"
  | "provider_failure"
  | "malformed_provider_response"
  | "unverified_source_snippet";

export type JobParseConfiguration = {
  mode: "off" | "on";
  timeoutMs: number;
  supportOperationTimeoutMs: number;
  providerId: string;
  providerModel: string;
};

export const DEFAULT_JOB_PARSE_CONFIGURATION: JobParseConfiguration = {
  mode: "off",
  timeoutMs: 45_000,
  supportOperationTimeoutMs: 1_500,
  providerId: "openrouter_responses",
  providerModel: "openai/gpt-5-mini",
};

export type JobParseInput = { jobDescription: string; language: JobParseLanguage };

export type JobParseInputBuild =
  | { ok: true; input: JobParseInput }
  | { ok: false; errors: ContractError[] };

export type JobParseProviderRequest = JobParseInput & { providerId: string; providerModel: string };

/**
 * Token counts as the provider reports them. costUsd is the provider-reported
 * charge for the call (OpenRouter usage.cost), present only when the provider
 * returns one: it is the ACTUAL cost; token x list price is only an estimate.
 */
export type JobParseUsage = { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; costUsd?: number };

export type JobParseProviderResponse = {
  /** Raw provider output, already mapped to contract field names (camelCase). */
  result: unknown;
  usage?: Partial<JobParseUsage> | null;
  providerId?: string | null;
  model?: string | null;
};

export type JobParseProvider = {
  /** Cheap check before quota is reserved (e.g. missing API key). */
  preflight?(request: JobParseProviderRequest): JobParseFailureReason | null;
  parse(request: JobParseProviderRequest, signal: AbortSignal): Promise<JobParseProviderResponse>;
};

/** Telemetry only. Never contains the job description or extracted text. */
export type JobParseAttemptRecord = {
  succeeded: boolean;
  outcome: "succeeded" | JobParseFailureReason;
  validationErrorCodes: string[];
  requirementCount: number | null;
  jobDescriptionChars: number;
  latencyMs: number;
  usage: JobParseUsage | null;
  providerId: string | null;
  providerModel: string | null;
};

export type JobParseRepository = {
  readConfiguration(): Promise<JobParseConfiguration>;
  /** Returns an attempt id, or null when the user's quota is exhausted. */
  reserveParse(userId: string): Promise<string | null>;
  /** Completes the attempt once. Every attempt, failed ones included, counts toward the quota (quota hardening). */
  completeParse(attemptId: string, record: JobParseAttemptRecord): Promise<void>;
};

export type JobParseDependencies = {
  repository: JobParseRepository;
  provider: JobParseProvider;
  now?: () => number;
};

export type JobParseOutcome =
  | { ok: true; result: JobRequirementParseResult }
  | { ok: false; reason: JobParseFailureReason; inputErrors?: ContractError[] };

export class JobParseTechnicalFailure extends Error {
  /** Usage of a provider call that was answered (and billed) but then failed; null when unknown. */
  usage: Partial<JobParseUsage> | null = null;
  constructor(public readonly reason: JobParseFailureReason, public readonly validationErrorCodes: string[] = []) {
    super(reason);
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// ---------------------------------------------------------------------------
// Input builder: the request body is untrusted. Only known keys are accepted.
// ---------------------------------------------------------------------------
const INPUT_KEYS = new Set(["jobDescription", "language"]);

export function buildJobParseInput(body: unknown): JobParseInputBuild {
  if (!isObject(body)) return { ok: false, errors: [{ path: "$", code: "not_an_object" }] };
  const errors: ContractError[] = [];
  for (const key of Object.keys(body)) {
    if (!INPUT_KEYS.has(key)) errors.push({ path: key, code: "unknown_key" });
  }
  if (body.language !== "ar" && body.language !== "en") errors.push({ path: "language", code: "invalid_enum" });
  const description = validateJobDescriptionInput(body.jobDescription);
  if (!description.ok) errors.push(...description.errors);
  if (errors.length || !description.ok) return { ok: false, errors };
  return { ok: true, input: { jobDescription: description.value, language: body.language as JobParseLanguage } };
}

// ---------------------------------------------------------------------------
// Provider output: the server assigns ids and the contract version. A provider
// that supplies its own id, a score, or any other unknown key is rejected.
// ---------------------------------------------------------------------------
export function normalizeProviderResult(raw: unknown, jobDescription: string): JobRequirementParseResult {
  if (!isObject(raw) || !Array.isArray(raw.requirements) || Object.keys(raw).some((key) => key !== "requirements")) {
    throw new JobParseTechnicalFailure("malformed_provider_response", ["provider_shape"]);
  }
  if (raw.requirements.some((item) => isObject(item) && "id" in item)) {
    throw new JobParseTechnicalFailure("malformed_provider_response", ["provider_supplied_id"]);
  }
  const withIds = raw.requirements.map((item, index) => (isObject(item) ? { id: `req_${index + 1}`, ...item } : item));
  const validation = validateJobRequirementParseResult(
    { contractVersion: JOB_REQUIREMENT_CONTRACT_VERSION, requirements: withIds },
    jobDescription,
  );
  if (validation.ok) return validation.value;
  const codes = [...new Set(validation.errors.map((error) => error.code))].sort();
  // Only a pure snippet mismatch gets its own reason, so hallucination is measurable.
  const reason = codes.length === 1 && codes[0] === "snippet_not_in_source"
    ? "unverified_source_snippet"
    : "malformed_provider_response";
  throw new JobParseTechnicalFailure(reason, codes);
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------
function bounded<T>(promise: Promise<T>, timeoutMs: number, reason: JobParseFailureReason): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new JobParseTechnicalFailure(reason)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function safeUsage(value: Partial<JobParseUsage> | null | undefined): JobParseUsage | null {
  if (!value) return null;
  const count = (item: unknown) => (typeof item === "number" && Number.isInteger(item) && item >= 0 ? item : null);
  const cost = typeof value.costUsd === "number" && Number.isFinite(value.costUsd) && value.costUsd >= 0 ? value.costUsd : null;
  const usage: JobParseUsage = { inputTokens: count(value.inputTokens), outputTokens: count(value.outputTokens), totalTokens: count(value.totalTokens) };
  if (cost !== null) usage.costUsd = cost;
  return usage.inputTokens === null && usage.outputTokens === null && usage.totalTokens === null && cost === null ? null : usage;
}

async function callProvider(provider: JobParseProvider, request: JobParseProviderRequest, timeoutMs: number) {
  const controller = new AbortController();
  try {
    return await bounded(provider.parse(request, controller.signal), timeoutMs, "provider_timeout");
  } catch (error) {
    controller.abort();
    if (error instanceof JobParseTechnicalFailure) throw error;
    throw new JobParseTechnicalFailure("provider_failure");
  }
}

export async function orchestrateJobRequirementParse(
  userId: string,
  build: JobParseInputBuild,
  dependencies: JobParseDependencies,
): Promise<JobParseOutcome> {
  if (!build.ok) return { ok: false, reason: "invalid_request", inputErrors: build.errors };

  const now = dependencies.now || Date.now;
  const started = now();
  const supportTimeout = DEFAULT_JOB_PARSE_CONFIGURATION.supportOperationTimeoutMs;

  let config: JobParseConfiguration;
  try {
    config = await bounded(dependencies.repository.readConfiguration(), supportTimeout, "configuration_unavailable");
  } catch {
    return { ok: false, reason: "configuration_unavailable" };
  }
  if (config.mode !== "on") return { ok: false, reason: "disabled" };

  const request: JobParseProviderRequest = {
    ...build.input,
    providerId: config.providerId,
    providerModel: config.providerModel,
  };
  const provider = dependencies.provider;
  const preflight = provider.preflight?.(request);
  if (preflight) return { ok: false, reason: preflight };

  let attemptId: string | null;
  try {
    attemptId = await bounded(dependencies.repository.reserveParse(userId), config.supportOperationTimeoutMs, "quota_unavailable");
  } catch {
    return { ok: false, reason: "quota_unavailable" };
  }
  if (!attemptId) return { ok: false, reason: "quota_exceeded" };

  const complete = async (record: Omit<JobParseAttemptRecord, "latencyMs" | "jobDescriptionChars">) => {
    try {
      await bounded(
        dependencies.repository.completeParse(attemptId as string, {
          ...record,
          jobDescriptionChars: build.input.jobDescription.length,
          latencyMs: Math.max(0, now() - started),
        }),
        config.supportOperationTimeoutMs,
        "provider_failure",
      );
    } catch {
      /* telemetry is non-critical; an unreleased reservation fails closed */
    }
  };

  let response: JobParseProviderResponse | null = null;
  try {
    response = await callProvider(provider, request, config.timeoutMs);
    const result = normalizeProviderResult(response.result, build.input.jobDescription);
    await complete({
      succeeded: true,
      outcome: "succeeded",
      validationErrorCodes: [],
      requirementCount: result.requirements.length,
      usage: safeUsage(response.usage),
      providerId: response.providerId || config.providerId,
      providerModel: response.model || config.providerModel,
    });
    return { ok: true, result };
  } catch (error) {
    const failure = error instanceof JobParseTechnicalFailure ? error : new JobParseTechnicalFailure("provider_failure");
    // A call that was answered but rejected (malformed / invalid output) was still billed: keep its usage.
    const usage = safeUsage(response?.usage ?? failure.usage);
    const answered = response !== null || usage !== null;
    await complete({
      succeeded: false,
      outcome: failure.reason,
      validationErrorCodes: failure.validationErrorCodes,
      requirementCount: null,
      usage,
      providerId: answered ? response?.providerId || config.providerId : null,
      providerModel: answered ? response?.model || config.providerModel : null,
    });
    return { ok: false, reason: failure.reason };
  }
}
