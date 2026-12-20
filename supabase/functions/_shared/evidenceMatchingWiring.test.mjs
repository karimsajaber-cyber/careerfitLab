import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ARABIC_ACCOUNTANT, ENGLISH_ME_OFFICER } from "./jobRequirementFixtures.mjs";
import { ARABIC_ACCOUNTANT_CANDIDATE, ENGLISH_ME_CANDIDATE } from "./evidenceMatchingFixtures.mjs";

// One bundle so error classes are shared across modules (instanceof works).
const bundled = await build({
  stdin: {
    contents: ["jobRequirementContract", "evidenceMatchingContract", "evidenceMatchingCore", "evidenceMatchingOpenAI", "evidenceMatchingHandler", "evidenceMatchingSupabase"]
      .map((name) => `export * from "./${name}.ts";`).join("\n"),
    resolveDir: path.resolve("supabase/functions/_shared"),
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", target: "node20", write: false,
});
const dir = await mkdtemp(path.join(os.tmpdir(), "careerfit-evidence-wiring-"));
const output = path.join(dir, "wiring.mjs");
await writeFile(output, bundled.outputFiles[0].text, "utf8");
const m = await import(pathToFileURL(output).href);

// Deno-only modules must still bundle cleanly (syntax / import graph check).
for (const entry of ["_shared/evidenceMatchingRuntime.ts", "match-candidate-evidence/index.ts"]) {
  await build({ entryPoints: [path.resolve("supabase/functions", entry)], bundle: true, format: "esm", platform: "neutral", write: false, external: ["https://*"] });
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const parseResult = (job) => ({
  contractVersion: m.JOB_REQUIREMENT_CONTRACT_VERSION,
  requirements: job.providerRequirements.map((requirement, index) => ({ id: `req_${index + 1}`, ...requirement })),
});
const EN = { job: ENGLISH_ME_OFFICER, candidate: ENGLISH_ME_CANDIDATE };
const AR = { job: ARABIC_ACCOUNTANT, candidate: ARABIC_ACCOUNTANT_CANDIDATE };
const requestBody = ({ job }) => ({ jobDescription: job.jobDescription, requirementParseResult: parseResult(job), language: job.language });
const ON = { ...m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION, mode: "on", extractionTimeoutMs: 80, matchingTimeoutMs: 80, supportOperationTimeoutMs: 80 };

function fakeRepository(scenario, overrides = {}) {
  const calls = { loadProfile: [], reserve: [], complete: [] };
  const repository = {
    async readConfiguration() { return { ...ON }; },
    async loadProfile(userId) { calls.loadProfile.push(userId); return clone(scenario.candidate.storedProfile); },
    async reserveAttempt(userId) { calls.reserve.push(userId); return "attempt-1"; },
    async completeAttempt(attemptId, record) { calls.complete.push({ attemptId, record }); },
    ...overrides,
  };
  return { calls, repository };
}

// Snake_case provider payloads, exactly as the OpenAI strict schemas return them.
const SOURCE_FIELD = { professionalSummary: "professional_summary", skills: "skills", experienceSummary: "experience_summary", educationSummary: "education_summary" };
const providerEvidence = (items) => ({
  evidence: items.map(({ sourceField, tier, sourceExcerpt, dateText = null }) => ({
    source_field: SOURCE_FIELD[sourceField],
    tier,
    source_excerpt: sourceExcerpt,
    dates: dateText && { start_text: dateText.start, end_text: dateText.end },
  })),
});
const providerMatches = (items) => ({
  matches: items.map((item) => ({
    requirement_id: item.requirementId,
    status: item.status,
    matched_evidence_ids: item.matchedEvidenceIds,
    requirement_specific_strength: item.requirementSpecificStrength,
    gap_severity: item.gapSeverity,
    gap_resolution: item.gapResolution,
    accepted_alternative_snippet: item.acceptedAlternativeSnippet,
    rationale: item.rationale,
    gap_note: item.gapNote,
  })),
});
const openAIReply = (payload, extra = {}) => new Response(JSON.stringify({
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(payload) }] }],
  usage: { input_tokens: 1000, output_tokens: 400, total_tokens: 1400 },
  ...extra,
}), { status: 200 });

