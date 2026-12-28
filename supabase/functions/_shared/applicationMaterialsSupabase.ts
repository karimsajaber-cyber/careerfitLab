// Supabase repository for application materials. Backed by the objects in
// supabase/application_materials_review.sql (REVIEW ONLY, not applied).
// Must be called with a service-role client: the RPCs refuse any other role.
//
// Every RPC answer is validated strictly. An error, an unexpected shape, or a
// write the database reports as not applied (false) is never read as success.

import {
  ApplicationMaterialsConfiguration,
  ApplicationMaterialsRepository,
  BeginMaterialsResult,
  DEFAULT_APPLICATION_MATERIALS_CONFIGURATION,
} from "./applicationMaterialsCore.ts";

type ServerSupabaseClient = {
  from: (table: string) => any;
  rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readApplicationMaterialsConfigurationRow(value: unknown): ApplicationMaterialsConfiguration {
  const row = isObject(value) ? value : {};
  const D = DEFAULT_APPLICATION_MATERIALS_CONFIGURATION;
  const number = (key: string, min: number, max: number, fallback: number) => {
    const item = row[key];
    return typeof item === "number" && Number.isInteger(item) && item >= min && item <= max ? item : fallback;
  };
  const text = (key: string, fallback: string) => (typeof row[key] === "string" && (row[key] as string).trim() ? (row[key] as string).trim() : fallback);
  return {
    // Anything unrecognized is OFF: the feature never turns itself on.
    mode: row.mode === "shadow" || row.mode === "enforced" ? row.mode : "off",
    providerId: text("provider_id", D.providerId),
    providerModel: text("provider_model", D.providerModel),
    providerTimeoutMs: number("provider_timeout_ms", 5_000, 120_000, D.providerTimeoutMs),
    supportOperationTimeoutMs: number("support_operation_timeout_ms", 100, 5_000, D.supportOperationTimeoutMs),
  };
}

/** Strict reader for begin_application_materials' jsonb answer. Throws on anything unexpected. */
export function readBeginMaterialsResult(value: unknown): BeginMaterialsResult {
  if (!isObject(value)) throw new Error("begin_application_materials returned an invalid result");
  const state = value.state;
  if (state === "disabled" || state === "quota_exceeded" || state === "in_progress" || state === "evaluation_not_found" || state === "idempotency_conflict") {
    return { state };
  }
  if (!isUuid(value.materials_id)) throw new Error("begin_application_materials returned no materials id");
  if (state === "completed") {
    return {
      state,
      materialsId: value.materials_id,
      stored: {
        tailoredCvBullets: value.tailored_cv_bullets ?? null,
        coverLetter: value.cover_letter ?? null,
        coverLetterSections: value.cover_letter_sections ?? null,
        interviewPrep: value.interview_prep ?? null,
      },
    };
  }
  if ((state === "started" || state === "resumed") && isUuid(value.lease_token)) {
    return { state, materialsId: value.materials_id, leaseToken: value.lease_token };
  }
  throw new Error("begin_application_materials returned an unknown state");
}

export function readStoredEvaluationRow(row: unknown) {
  if (!isObject(row) || !isUuid(row.id) || !isUuid(row.user_id) || typeof row.status !== "string") {
    throw new Error("job evaluation row unreadable");
  }
  return {
    id: row.id.toLowerCase(),
    userId: row.user_id.toLowerCase(),
    status: row.status,
    result: row.result ?? null,
    requirementsCheckpoint: row.requirements_checkpoint ?? null,
    evidenceCheckpoint: row.evidence_checkpoint ?? null,
  };
}

export function createSupabaseApplicationMaterialsRepository(client: ServerSupabaseClient): ApplicationMaterialsRepository {
  return {
    async readConfiguration() {
      const { data, error } = await client
        .from("job_application_materials_configuration")
        .select("mode, provider_id, provider_model, provider_timeout_ms, support_operation_timeout_ms")
        .eq("singleton", true)
        .maybeSingle();
      if (error || !data) throw new Error("application materials configuration unavailable");
      return readApplicationMaterialsConfigurationRow(data);
    },

    async loadEvaluation(userId, evaluationId) {
      // Ownership is part of the query: another user's evaluation is simply not found.
      const { data, error } = await client
        .from("job_evaluations")
        .select("id, user_id, status, request_key, result, requirements_checkpoint, evidence_checkpoint")
        .eq("id", evaluationId)
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new Error("job evaluation unavailable");
      // Only normal runs can start a separately billed materials request.
      // The original column exists even before the scoped testing migration.
      return data && typeof data.request_key === "string" && /^[0-9a-f]{64}$/.test(data.request_key)
        ? readStoredEvaluationRow(data) : null;
    },

    async beginGeneration({ userId, evaluationId, language, idempotencyKey, requestSha256 }) {
      const { data, error } = await client.rpc("begin_application_materials", {
        p_user_id: userId,
        p_evaluation_id: evaluationId,
        p_language: language,
        p_idempotency_key: idempotencyKey,
        p_request_sha256: requestSha256,
      });
      if (error) throw new Error("application materials begin unavailable");
      return readBeginMaterialsResult(data);
    },

    async completeGeneration(materialsId, leaseToken, record) {
      const { data, error } = await client.rpc("complete_application_materials", {
        p_materials_id: materialsId,
        p_lease_token: leaseToken,
        p_status: record.status,
        p_outcome: record.outcome,
        p_mode: record.mode,
        p_provider_called: record.providerCalled,
        p_validation_error_codes: record.validationErrorCodes.slice(0, 20),
        p_contract_version: record.contractVersion,
        p_tailored_cv_bullets: record.stored?.tailoredCvBullets ?? null,
        p_cover_letter: record.stored?.coverLetter ?? null,
        p_cover_letter_sections: record.stored?.coverLetterSections ?? null,
        p_interview_prep: record.stored?.interviewPrep ?? null,
        p_audit_passed: record.auditPassed,
        p_audit_report: record.auditReport,
        p_input_tokens: record.usage?.inputTokens ?? null,
        p_output_tokens: record.usage?.outputTokens ?? null,
        p_total_tokens: record.usage?.totalTokens ?? null,
        p_provider_model: record.providerModel,
        p_latency_ms: record.latencyMs,
      });
      if (error) throw new Error("complete_application_materials unavailable");
      if (typeof data !== "boolean") throw new Error("complete_application_materials returned a non-boolean result");
      return data;
    },
  };
}
