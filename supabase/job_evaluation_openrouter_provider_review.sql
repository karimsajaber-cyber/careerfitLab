-- REVIEW ONLY: execute manually in the Supabase SQL Editor after joint review
-- (Karim + Nesma). Not applied automatically. NEVER run against Production
-- without that review.
--
-- Depends on (must already be applied):
--   supabase/job_requirement_parser_phase_1_review.sql  (job_requirement_parser_configuration)
--   supabase/evidence_matching_review.sql               (evidence_matching_configuration)
--
-- Scope: Cycle 1 (parse-job-requirements) and Cycle 2 (match-candidate-evidence)
-- call OpenRouter's Responses API (https://openrouter.ai/api/v1/responses).
-- The provider id the Edge Functions accept is now 'openrouter_responses'
-- (it was 'openai_responses'), and OpenRouter model ids are vendor-prefixed
-- ('openai/gpt-5-mini', not 'gpt-5-mini'). This file sets both configuration
-- rows and the column defaults to match. Nothing else changes.
--
-- Not in scope: semantic validation (semantic_validation_configuration) and the
-- careerfit-assistant chat still call OpenAI directly with 'openai_responses'.
--
-- ORDER (the new code accepts only 'openrouter_responses', the old code only
-- 'openai_responses', so the switches must be off while they disagree):
--   1. Kill switch: set mode = 'off' on job_evaluation_configuration,
--      job_requirement_parser_configuration and evidence_matching_configuration.
--   2. Apply this file.
--   3. Deploy parse-job-requirements, match-candidate-evidence, evaluate-job-fit.
--   4. Switch the three modes back on.
-- A request during the window gets 503 *_disabled (not retryable, no charge).
--
-- BEFORE APPLYING, record the current values (needed for rollback):
--   select 'parser' as cycle, mode, provider_id, provider_model from public.job_requirement_parser_configuration
--   union all
--   select 'matching', mode, provider_id, provider_model from public.evidence_matching_configuration;
--
-- Rollback (only together with redeploying the previous Edge Functions):
--   update public.job_requirement_parser_configuration set provider_id = 'openai_responses', provider_model = '<recorded>', updated_at = now() where singleton;
--   update public.evidence_matching_configuration      set provider_id = 'openai_responses', provider_model = '<recorded>', updated_at = now() where singleton;
--   alter table public.job_requirement_parser_configuration alter column provider_id set default 'openai_responses', alter column provider_model set default 'gpt-5-mini';
--   alter table public.evidence_matching_configuration      alter column provider_id set default 'openai_responses', alter column provider_model set default 'gpt-5-mini';

begin;

alter table public.job_requirement_parser_configuration
  alter column provider_id set default 'openrouter_responses',
  alter column provider_model set default 'openai/gpt-5-mini';
alter table public.evidence_matching_configuration
  alter column provider_id set default 'openrouter_responses',
  alter column provider_model set default 'openai/gpt-5-mini';

update public.job_requirement_parser_configuration
set provider_id = 'openrouter_responses',
    provider_model = 'openai/gpt-5-mini',
    updated_at = now()
where singleton;

update public.evidence_matching_configuration
set provider_id = 'openrouter_responses',
    provider_model = 'openai/gpt-5-mini',
    updated_at = now()
where singleton;

commit;

-- AFTER APPLYING (expected: 2 rows, both 'openrouter_responses' / 'openai/gpt-5-mini'):
--   select 'parser' as cycle, mode, provider_id, provider_model from public.job_requirement_parser_configuration
--   union all
--   select 'matching', mode, provider_id, provider_model from public.evidence_matching_configuration;
