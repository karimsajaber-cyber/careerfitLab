// HTTP layer for evaluate-job-fit, with dependencies injected so the auth,
// permission, size-limit, and error-mapping paths are unit-testable without Deno.

import {
  JOB_EVALUATION_MAX_REQUEST_BYTES,
  JobEvaluationOutcome,
  jobEvaluationFailureResponse,
} from "./evaluationPipelineCore.ts";

export { jobEvaluationFailureResponse } from "./evaluationPipelineCore.ts";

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
          idempotentReplay: outcome.idempotentReplay,
          evaluation: outcome.result,
          requirementParseResult: outcome.requirementParseResult,
          requirementParseResultSignature: outcome.requirementParseResultSignature,
          candidateEvidence: outcome.candidateEvidence,
          candidateEvidenceSignature: outcome.candidateEvidenceSignature,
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
