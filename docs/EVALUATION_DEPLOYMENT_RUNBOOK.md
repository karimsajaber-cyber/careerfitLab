# Job Evaluation: Production Activation Runbook

For a restricted evaluation with a separate OpenRouter key, follow
[Isolated AI testing](SCOPED_AI_TESTING.md). The activation steps below
enable normal access for eligible users. Never use them to enable TEST.

This runbook activates the job evaluation pipeline in production:

- **Cycle 1:** `parse-job-requirements`
- **Cycle 2:** `match-candidate-evidence`
- **Cycle 3 / pipeline:** `evaluate-job-fit`, used by `/job-analysis`

Run the steps in order. Every step ends in a check, so don't skip ahead. The whole procedure takes about 45 minutes. Two people should do it together (Karim + Nesma), because the review SQL files require joint review before they touch production.

**AI provider.** Cycle 1 and Cycle 2 call **OpenRouter's** Responses API (`https://openrouter.ai/api/v1/responses`). The configuration tables must say `provider_id = 'openrouter_responses'` and `provider_model = 'openai/gpt-5-mini'`, and the two API key secrets hold **OpenRouter** keys. Semantic validation and the `careerfit-assistant` chat are separate: they still call OpenAI directly and are not covered here.

**Already running the pipeline?** Don't start at step 1. Follow [Upgrading an existing deployment](#upgrading-an-existing-deployment) at the end.

All three features **ship switched off** (`mode = 'off'`). Until step 7 nothing is billed and no user sees any change, so steps 1–6 can be done ahead of time.

---

## 0. Before you start

- [ ] `main` contains the reviewed code, and you deploy from a clean checkout of it (`git status` is clean, `git log -1` shows the expected commit).
- [ ] All of these pass locally on that checkout:
  ```bash
  npm run test:job-contract
  npm run test:job-parser
  npm run test:evidence-matching
  npm run test:evaluation-decision
  npm run test:evaluation-pipeline   # also pins the review SQL files to their expected bodies
  npm run benchmark:evaluation      # must end with "RESULT: PASS"
  npm run build
  ```
- [ ] You know the production project ref, and you will pass it explicitly to every CLI command (`--project-ref`). Never rely on a previously linked project.
  ```bash
  export PROJECT_REF=<production-project-ref>
  ```
- [ ] You have a **test account** with all three of the following. Use an existing account; don't edit application rows by hand to create one.
  - an `applicants` row linked to its `auth.users` id
  - at least one `applications` row with `status = 'accepted'`
  - a saved Career Profile with real text in at least one of: summary, skills, experience, education
- [ ] You have a second account that is **not** accepted (for the 403 check).

---

## 1. Preflight in the SQL Editor (read-only)

The three files use `create table if not exists` and `create or replace function`. If one of these objects already exists with a different shape, the table is **silently skipped** and the function is **silently replaced**. Check first.

**1a. None of the new objects should exist yet:**

```sql
select 'table' as kind, c.relname as name
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
  and c.relname in (
    'job_requirement_parser_configuration', 'job_requirement_parse_attempts',
    'evidence_matching_configuration', 'evidence_matching_attempts',
    'job_evaluation_configuration', 'job_evaluation_daily_usage', 'job_evaluations',
    'ai_model_prices')
union all
select 'view', c.relname
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
  and c.relname in ('ai_attempt_costs', 'job_evaluation_costs', 'ai_attempt_daily_costs')
union all
select 'function', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (
    'reserve_job_requirement_parse', 'complete_job_requirement_parse',
    'reserve_evidence_matching', 'complete_evidence_matching',
    'begin_job_evaluation', 'reserve_job_evaluation_cycle_attempt',
    'save_job_evaluation_checkpoint', 'complete_job_evaluation',
    'job_evaluation_estimated_cost_usd');
```

Expected: **0 rows.** If you get any rows, **stop**: compare each live definition with the review file before going further. Get the live definitions with `pg_get_functiondef(oid)` and the table editor.

**1b. The existing objects the functions depend on are present:**

```sql
select
  to_regclass('public.applicants')      is not null as applicants,
  to_regclass('public.applications')    is not null as applications,
  to_regclass('public.career_profiles') is not null as career_profiles,
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'career_profiles' and column_name = 'profile_data') as profile_data_column,
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'applicants' and column_name = 'auth_user_id') as applicants_auth_user_id;
```