/** Fake fetch that answers each step by the schema name in the request body. */
function fakeOpenAI(scenario, { extraction, matching } = {}) {
  const sent = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url, init, body });
    const step = body.text.format.name;
    const handler = step === "candidate_evidence" ? extraction : matching;
    if (handler) return handler(init);
    return openAIReply(step === "candidate_evidence" ? providerEvidence(scenario.candidate.providerEvidence) : providerMatches(scenario.candidate.providerMatches));
  };
  return { sent, provider: m.createOpenAIEvidenceMatchingProvider("test-key", fetcher) };
}

// Fixed clock: asOf ("present" in evidence dates) is derived once per request from now().
const NOW = () => Date.UTC(2026, 11, 15);
const run = (scenario, { repo = fakeRepository(scenario), openai = fakeOpenAI(scenario), body = requestBody(scenario), userId = "user-1", now = NOW } = {}) =>
  m.runEvidenceMatchingForUser(userId, body, { repository: repo.repository, provider: openai.provider, now }).then((outcome) => ({ outcome, repo, openai }));

// ---------------------------------------------------------------------------
// Successful two-step matching through the OpenAI adapter (Arabic + English).
// ---------------------------------------------------------------------------
for (const scenario of [EN, AR]) {
  const { outcome, repo, openai } = await run(scenario, { userId: "verified-user" });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(openai.sent.length, 2, "two provider calls");
  const [extraction, matching] = openai.sent.map((entry) => entry.body);
  assert.equal(extraction.text.format.name, "candidate_evidence");
  assert.equal(matching.text.format.name, "requirement_matches");
  for (const sent of openai.sent) {
    assert.equal(sent.url, "https://openrouter.ai/api/v1/responses");
    assert.equal(sent.init.headers.Authorization, "Bearer test-key");
    assert.equal(sent.body.store, false);
    assert.equal(sent.body.model, "openai/gpt-5-mini");
    assert.deepEqual(sent.body.provider, { data_collection: "deny" }, "OpenRouter routes only to upstreams that do not store prompts");
    assert.equal(sent.body.text.format.strict, true);
    assert.ok(sent.init.signal instanceof AbortSignal);
  }
  // Privacy: the extraction input holds only the evidence fields.
  const extractionInput = JSON.parse(extraction.input);
  assert.deepEqual(Object.keys(extractionInput.profile).sort(), ["education_summary", "experience_summary", "languages", "professional_summary", "skills"]);
  assert.ok(!extraction.input.includes("candidate@example.test") && !extraction.input.includes("target_roles"));
  // Matching receives server ids and server-derived substantiation, not posting text.
  const matchingInput = JSON.parse(matching.input);
  assert.equal(matchingInput.evidence[0].id, "ev_1");
  assert.equal(typeof matchingInput.evidence[0].is_substantiated, "boolean");
  assert.ok(!matching.input.includes(scenario.job.providerRequirements[0].sourceSnippet), "posting snippets are not resent");
  assert.match(matching.instructions, new RegExp(`in ${scenario.job.language === "ar" ? "Arabic" : "English"}`));
  // Dates go in quoted; verified months come back from the server; years are never asked of the model.
  assert.equal(outcome.result.evidence.asOf, "2026-12");
  const dated = outcome.result.evidence.evidence[0];
  assert.ok(dated.period && dated.period.months > 0, "the quoted dates became a verified period");
  assert.deepEqual([matchingInput.evidence[0].verified_months, matchingInput.evidence[0].verified_period], [dated.period.months, { start: dated.period.start, end: dated.period.end }]);
  assert.ok(matchingInput.evidence.filter((item) => item.verified_months === null).length > 0, "undated evidence carries no months");
  assert.match(matching.instructions, /computed by the server, never by you/);
  assert.match(matching.instructions, /Compensation is never fulfillment/);
  assert.match(extraction.instructions, /Never compute, convert, normalize, or estimate a date or a duration/);
  const req2 = outcome.result.matches.matches.find((match) => match.requirementId === "req_2");
  assert.deepEqual([req2.actualWorkYears, req2.equivalentAppliedYears], scenario === EN ? [2, 0] : [1.5833, 0.25]);

  // The verified user id drives the profile load and the quota.
  assert.deepEqual(repo.calls.loadProfile, ["verified-user"]);
  assert.deepEqual(repo.calls.reserve, ["verified-user"]);
  const record = repo.calls.complete[0].record;
  assert.equal(record.succeeded, true);
  assert.equal(record.requirementCount, scenario.job.providerRequirements.length);
  assert.equal(record.evidenceCount, scenario.candidate.providerEvidence.length);
  assert.deepEqual(record.usage, { inputTokens: 2000, outputTokens: 800, totalTokens: 2800 }, "usage summed over both calls");
  const telemetry = JSON.stringify(record);
  for (const item of scenario.candidate.providerEvidence) assert.ok(!telemetry.includes(item.sourceExcerpt), "no profile text in telemetry");
}
{
  // Strict-schema sanity for both steps.
  for (const schema of [m.OPENAI_EVIDENCE_SCHEMA, m.OPENAI_MATCH_SCHEMA]) {
    const item = Object.values(schema.properties)[0].items;
    assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort(), "strict mode: every property required");
    assert.equal(item.additionalProperties, false);
    assert.ok(!("id" in item.properties) && !("is_substantiated" in item.properties) && !("score" in item.properties), "server-owned fields are not in the schema");
    assert.ok(!("period" in item.properties) && !("actual_work_years" in item.properties) && !("equivalent_applied_years" in item.properties), "periods and years are server-owned");
  }
  const dates = m.OPENAI_EVIDENCE_SCHEMA.properties.evidence.items.properties.dates.anyOf;
  assert.deepEqual(dates[0].required, ["start_text", "end_text"]);
  assert.equal(dates[0].additionalProperties, false);
  assert.deepEqual(dates[1], { type: "null" });
  assert.deepEqual(m.OPENAI_EVIDENCE_SCHEMA.properties.evidence.items.properties.tier.enum, [...m.EVIDENCE_TIERS]);
  assert.deepEqual(m.OPENAI_MATCH_SCHEMA.properties.matches.items.properties.status.enum, [...m.MATCH_STATUSES]);
  const matchProps = m.OPENAI_MATCH_SCHEMA.properties.matches.items.properties;
  assert.deepEqual(matchProps.requirement_specific_strength.enum, [...m.REQUIREMENT_STRENGTHS]);
  assert.deepEqual(matchProps.gap_severity.enum, [...m.GAP_SEVERITIES]);
  assert.deepEqual(matchProps.gap_resolution.enum, [...m.GAP_RESOLUTIONS]);
  assert.ok(!m.OPENAI_EVIDENCE_SCHEMA.properties.evidence.items.properties.source_field.enum.includes("target_roles"));
}

