// Supabase repository for the evaluation pipeline. Backed by the objects in
// supabase/job_evaluation_phase_3_review.sql (REVIEW ONLY, not applied).
// Must be called with a service-role client: the RPCs refuse any other role.

import {
  DEFAULT_JOB_EVALUATION_CONFIGURATION,
  JobEvaluationConfiguration,
  JobEvaluationRepository,
} from "./evaluationPipelineCore.ts";

type ServerSupabaseClient = {
  from: (table: string) => any;
  rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

export function readJobEvaluationConfigurationRow(value: unknown): JobEvaluationConfiguration {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const timeout = row.support_operation_timeout_ms;
  return {
    mode: row.mode === "on" ? "on" : "off",
    supportOperationTimeoutMs: typeof timeout === "number" && timeout >= 100 && timeout <= 5_000
      ? timeout
      : DEFAULT_JOB_EVALUATION_CONFIGURATION.supportOperationTimeoutMs,
  };
}

export function createSupabaseJobEvaluationRepository(client: ServerSupabaseClient): JobEvaluationRepository {
  return {
    async readConfiguration() {
      const { data, error } = await client
        .from("job_evaluation_configuration")
        .select("mode, support_operation_timeout_ms")
        .eq("singleton", true)
        .maybeSingle();
      if (error || !data) throw new Error("job evaluation configuration unavailable");
      return readJobEvaluationConfigurationRow(data);
    },

    async reserveEvaluation(userId) {
      const { data, error } = await client.rpc("reserve_job_evaluation", { p_user_id: userId });
      if (error) throw new Error("job evaluation quota unavailable");
      if (data === null) return null;
      if (typeof data !== "string" || !data) throw new Error("job evaluation quota returned an invalid result");
      return data;
    },

    async completeEvaluation(evaluationId, record) {
      const { error } = await client.rpc("complete_job_evaluation", {
        p_evaluation_id: evaluationId,
        p_succeeded: record.succeeded,
        p_outcome: record.outcome,
        p_failed_stage: record.failedStage,
        p_validation_error_codes: record.validationErrorCodes.slice(0, 20),
        p_language: record.language,
        p_job_description_sha256: record.jobDescriptionSha256,
        p_requirements_source: record.requirementsSource,
        p_evidence_source: record.evidenceSource,
        p_job_requirement_parse_attempt_id: record.jobRequirementParseAttemptId,
        p_evidence_matching_attempt_id: record.evidenceMatchingAttemptId,
        p_requirement_count: record.requirementCount,
        p_evidence_count: record.evidenceCount,
        p_result: record.result,
        p_parse_input_tokens: record.requirementParsingUsage?.inputTokens ?? null,
        p_parse_output_tokens: record.requirementParsingUsage?.outputTokens ?? null,
        p_parse_total_tokens: record.requirementParsingUsage?.totalTokens ?? null,
        p_matching_input_tokens: record.evidenceMatchingUsage?.inputTokens ?? null,
        p_matching_output_tokens: record.evidenceMatchingUsage?.outputTokens ?? null,
        p_matching_total_tokens: record.evidenceMatchingUsage?.totalTokens ?? null,
        p_parse_provider_model: record.requirementParsingModel,
        p_matching_provider_model: record.evidenceMatchingModel,
        p_latency_ms: record.latencyMs,
      });
      if (error) throw new Error("job evaluation completion unavailable");
    },
  };
}
