// Runtime wiring: real Supabase repository + real provider. Edge Functions
// import only this module (same role as jobRequirementRuntime.ts).

import { EvidenceMatchingOutcome, runEvidenceMatchingForUser } from "./evidenceMatchingCore.ts";
import { createOpenAIEvidenceMatchingProvider } from "./evidenceMatchingOpenAI.ts";
import { createSupabaseEvidenceMatchingRepository } from "./evidenceMatchingSupabase.ts";

export function matchCandidateEvidenceForUser(serviceClient: any, userId: string, body: unknown): Promise<EvidenceMatchingOutcome> {
  return runEvidenceMatchingForUser(userId, body, {
    repository: createSupabaseEvidenceMatchingRepository(serviceClient),
    get provider() {
      return createOpenAIEvidenceMatchingProvider(Deno.env.get("EVIDENCE_MATCHING_API_KEY") || "");
    },
  });
}