// ---------------------------------------------------------------------------
// Request body, configuration, profile loading (incomplete profiles).
// ---------------------------------------------------------------------------
{
  const { outcome, repo } = await run(EN, { body: { ...requestBody(EN), storedProfile: { skills: ["Fake"] } } });
  assert.equal(outcome.reason, "invalid_request", "a profile can never come from the body");
  assert.equal(repo.calls.loadProfile.length, 0);
  assert.equal((await run(EN, { body: { ...requestBody(EN), userId: "someone-else" } })).outcome.reason, "invalid_request");
  assert.equal((await run(EN, { body: null })).outcome.reason, "invalid_request");
}
{
  for (const readConfiguration of [async () => { throw new Error("db down"); }, () => new Promise(() => {})]) {
    const repo = fakeRepository(EN, { readConfiguration });
    const { outcome, openai } = await run(EN, { repo });
    assert.equal(outcome.reason, "configuration_unavailable");
    assert.equal(repo.calls.loadProfile.length + openai.sent.length, 0);
  }
  const off = fakeRepository(EN, { async readConfiguration() { return { ...m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION }; } });
  const offRun = await run(EN, { repo: off });
  assert.equal(offRun.outcome.reason, "disabled");
  assert.equal(off.calls.loadProfile.length + off.calls.reserve.length + offRun.openai.sent.length, 0, "kill switch stops everything");
}
{
  for (const [label, loadProfile, reason] of [
    ["no saved profile", async () => null, "profile_incomplete"],
    ["profile with only target roles", async () => ({ target_roles: ["M&E Officer"], skills: [] }), "profile_incomplete"],
    ["blank narratives", async () => ({ professional_summary: "  ", experience_summary: "", skills: [] }), "profile_incomplete"],
    ["profile load fails", async () => { throw new Error("rls"); }, "profile_unavailable"],
    ["profile load hangs", () => new Promise(() => {}), "profile_unavailable"],
    ["corrupt stored profile", async () => ({ skills: "Excel" }), "invalid_request"],
  ]) {
    const repo = fakeRepository(EN, { loadProfile });
    const { outcome, openai } = await run(EN, { repo });
    assert.equal(outcome.reason, reason, label);
    assert.equal(repo.calls.reserve.length, 0, `${label}: no quota consumed`);
    assert.equal(openai.sent.length, 0, `${label}: no provider call`);
  }
  // Tampered requirements are rejected before quota or provider.
  const tampered = requestBody(EN); tampered.requirementParseResult.requirements[2].sourceSnippet = "10 years with SPSS.";
  const repo = fakeRepository(EN);
  const { outcome } = await run(EN, { repo, body: tampered });
  assert.equal(outcome.reason, "invalid_request");
  assert.equal(repo.calls.reserve.length, 0);
}

