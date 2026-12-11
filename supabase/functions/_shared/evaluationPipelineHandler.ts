// HTTP layer for evaluate-job-fit, with dependencies injected so the auth,
// permission, size-limit, and error-mapping paths are unit-testable without Deno.

import {
  JOB_EVALUATION_MAX_REQUEST_BYTES,
  JobEvaluationFailure,
  JobEvaluationOutcome,
} from "./evaluationPipelineCore.ts";

export const JOB_EVALUATION_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export type JobEvaluationHandlerDependencies = {
  /** Returns the verified user id from the bearer token, or null. */
  authenticate(request: Request): Promise<string | null>;
  /** Server-side eligibility; never derived from the request body. */
  hasAccess(userId: string): Promise<boolean>;
  /** Runs the pipeline for the verified user id. */
  evaluate(userId: string, body: unknown): Promise<JobEvaluationOutcome>;
};

const reply = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...JOB_EVALUATION_CORS_HEADERS, "Content-Type": "application/json" } });

type FailureResponse = { status: number; error: string; retryable: boolean };

const UNAVAILABLE: FailureResponse = { status: 503, error: "job_evaluation_unavailable", retryable: true };

const FAILURE_RESPONSES: Partial<Record<JobEvaluationFailure["reason"], FailureResponse>> = {
  invalid_request: { status: 400, error: "invalid_request", retryable: false },
  profile_incomplete: { status: 422, error: "career_profile_incomplete", retryable: false },
  no_requirements: { status: 422, error: "no_requirements", retryable: false },
  no_assessable_requirements: { status: 422, error: "no_assessable_requirements", retryable: false },
  disabled: { status: 503, error: "job_evaluation_disabled", retryable: false },
  quota_exceeded: { status: 429, error: "job_evaluation_quota_exceeded", retryable: false },
  provider_timeout: { status: 504, error: "job_evaluation_timeout", retryable: true },
  evidence_timeout: { status: 504, error: "job_evaluation_timeout", retryable: true },
  matching_timeout: { status: 504, error: "job_evaluation_timeout", retryable: true },
  provider_unconfigured: { ...UNAVAILABLE, retryable: false },
  // Everything else (provider failures, malformed / unverified AI output, store
  // outages, an internal Cycle 3 rejection) is "unavailable": the details stay internal.
};

export function jobEvaluationFailureResponse(failure: JobEvaluationFailure): FailureResponse {
  // A Cycle 3 rejection of server-produced data is an internal fault, never the caller's.
  if (failure.stage === "evaluation" && failure.reason !== "no_assessable_requirements") return UNAVAILABLE;
  return FAILURE_RESPONSES[failure.reason] ?? UNAVAILABLE;
}

export function createJobEvaluationHandler(dependencies: JobEvaluationHandlerDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") return new Response("ok", { headers: JOB_EVALUATION_CORS_HEADERS });
    if (request.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405);

    try {
      const userId = await dependencies.authenticate(request);
      if (!userId) return reply({ ok: false, error: "unauthorized" }, 401);
      if (!(await dependencies.hasAccess(userId))) return reply({ ok: false, error: "job_analysis_access_denied" }, 403);

      const tooLarge = () => reply({ ok: false, error: "invalid_request", retryable: false, fieldErrors: [{ path: "$", code: "too_long" }] }, 400);
      const declaredLength = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(declaredLength) && declaredLength > JOB_EVALUATION_MAX_REQUEST_BYTES) return tooLarge();
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > JOB_EVALUATION_MAX_REQUEST_BYTES) return tooLarge();
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reply({ ok: false, error: "invalid_request", retryable: false, fieldErrors: [{ path: "$", code: "not_an_object" }] }, 400);
      }

      const outcome = await dependencies.evaluate(userId, body);
      if (outcome.ok) {
        return reply({
          ok: true,
          evaluationId: outcome.evaluationId,
          persisted: outcome.persisted,
          evaluation: outcome.result,
          requirementParseResult: outcome.requirementParseResult,
          candidateEvidence: outcome.candidateEvidence,
          sources: outcome.sources,
        });
      }
      const failure = jobEvaluationFailureResponse(outcome);
      return reply(
        {
          ok: false,
          error: failure.error,
          stage: outcome.stage,
          retryable: failure.retryable,
          // Field errors only describe the caller's own input; internal codes never leave the server.
          ...(outcome.errors && (outcome.stage === "request" || outcome.reason === "profile_incomplete") ? { fieldErrors: outcome.errors } : {}),
        },
        failure.status,
      );
    } catch {
      console.error("evaluate-job-fit unexpected failure");
      return reply({ ok: false, error: "job_evaluation_unavailable", retryable: true }, 500);
    }
  };
}
