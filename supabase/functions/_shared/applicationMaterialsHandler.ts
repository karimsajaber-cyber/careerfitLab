// HTTP layer for generate-application-materials, with dependencies injected so
// the auth, permission, size-limit, and error-mapping paths are unit-testable
// without Deno.

import {
  APPLICATION_MATERIALS_MAX_REQUEST_BYTES,
  ApplicationMaterialsOutcome,
  applicationMaterialsFailureResponse,
} from "./applicationMaterialsCore.ts";

export { applicationMaterialsFailureResponse } from "./applicationMaterialsCore.ts";

export const APPLICATION_MATERIALS_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export type ApplicationMaterialsHandlerDependencies = {
  /** Returns the verified user id from the bearer token, or null. */
  authenticate(request: Request): Promise<string | null>;
  /** Server-side eligibility (accepted applicant); never derived from the request body. */
  hasAccess(userId: string): Promise<boolean>;
  /** Runs generation for the verified user id. */
  generate(userId: string, body: unknown): Promise<ApplicationMaterialsOutcome>;
};

const reply = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...APPLICATION_MATERIALS_CORS_HEADERS, "Content-Type": "application/json" } });

export function createApplicationMaterialsHandler(dependencies: ApplicationMaterialsHandlerDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") return new Response("ok", { headers: APPLICATION_MATERIALS_CORS_HEADERS });
    if (request.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405);

    try {
      const userId = await dependencies.authenticate(request);
      if (!userId) return reply({ ok: false, error: "unauthorized" }, 401);
      if (!(await dependencies.hasAccess(userId))) return reply({ ok: false, error: "application_materials_access_denied" }, 403);

      const tooLarge = () => reply({ ok: false, error: "invalid_request", retryable: false, fieldErrors: [{ path: "$", code: "too_long" }] }, 400);
      const declaredLength = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(declaredLength) && declaredLength > APPLICATION_MATERIALS_MAX_REQUEST_BYTES) return tooLarge();
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > APPLICATION_MATERIALS_MAX_REQUEST_BYTES) return tooLarge();
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reply({ ok: false, error: "invalid_request", retryable: false, fieldErrors: [{ path: "$", code: "not_an_object" }] }, 400);
      }

      const outcome = await dependencies.generate(userId, body);
      if (outcome.ok) {
        return reply({
          ok: true,
          materialsId: outcome.materialsId,
          idempotentReplay: outcome.idempotentReplay,
          mode: outcome.mode,
          materials: outcome.materials,
          audit: outcome.audit,
        });
      }
      const failure = applicationMaterialsFailureResponse(outcome);
      return reply(
        {
          ok: false,
          error: failure.error,
          stage: outcome.stage,
          retryable: failure.retryable,
          // Field errors only describe the caller's own input; internal codes never leave the server.
          ...(outcome.errors && outcome.stage === "request" ? { fieldErrors: outcome.errors } : {}),
          // A rejected output: which rules it broke (codes only, never the rejected text).
          ...(outcome.reason === "audit_rejected" && outcome.auditViolationCodes ? { auditViolationCodes: outcome.auditViolationCodes } : {}),
        },
        failure.status,
      );
    } catch {
      console.error("generate-application-materials unexpected failure");
      return reply({ ok: false, error: "application_materials_unavailable", retryable: true }, 500);
    }
  };
}