Expected: every column is `true`. Also check `select current_setting('server_version_num')::int >= 150000;` is `true`: the cost views use `security_invoker`, which needs Postgres 15.

**1c. The test account passes the eligibility gate.** The Edge Functions call this gate `hasAcceptedCareerProfileAccess`.

```sql
select a.id as applicant_id, ap.id as application_id, ap.status,
       (cp.profile_data is not null) as has_profile
from public.applicants a
left join public.applications ap on ap.applicant_id = a.id
left join public.career_profiles cp on cp.user_id = a.auth_user_id
where a.auth_user_id = '<TEST_USER_ID>';
```

Expected: at least one row with `status = 'accepted'` and `has_profile = true`.

---

## 2. Apply the SQL: seven files, in this order

Paste each file **whole** into the SQL Editor and run it as one execution. Each file is a single `begin; … commit;` transaction, so an error rolls back that whole file. Don't run part of a file, and don't run the files together. Files 4–7 replace functions that files 1–3 created: each one's header names the exact `pg_get_functiondef` comparison to make first (on a fresh install the live definition is the one you just applied).

| # | File | Creates / changes | Why this position |
|---|------|---------|-------------------|
| 1 | `supabase/job_requirement_parser_phase_1_review.sql` | `job_requirement_parser_configuration`, `job_requirement_parse_attempts`, `reserve_job_requirement_parse(uuid)`, `complete_job_requirement_parse(…12 args)` | Cycle 1 telemetry; file 3 has a foreign key to it |
| 2 | `supabase/evidence_matching_review.sql` | `evidence_matching_configuration`, `evidence_matching_attempts`, `reserve_evidence_matching(uuid)`, `complete_evidence_matching(…17 args)` | Cycle 2 telemetry; file 3 has a foreign key to it |
| 3 | `supabase/job_evaluation_phase_3_review.sql` | `job_evaluation_configuration`, `job_evaluation_daily_usage`, `job_evaluations`, `begin_job_evaluation`, `reserve_job_evaluation_cycle_attempt`, `save_job_evaluation_checkpoint`, `complete_job_evaluation`, policy `job_evaluations_select_own` | Depends on 1 and 2 |
| 4 | `supabase/job_evaluation_cost_review.sql` | `ai_model_prices`, `job_evaluation_estimated_cost_usd(…)`; `complete_job_evaluation` also sets `estimated_cost_usd` | Depends on 3 |
| 5 | `supabase/job_evaluation_openrouter_provider_review.sql` | Configuration rows and defaults: `provider_id = 'openrouter_responses'`, `provider_model = 'openai/gpt-5-mini'` | The deployed functions accept only this provider id |
| 6 | `supabase/job_evaluation_cost_attribution_review.sql` | `job_evaluation_id` and `provider_cost_usd` on both attempt tables; `reserve_job_evaluation_cycle_attempt` links attempts to their run; `complete_job_requirement_parse(…13 args)` / `complete_evidence_matching(…18 args)` with optional `p_provider_cost_usd`; views `ai_attempt_costs`, `job_evaluation_costs`, `ai_attempt_daily_costs` | Must be in place **before** the functions are deployed: they send `p_provider_cost_usd` |
| 7 | `supabase/job_evaluation_quota_hardening_review.sql` | `complete_job_evaluation` refunds a failed run only when it made no AI attempt; standalone `reserve_*` count failed attempts and lock the global cap | Copies file 4's `complete_job_evaluation`, so it comes after 4 |

After each file: "Success. No rows returned". Re-run query 1a: the objects for that file now appear.

> Note: the SQL Editor runs as `postgres`, not `service_role`. Calling any of the eight RPCs from the editor raises `Unauthorized`. **That is the expected result**, not a fault: test RPCs only through the Edge Functions (step 8).

---

## 3. Verify the SQL (read-only)

**3a. RLS is enabled on all 8 tables.**

```sql
select c.relname, c.relrowsecurity as rls_enabled
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relname in (
    'job_requirement_parser_configuration', 'job_requirement_parse_attempts',
    'evidence_matching_configuration', 'evidence_matching_attempts',
    'job_evaluation_configuration', 'job_evaluation_daily_usage', 'job_evaluations',
    'ai_model_prices')
order by 1;
```

Expected: 8 rows, all `true`.

