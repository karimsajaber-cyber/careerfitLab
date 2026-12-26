# Isolated AI testing

**Review only.** The patch leaves existing modes unchanged and authorizes no test accounts.
Karim and Nesma should compare the target schema, independently review the change
and authorize a live integration test before relying on this in production.
Do not run the normal activation instructions for a restricted test.

| Mode | Full pipeline | Standalone parser and matching |
| --- | --- | --- |
| OFF | Disabled | Each follows its own switch and normal quotas |
| TEST | Accepted applicant with saved evidence and active Auth UUID grant, test key only | Disabled for everyone |
| ON | Existing accepted users, normal keys, daily limits and retries | Each follows its own switch and normal quotas |

Modes apply to the whole installation. **If normal service is ON, leave it ON
and use a separate, isolated installation for TEST.** The admin controls refuse
to replace ON. All three switches must be OFF to enter TEST. Outside TEST,
an enabled standalone endpoint continues to use its normal credential.

One evaluation can send three OpenRouter requests, all to `openai/gpt-5-mini`
through `openrouter_responses`. Parsing creates one attempt, extraction and
matching share a second, and the final decision is deterministic. The existing
signing key protects replay. TEST signatures cannot cross into ON or vice versa.
Existing ON signatures remain valid. Each paid step requires a fresh database reservation.
The last check runs inside the matching timeout. Only the TEST secret is passed
to those providers. An absent or blank key stops before reservation. A rejected
key can consume an allowance. Neither case selects another credential.

## Local verification

