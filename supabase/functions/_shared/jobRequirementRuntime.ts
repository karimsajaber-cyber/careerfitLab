// Runtime wiring: real Supabase repository + real provider. Edge Functions
// import only this module (same role as semanticValidationRuntime.ts).

import { buildJobParseInput, JobParseOutcome, orchestrateJobRequirementParse } from "./jobRequirementCore.ts";
import { createOpenAIJobRequirementProvider } from "./jobRequirementOpenAI.ts";
import { createSupabaseJobParseRepository } from "./jobRequirementSupabase.ts";

export async function parseJobRequirementsForUser(serviceClient: any, userId: string, body: unknown): Promise<JobParseOutcome> {
  return orchestrateJobRequirementParse(userId, buildJobParseInput(body), {
    repository: createSupabaseJobParseRepository(serviceClient),
    get provider() {
      return createOpenAIJobRequirementProvider(Deno.env.get("JOB_REQUIREMENT_PARSER_API_KEY") || "");
    },
  });
}