**3b. There is exactly one policy, and it is read-own only.**

```sql
select tablename, policyname, cmd, roles, qual
from pg_policies
where schemaname = 'public'
  and tablename in (
    'job_requirement_parser_configuration', 'job_requirement_parse_attempts',
    'evidence_matching_configuration', 'evidence_matching_attempts',
    'job_evaluation_configuration', 'job_evaluation_daily_usage', 'job_evaluations',
    'ai_model_prices');
```

Expected: **1 row**. `job_evaluations | job_evaluations_select_own | SELECT | {authenticated} | ( SELECT auth.uid() AS uid) = user_id`. Any INSERT, UPDATE, DELETE or ALL policy is a failure.

**3c. Clients have no table-level grants.**

```sql
select table_name, grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee in ('anon', 'authenticated', 'PUBLIC')
  and table_name in (
    'job_requirement_parser_configuration', 'job_requirement_parse_attempts',
    'evidence_matching_configuration', 'evidence_matching_attempts',
    'job_evaluation_configuration', 'job_evaluation_daily_usage', 'job_evaluations',
    'ai_model_prices', 'ai_attempt_costs', 'job_evaluation_costs', 'ai_attempt_daily_costs');
```

Expected: **0 rows.** Supabase's default privileges would normally add these; the files revoke them. The three cost views hold per-user spend and must stay service-role only.

**3d. `authenticated` can read only the user-facing columns of `job_evaluations`.**

```sql
select string_agg(column_name, ', ' order by column_name) as readable_columns, count(*) as n
from information_schema.column_privileges
where table_schema = 'public' and table_name = 'job_evaluations'
  and grantee = 'authenticated' and privilege_type = 'SELECT';
```

Expected: `n = 24`. The list must **not** contain `request_key`, `lease_token`, `lease_expires_at`, `quota_day`, `quota_charged`, `requirements_checkpoint`, `evidence_checkpoint`, `validation_error_codes`, any `*_tokens` column, `estimated_cost_usd`, `latency_ms` or any `*_provider_model` column.

**3e. The RPCs are service-role only and `SECURITY DEFINER`.**

```sql
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       p.prosecdef as security_definer,
       has_function_privilege('anon', p.oid, 'execute')          as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
       has_function_privilege('service_role', p.oid, 'execute')  as service_role
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (
    'reserve_job_requirement_parse', 'complete_job_requirement_parse',
    'reserve_evidence_matching', 'complete_evidence_matching',
    'begin_job_evaluation', 'reserve_job_evaluation_cycle_attempt',
    'save_job_evaluation_checkpoint', 'complete_job_evaluation')
order by 1;
```

Expected: 8 rows. On every row `security_definer = true`, `anon = false`, `authenticated = false` and `service_role = true`. Exactly one `complete_job_requirement_parse` and one `complete_evidence_matching` row: the 13- and 18-argument versions (ending in `numeric`). An extra row with the old signature means file 6 did not drop it.

Then the cost function, which is a plain (not `SECURITY DEFINER`) service-role function:

```sql
select has_function_privilege('anon', 'public.job_evaluation_estimated_cost_usd(integer, integer, text, integer, integer, text)', 'execute') as anon,
       has_function_privilege('authenticated', 'public.job_evaluation_estimated_cost_usd(integer, integer, text, integer, integer, text)', 'execute') as authenticated,
       public.job_evaluation_estimated_cost_usd(1234, 1142, 'openai/gpt-5-mini', 3348, 3377, 'openai/gpt-5-mini') as sample_cost;
```

Expected: `false`, `false`, `0.010184`.

**3f. All three switches are off, and the provider is OpenRouter.**

```sql
select 'parser' as feature, mode, per_user_daily_limit, global_daily_limit, provider_id, provider_model from public.job_requirement_parser_configuration
union all
select 'matching', mode, per_user_daily_limit, global_daily_limit, provider_id, provider_model from public.evidence_matching_configuration
union all
select 'evaluation', mode, per_user_daily_limit, global_daily_limit, null, null from public.job_evaluation_configuration;
```

Expected: 3 rows, all `mode = 'off'`. Parser and matching show `openrouter_responses` / `openai/gpt-5-mini`; any other provider id makes both cycles fail with 503 `provider_unconfigured`. The default limits are 10 / 10 / 20 per user per day, with no global cap.

