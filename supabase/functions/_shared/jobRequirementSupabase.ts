// Supabase repository for the Job Requirement Parser. Backed by the objects in
// supabase/job_requirement_parser_phase_1_review.sql (REVIEW ONLY, not applied).
// Must be called with a service-role client: the RPCs refuse any other role.

import { DEFAULT_JOB_PARSE_CONFIGURATION, JobParseConfiguration, JobParseRepository } from "./jobRequirementCore.ts";

type ServerSupabaseClient = {
  from: (table: string) => any;
  rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

const text = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() ? value.trim() : fallback);

export function readJobParseConfigurationRow(value: unknown): JobParseConfiguration {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const number = (key: string, min: number, max: number, fallback: number) =>
    typeof row[key] === "number" && (row[key] as number) >= min && (row[key] as number) <= max ? (row[key] as number) : fallback;
  return {
    mode: row.mode === "on" ? "on" : "off",
    timeoutMs: number("timeout_ms", 1_000, 120_000, DEFAULT_JOB_PARSE_CONFIGURATION.timeoutMs),
    supportOperationTimeoutMs: number("support_operation_timeout_ms", 100, 5_000, DEFAULT_JOB_PARSE_CONFIGURATION.supportOperationTimeoutMs),
    providerId: text(row.provider_id, DEFAULT_JOB_PARSE_CONFIGURATION.providerId),
    providerModel: text(row.provider_model, DEFAULT_JOB_PARSE_CONFIGURATION.providerModel),
  };
}

export function createSupabaseJobParseRepository(client: ServerSupabaseClient, testPipeline = false): JobParseRepository {
  return {
    async readConfiguration() {
      const { data, error } = await client
        .from("job_requirement_parser_configuration")
        .select("mode, timeout_ms, support_operation_timeout_ms, provider_id, provider_model")
        .eq("singleton", true)
        .maybeSingle();
      if (error || !data) throw new Error("job parser configuration unavailable");
      // Standalone callers never opt into TEST. Both switches must agree.
      if (testPipeline) {
        const enabled = data.mode === "test" && data.provider_id === "openrouter_responses" && data.provider_model === "openai/gpt-5-mini";
        return readJobParseConfigurationRow({ ...data, mode: enabled ? "on" : "off" });
      }
      return readJobParseConfigurationRow(data);
    },

    async reserveParse(userId) {
      const { data, error } = await client.rpc("reserve_job_requirement_parse", { p_user_id: userId });
      if (error) throw new Error("job parser quota unavailable");
      if (data === null) return null;
      if (typeof data !== "string" || !data) throw new Error("job parser quota returned an invalid result");
      return data;
    },

    async completeParse(attemptId, record) {
      const { error } = await client.rpc("complete_job_requirement_parse", {
        p_attempt_id: attemptId,
        p_succeeded: record.succeeded,
        p_outcome: record.outcome,
        p_validation_error_codes: record.validationErrorCodes.slice(0, 20),
        p_requirement_count: record.requirementCount,
        p_job_description_chars: record.jobDescriptionChars,
        p_latency_ms: record.latencyMs,
        p_input_tokens: record.usage?.inputTokens ?? null,
        p_output_tokens: record.usage?.outputTokens ?? null,
        p_total_tokens: record.usage?.totalTokens ?? null,
        p_provider_id: record.providerId,
        p_provider_model: record.providerModel,
        // Sent only when the provider reported a charge (needs job_evaluation_cost_attribution_review.sql).
        ...(record.usage?.costUsd !== undefined ? { p_provider_cost_usd: record.usage.costUsd } : {}),
      });
      if (error) throw new Error("job parser attempt completion unavailable");
    },
  };
}
