// HTTP layer for parse-job-requirements, with its dependencies injected so the
// auth, permission, and error-mapping paths are unit-testable without Deno.

import { JobParseFailureReason, JobParseOutcome } from "./jobRequirementCore.ts";

export const JOB_PARSER_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// 20,000 Arabic characters are up to ~40 KB of UTF-8, plus JSON overhead.
export const JOB_PARSER_MAX_REQUEST_BYTES = 64 * 1024;

export type JobParserHandlerDependencies = {
  /** Returns the verified user id from the bearer token, or null. */
  authenticate(request: Request): Promise<string | null>;
  /** Server-side eligibility; never derived from the request body. */
  hasAccess(userId: string): Promise<boolean>;
  parse(userId: string, body: unknown): Promise<JobParseOutcome>;
};

const reply = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...JOB_PARSER_CORS_HEADERS, "Content-Type": "application/json" } });

const FAILURE_RESPONSES: Record<JobParseFailureReason, { status: number; error: string; retryable: boolean }> = {
  invalid_request: { status: 400, error: "invalid_request", retryable: false },
  disabled: { status: 503, error: "job_parser_disabled", retryable: false },
  quota_exceeded: { status: 429, error: "job_parser_quota_exceeded", retryable: false },
  provider_timeout: { status: 504, error: "job_parser_timeout", retryable: true },
  configuration_unavailable: { status: 503, error: "job_parser_unavailable", retryable: true },
  provider_unconfigured: { status: 503, error: "job_parser_unavailable", retryable: false },
  quota_unavailable: { status: 503, error: "job_parser_unavailable", retryable: true },
  provider_failure: { status: 503, error: "job_parser_unavailable", retryable: true },
  malformed_provider_response: { status: 503, error: "job_parser_unavailable", retryable: true },
  unverified_source_snippet: { status: 503, error: "job_parser_unavailable", retryable: true },
};

export function createJobParserHandler(dependencies: JobParserHandlerDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") return new Response("ok", { headers: JOB_PARSER_CORS_HEADERS });
    if (request.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405);

    try {
      const userId = await dependencies.authenticate(request);
      if (!userId) return reply({ ok: false, error: "unauthorized" }, 401);
      if (!(await dependencies.hasAccess(userId))) return reply({ ok: false, error: "job_analysis_access_denied" }, 403);

      const declaredLength = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(declaredLength) && declaredLength > JOB_PARSER_MAX_REQUEST_BYTES) {
        return reply({ ok: false, error: "invalid_request", fieldErrors: [{ path: "$", code: "too_long" }] }, 400);
      }
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > JOB_PARSER_MAX_REQUEST_BYTES) {
        return reply({ ok: false, error: "invalid_request", fieldErrors: [{ path: "$", code: "too_long" }] }, 400);
      }
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reply({ ok: false, error: "invalid_request", fieldErrors: [{ path: "$", code: "not_an_object" }] }, 400);
      }

      const outcome = await dependencies.parse(userId, body);
      if (outcome.ok) {
        return reply({ ok: true, contractVersion: outcome.result.contractVersion, requirements: outcome.result.requirements });
      }
      const failure = FAILURE_RESPONSES[outcome.reason];
      return reply(
        {
          ok: false,
          error: failure.error,
          retryable: failure.retryable,
          ...(outcome.inputErrors ? { fieldErrors: outcome.inputErrors } : {}),
        },
        failure.status,
      );
    } catch {
      console.error("parse-job-requirements unexpected failure");
      return reply({ ok: false, error: "job_parser_unavailable", retryable: true }, 500);
    }
  };
}