**3g. A price row exists for the configured model.** Without one, `estimated_cost_usd` is `null` (an unknown price is never guessed as 0).

```sql
select model, input_usd_per_mtok, output_usd_per_mtok, source from public.ai_model_prices where model = 'openai/gpt-5-mini';
```

Expected: 1 row, `0.25` / `2.00`. Re-check the OpenRouter model page before changing it.

---

## 4. Set the secrets

| Secret | Read by | Format | If missing |
|--------|---------|--------|------------|
| `JOB_REQUIREMENT_PARSER_API_KEY` | Cycle 1: `parse-job-requirements`, and `evaluate-job-fit` | OpenRouter API key (`sk-or-v1-…`) | 503 `*_unavailable` (`provider_unconfigured`), not retryable |
| `EVIDENCE_MATCHING_API_KEY` | Cycle 2: `match-candidate-evidence`, and `evaluate-job-fit` | OpenRouter API key (`sk-or-v1-…`) | same as above |
| `JOB_EVALUATION_SIGNING_KEY` | `evaluate-job-fit`, to sign replayed Cycle 1 / 2 payloads (HMAC-SHA256) | at least 32 characters, random | 503 `job_evaluation_unavailable` (`signing_unconfigured`). The function fails closed |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | all three | — | Supabase injects these automatically; don't set them |

> **There is no `OPENAI_API_KEY` secret for these functions.** None of the three reads that name (semantic validation and the chat assistant use their own OpenAI configuration). Each cycle reads its own key name, so the cycles can be revoked, rotated and tracked separately. You *may* store the same OpenRouter key value under both names; separate keys are preferable, and each can carry its own credit limit in the OpenRouter dashboard.

> **OpenRouter account privacy.** The request bodies ask OpenRouter to route only to upstream providers that don't store or train on prompts (`provider: { data_collection: "deny" }`). Also turn off prompt logging and "allow training" providers in the OpenRouter account's privacy settings, so the guarantee doesn't depend on the request flag alone.

**Generate the signing key.** It is 32 random bytes, encoded as 64 hex characters:

```bash
openssl rand -hex 32
# or, without OpenSSL:
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

**Set the secrets.** Use a file **outside the repository**, so the keys never land in shell history or git. `.env.production` inside the repo is *not* git-ignored.

```bash
# e.g. ~/careerfit-evaluation.secrets  (outside the repo)
JOB_REQUIREMENT_PARSER_API_KEY=sk-or-v1-...
EVIDENCE_MATCHING_API_KEY=sk-or-v1-...
JOB_EVALUATION_SIGNING_KEY=<64 hex chars from above>
```

```bash
npx supabase secrets set --env-file ~/careerfit-evaluation.secrets --project-ref "$PROJECT_REF"
npx supabase secrets list --project-ref "$PROJECT_REF"   # names + digests only; confirm all three appear
rm ~/careerfit-evaluation.secrets
```

Rotating `JOB_EVALUATION_SIGNING_KEY` later is safe for stored results. When an already-completed run is requested again, the server re-signs it with the current key. The only effect is that payloads a client already holds stop verifying, and those requests get 400 `invalid_signature`. The current `/job-analysis` UI does not send replays.

---

## 5. Deploy the functions

Deploy while all three switches are still off. Keep JWT verification on, which is the default: don't pass `--no-verify-jwt`. Each function also verifies the user itself and checks acceptance on the server.

```bash
npx supabase functions deploy parse-job-requirements   --project-ref "$PROJECT_REF"
npx supabase functions deploy match-candidate-evidence --project-ref "$PROJECT_REF"
npx supabase functions deploy evaluate-job-fit         --project-ref "$PROJECT_REF"
npx supabase functions list --project-ref "$PROJECT_REF"   # all three ACTIVE, new version numbers
```

---

## 6. Smoke test while switched off

Set up the shell. Use the anon key (`VITE_SUPABASE_ANON_KEY`), which is public. To get a test user's token, sign in to the production app as that user, then open DevTools → Application → Local Storage → `sb-<ref>-auth-token` → `access_token`. The token is valid for about one hour.

```bash
export FN="https://$PROJECT_REF.supabase.co/functions/v1"
export ANON_KEY=<anon key>
export ACCEPTED_JWT=<access_token of the accepted test user>
export OTHER_JWT=<access_token of the non-accepted user>

