// Supabase repository for evidence matching. Backed by the objects in
// supabase/evidence_matching_review.sql (REVIEW ONLY, not applied) and the
// existing public.career_profiles table. Must use a service-role client.

import {
  DEFAULT_EVIDENCE_MATCHING_CONFIGURATION,
  EvidenceMatchingConfiguration,
  EvidenceMatchingRepository,
} from "./evidenceMatchingCore.ts";

type ServerSupabaseClient = {
  from: (table: string) => any;
  rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

const text = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() ? value.trim() : fallback);

export function readEvidenceMatchingConfigurationRow(value: unknown): EvidenceMatchingConfiguration {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const number = (key: string, min: number, max: number, fallback: number) =>
    typeof row[key] === "number" && (row[key] as number) >= min && (row[key] as number) <= max ? (row[key] as number) : fallback;
  const defaults = DEFAULT_EVIDENCE_MATCHING_CONFIGURATION;
  return {
    mode: row.mode === "on" ? "on" : "off",
    extractionTimeoutMs: number("extraction_timeout_ms", 1_000, 60_000, defaults.extractionTimeoutMs),
    matchingTimeoutMs: number("matching_timeout_ms", 1_000, 60_000, defaults.matchingTimeoutMs),
    supportOperationTimeoutMs: number("support_operation_timeout_ms", 100, 5_000, defaults.supportOperationTimeoutMs),
    providerId: text(row.provider_id, defaults.providerId),
    providerModel: text(row.provider_model, defaults.providerModel),
  };
}

export function createSupabaseEvidenceMatchingRepository(client: ServerSupabaseClient, testPipeline = false): EvidenceMatchingRepository {
  return {
    async readConfiguration() {
      const { data, error } = await client
        .from("evidence_matching_configuration")
        .select("mode, extraction_timeout_ms, matching_timeout_ms, support_operation_timeout_ms, provider_id, provider_model")
        .eq("singleton", true)
        .maybeSingle();
      if (error || !data) throw new Error("evidence matching configuration unavailable");
      if (testPipeline) {
        const enabled = data.mode === "test" && data.provider_id === "openrouter_responses" && data.provider_model === "openai/gpt-5-mini";
        return readEvidenceMatchingConfigurationRow({ ...data, mode: enabled ? "on" : "off" });
      }
      return readEvidenceMatchingConfigurationRow(data);
    },

    async loadProfile(userId) {
      const { data, error } = await client.from("career_profiles").select("profile_data").eq("user_id", userId).maybeSingle();
      if (error) throw new Error("career profile unavailable");
      return data?.profile_data ?? null;
    },

    async reserveAttempt(userId) {
      const { data, error } = await client.rpc("reserve_evidence_matching", { p_user_id: userId });
      if (error) throw new Error("evidence matching quota unavailable");
      if (data === null) return null;
      if (typeof data !== "string" || !data) throw new Error("evidence matching quota returned an invalid result");
      return data;
    },

    async completeAttempt(attemptId, record) {
      const { error } = await client.rpc("complete_evidence_matching", {
        p_attempt_id: attemptId,
        p_succeeded: record.succeeded,
        p_outcome: record.outcome,
        p_validation_error_codes: record.validationErrorCodes.slice(0, 20),
        p_requirement_count: record.requirementCount,
        p_evidence_count: record.evidenceCount,
        p_met_count: record.statusCounts?.MET ?? null,
        p_partially_met_count: record.statusCounts?.PARTIALLY_MET ?? null,
        p_missing_count: record.statusCounts?.MISSING ?? null,
        p_unknown_count: record.statusCounts?.UNKNOWN ?? null,
        p_not_applicable_count: record.statusCounts?.NOT_APPLICABLE ?? null,
        p_latency_ms: record.latencyMs,
        p_input_tokens: record.usage?.inputTokens ?? null,
        p_output_tokens: record.usage?.outputTokens ?? null,
        p_total_tokens: record.usage?.totalTokens ?? null,
        p_provider_id: record.providerId,
        p_provider_model: record.providerModel,
        // Sent only when the provider reported a charge (needs job_evaluation_cost_attribution_review.sql).
        ...(record.usage?.costUsd !== undefined ? { p_provider_cost_usd: record.usage.costUsd } : {}),
      });
      if (error) throw new Error("evidence matching attempt completion unavailable");
    },
  };
}