// ---------------------------------------------------------------------------
// Quota and provider configuration.
// ---------------------------------------------------------------------------
{
  const exhausted = fakeRepository(EN, { async reserveAttempt() { return null; } });
  const exhaustedRun = await run(EN, { repo: exhausted });
  assert.equal(exhaustedRun.outcome.reason, "quota_exceeded");
  assert.equal(exhaustedRun.openai.sent.length, 0);
  assert.equal(exhausted.calls.complete.length, 0);

  const down = fakeRepository(EN, { async reserveAttempt() { throw new Error("rpc"); } });
  const downRun = await run(EN, { repo: down });
  assert.equal(downRun.outcome.reason, "quota_unavailable");
  assert.equal(downRun.openai.sent.length, 0, "fails closed without a reservation");

  const repo = fakeRepository(EN);
  const noKey = m.createOpenAIEvidenceMatchingProvider("", async () => { throw new Error("must not fetch"); });
  const outcome = await m.runEvidenceMatchingForUser("user-1", requestBody(EN), { repository: repo.repository, provider: noKey });
  assert.equal(outcome.reason, "provider_unconfigured");
  assert.equal(repo.calls.reserve.length, 0, "misconfiguration never consumes quota");

  // The old OpenAI-direct provider id is not accepted: only OpenRouter is configured.
  assert.deepEqual([m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION.providerId, m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION.providerModel], ["openrouter_responses", "openai/gpt-5-mini"]);
  assert.equal(m.EVIDENCE_PROVIDER_ID, "openrouter_responses");
  const legacy = fakeRepository(EN, { async readConfiguration() { return { ...ON, providerId: "openai_responses" }; } });
  const legacyRun = await run(EN, { repo: legacy });
  assert.equal(legacyRun.outcome.reason, "provider_unconfigured");
  assert.equal(legacyRun.openai.sent.length + legacy.calls.reserve.length, 0);
}

