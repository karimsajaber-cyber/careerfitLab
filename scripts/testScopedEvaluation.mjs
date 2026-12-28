// Offline integration test. Starts a fresh loopback-only cluster, never accepts
// a database URL. See docs/SCOPED_AI_TESTING.md for local prerequisites.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID, randomInt } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { ENGLISH_ME_OFFICER as job, toProviderSnakeCase } from "../supabase/functions/_shared/jobRequirementFixtures.mjs";
import { ENGLISH_ME_CANDIDATE as candidate } from "../supabase/functions/_shared/evidenceMatchingFixtures.mjs";

const prefix = process.env.CAREERFIT_PG_TEST_DIR;
const { Pool } = createRequire(prefix ? path.resolve(prefix, "package.json") : import.meta.url)("pg");
const temp = await mkdtemp(path.join(tmpdir(), "careerfit-evaluation-"));
const dir = path.join(temp, "data");
const bin = process.env.CAREERFIT_PG_BIN || "";
const port = randomInt(49152, 65536);
const password = randomBytes(32).toString("hex");
const db = new Pool({ host: "127.0.0.1", database: "postgres", port, user: "postgres", password, ssl: false });
const ctl = (...args) => execFileSync(path.join(bin, "pg_ctl"), ["-D", dir, "-w", ...args], { windowsHide: true, stdio: "ignore" });
const sql = (text, values) => db.query(text, values);
const read = (file) => readFile(path.join("supabase", file), "utf8");
const admin = randomUUID(), tester = randomUUID(), other = randomUUID();
const fixtures = ["job_requirement_parser_phase_1", "evidence_matching", "job_evaluation_phase_3",
  "job_evaluation_cost", "job_evaluation_openrouter_provider", "job_evaluation_cost_attribution",
  "job_evaluation_quota_hardening", "job_evaluation_scoped_testing"];