cat > /tmp/smoke-evaluate.json <<'EOF'
{
  "language": "en",
  "jobDescription": "Monitoring & Evaluation Officer\nLocation: Gaza City\n\nRequirements:\n- Bachelor's degree in Statistics or a related field.\n- Minimum 3 years of experience in monitoring and evaluation.\n- Advanced Excel skills.\n\nOnly candidates who currently reside in the Gaza Strip will be considered.",
  "idempotencyKey": "smoke-run-0001-evaluate"
}
EOF

post() { curl -sS -o /dev/stderr -w "HTTP %{http_code}\n" -X POST "$FN/$1" \
  -H "apikey: $ANON_KEY" -H "Content-Type: application/json" "${@:2}"; }
```

| # | Check | Command | Expected |
|---|-------|---------|----------|
| 6.1 | No token | `post evaluate-job-fit --data @/tmp/smoke-evaluate.json` | `401`: the gateway rejects it, or the function returns `unauthorized` |
| 6.2 | **Eligibility gate**: not accepted | `post evaluate-job-fit -H "Authorization: Bearer $OTHER_JWT" --data @/tmp/smoke-evaluate.json` | `403` `job_analysis_access_denied` |
| 6.3 | Accepted, switched off | `post evaluate-job-fit -H "Authorization: Bearer $ACCEPTED_JWT" --data @/tmp/smoke-evaluate.json` | `503` `job_evaluation_disabled`, `retryable: false` |
| 6.4 | Same as 6.2 on Cycle 1 | `post parse-job-requirements -H "Authorization: Bearer $OTHER_JWT" --data '{"language":"en","jobDescription":"…80+ chars…"}'` | `403` |
| 6.5 | Same as 6.2 on Cycle 2 | `post match-candidate-evidence -H "Authorization: Bearer $OTHER_JWT" --data '{}'` | `403` (access is checked before the body is read) |

After 6.3, **no row** has been written to `job_evaluations` or `job_evaluation_daily_usage`.

---

## 7. Switch it on

`evaluate-job-fit` runs Cycle 1 and Cycle 2 **through their own switches**, so all three switches must be on. Start with a small global cap; raise it in step 9.

```sql
begin;
update public.job_requirement_parser_configuration set mode = 'on', global_daily_limit = 100, updated_at = now() where singleton;
update public.evidence_matching_configuration      set mode = 'on', global_daily_limit = 100, updated_at = now() where singleton;
update public.job_evaluation_configuration         set mode = 'on', global_daily_limit = 25, updated_at = now() where singleton;
commit;
```

Re-run 3f. Expected: all three are `on`; evaluation has `global_daily_limit = 25`, parser and matching `100`.

> The limits live **only** in these tables. The evaluation limits count **runs** per UTC day; the parser and matching limits count **AI attempts** in a rolling 24 hours, and their global cap also covers the attempts made inside evaluation runs, so set it above `evaluation global_daily_limit × max_cycle_attempts_per_run` (25 × 3 = 75). Without a global cap on parser and matching, an accepted user can call `parse-job-requirements` / `match-candidate-evidence` directly with no platform-wide ceiling.
>
> **What a charge covers.** One run uses one unit of the evaluation quota, whatever happens inside it: up to `max_cycle_attempts_per_run` (default 3) AI attempts per step, so up to 6 attempts (9 provider calls, as a Cycle 2 attempt makes two) per counted run. A resumed run is not charged again. A run that fails for good is refunded **only if it made no AI attempt**; once a provider call has been made, the charge stays. Every attempt, failed ones included, counts toward the standalone endpoints' limits.

---

## 8. Live smoke test

Run these in order, with the accepted user. `<TEST_USER_ID>` is that user's `auth.users.id`.

**8.1 Happy path**
- [ ] `post evaluate-job-fit -H "Authorization: Bearer $ACCEPTED_JWT" --data @/tmp/smoke-evaluate.json`
- [ ] Expected: `HTTP 200` and `"ok": true`, with `"idempotentReplay": false` and an `evaluationId`. The response contains `evaluation.decision.decision` (one of `APPLY_NOW`, `APPLY_WITH_CONDITIONS`, `IMPROVE_FIRST`, `DO_NOT_APPLY`) and `evaluation.eligibility.status`. Both `requirementParseResultSignature` and `candidateEvidenceSignature` are present and start with `v1.`, and `sources` is `{ "requirements": "server_parsed", "evidence": "server_matched" }`.
- [ ] The Gaza residency line in the sample posting comes back as a `DISQUALIFIER` in `requirementParseResult.requirements`.

Then check the database:

```sql
select id, status, outcome, decision, eligibility_status, requirements_source, evidence_source,
       requirement_parse_attempt_count, evidence_matching_attempt_count, total_tokens, lease_token, completed_at