// ---------------------------------------------------------------------------
// Usage and cost: every answered (billed) call is recorded, also on failure.
// ---------------------------------------------------------------------------
{
  // Success: both calls' tokens and OpenRouter's reported cost are summed.
  const withCost = (scenario, payload, cost) => openAIReply(payload, { usage: { input_tokens: 1000, output_tokens: 400, total_tokens: 1400, cost } });
  const openai = fakeOpenAI(EN, {
    extraction: () => withCost(EN, providerEvidence(EN.candidate.providerEvidence), 0.001),
    matching: () => withCost(EN, providerMatches(EN.candidate.providerMatches), 0.0025),
  });
  const { outcome, repo } = await run(EN, { openai });
  assert.equal(outcome.ok, true);
  assert.deepEqual(repo.calls.complete[0].record.usage, { inputTokens: 2000, outputTokens: 800, totalTokens: 2800, costUsd: 0.0035 });
}
for (const [label, matching, reason] of [
  // The extraction call succeeded (and was billed); matching then fails in different ways.
  ["matching HTTP 500", async () => new Response("{}", { status: 500 }), "provider_failure", 1400],
  ["matching truncated", async () => openAIReply({ matches: [] }, { status: "incomplete" }), "malformed_match_response", 2800],
  ["matching cites unknown evidence (contract rejection)", async () => openAIReply(providerMatches(EN.candidate.providerMatches.map((match, index) => (index === 0 ? { ...match, matchedEvidenceIds: ["ev_999"] } : match)))), "invalid_evidence_reference", 2800],
].map(([label, matching, reason, tokens]) => [label, matching, { reason, tokens }])) {
  const { outcome, repo } = await run(EN, { openai: fakeOpenAI(EN, { matching }) });
  assert.equal(outcome.ok, false, label);
  assert.equal(outcome.reason, reason.reason, label);
  const { record } = repo.calls.complete[0];
  assert.equal(record.succeeded, false, label);
  assert.equal(record.usage.totalTokens, reason.tokens, `${label}: the billed calls are recorded, not dropped`);
  assert.equal("costUsd" in record.usage, false, `${label}: no reported cost, so none is invented`);
}
{
  // An actual cost is only reported when every answered call reported one (no understated partial sum).
  const openai = fakeOpenAI(EN, {
    extraction: () => openAIReply(providerEvidence(EN.candidate.providerEvidence), { usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, cost: 0.001 } }),
  });
  const { repo } = await run(EN, { openai });
  assert.deepEqual(repo.calls.complete[0].record.usage, { inputTokens: 1010, outputTokens: 405, totalTokens: 1415 });
}
{
  // An extraction timeout: nothing was answered, so usage is unknown (null), never 0.
  const hang = () => new Promise((_, reject) => setTimeout(() => reject(new Error("aborted")), 500));
  const { outcome, repo } = await run(EN, { openai: fakeOpenAI(EN, { extraction: hang }) });
  assert.equal(outcome.reason, "evidence_timeout");
  assert.equal(repo.calls.complete[0].record.usage, null);
}