Use the locked install and the scripts in `package.json`. The extra integration
script needs `pg` and local PostgreSQL 15+ binaries. This Windows example uses
a temporary prefix and leaves project dependencies alone.

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
$env:CAREERFIT_PG_TEST_DIR = Join-Path $env:TEMP 'careerfit-scoped-db-306d5bc'
npm.cmd install --prefix $env:CAREERFIT_PG_TEST_DIR --ignore-scripts --no-save --no-audit --no-fund @embedded-postgres/windows-x64@19.0.0-beta.20 pg@8.23.1
$env:CAREERFIT_PG_BIN = Join-Path $env:CAREERFIT_PG_TEST_DIR 'node_modules\@embedded-postgres\windows-x64\native\bin'
npm.cmd run test:scoped-evaluation
```

Alternatively point `CAREERFIT_PG_BIN` at the directory containing `initdb`
and `pg_ctl`, and `CAREERFIT_PG_TEST_DIR` at a prefix containing `node_modules/pg`.
The script starts an empty SCRAM-protected loopback cluster, loads only the
evaluation dependencies, runs the three real HTTP handlers with fake Supabase
transport and fake provider responses, exercises rollback and removes the cluster.
It simulates Auth and admin membership. Price access comes from the migration.
It does not exercise PostgREST, a hosted gateway, key validity or live costs.

## Review and deployment order

1. Record the approved commit, project ref, existing function versions, all
   three modes and limits, policies, constraints, grants, function owners and
   bodies. Check PostgreSQL 15+, `auth.users`, `auth.uid()`, `auth.role()`,
   and the actual `public.is_admin()` definition and membership source. Confirm
   it returns true only for trusted administrators. Verify the applicant,
   accepted application and saved profile joins in
   [the original preflight](EVALUATION_DEPLOYMENT_RUNBOOK.md#1-preflight-in-the-sql-editor-read-only).
   Inspect `pg_get_functiondef` for the following and stop on unexplained drift.
   The migration expects the standard generated constraint names and the same
   trusted owner for the wrapped reservation and new functions.

   | Definitions | Reviewed source under `supabase/` |
   | --- | --- |
   | Begin, checkpoint, original constraints | `job_evaluation_phase_3_review.sql` |
   | Cycle reservation, attempt completion, views | `job_evaluation_cost_attribution_review.sql` |
   | Run completion, both standalone reservations | `job_evaluation_quota_hardening_review.sql` |
   | Prices and estimate | `job_evaluation_cost_review.sql` |
   | Stage constraints, provider rows | `job_requirement_parser_phase_1_review.sql`, `evidence_matching_review.sql`, `job_evaluation_openrouter_provider_review.sql` |

2. On a fresh installation only, review and apply the seven base files in the
   [existing order](EVALUATION_DEPLOYMENT_RUNBOOK.md#2-apply-the-sql-seven-files-in-this-order).
   Keep all modes OFF. On an existing installation skip those files. Verify
   there are no conflicting new objects, overloads or dependencies. Record
   existing price privileges. The migration grants `service_role` SELECT on
   the model and two unit price columns used by the invoker views. Verify
   cost reads after migration. Do not expand client grants.
3. Apply `supabase/job_evaluation_scoped_testing_review.sql` once as a single
   transaction. It has a three-second lock timeout. On contention roll back
   and reschedule. Validate the request-key constraint separately to avoid a
   table scan under the migration's exclusive lock.

   ```sql
   alter table public.job_evaluations validate constraint job_evaluations_request_key_check;
   ```

4. Verify modes and production limits are unchanged, test accounts are empty,
   RLS is on with no client policies for the new table, and the original
   read-own column grants remain unchanged. Only authenticated admins can use
   the three admin RPCs. Only service role can use test begin and reservation.
   The renamed recording function and lease helper must be owner-only. Check
   the PostgREST schema cache recognizes the new signatures. Check secret
   **names** in the intended project without retrieving or printing values.
   Confirm with the owner that `CAREERFIT_TEST_OPENROUTER_API_KEY` is dedicated
   to Karim. Leave both normal keys and `JOB_EVALUATION_SIGNING_KEY` untouched.
5. From the reviewed checkout deploy in this order, checking the project ref,
   version and authentication settings after each step. If the materials
   generator is absent, leave it absent and include its guard on any future
   deployment. Its guard stops a TEST result starting another paid workflow.

   ```powershell
   npx supabase functions deploy generate-application-materials --project-ref $env:PROJECT_REF
   npx supabase functions deploy parse-job-requirements --project-ref $env:PROJECT_REF
   npx supabase functions deploy match-candidate-evidence --project-ref $env:PROJECT_REF
   npx supabase functions deploy evaluate-job-fit --project-ref $env:PROJECT_REF
   ```

6. Wait for old workers to drain. Confirm all modes OFF on the test target.
   Verify unauthenticated, unaccepted and OFF responses without authorizing
   a paid call. Never use this procedure to interrupt a running ON service.

### Time budgets

| Operation | Source default | Allowed range |
| --- | ---: | ---: |
| Parse | 45 s | 1–120 s |
| Extract | 30 s | 1–60 s |
| Match | 45 s | 1–60 s |
| Support operation | 1.5 s | 0.1–5 s |
| Run lease | 240 s | 30–900 s |

Initial configuration reads use 1.5 s. The normal per-cycle cap defaults to
three attempts (1–10). TEST permits one per step. Read the actual three rows
and verify platform time limits and lease headroom before activation. Maximum
provider settings alone total 240 s. The defaults do not guarantee completion.

## Authorized activation

Use the existing authenticated admin session. The controls are Supabase RPCs
with `auth.uid()` and `public.is_admin()` checks. No client has direct write
access. In the trusted Vite development app, sign in at `/admin` against
the reviewed test project. The following examples use its existing admin
client. Verify the project and signed-in administrator first. Never paste
a token or a provider credential into the console.

```js
const { getAdminSupabase } = await import("/src/lib/supabase.js")
const admin = getAdminSupabase()
async function settings(name, args = {}) {
  const { data, error } = await admin.rpc(name, args)
  if (error) throw error
  return data
}
await settings("admin_get_job_evaluation_testing")
```

Confirm OFF, inspect all accounts and verify Karim's UUID against Supabase
Auth and his accepted application and saved profile. The first grant should
be the only active entry. Use an approved short expiry. This example uses
15 minutes.

```js
const userId = "<verified Auth UUID>"
await settings("admin_set_job_evaluation_test_account", {
  p_user_id: userId, p_run_limit: 1,
  p_expires_at: new Date(Date.now() + 15 * 60_000).toISOString()
})
await settings("admin_get_job_evaluation_testing")
```

Check that the intended account shows `used = 0`, `run_limit = 1` and the
expected expiry. Revoke any other active grants before enabling. Only after
authorization for the controlled live test, run the following separately.

```js
await settings("admin_set_job_evaluation_test_mode", { p_enabled: true })
```

Confirm another eligible account receives a disabled response and both
standalone calls return disabled. Use Karim's ordinary user session to
submit one valid posting through `/job-analysis`. Repeating the identical
request while authorized returns the stored result with no extra calls.
A new request hits the allowance. A new profile, posting, window or
idempotency key can produce a new request. A test run cannot start paid
application materials.

The cap is per Auth UUID across all time, from 0 to 1000. An atomic
reservation consumes one allowance even on provider failure, timeout, lost
response or a signed replay with a new request key. A failed or interrupted
TEST run cannot resume paid work. Never increase the limit automatically.
Additional accounts require separate explicit grants. Each grant edit
invalidates remaining steps of earlier runs. Regranting does not reset usage.
If a second run is separately authorized after one use, set the absolute
limit to 2 and use a new request key.

Expiry or exhaustion stops new runs automatically. It never opens normal
access. A request already dispatched may still finish or incur charges.
An authorized reservation is the cutoff for each call. Disable promptly
after the test.

## Disable and verify

```js
await settings("admin_set_job_evaluation_test_mode", { p_enabled: false })
await settings("admin_get_job_evaluation_testing")
```

Expect all three switches OFF and every grant zeroed. To revoke one account
without changing the mode, call `admin_set_job_evaluation_test_account` with
its UUID, `p_run_limit: 0` and `p_expires_at: null`. If configuration is
missing or inconsistent, revoke active grants individually and have the
database owner investigate the switches. Never turn production ON as a
recovery step. Normal ON activation remains a separate operations decision.

Review the private cost view with a privileged database operator. Existing
aggregate views still include all spend. Filter on `is_test` to separate it.

```sql
select job_evaluation_id, cycle, status, is_test, total_tokens,
       is_metered, estimated_usd, actual_usd