from public.job_evaluations where user_id = '<TEST_USER_ID>' order by created_at desc limit 3;

select scope_key, run_count from public.job_evaluation_daily_usage
where usage_day = (now() at time zone 'utc')::date order by scope_key;

select 'parse' as cycle, status, outcome, total_tokens, created_at from public.job_requirement_parse_attempts where user_id = '<TEST_USER_ID>'
union all
select 'match', status, outcome, total_tokens, created_at from public.evidence_matching_attempts where user_id = '<TEST_USER_ID>'
order by created_at desc limit 4;
```

- [ ] The latest `job_evaluations` row has `status = 'succeeded'`, `lease_token` null, `total_tokens > 0`, and both attempt counts equal to `1`.
- [ ] Cost, estimated vs actual:
  ```sql
  select evaluation_id, estimated_checkpointed_cost_usd, estimated_all_attempts_cost_usd, actual_cost_usd,
         attempt_count, metered_attempt_count, actual_cost_attempt_count, unmetered_attempt_count
  from public.job_evaluation_costs where user_id = '<TEST_USER_ID>' order by created_at desc limit 1;
  ```
  Expected: `estimated_checkpointed_cost_usd` is not null and equals `estimated_all_attempts_cost_usd` (one attempt per step, both succeeded); `attempt_count = 2`, `metered_attempt_count = 2`, `unmetered_attempt_count = 0`. `actual_cost_usd` is OpenRouter's reported charge: if it is `null` (`actual_cost_attempt_count = 0`), the Responses endpoint did not return `usage.cost`, so reconcile with the OpenRouter activity page instead. The two figures should be close; a large gap means the price row is out of date.
- [ ] `user:<TEST_USER_ID>` and `global` each have `run_count = 1`. Add any runs made earlier today.
- [ ] There is one `parse` attempt and one `match` attempt, both `status = 'succeeded'` with tokens recorded.
- [ ] Both attempts carry the run:
  ```sql
  (select 'parse' as cycle, job_evaluation_id, provider_id, provider_model, provider_cost_usd
   from public.job_requirement_parse_attempts where user_id = '<TEST_USER_ID>' order by created_at desc limit 1)
  union all
  (select 'match', job_evaluation_id, provider_id, provider_model, provider_cost_usd
   from public.evidence_matching_attempts where user_id = '<TEST_USER_ID>' order by created_at desc limit 1);
  ```
  Expected: `job_evaluation_id` = the run's id, `openrouter_responses`, `openai/gpt-5-mini`.

**8.2 Idempotency: the same request again**
- [ ] Re-send exactly the same request (same body and same `idempotencyKey`).
- [ ] Expected: `HTTP 200`, `"idempotentReplay": true`, the **same** `evaluationId`, and the same decision.
- [ ] In the database: `run_count` is **unchanged**, no new attempt rows exist, and the `job_evaluations` row count is unchanged. A repeat is served from the stored result: no quota is used and no AI call is made.

**8.3 Idempotency: a new key is a new run**
- [ ] Change `idempotencyKey` to `smoke-run-0002-evaluate` and send the request.
- [ ] Expected: `HTTP 200`, `"idempotentReplay": false`, a **new** `evaluationId`, and `run_count` +1.

**8.4 Concurrency (optional, recommended)**
- [ ] Fire two identical requests at the same time with a fresh key (`smoke-run-0003-evaluate`): `post … & post … & wait`.
- [ ] Expected: exactly one new run. The other response is either `409` `job_evaluation_in_progress` (`retryable: true`) or a `200` with `idempotentReplay: true`. `run_count` goes up by exactly 1.

**8.5 A signed replay cannot be edited**
- [ ] Take `requirementParseResult` and `requirementParseResultSignature` from the 8.1 response. Send them back with the original `language` and `idempotencyKey`, but change `jobDescription` (append a sentence).
- [ ] Expected: `HTTP 400` `invalid_request`, with `fieldErrors` containing `{ "path": "requirementParseResultSignature", "code": "invalid_signature" }`.

**8.6 Privacy: users read only their own rows and only the user-facing columns**

```bash
curl -sS "https://$PROJECT_REF.supabase.co/rest/v1/job_evaluations?select=id,decision,eligibility_status" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ACCEPTED_JWT"        # own rows only
curl -sS "https://$PROJECT_REF.supabase.co/rest/v1/job_evaluations?select=id,request_key" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ACCEPTED_JWT"        # must fail: permission denied (42501)
curl -sS "https://$PROJECT_REF.supabase.co/rest/v1/job_evaluations?select=id" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $OTHER_JWT"           # must be []
curl -sS -X POST "https://$PROJECT_REF.supabase.co/rest/v1/job_evaluations" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ACCEPTED_JWT" -H "Content-Type: application/json" \
  --data '{"user_id":"<TEST_USER_ID>","request_key":"'"$(printf 'a%.0s' {1..64})"'"}'  # must fail: permission denied
