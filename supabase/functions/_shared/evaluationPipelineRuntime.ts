// Runtime wiring: real Supabase repositories + real providers. Edge Functions
// import only this module (same role as jobRequirementRuntime.ts).
// Each AI cycle keeps its own API key secret, kill switch, and quota.

import { JobEvaluationOutcome, runJobEvaluationForUser } from "./evaluationPipelineCore.ts";
import { createSupabaseJobEvaluationRepository } from "./evaluationPipelineSupabase.ts";
import { createOpenAIJobRequirementProvider } from "./jobRequirementOpenAI.ts";
import { createSupabaseJobParseRepository } from "./jobRequirementSupabase.ts";
import { createOpenAIEvidenceMatchingProvider } from "./evidenceMatchingOpenAI.ts";
import { createSupabaseEvidenceMatchingRepository } from "./evidenceMatchingSupabase.ts";

export function evaluateJobFitForUser(serviceClient: any, userId: string, body: unknown): Promise<JobEvaluationOutcome> {
  return runJobEvaluationForUser(userId, body, {
    repository: createSupabaseJobEvaluationRepository(serviceClient),
    jobParsing: {
      repository: createSupabaseJobParseRepository(serviceClient),
      provider: createOpenAIJobRequirementProvider(Deno.env.get("JOB_REQUIREMENT_PARSER_API_KEY") || ""),
    },
    evidenceMatching: {
      repository: createSupabaseEvidenceMatchingRepository(serviceClient),
      provider: createOpenAIEvidenceMatchingProvider(Deno.env.get("EVIDENCE_MATCHING_API_KEY") || ""),
    },
  });
}