from public.scoped_ai_attempt_costs
where job_evaluation_id = '<evaluation UUID>'::uuid;
```

Expect two labeled rows on a fresh full success. Compare actual usage with
Karim's OpenRouter account. Missing usage or a null charge is inconclusive.
Verify normal daily counters and standalone allowances were unaffected.

## Rollback

1. Prefer disabling TEST. Confirm all switches OFF on the test installation,
   revoke grants and drain outstanding calls. Never apply the rollback with
   a TEST switch active. On an unaffected ON deployment leave service running.
2. After review, run `supabase/job_evaluation_scoped_testing_rollback_review.sql`
   as one transaction. It removes TEST entry points, restores the old mode
   constraints and cycle reservation, closes abandoned TEST leases and keeps
   historical records, key separation, the private view, its price access and standalone quota
   exclusions. The forward file is single-use. A future reinstallation must
   account for retained objects.
3. If code rollback is needed, restore the recorded versions of
   `evaluate-job-fit`, `match-candidate-evidence`, then `parse-job-requirements`.
   Retain the materials guard while TEST records exist. Restoring the old
   generator would allow those records to start a separate paid request.
4. Verify modes, limits, RLS, grants, denied TEST RPCs and preserved cost
   history. Recheck normal behavior with mocks before any authorized live use.
   Do not rotate secrets, delete evaluations or replay the seven base files.