async function setup() {
  await sql(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
    create function auth.role() returns text language sql as
      $$ select current_setting('test.role',true) $$;
    create function public.is_admin() returns boolean language sql as
      $$ select auth.uid() = '${admin}'::uuid $$;
    create table applicants(id uuid primary key, auth_user_id uuid);
    create table applications(id uuid primary key default gen_random_uuid(), applicant_id uuid, status text);
    create table career_profiles(user_id uuid primary key, profile_data jsonb);
    grant usage on schema auth to authenticated, service_role;
    grant select on applicants, applications, career_profiles to service_role;
    insert into auth.users values ('${tester}'), ('${other}'), ('${admin}');
    insert into applicants select id,id from auth.users;
    insert into applications(applicant_id,status) select id,'accepted' from applicants;
  `);
  await sql("insert into career_profiles select id,$1::jsonb from auth.users", [candidate.storedProfile]);
  for (const fixture of fixtures) await sql(await read(fixture + "_review.sql"));
  await sql("alter table public.job_evaluations validate constraint job_evaluations_request_key_check");
  await service("select estimated_usd from scoped_ai_attempt_costs");
  await assert.rejects(service("select source from ai_model_prices"), { code: "42501" });
  console.log("PostgreSQL", (await sql("show server_version")).rows[0].server_version, "migration PASS");
}

async function as(role, uid, text, args = []) {
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query("set local role " + role);
    await client.query("select set_config('test.uid',$1,true), set_config('test.role',$2,true)", [uid, role]);
    const { rows } = await client.query(text, args);
    await client.query("commit");
    return rows;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
const service = (text, args) => as("service_role", "", text, args);
const control = async (expr, args) => (await as("authenticated", admin, "select " + expr + " as value", args))[0].value;
const grant = (id, limit) => control("admin_set_job_evaluation_test_account($1,$2,now()+interval '1 hour')", [id,limit]);
const mode = enabled => control("admin_set_job_evaluation_test_mode($1)", [enabled]);

// Replace only the Supabase transport and Deno environment. Execute actual
// handlers, authentication plumbing, adapters and named SQL RPC arguments.
const handlers = {};
const calls = [], reads = [], errors = [];
const secrets = {
  JOB_EVALUATION_SIGNING_KEY: "fictional-signing-value-for-offline-tests",
  CAREERFIT_TEST_OPENROUTER_API_KEY: "isolated",
  JOB_REQUIREMENT_PARSER_API_KEY: "normal-parser",
  EVIDENCE_MATCHING_API_KEY: "normal-matching",
};
const client = {
  auth: { async getUser(token) {
    const id = { tester, other }[token];
    return { data: { user: id ? { id, user_metadata: { user_id: tester } } : null } };
  } },
  from(table) {
    const filters = [], args = [];
    return {
      select(columns) { this.columns = columns; return this; },
      eq(column, value) { filters.push(column + " = $" + args.push(value)); return this; },
      limit() { return this; },
      async maybeSingle() {
        const rows = await service(`select ${this.columns} from ${table} where ${filters.join(" and ")}`, args);
        return { data: rows[0] };
      },
    };
  },
  async rpc(name, params) {
    const named = Object.keys(params).map((key, i) => key + " => $" + (i + 1)).join(",");
    try {
      const [row] = await service(`select ${name}(${named}) as data`, Object.values(params));
      return row;
    } catch (error) {
      errors.push([name, error.message]);
      return { error };
    }
  },
};
const fields = { professionalSummary: "professional_summary", skills: "skills", experienceSummary: "experience_summary", educationSummary: "education_summary" };
const responses = {
  job_requirements: { requirements: toProviderSnakeCase(job.providerRequirements) },
  candidate_evidence: { evidence: candidate.providerEvidence.map(e => ({
    source_field: fields[e.sourceField], tier: e.tier, source_excerpt: e.sourceExcerpt,
    dates: e.dateText ? { start_text: e.dateText.start, end_text: e.dateText.end } : null,
  })) },
  requirement_matches: { matches: candidate.providerMatches.map(m => ({
    requirement_id: m.requirementId, status: m.status, matched_evidence_ids: m.matchedEvidenceIds,
    requirement_specific_strength: m.requirementSpecificStrength, gap_severity: m.gapSeverity,
    gap_resolution: m.gapResolution, accepted_alternative_snippet: m.acceptedAlternativeSnippet,
    rationale: m.rationale, gap_note: m.gapNote,
  })) },
};
let intercept;
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body), step = body.text.format.name;
  calls.push([step, init.headers.Authorization]);
  if (url !== "https://openrouter.ai/api/v1/responses" || body.model !== "openai/gpt-5-mini") errors.push("Unexpected provider");
  const override = await intercept?.(step);
  if (override) return override;
  return Response.json({ status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(responses[step]) }] }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, cost: 0.001 },
  });
};
async function loadHandlers() {
  globalThis.testClient = client;
  for (const name of ["parse-job-requirements", "match-candidate-evidence", "evaluate-job-fit"]) {
    globalThis.Deno = {
      env: { get(key) { reads.push(key); return key.startsWith("SUPABASE_") ? "mock" : secrets[key]; } },
      serve(handler) { handlers[name] = handler; },
    };
    const result = await build({
      entryPoints: ["supabase/functions/" + name + "/index.ts"], bundle: true, write: false, format: "esm",
      plugins: [{ name: "offline", setup(builder) {
        builder.onResolve({ filter: /^https:/ }, args => ({ path: args.path, namespace: "fake" }));
        builder.onLoad({ filter: /.*/, namespace: "fake" }, () => ({ contents: "export const createClient = () => globalThis.testClient" }));
      } }],
    });
    await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
  }
}
const posting = { language: job.language, jobDescription: job.jobDescription };
async function request(endpoint = "evaluate-job-fit", token = "tester", extra = {}) {
  const response = await handlers[endpoint](new Request("https://example.test/", {
    method: "POST", headers: { Authorization: "Bearer " + token }, body: JSON.stringify({ ...posting, ...extra }),
  }));
  assert.deepEqual(errors, []);
  return { status: response.status, ...await response.json() };
}
const evaluate = (key, token = "tester") => request(undefined, token, { idempotencyKey: String(key).padStart(16, "0") });

async function rejectForeignSignatures(local, foreign) {
  const before = calls.length;
  for (const field of ["requirementParseResultSignature", "candidateEvidenceSignature"]) {
    const response = await request(undefined, "tester", {
      requirementParseResult: local.requirementParseResult,
      requirementParseResultSignature: local.requirementParseResultSignature,
      candidateEvidence: local.candidateEvidence,
      candidateEvidenceSignature: local.candidateEvidenceSignature,
      [field]: foreign[field],
    });
    assert.equal(response.status, 400);
    assert.deepEqual(response.fieldErrors, [{ path: field, code: "invalid_signature" }]);
  }
  assert.equal(calls.length, before);
}

async function test() {
  await setup();
  await loadHandlers();
  for (const name of Object.keys(handlers)) assert.equal((await request(name)).status, 503);
  for (const role of ["authenticated", "anon"]) {
    for (const expr of [
      "admin_set_job_evaluation_test_mode(true)", "admin_get_job_evaluation_testing()",
      "admin_set_job_evaluation_test_account(auth.uid(),1,now()+interval '1 hour')",
      "begin_test_job_evaluation(null,null)", "reserve_test_job_evaluation_step(null,null,null)",
      "record_job_evaluation_cycle_attempt(null,null,null)",
    ]) await assert.rejects(as(role, tester, "select " + expr), { code: "42501" });
    await assert.rejects(as(role, tester, "select * from job_evaluation_test_accounts"), { code: "42501" });
    await assert.rejects(as(role, tester, "select * from scoped_ai_attempt_costs"), { code: "42501" });
    await assert.rejects(as(role, tester, "select model from ai_model_prices"), { code: "42501" });
    await assert.rejects(as(role, tester, "select test_grant_id from job_evaluations"), { code: "42501" });
  }
  await assert.rejects(mode(true), /No active/);
  assert.equal((await grant(tester, 1)).used, 0);
  assert.equal(await mode(true), "test");
  assert.equal((await evaluate(1, "invalid")).status, 401);
  assert.equal((await evaluate(1, "other")).status, 503);
  assert.equal((await request(undefined, "other", { userId: tester, mode: "test" })).status, 400);
  for (const name of ["parse-job-requirements", "match-candidate-evidence"]) {
    for (const token of ["tester", "other"]) assert.equal((await request(name, token)).status, 503);
  }
  // Simulate inconsistent switches. The database must still block both paths.
  await sql("update job_requirement_parser_configuration set mode='on'; update evidence_matching_configuration set mode='on'");
  for (const rpc of ["reserve_job_requirement_parse", "reserve_evidence_matching"]) {
    assert.equal((await service("select " + rpc + "($1) id", [tester]))[0].id, null);
  }
  await sql("update job_requirement_parser_configuration set mode='test'; update evidence_matching_configuration set mode='test'");
  await sql("update applications set status = 'pending'");
  assert.equal((await evaluate(1)).status, 403);
  await sql("update applications set status = 'accepted'");
  await sql("update career_profiles set profile_data = '{}'");
  assert.equal((await evaluate(1)).status, 422);
  await sql("update career_profiles set profile_data = $1", [candidate.storedProfile]);
  delete secrets.CAREERFIT_TEST_OPENROUTER_API_KEY;
  assert.equal((await evaluate(1)).status, 503);
  secrets.CAREERFIT_TEST_OPENROUTER_API_KEY = " ";
  assert.equal((await evaluate(1)).status, 503);
  secrets.CAREERFIT_TEST_OPENROUTER_API_KEY = "isolated";
  await sql("update evidence_matching_configuration set provider_model = 'other'");
  assert.equal((await evaluate(1)).status, 503);
  await sql("update evidence_matching_configuration set provider_model = 'openai/gpt-5-mini'");
  assert.equal(calls.length, 0);
  console.log("OFF, admin permissions, eligibility, direct endpoints, missing key and configuration PASS");

  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => evaluate(i)));
  assert.deepEqual(results.map(r => r.status).sort(), [200,429,429,429,429,429,429,429]);
  const winner = results.findIndex(r => r.ok);
  assert.equal((await evaluate(winner)).idempotentReplay, true);
  assert.equal((await evaluate(10)).status, 429);
  assert.deepEqual(calls, Object.keys(responses).map(name => [name, "Bearer isolated"]));
  assert.equal(reads.includes("JOB_REQUIREMENT_PARSER_API_KEY") || reads.includes("EVIDENCE_MATCHING_API_KEY"), false);
  assert.equal((await control("admin_get_job_evaluation_testing()")).accounts[0].used, 1);
  assert.deepEqual(await service("select run_count from job_evaluation_daily_usage"), []);
  assert.deepEqual(await service("select is_test, total_tokens, actual_usd::float from scoped_ai_attempt_costs order by total_tokens"),
    [{ is_test: true, total_tokens: 15, actual_usd: 0.001 }, { is_test: true, total_tokens: 30, actual_usd: 0.002 }]);
  console.log("8 concurrent keys, one successful TEST, replay, test-only credentials and costs PASS");

  const result = results[winner];
  const materials = await build({ entryPoints: ["supabase/functions/_shared/applicationMaterialsSupabase.ts"],
    bundle: true, format: "esm", write: false });
  const { createSupabaseApplicationMaterialsRepository } = await import("data:text/javascript;base64," +
    Buffer.from(materials.outputFiles[0].contents).toString("base64"));
  const repository = createSupabaseApplicationMaterialsRepository(client);
  assert.equal(await repository.loadEvaluation(tester, result.evaluationId), null);
  assert.equal((await request(undefined, "tester", {
    requirementParseResult: result.requirementParseResult,
    requirementParseResultSignature: result.requirementParseResultSignature,
  })).status, 429);
  assert.equal((await as("authenticated", other, "select id from job_evaluations")).length, 0);
  assert.equal((await as("authenticated", tester, "select id from job_evaluations")).length, 1);
  assert.equal((await grant(tester, 1)).used, 1);
  assert.equal((await evaluate(11)).status, 429);

  // Simulate a rejected key. Never retry with the production keys.
  await grant(other, 1);
  intercept = () => new Response(null, { status: 401 });
  assert.equal((await evaluate(12, "other")).status, 503);
  assert.equal((await evaluate(12, "other")).status, 429);
  assert.equal((await evaluate(13, "other")).status, 429);
  assert.equal(calls.length, 4);

  await grant(tester, 2);
  const expire = () => sql("update job_evaluation_test_accounts set expires_at=now() where user_id=$1", [tester]);
  intercept = async step => { if (step === "candidate_evidence") await expire(); };
  assert.equal((await evaluate(14)).status, 503);
  assert.equal((await evaluate(15)).status, 503);
  assert.equal(calls.length, 6);
  const [partial] = await service("select * from scoped_ai_attempt_costs where cycle='evidence' and status='failed'");
  assert.equal(partial.total_tokens, 15);
  assert.equal(Number(partial.actual_usd), 0.001);
  await grant(tester, 3);
  intercept = async step => { if (step === "job_requirements") await grant(tester, 0); };
  assert.equal((await evaluate(16)).status, 429);
  assert.equal(calls.length, 7);
  await grant(tester, 4);
  await sql("update job_requirement_parser_configuration set timeout_ms=1000");
  intercept = () => new Promise(() => {});
  assert.equal((await evaluate(17)).status, 504);
  assert.equal((await evaluate(17)).status, 429);
  assert.equal((await evaluate(18)).status, 429);
  assert.equal(calls.length, 8);
  intercept = null;
  assert.ok(calls.every(([, auth]) => auth === "Bearer isolated"));
  console.log("RLS, signed replay, materials isolation, invalid key, expiry, partial usage, revocation and timeout PASS");

  // A lost response must never give a retry a fresh lease. Race duplicate steps too.
  await grant(tester, 5);
  const begin = async () => (await service("select begin_test_job_evaluation($1,repeat('a',64)) r", [tester]))[0].r;
  const raced = await Promise.all([begin(), begin(), begin()]);
  assert.deepEqual(raced.map(r => r.state).sort(), ["in_progress", "in_progress", "started"]);
  const run = raced.find(r => r.state === "started");
  assert.equal((await begin()).state, "in_progress");
  const reserve = async (step, rpc = "reserve_test_job_evaluation_step") =>
    (await service("select " + rpc + "($1,$2,$3) r", [run.evaluation_id, run.lease_token, step]))[0].r.state;
  assert.equal(await reserve("requirements", "reserve_job_evaluation_cycle_attempt"), "lease_lost");
  assert.equal(await reserve("matching"), "exhausted");
  assert.deepEqual((await Promise.all([reserve("requirements"),reserve("requirements")])).sort(), ["exhausted", "reserved"]);
  await sql("update job_evaluations set lease_expires_at=now() where id=$1", [run.evaluation_id]);
  assert.equal((await begin()).state, "quota_exceeded");
  assert.equal(await reserve("evidence"), "exhausted");
  assert.equal(await mode(false), "off");
  assert.equal((await evaluate(19)).status, 503);
  await assert.rejects(mode(true), /No active/);
  await grant(tester, 6);
  await mode(true);
  await sql("delete from evidence_matching_configuration");
  assert.equal((await evaluate(20)).status, 503);
  await sql("insert into evidence_matching_configuration(singleton,mode) values(true,'test')");
  intercept = async step => { if (step === "candidate_evidence") await mode(false); };
  assert.equal((await evaluate(20)).status, 503);
  assert.equal(calls.length, 10);
  assert.equal((await control("admin_get_job_evaluation_testing()")).mode, "off");
  intercept = null;
  console.log("Duplicate reservations, abandoned lease and deactivation PASS");

  // An identical normal request must have its own key, quota and credentials.
  await sql(`
    update job_evaluation_configuration set mode='on';
    update job_requirement_parser_configuration set mode='on', per_user_daily_limit=2, global_daily_limit=2;
    update evidence_matching_configuration set mode='on', per_user_daily_limit=2, global_daily_limit=2;
  `);
  await assert.rejects(mode(true), /Unexpected pipeline mode/);
  assert.equal((await begin()).state, "disabled");
  reads.length = 0;
  const normal = await evaluate(winner);
  assert.equal(normal.status, 200);
  assert.notEqual(normal.evaluationId, result.evaluationId);
  assert.deepEqual(normal.requirementParseResult, result.requirementParseResult);
  assert.deepEqual(normal.candidateEvidence, result.candidateEvidence);
  await rejectForeignSignatures(normal, result);
  assert.equal((await repository.loadEvaluation(tester, normal.evaluationId)).id, normal.evaluationId);
  assert.equal((await evaluate(winner)).idempotentReplay, true);
  assert.equal((await request("parse-job-requirements")).status, 200);
  assert.equal((await request("match-candidate-evidence", "tester", { requirementParseResult: normal.requirementParseResult })).status, 200);
  assert.equal((await request("parse-job-requirements")).status, 429);
  assert.deepEqual(calls.slice(10).map(([, auth]) => auth),
    ["Bearer normal-parser", "Bearer normal-matching", "Bearer normal-matching",
      "Bearer normal-parser", "Bearer normal-matching", "Bearer normal-matching"]);
  assert.equal(reads.includes("CAREERFIT_TEST_OPENROUTER_API_KEY"), false);
  assert.deepEqual(await service("select run_count from job_evaluation_daily_usage"), [{run_count:1},{run_count:1}]);
  assert.equal((await service("select * from scoped_ai_attempt_costs where not is_test")).length, 4);
  await sql(`
    update job_evaluation_configuration set mode='off';
    update job_requirement_parser_configuration set per_user_daily_limit=3, global_daily_limit=3;
    update evidence_matching_configuration set per_user_daily_limit=3, global_daily_limit=3;
  `);
  assert.equal((await evaluate(22)).status, 503);
  const standaloneStart = calls.length;
  assert.equal((await request("parse-job-requirements")).status, 200);
  assert.equal((await request("match-candidate-evidence", "tester", { requirementParseResult: normal.requirementParseResult })).status, 200);
  assert.deepEqual(calls.slice(standaloneStart).map(([, auth]) => auth),
    ["Bearer normal-parser", "Bearer normal-matching", "Bearer normal-matching"]);
  assert.equal((await request("parse-job-requirements")).status, 429);
  await sql("update job_requirement_parser_configuration set mode='off'; update evidence_matching_configuration set mode='off'");
  await grant(tester, 7);
  await mode(true);
  await rejectForeignSignatures(result, normal);
  assert.equal((await control("admin_get_job_evaluation_testing()")).accounts.find(a => a.user_id === tester).used, 6);
  await mode(false);
  console.log("Both replay signatures rejected across modes in both directions, independent standalone switches PASS");
  await sql(`
    update job_evaluation_configuration set mode='on';
    update job_requirement_parser_configuration set mode='on';
    update evidence_matching_configuration set mode='on';
  `);
  await sql(await read("job_evaluation_scoped_testing_rollback_review.sql"));
  assert.equal((await evaluate(21)).status, 200);
  await assert.rejects(mode(true), { code: "42883" });
  assert.equal((await service("select * from scoped_ai_attempt_costs where is_test")).length, 10);
  console.log("ON pipeline and standalone quotas, cost separation, rollback and post-rollback ON PASS");
}

let started = false;
try {
  const pwfile = path.join(temp, "pw");
  await writeFile(pwfile, password, { mode: 0o600 });
  execFileSync(path.join(bin, "initdb"), ["-D", dir, "-U", "postgres", "--auth=scram-sha-256",
    "--pwfile=" + pwfile, "--no-locale", "-E", "UTF8"], { windowsHide: true });
  ctl("-l", path.join(dir, "server.log"), "-o", `-h 127.0.0.1 -p ${port}`, "start");
  started = true;
  await test();
} finally {
  await db.end();
  if (started) ctl("-m", "fast", "stop");
  await rm(temp, { recursive: true, force: true });
}
