// HTTP layer for match-candidate-evidence, with dependencies injected so the
// auth, permission, and error-mapping paths are unit-testable without Deno.

import { EvidenceMatchingFailureReason, EvidenceMatchingOutcome } from "./evidenceMatchingCore.ts";

export const EVIDENCE_MATCHING_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Posting (up to ~40 KB of Arabic UTF-8) + up to 60 parsed requirements.
export const EVIDENCE_MATCHING_MAX_REQUEST_BYTES = 160 * 1024;

export type EvidenceMatchingHandlerDependencies = {
  /** Returns the verified user id from the bearer token, or null. */
  authenticate(request: Request): Promise<string | null>;
  /** Server-side eligibility; never derived from the request body. */
  hasAccess(userId: string): Promise<boolean>;
  /** Loads the profile by userId server-side and runs the pipeline. */
  match(userId: string, body: unknown): Promise<EvidenceMatchingOutcome>;
};

const reply = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...EVIDENCE_MATCHING_CORS_HEADERS, "Content-Type": "application/json" } });

const UNAVAILABLE = { status: 503, error: "evidence_matching_unavailable", retryable: true };
const FAILURE_RESPONSES: Record<EvidenceMatchingFailureReason, { status: number; error: string; retryable: boolean }> = {
  invalid_request: { status: 400, error: "invalid_request", retryable: false },
  no_requirements: { status: 400, error: "no_requirements", retryable: false },
  profile_incomplete: { status: 422, error: "career_profile_incomplete", retryable: false },
  disabled: { status: 503, error: "evidence_matching_disabled", retryable: false },
  quota_exceeded: { status: 429, error: "evidence_matching_quota_exceeded", retryable: false },
  evidence_timeout: { status: 504, error: "evidence_matching_timeout", retryable: true },
  matching_timeout: { status: 504, error: "evidence_matching_timeout", retryable: true },
  provider_unconfigured: { ...UNAVAILABLE, retryable: false },
  configuration_unavailable: UNAVAILABLE,
  profile_unavailable: UNAVAILABLE,
  quota_unavailable: UNAVAILABLE,
  provider_failure: UNAVAILABLE,
  malformed_evidence_response: UNAVAILABLE,
  unverified_evidence_excerpt: UNAVAILABLE,
  malformed_match_response: UNAVAILABLE,
  invalid_evidence_reference: UNAVAILABLE,
  unsupported_match_claim: UNAVAILABLE,
};

export function createEvidenceMatchingHandler(dependencies: EvidenceMatchingHandlerDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") return new Response("ok", { headers: EVIDENCE_MATCHING_CORS_HEADERS });
    if (request.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405);

    try {
      const userId = await dependencies.authenticate(request);
      if (!userId) return reply({ ok: false, error: "unauthorized" }, 401);
      if (!(await dependencies.hasAccess(userId))) return reply({ ok: false, error: "job_analysis_access_denied" }, 403);

      const tooLarge = () => reply({ ok: false, error: "invalid_request", retryable: false, fieldErrors: [{ path: "$", code: "too_long" }] }, 400);
      const declaredLength = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(declaredLength) && declaredLength > EVIDENCE_MATCHING_MAX_REQUEST_BYTES) return tooLarge();
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > EVIDENCE_MATCHING_MAX_REQUEST_BYTES) return tooLarge();
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reply({ ok: false, error: "invalid_request", retryable: false, fieldErrors: [{ path: "$", code: "not_an_object" }] }, 400);
      }

      const outcome = await dependencies.match(userId, body);
      if (outcome.ok) {
        return reply({ ok: true, evidence: outcome.result.evidence, matches: outcome.result.matches, summary: outcome.result.summary });
      }
      const failure = FAILURE_RESPONSES[outcome.reason];
      return reply(
        { ok: false, error: failure.error, retryable: failure.retryable, ...(outcome.errors ? { fieldErrors: outcome.errors } : {}) },
        failure.status,
      );
    } catch {
      console.error("match-candidate-evidence unexpected failure");
      return reply({ ok: false, error: "evidence_matching_unavailable", retryable: true }, 500);
    }
  };
}
