// Runtime wiring: real Supabase repositories + real providers. Edge Functions
// import only this module (same role as jobRequirementRuntime.ts).
// Resolve credentials only after reading the server's mode.

import { JobEvaluationOutcome, runJobEvaluationForUser } from "./evaluationPipelineCore.ts";
import { createSupabaseJobEvaluationRepository } from "./evaluationPipelineSupabase.ts";
import { createHmacReplaySigner } from "./evaluationReplaySignature.ts";
import { createOpenAIJobRequirementProvider } from "./jobRequirementOpenAI.ts";
import { createSupabaseJobParseRepository } from "./jobRequirementSupabase.ts";
import { createOpenAIEvidenceMatchingProvider } from "./evidenceMatchingOpenAI.ts";
import { createSupabaseEvidenceMatchingRepository } from "./evidenceMatchingSupabase.ts";

export function evaluateJobFitForUser(serviceClient: any, userId: string, body: unknown): Promise<JobEvaluationOutcome> {
  return runJobEvaluationForUser(userId, body, {
    repository: createSupabaseJobEvaluationRepository(serviceClient),
    // Null (fail closed) when the secret is missing or shorter than 32 characters.
    signer: createHmacReplaySigner(Deno.env.get("JOB_EVALUATION_SIGNING_KEY") || ""),
    cyclesForMode(mode) {
      const test = mode === "test";
      const key = test ? Deno.env.get("CAREERFIT_TEST_OPENROUTER_API_KEY")?.trim() : undefined;
      if (test && (!key || /\s/.test(key))) return null;
      return {
        jobParsing: {
          repository: createSupabaseJobParseRepository(serviceClient, test),
          provider: createOpenAIJobRequirementProvider(test ? key! : Deno.env.get("JOB_REQUIREMENT_PARSER_API_KEY") || ""),
        },
        evidenceMatching: {
          repository: createSupabaseEvidenceMatchingRepository(serviceClient, test),
          provider: createOpenAIEvidenceMatchingProvider(test ? key! : Deno.env.get("EVIDENCE_MATCHING_API_KEY") || ""),
        },
      };
    },
  });
}