// ---------------------------------------------------------------------------
// AI timeouts and invalid payloads (through the real adapter, fake fetch).
// ---------------------------------------------------------------------------
const hang = (init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
for (const [label, scenario, steps, reason, code] of [
  ["extraction hangs", EN, { extraction: hang }, "evidence_timeout"],
  ["matching hangs", AR, { matching: hang }, "matching_timeout"],
  ["extraction HTTP 500", EN, { extraction: async () => new Response("{}", { status: 500 }) }, "provider_failure", "provider_http_500"],
  ["matching HTTP 429", EN, { matching: async () => new Response("{}", { status: 429 }) }, "provider_failure", "provider_http_429"],
  ["extraction truncated", EN, { extraction: async () => openAIReply(providerEvidence([]), { status: "incomplete" }) }, "malformed_evidence_response", "provider_incomplete"],
  ["matching truncated", AR, { matching: async () => openAIReply(providerMatches([]), { status: "incomplete" }) }, "malformed_match_response", "provider_incomplete"],
  ["extraction prose", EN, { extraction: async () => new Response(JSON.stringify({ output_text: "Here is the evidence:" }), { status: 200 }) }, "malformed_evidence_response", "provider_output_not_json"],
  ["matching body not JSON", EN, { matching: async () => new Response("<html>", { status: 200 }) }, "malformed_match_response", "provider_body_not_json"],
  ["matching empty output", EN, { matching: async () => new Response(JSON.stringify({ output: [] }), { status: 200 }) }, "malformed_match_response", "provider_empty_output"],
  ["invented experience", EN, { extraction: async () => openAIReply(providerEvidence([{ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Led a team of 20 analysts at the UN" }])) }, "unverified_evidence_excerpt", "excerpt_not_in_source_field"],
  ["target_roles as a source", EN, { extraction: async () => openAIReply({ evidence: [{ source_field: "target_roles", tier: "UNVERIFIED", source_excerpt: "Monitoring & Evaluation Officer" }] }) }, "malformed_evidence_response", "invalid_enum"],
  ["skill promoted to work", AR, { extraction: async () => openAIReply(providerEvidence([{ sourceField: "skills", tier: "DIRECT_WORK", sourceExcerpt: "Excel" }])) }, "malformed_evidence_response", "skills_entry_must_be_claimed"],
  ["hallucinated evidence id", EN, { matching: async () => openAIReply(providerMatches(ENGLISH_ME_CANDIDATE.providerMatches.map((x) => x.requirementId === "req_3" ? { ...x, matchedEvidenceIds: ["ev_77"] } : x))) }, "invalid_evidence_reference", "unknown_evidence_id"],
  ["MET on a claim", AR, { matching: async () => openAIReply(providerMatches(ARABIC_ACCOUNTANT_CANDIDATE.providerMatches.map((x) => x.requirementId === "req_3" ? { ...x, status: "MET", matchedEvidenceIds: ["ev_5"], gapNote: null } : x))) }, "unsupported_match_claim", "met_without_substantiated_evidence"],
  ["network error", EN, { extraction: async () => { throw new TypeError("fetch failed"); } }, "provider_failure"],
  ["date not in the excerpt", EN, { extraction: async () => openAIReply({ evidence: [{ source_field: "experience_summary", tier: "DIRECT_WORK", source_excerpt: "Worked as M&E Assistant at a local NGO", dates: { start_text: "March 2019", end_text: "present" } }] }) }, "malformed_evidence_response", "date_text_not_in_excerpt"],
  ["model computes years anyway", EN, { matching: async () => openAIReply({ matches: providerMatches(ENGLISH_ME_CANDIDATE.providerMatches).matches.map((x) => ({ ...x, actual_work_years: 5 })) }) }, "malformed_match_response", "unknown_key"],
]) {
  const started = Date.now();
  const repo = fakeRepository(scenario);
  const openai = fakeOpenAI(scenario, steps);
  const { outcome } = await run(scenario, { repo, openai });
  assert.equal(outcome.ok, false, label);
  assert.equal(outcome.reason, reason, label);
  if (code) assert.ok(outcome.validationErrorCodes.includes(code), `${label}: ${outcome.validationErrorCodes}`);
  assert.ok(Date.now() - started < 2_000, `${label}: bounded`);
  if (reason.endsWith("_timeout")) assert.equal(openai.sent.at(-1).init.signal.aborted, true, `${label}: request aborted`);
  if (label.startsWith("extraction") || ["invented experience", "target_roles as a source", "skill promoted to work", "date not in the excerpt"].includes(label)) {
    assert.equal(openai.sent.length, 1, `${label}: matching never runs on failed extraction`);
  }
  const record = repo.calls.complete[0].record;
  assert.equal(record.succeeded, false, `${label}: released, not charged`);
  assert.equal(record.outcome, reason);
  assert.equal(record.statusCounts, null);
}
{
  // Telemetry failure never changes a successful result.
  const repo = fakeRepository(EN, { async completeAttempt() { throw new Error("insert failed"); } });
  assert.equal((await run(EN, { repo })).outcome.ok, true);
}

// ---------------------------------------------------------------------------
// HTTP handler: method, auth, access, body limits, coded responses.
// ---------------------------------------------------------------------------
function handlerWith(overrides = {}) {
  const calls = { access: [], match: [] };
  const handler = m.createEvidenceMatchingHandler({
    async authenticate(request) { return request.headers.get("authorization") === "Bearer good" ? "user-1" : null; },
    async hasAccess(userId) { calls.access.push(userId); return true; },
    async match(userId, body) {
      calls.match.push({ userId, body });
      return m.runEvidenceMatchingForUser(userId, body, { repository: fakeRepository(EN).repository, provider: fakeOpenAI(EN).provider, now: NOW });
    },
    ...overrides,
  });
  return { calls, handler };
}
const post = (payload, headers = { authorization: "Bearer good" }) =>
  new Request("http://localhost/match-candidate-evidence", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof payload === "string" ? payload : JSON.stringify(payload) });
const json = async (response) => ({ status: response.status, body: await response.json() });
{
  const { handler } = handlerWith();
  const preflight = await handler(new Request("http://localhost/x", { method: "OPTIONS" }));
  assert.equal(preflight.status, 200);
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
  assert.equal((await handler(new Request("http://localhost/x", { method: "GET" }))).status, 405);
}
{
  // Auth failures: missing, forged, wrong scheme, expired. Nothing else runs.
  const { calls, handler } = handlerWith();
  for (const headers of [{}, { authorization: "Bearer forged" }, { authorization: "Basic good" }, { authorization: "Bearer " }]) {
    const result = await json(await handler(post(requestBody(EN), headers)));
    assert.equal(result.status, 401); assert.equal(result.body.error, "unauthorized");
  }
  assert.equal(calls.access.length + calls.match.length, 0);
  const throwing = handlerWith({ async authenticate() { throw new Error("auth service down"); } });
  const authDown = await json(await throwing.handler(post(requestBody(EN))));
  assert.equal(authDown.status, 500); assert.equal(throwing.calls.match.length, 0);
}
{
  const { calls, handler } = handlerWith({ async hasAccess() { return false; } });
  const result = await json(await handler(post(requestBody(EN))));
  assert.equal(result.status, 403); assert.equal(result.body.error, "job_analysis_access_denied");
  assert.equal(calls.match.length, 0);
}
{
  const { calls, handler } = handlerWith();
  assert.equal((await handler(post("{nope"))).status, 400);
  const oversized = await json(await handler(post({ ...requestBody(EN), jobDescription: "م".repeat(90_000) })));
  assert.equal(oversized.status, 400); assert.equal(oversized.body.fieldErrors[0].code, "too_long");
  assert.equal(calls.match.length, 0);

  const ok = await json(await handler(post(requestBody(EN))));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.evidence.contractVersion, m.CANDIDATE_EVIDENCE_CONTRACT_VERSION);
  assert.equal(ok.body.matches.contractVersion, m.REQUIREMENT_MATCH_CONTRACT_VERSION);
  assert.deepEqual(ok.body.summary.unresolvedDisqualifierIds, ["req_7"]);
  assert.equal(calls.match[0].userId, "user-1");
}
{
  // Incomplete profile end to end through the handler.
  const { handler } = handlerWith({
    async match(userId, body) {
      return m.runEvidenceMatchingForUser(userId, body, { repository: fakeRepository(EN, { async loadProfile() { return null; } }).repository, provider: fakeOpenAI(EN).provider, now: NOW });
    },
  });
  const result = await json(await handler(post(requestBody(EN))));
  assert.equal(result.status, 422); assert.equal(result.body.error, "career_profile_incomplete"); assert.equal(result.body.retryable, false);
}
for (const [reason, status, error, retryable] of [
  ["invalid_request", 400, "invalid_request", false],
  ["no_requirements", 400, "no_requirements", false],
  ["profile_incomplete", 422, "career_profile_incomplete", false],
  ["disabled", 503, "evidence_matching_disabled", false],
  ["quota_exceeded", 429, "evidence_matching_quota_exceeded", false],
  ["evidence_timeout", 504, "evidence_matching_timeout", true],
  ["matching_timeout", 504, "evidence_matching_timeout", true],
  ["provider_unconfigured", 503, "evidence_matching_unavailable", false],
  ["unsupported_match_claim", 503, "evidence_matching_unavailable", true],
  ["invalid_evidence_reference", 503, "evidence_matching_unavailable", true],
  ["profile_unavailable", 503, "evidence_matching_unavailable", true],
]) {
  const { handler } = handlerWith({ async match() { return { ok: false, reason, validationErrorCodes: ["internal_code"] }; } });
  const result = await json(await handler(post(requestBody(EN))));
  assert.equal(result.status, status, reason);
  assert.deepEqual({ error: result.body.error, retryable: result.body.retryable }, { error, retryable }, reason);
  assert.ok(!JSON.stringify(result.body).includes("internal_code"), "internal validation codes are not leaked");
}
{
  const { handler } = handlerWith({ async match() { throw new Error("boom"); } });
  const result = await json(await handler(post(requestBody(EN))));
  assert.equal(result.status, 500); assert.equal(result.body.error, "evidence_matching_unavailable");
}

// ---------------------------------------------------------------------------
// Supabase repository mapping (fake client) and review SQL invariants.
// ---------------------------------------------------------------------------
{
  assert.equal(m.readEvidenceMatchingConfigurationRow({ mode: "enforced" }).mode, "off", "unknown modes fail closed");
  assert.equal(m.readEvidenceMatchingConfigurationRow({ mode: "on", matching_timeout_ms: 999_999 }).matchingTimeoutMs, m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION.matchingTimeoutMs);

  const queries = [];
  const rpcCalls = [];
  const client = {
    from(table) {
      const query = { table, filters: [] };
      queries.push(query);
      const chain = {
        select(columns) { query.columns = columns; return chain; },
        eq(column, value) { query.filters.push([column, value]); return chain; },
        async maybeSingle() { return { data: table === "career_profiles" ? { profile_data: { skills: ["Excel"] } } : null, error: null }; },
      };
      return chain;
    },
    async rpc(name, args) { rpcCalls.push({ name, args }); return { data: name === "reserve_evidence_matching" ? "attempt-9" : true, error: null }; },
  };
  const repo = m.createSupabaseEvidenceMatchingRepository(client);
  assert.deepEqual(await repo.loadProfile("user-1"), { skills: ["Excel"] });
  assert.deepEqual(queries[0], { table: "career_profiles", filters: [["user_id", "user-1"]], columns: "profile_data" }, "profile is scoped to the verified user");
  await assert.rejects(repo.readConfiguration(), "missing configuration row fails");
  assert.equal(await repo.reserveAttempt("user-1"), "attempt-9");
  await repo.completeAttempt("attempt-9", { succeeded: true, outcome: "succeeded", validationErrorCodes: Array(25).fill("x"), requirementCount: 7, evidenceCount: 10, statusCounts: { MET: 3, PARTIALLY_MET: 2, MISSING: 0, UNKNOWN: 1, NOT_APPLICABLE: 1 }, latencyMs: 40, usage: null, providerId: "openrouter_responses", providerModel: "openai/gpt-5-mini" });
  const args = rpcCalls[1].args;
  assert.equal(args.p_validation_error_codes.length, 20);
  assert.equal("p_provider_cost_usd" in args, false, "no reported cost: the parameter is not sent");
  await repo.completeAttempt("attempt-10", { succeeded: true, outcome: "succeeded", validationErrorCodes: [], requirementCount: 7, evidenceCount: 10, statusCounts: null, latencyMs: 40, usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, costUsd: 0.0021 }, providerId: "openrouter_responses", providerModel: "openai/gpt-5-mini" });
  assert.equal(rpcCalls[2].args.p_provider_cost_usd, 0.0021);
  assert.equal(args.p_met_count, 3); assert.equal(args.p_unknown_count, 1);
  const missingProfile = m.createSupabaseEvidenceMatchingRepository({ from: () => ({ select() { return this; }, eq() { return this; }, async maybeSingle() { return { data: null, error: null }; } }) });
  assert.equal(await missingProfile.loadProfile("user-1"), null);
}
{
  const sql = await readFile(path.resolve("supabase/evidence_matching_review.sql"), "utf8");
  assert.match(sql, /^-- REVIEW ONLY/);
  assert.match(sql, /NEVER run against Production/);
  assert.match(sql, /mode text not null default 'off'/);
  assert.match(sql, /alter table public\.evidence_matching_configuration enable row level security/);
  assert.match(sql, /alter table public\.evidence_matching_attempts enable row level security/);
  assert.match(sql, /revoke all on table public\.evidence_matching_attempts from public, anon, authenticated/);
  assert.equal((sql.match(/if auth\.role\(\) <> 'service_role' then/g) || []).length, 2, "both RPCs are service-role only");
  assert.match(sql, /status in \('reserved', 'succeeded'\)/, "failed attempts are not charged");
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /career_profiles|create policy/i, "career_profiles and its policies are untouched");
  assert.doesNotMatch(sql, /source_excerpt|rationale|gap_note|profile_data|job_description/i, "no profile, posting, or match text is stored");
  assert.doesNotMatch(sql, /grant (insert|update|delete)[^;]*to (anon|authenticated)/i);
  // grant / revoke / rollback reference the exact function signature.
  const definition = sql.match(/create or replace function public\.complete_evidence_matching\(([\s\S]*?)\)\s*returns/)[1];
  const signature = definition.split(",").map((part) => part.trim().split(/\s+/)[1]).join(", ");
  const references = [...sql.matchAll(/complete_evidence_matching\(\s*(uuid, [^)]*)\)/g)].map((match) => match[1].replace(/\s+/g, " ").trim());
  assert.equal(references.length, 3);
  assert.ok(references.every((reference) => reference === signature), "signature mismatch in grant/revoke/rollback");
}

await rm(dir, { recursive: true, force: true });
console.log("evidence matching wiring: PASS");
