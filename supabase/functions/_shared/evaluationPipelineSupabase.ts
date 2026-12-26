// Supabase repository for the evaluation pipeline. Backed by the objects in
// supabase/job_evaluation_phase_3_review.sql (REVIEW ONLY, not applied).
// Must be called with a service-role client: the RPCs refuse any other role.
//
// Every RPC answer is validated strictly. An error, an unexpected shape, or a
// write the database reports as not applied (false) is never read as success.

import {
  BeginEvaluationResult,
  CycleAttemptReservation,
  DEFAULT_JOB_EVALUATION_CONFIGURATION,
  JobEvaluationConfiguration,
  JobEvaluationRepository,
} from "./evaluationPipelineCore.ts";

type ServerSupabaseClient = {
  from: (table: string) => any;
  rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readJobEvaluationConfigurationRow(value: unknown): JobEvaluationConfiguration {
  const row = isObject(value) ? value : {};
  const timeout = row.support_operation_timeout_ms;
  return {
    mode: row.mode === "on" || row.mode === "test" ? row.mode : "off",
    supportOperationTimeoutMs: typeof timeout === "number" && timeout >= 100 && timeout <= 5_000
      ? timeout
      : DEFAULT_JOB_EVALUATION_CONFIGURATION.supportOperationTimeoutMs,
  };
}

/** Strict reader for begin_job_evaluation's jsonb answer. Throws on anything unexpected. */
export function readBeginEvaluationResult(value: unknown): BeginEvaluationResult {
  if (!isObject(value)) throw new Error("begin_job_evaluation returned an invalid result");
  const state = value.state;
  if (state === "disabled" || state === "quota_exceeded" || state === "in_progress") return { state };
  if (!isUuid(value.evaluation_id)) throw new Error("begin_job_evaluation returned no evaluation id");
  const requirementsCheckpoint = value.requirements_checkpoint ?? null;
  const evidenceCheckpoint = value.evidence_checkpoint ?? null;
  if (state === "completed") {
    return { state, evaluationId: value.evaluation_id, result: value.result ?? null, requirementsCheckpoint, evidenceCheckpoint };
  }
  if ((state === "started" || state === "resumed") && isUuid(value.lease_token)) {
    return { state, evaluationId: value.evaluation_id, leaseToken: value.lease_token, requirementsCheckpoint, evidenceCheckpoint };
  }
  throw new Error("begin_job_evaluation returned an unknown state");
}

export function readCycleAttemptReservation(value: unknown): CycleAttemptReservation {
  if (!isObject(value)) throw new Error("cycle attempt reservation returned an invalid result");
  if (value.state === "exhausted" || value.state === "lease_lost") return { state: value.state };
  if (value.state === "reserved" && isUuid(value.attempt_id)) return { state: "reserved", attemptId: value.attempt_id };
  throw new Error("cycle attempt reservation returned an unknown state");
}

/** A write RPC must answer exactly true or false. */
function confirmed(name: string, data: unknown, error: unknown): boolean {
  if (error) throw new Error(`${name} unavailable`);
  if (typeof data !== "boolean") throw new Error(`${name} returned a non-boolean result`);
  return data;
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

    async beginEvaluation(userId, requestKey, test) {
      const name = test ? "begin_test_job_evaluation" : "begin_job_evaluation";
      const { data, error } = await client.rpc(name, { p_user_id: userId, p_request_key: requestKey });
      if (error) throw new Error("job evaluation begin unavailable");
      return readBeginEvaluationResult(data);
    },

    async reserveCycleAttempt(evaluationId, leaseToken, step, test) {
      const name = test ? "reserve_test_job_evaluation_step" : "reserve_job_evaluation_cycle_attempt";
      const { data, error } = await client.rpc(name, {
        p_evaluation_id: evaluationId,
        p_lease_token: leaseToken,
        p_step: step,
      });
      if (error) throw new Error("job evaluation cycle attempt unavailable");
      return readCycleAttemptReservation(data);
    },

    async authorizeTestMatching(evaluationId, leaseToken) {
      const { data, error } = await client.rpc("reserve_test_job_evaluation_step", {
        p_evaluation_id: evaluationId,
        p_lease_token: leaseToken,
        p_step: "matching",
      });
      return !error && isObject(data) && data.state === "authorized";
    },

    async saveCheckpoint(evaluationId, leaseToken, checkpoint) {
      const { data, error } = await client.rpc("save_job_evaluation_checkpoint", {
        p_evaluation_id: evaluationId,
        p_lease_token: leaseToken,
        p_step: checkpoint.step,
        p_payload: checkpoint.payload,
        p_source: checkpoint.source,
        p_attempt_id: checkpoint.attemptId,
        p_input_tokens: checkpoint.usage?.inputTokens ?? null,
        p_output_tokens: checkpoint.usage?.outputTokens ?? null,
        p_total_tokens: checkpoint.usage?.totalTokens ?? null,
        p_provider_model: checkpoint.providerModel,
      });
      return confirmed("save_job_evaluation_checkpoint", data, error);
    },

    async completeEvaluation(evaluationId, leaseToken, record) {
      const { data, error } = await client.rpc("complete_job_evaluation", {
        p_evaluation_id: evaluationId,
        p_lease_token: leaseToken,
        p_status: record.status,
        p_outcome: record.outcome,
        p_failed_stage: record.failedStage,
        p_validation_error_codes: record.validationErrorCodes.slice(0, 20),
        p_language: record.language,
        p_job_description_sha256: record.jobDescriptionSha256,
        p_requirements_source: record.requirementsSource,
        p_evidence_source: record.evidenceSource,
        p_requirement_count: record.requirementCount,
        p_evidence_count: record.evidenceCount,
        p_result: record.result,
        p_latency_ms: record.latencyMs,
      });
      return confirmed("complete_job_evaluation", data, error);
    },
  };
}
