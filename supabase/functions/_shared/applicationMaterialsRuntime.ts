// Runtime wiring: real Supabase repository + real provider. The Edge Function
// imports only this module. The provider key is its own secret
// (APPLICATION_MATERIALS_API_KEY); the mode switch (off / shadow / enforced)
// and the daily limits live in job_application_materials_configuration.

import { ApplicationMaterialsOutcome, runApplicationMaterialsForUser } from "./applicationMaterialsCore.ts";
import { createOpenAIApplicationMaterialsProvider } from "./applicationMaterialsOpenAI.ts";
import { createSupabaseApplicationMaterialsRepository } from "./applicationMaterialsSupabase.ts";

export function generateApplicationMaterialsForUser(serviceClient: any, userId: string, body: unknown): Promise<ApplicationMaterialsOutcome> {
  return runApplicationMaterialsForUser(userId, body, {
    repository: createSupabaseApplicationMaterialsRepository(serviceClient),
    // Empty when the secret is missing: preflight then fails closed before any charge.
    provider: createOpenAIApplicationMaterialsProvider(Deno.env.get("APPLICATION_MATERIALS_API_KEY") || ""),
  });
}