curl -sS -X POST "https://$PROJECT_REF.supabase.co/rest/v1/rpc/begin_job_evaluation" \
  -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ACCEPTED_JWT" -H "Content-Type: application/json" \
  --data '{"p_user_id":"<TEST_USER_ID>","p_request_key":"'"$(printf 'a%.0s' {1..64})"'"}'  # must fail: permission denied
```

**8.7 Quota**
- [ ] `update public.job_evaluation_configuration set per_user_daily_limit = 0 where singleton;`
- [ ] Send a request with a fresh key. Expected: `429` `job_evaluation_quota_exceeded`.
- [ ] Re-send the 8.1 request (its key). Expected: still `200` with `idempotentReplay: true`, because completed runs are never charged again.
- [ ] A failed run that made AI calls keeps its charge. Not tested live (it needs a failing provider); `npm run test:evaluation-pipeline` covers it ("The refund hole is closed").
- [ ] Restore the limit: `update public.job_evaluation_configuration set per_user_daily_limit = 20 where singleton;`

**8.8 Standalone endpoints**
- [ ] `post parse-job-requirements -H "Authorization: Bearer $ACCEPTED_JWT" --data '{"language":"en","jobDescription":"<same text as 8.1>"}'` returns `200` with `ok: true`.
- [ ] `post match-candidate-evidence -H "Authorization: Bearer $ACCEPTED_JWT" --data '{"language":"en","jobDescription":"<same>","requirementParseResult":{"contractVersion":"<from previous>","requirements":[<from previous>]}}'` returns `200` with `ok: true` and `evidence`, `matches` and `summary`. The parse response returns `contractVersion` and `requirements` as two separate top-level fields: wrap them together as shown.

**8.9 UI**
- [ ] Signed in as the accepted user, `/job-analysis` runs an analysis end to end in both English and Arabic.
- [ ] As the non-accepted user, the page shows the access-denied state rather than an error.
- [ ] Where a years requirement is partly met, the requirement matrix and the action plan show a **"Why it falls short"** line (EN) / **"سبب النقص"** (AR) above the gap note. It names the cause the evidence shows: undated work entry, domain not named on the work entry, too few dated years, or projects only.
- [ ] The Supabase dashboard → Edge Functions → Logs show no unexpected errors for the three functions. A `evaluate-job-fit unexpected failure` line there is an incident.

---

## 9. Go live

- [ ] Raise the global cap to the agreed launch value. Use `null` for no cap, but only as a deliberate decision.
  ```sql
  update public.job_evaluation_configuration set global_daily_limit = <agreed>, updated_at = now() where singleton;
  ```
- [ ] Record the date, commit SHA, function versions and both reviewers in the release notes.
- [ ] For the first week, check daily usage and failures:
  ```sql
  select usage_day, scope_key, run_count from public.job_evaluation_daily_usage
  where scope_key = 'global' order by usage_day desc limit 7;

  select date_trunc('day', created_at) as day, status, outcome, failed_stage, count(*), sum(total_tokens) as tokens
  from public.job_evaluations group by 1, 2, 3, 4 order by 1 desc, 5 desc;

  -- All AI spend (runs + standalone endpoints), estimated vs actual.
  select * from public.ai_attempt_daily_costs order by usage_day desc, cycle limit 14;
  ```
  Watch `unmetered_attempt_count` (calls with no known usage: timeouts, network / HTTP errors). Those may still be billed, so compare `actual_cost_usd` with the OpenRouter dashboard, not only the estimate.

---

## 10. Kill switch and rollback

**Kill switch.** It takes effect instantly, needs no redeploy, and loses no data. New requests get 503 `*_disabled`, and runs that are already stored stay readable.

```sql
update public.job_evaluation_configuration         set mode = 'off', updated_at = now() where singleton;
-- and, to stop the standalone endpoints too:
update public.job_requirement_parser_configuration set mode = 'off', updated_at = now() where singleton;
update public.evidence_matching_configuration      set mode = 'off', updated_at = now() where singleton;
```

**Revoke the AI keys.** If a key is compromised, revoke it at the provider, then run `npx supabase secrets unset <NAME> --project-ref "$PROJECT_REF"`. The affected cycle fails closed with 503.

**Full rollback.** This **deletes stored evaluations** and needs a joint decision. Run the rollback statements from each file's header comment in **reverse order of section 2**: quota hardening (7), cost attribution (6: its attempt columns reference `job_evaluations`, so it must go before phase 3), provider (5), cost (4), then phase 3, evidence matching, and the parser. The phase 3 tables have foreign keys to the attempt tables of the other two.

---

## Upgrading an existing deployment

For a production database where files 1–4 are already applied and the pipeline is live. This brings in the OpenRouter provider id, cost attribution and quota hardening (files 5–7) and the matching Edge Functions. Don't apply anything without the joint review.

1. **Tests pass on the commit you deploy** (section 0, including `npm run build`).
2. **Compare live definitions** with the files the new SQL copies (each file's header lists the `pg_get_functiondef` queries). Stop on any difference other than whitespace.
3. **Record the current provider configuration** (needed for rollback):
   ```sql
   select 'parser' as cycle, mode, provider_id, provider_model from public.job_requirement_parser_configuration
   union all
   select 'matching', mode, provider_id, provider_model from public.evidence_matching_configuration;
   ```
4. **Apply `job_evaluation_cost_attribution_review.sql` (6).** Safe while live: the old functions call the attempt RPCs without `p_provider_cost_usd`, which now defaults to null.
5. **Apply `job_evaluation_quota_hardening_review.sql` (7).** Safe while live: it changes only refund and counting rules.
6. **Kill switch on** (section 10): set `mode = 'off'` on all three configuration tables. From here the old code (`openai_responses`) and the new code (`openrouter_responses`) disagree, so nothing may run.
7. **Apply `job_evaluation_openrouter_provider_review.sql` (5).**
8. **Set the secrets** (section 4) if the two keys aren't OpenRouter keys yet.
9. **Deploy** `parse-job-requirements`, `match-candidate-evidence` and `evaluate-job-fit` (section 5).
10. **Switch on** (section 7, including the parser and matching `global_daily_limit`), then re-run 3b–3g and the live smoke test (section 8).

Steps 6–10 take a few minutes; requests in that window get 503 `*_disabled` (not retryable, not charged).

### Gap closure, application window, and compensation policy v2 (no SQL)

This change has no SQL and no new secrets. See `docs/EVALUATION_GAP_POLICY.md` for the rules themselves.

- **Deploy** `evaluate-job-fit` (Cycle 3 lives in it) and, if application materials are deployed, `generate-application-materials` (audit v2). `parse-job-requirements` and `match-candidate-evidence` are unchanged.
- **The policy version is now `evaluation-policy.v2-draft`.** It's part of the run's request key, so after the deploy the same posting is evaluated afresh, and charged once, instead of replaying a v1 run. Stored v1 results stay readable; they just have no `closure` or `applicationWindow`.
- **`applicationWindowDays` is optional.** Without it the response has the same shape, plus `closure` on each gap and `applicationWindow: { daysRemaining: null, notCloseableInWindowIds: [], decisiveGapIds: [], effect: "NONE" }`. With it, a MANDATORY gap that can't close in time can lower the decision (see the policy doc).
- **Smoke check (section 8):** run one analysis with a deadline about 30 days away. In `job_evaluations.result`, every `gapAnalysis` entry has a `closure`, and `applicationWindow.daysRemaining` is the number of days you picked.
