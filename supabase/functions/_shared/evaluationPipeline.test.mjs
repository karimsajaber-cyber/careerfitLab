// End-to-end wiring for evaluate-job-fit: raw posting + stored profile through
// Cycle 1 (requirements), Cycle 2 (evidence + matches), and Cycle 3 (the
// deterministic decision), using the REAL OpenAI adapters with a fake fetch.
// Zero paid API calls: every provider response below is canned.

import assert from "node:assert/strict";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ARABIC_ACCOUNTANT, ENGLISH_ME_OFFICER, toProviderSnakeCase } from "./jobRequirementFixtures.mjs";
import { ARABIC_ACCOUNTANT_CANDIDATE, ENGLISH_ME_CANDIDATE } from "./evidenceMatchingFixtures.mjs";

// One bundle so error classes are shared across modules (instanceof works).
const bundled = await build({
  stdin: {
    contents: [
      "jobRequirementContract", "jobRequirementCore", "jobRequirementOpenAI",
      "evidencePeriods", "evidenceMatchingContract", "evidenceMatchingCore", "evidenceMatchingOpenAI",
      "evaluationDecisionContract", "evaluationDecisionCore",
      "evaluationPipelineCore", "evaluationPipelineHandler", "evaluationPipelineSupabase",
    ].map((name) => `export * from "./${name}.ts";`).join("\n"),
    resolveDir: path.resolve("supabase/functions/_shared"),
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", target: "node20", write: false,
});
const dir = await mkdtemp(path.join(os.tmpdir(), "careerfit-evaluation-pipeline-"));
const output = path.join(dir, "pipeline.mjs");
await writeFile(output, bundled.outputFiles[0].text, "utf8");
const m = await import(pathToFileURL(output).href);

// Deno-only modules must still bundle cleanly (syntax / import graph check).
for (const entry of ["_shared/evaluationPipelineRuntime.ts", "evaluate-job-fit/index.ts"]) {
  await build({ entryPoints: [path.resolve("supabase/functions", entry)], bundle: true, format: "esm", platform: "neutral", write: false, external: ["https://*"] });
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const EN = { job: ENGLISH_ME_OFFICER, candidate: ENGLISH_ME_CANDIDATE };
const AR = { job: ARABIC_ACCOUNTANT, candidate: ARABIC_ACCOUNTANT_CANDIDATE };
// Fixed clock: "present" in evidence dates is 2026-12 for every run.
const NOW = () => Date.UTC(2026, 11, 15);
const FAST = 80;

// ---------------------------------------------------------------------------
// Fakes: repositories for the pipeline and both AI cycles, and one fake fetch
// that answers each provider step by its strict-schema name.
// ---------------------------------------------------------------------------
function fakeRepositories(scenario, overrides = {}) {
  const calls = { evaluation: { config: 0, reserve: [], complete: [] }, parse: { reserve: [], complete: [] }, match: { config: 0, loadProfile: [], reserve: [], complete: [] } };
  const evaluation = {
    async readConfiguration() { calls.evaluation.config += 1; return { mode: "on", supportOperationTimeoutMs: FAST }; },
    async reserveEvaluation(userId) { calls.evaluation.reserve.push(userId); return "evaluation-1"; },
    async completeEvaluation(id, record) { calls.evaluation.complete.push({ id, record }); },
    ...overrides.evaluation,
  };
  const parse = {
    async readConfiguration() { return { ...m.DEFAULT_JOB_PARSE_CONFIGURATION, mode: "on", timeoutMs: FAST, supportOperationTimeoutMs: FAST }; },
    async reserveParse(userId) { calls.parse.reserve.push(userId); return "parse-attempt-1"; },
    async completeParse(id, record) { calls.parse.complete.push({ id, record }); },
    ...overrides.parse,
  };
  const match = {
    async readConfiguration() {
      calls.match.config += 1;
      return { ...m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION, mode: "on", extractionTimeoutMs: FAST, matchingTimeoutMs: FAST, supportOperationTimeoutMs: FAST };
    },
    async loadProfile(userId) { calls.match.loadProfile.push(userId); return clone(scenario.candidate.storedProfile); },
    async reserveAttempt(userId) { calls.match.reserve.push(userId); return "match-attempt-1"; },
    async completeAttempt(id, record) { calls.match.complete.push({ id, record }); },
    ...overrides.match,
  };
  return { calls, evaluation, parse, match };
}

const SOURCE_FIELD = { professionalSummary: "professional_summary", skills: "skills", experienceSummary: "experience_summary", educationSummary: "education_summary" };
const providerEvidence = (items) => ({
  evidence: items.map(({ sourceField, tier, sourceExcerpt, dateText = null }) => ({
    source_field: SOURCE_FIELD[sourceField], tier, source_excerpt: sourceExcerpt, dates: dateText && { start_text: dateText.start, end_text: dateText.end },
  })),
});
const providerMatches = (items) => ({
  matches: items.map((item) => ({
    requirement_id: item.requirementId, status: item.status, matched_evidence_ids: item.matchedEvidenceIds,
    requirement_specific_strength: item.requirementSpecificStrength, gap_severity: item.gapSeverity, gap_resolution: item.gapResolution,
    accepted_alternative_snippet: item.acceptedAlternativeSnippet, rationale: item.rationale, gap_note: item.gapNote,
  })),
});
const USAGE = { job_requirements: [700, 300, 1000], candidate_evidence: [1000, 400, 1400], requirement_matches: [1200, 500, 1700] };
const openAIReply = (step, payload, extra = {}) => new Response(JSON.stringify({
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(payload) }] }],
  usage: { input_tokens: USAGE[step][0], output_tokens: USAGE[step][1], total_tokens: USAGE[step][2] },
  ...extra,
}), { status: 200 });

function fakeOpenAI(scenario, handlers = {}) {
  const sent = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    const step = body.text.format.name;
    sent.push({ url, init, body, step });
    if (handlers[step]) return handlers[step](init);
    if (step === "job_requirements") return openAIReply(step, { requirements: toProviderSnakeCase(scenario.job.providerRequirements) });
    if (step === "candidate_evidence") return openAIReply(step, providerEvidence(scenario.candidate.providerEvidence));
    if (step === "requirement_matches") return openAIReply(step, providerMatches(scenario.candidate.providerMatches));
    throw new Error(`unexpected provider step ${step}`);
  };
  return {
    sent,
    jobProvider: m.createOpenAIJobRequirementProvider("job-test-key", fetcher),
    evidenceProvider: m.createOpenAIEvidenceMatchingProvider("evidence-test-key", fetcher),
  };
}

const requestBody = (scenario, extra = {}) => ({ jobDescription: scenario.job.jobDescription, language: scenario.job.language, ...extra });

async function run(scenario, { repos = fakeRepositories(scenario), openai = fakeOpenAI(scenario), body = requestBody(scenario), userId = "verified-user", now = NOW } = {}) {
  const outcome = await m.runJobEvaluationForUser(userId, body, {
    repository: repos.evaluation,
    jobParsing: { repository: repos.parse, provider: openai.jobProvider },
    evidenceMatching: { repository: repos.match, provider: openai.evidenceProvider },
    now,
  });
  return { outcome, repos, openai };
}

// ---------------------------------------------------------------------------
// 1. Full pipeline, raw posting -> decision (English + Arabic).
// ---------------------------------------------------------------------------
const firstRuns = new Map();
for (const scenario of [EN, AR]) {
  const { outcome, repos, openai } = await run(scenario);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  firstRuns.set(scenario, outcome);

  // Three provider calls, in cycle order, all through the real adapters.
  assert.deepEqual(openai.sent.map((entry) => entry.step), ["job_requirements", "candidate_evidence", "requirement_matches"]);
  for (const sent of openai.sent) {
    assert.equal(sent.url, "https://api.openai.com/v1/responses");
    assert.equal(sent.body.store, false);
    assert.ok(sent.init.signal instanceof AbortSignal);
  }

  // The output is the complete Cycle 3 structured result.
  const result = outcome.result;
  assert.equal(result.contractVersion, m.EVALUATION_DECISION_CONTRACT_VERSION);
  assert.equal(result.language, scenario.job.language);
  assert.equal(result.experienceAsOf, "2026-12");
  for (const key of ["eligibility", "fit", "competitiveness", "readiness", "screeningAssessment", "gapAnalysis", "decision", "linkedEvidence"]) {
    assert.ok(key in result, `result has ${key}`);
  }
  assert.ok(Array.isArray(result.decision.actionItems));
  assert.ok(m.DECISIONS.includes(result.decision.decision));
  // Both fixtures carry an unresolved residency barrier: never APPLY_NOW, never DO_NOT_APPLY.
  assert.equal(result.eligibility.status, "UNRESOLVED_CONDITIONS");
  assert.ok(!["APPLY_NOW", "DO_NOT_APPLY"].includes(result.decision.decision));

  // Cycle 3 inside the pipeline equals Cycle 3 run directly on the same validated payloads.
  const profile = m.readStoredProfile(scenario.candidate.storedProfile, []);
  const direct = m.evaluateDecision({
    language: scenario.job.language,
    jobDescription: scenario.job.jobDescription,
    requirementParseResult: outcome.requirementParseResult,
    profile,
    evidence: outcome.candidateEvidence.evidence,
    matches: outcome.candidateEvidence.matches,
  });
  assert.equal(direct.ok, true);
  assert.deepEqual(result, direct.result);
  assert.deepEqual(outcome.sources, { requirements: "server_parsed", evidence: "server_matched" });

  // Identity: every server-side lookup and quota uses the verified user id.
  assert.deepEqual(repos.calls.match.loadProfile, ["verified-user"], "profile loaded once, by the verified id");
  assert.deepEqual(repos.calls.evaluation.reserve, ["verified-user"]);
  assert.deepEqual(repos.calls.parse.reserve, ["verified-user"]);
  assert.deepEqual(repos.calls.match.reserve, ["verified-user"]);

  // Data minimization: no identity data reaches any provider.
  const everythingSent = openai.sent.map((entry) => entry.init.body).join("\n");
  for (const secret of ["candidate@example.test", "Test Candidate", "verified-user", "target_roles", "full_name"]) {
    assert.ok(!everythingSent.includes(secret), `provider never receives ${secret}`);
  }
  const extractionInput = JSON.parse(openai.sent[1].body.input);
  assert.deepEqual(Object.keys(extractionInput.profile).sort(), ["education_summary", "experience_summary", "professional_summary", "skills"]);
  assert.ok(!openai.sent[0].body.input.includes(scenario.candidate.storedProfile.experience_summary), "Cycle 1 never sees the profile");

  // Persisted run: linked to both attempts, usage per step, no posting text.
  assert.equal(repos.calls.evaluation.complete.length, 1);
  const { id, record } = repos.calls.evaluation.complete[0];
  assert.equal(id, "evaluation-1");
  assert.equal(outcome.evaluationId, "evaluation-1");
  assert.equal(outcome.persisted, true);
  assert.equal(record.succeeded, true);
  assert.equal(record.failedStage, null);
  assert.equal(record.jobRequirementParseAttemptId, "parse-attempt-1");
  assert.equal(record.evidenceMatchingAttemptId, "match-attempt-1");
  assert.deepEqual(record.requirementParsingUsage, { inputTokens: 700, outputTokens: 300, totalTokens: 1000 });
  assert.deepEqual(record.evidenceMatchingUsage, { inputTokens: 2200, outputTokens: 900, totalTokens: 3100 }, "extraction + matching summed");
  assert.equal(record.requirementCount, scenario.job.providerRequirements.length);
  assert.equal(record.evidenceCount, scenario.candidate.providerEvidence.length);
  assert.equal(record.jobDescriptionSha256, createHash("sha256").update(scenario.job.jobDescription.trim()).digest("hex"));
  assert.deepEqual(record.result, result);
  assert.ok(!JSON.stringify(record).includes(scenario.job.jobDescription), "the posting is not persisted");
  assert.equal(repos.calls.parse.complete[0].record.succeeded, true, "Cycle 1 telemetry still recorded");
  assert.equal(repos.calls.match.complete[0].record.succeeded, true, "Cycle 2 telemetry still recorded");
}

// ---------------------------------------------------------------------------
// 2. Determinism: same inputs -> byte-identical result; round-tripped inputs
//    -> no AI calls at all and the same result.
// ---------------------------------------------------------------------------
for (const scenario of [EN, AR]) {
  const first = firstRuns.get(scenario);
  const again = await run(scenario);
  assert.equal(JSON.stringify(again.outcome.result), JSON.stringify(first.result), "repeat run is byte-identical");

  const repos = fakeRepositories(scenario);
  const replay = await run(scenario, {
    repos,
    body: requestBody(scenario, { requirementParseResult: clone(first.requirementParseResult), candidateEvidence: clone(first.candidateEvidence) }),
  });
  assert.equal(replay.outcome.ok, true, JSON.stringify(replay.outcome));
  assert.equal(replay.openai.sent.length, 0, "Cycle 3 alone: zero provider calls");
  assert.equal(repos.calls.match.config, 0, "Cycle 2 service is not invoked");
  assert.equal(JSON.stringify(replay.outcome.result), JSON.stringify(first.result));
  assert.deepEqual(replay.outcome.sources, { requirements: "client_supplied", evidence: "client_supplied" });
  const record = repos.calls.evaluation.complete[0].record;
  assert.deepEqual([record.jobRequirementParseAttemptId, record.evidenceMatchingAttemptId], [null, null]);
  assert.deepEqual([record.requirementParsingUsage, record.evidenceMatchingUsage], [null, null]);
  assert.deepEqual([record.requirementsSource, record.evidenceSource], ["client_supplied", "client_supplied"]);

  // Pre-parsed requirements only: Cycle 1 is skipped, Cycle 2 still runs.
  const preParsed = await run(scenario, { body: requestBody(scenario, { requirementParseResult: clone(first.requirementParseResult) }) });
  assert.equal(preParsed.outcome.ok, true);
  assert.deepEqual(preParsed.openai.sent.map((entry) => entry.step), ["candidate_evidence", "requirement_matches"]);
  assert.deepEqual(preParsed.outcome.sources, { requirements: "client_supplied", evidence: "server_matched" });
  assert.equal(JSON.stringify(preParsed.outcome.result), JSON.stringify(first.result));
}

// ---------------------------------------------------------------------------
// 3. Provider failure injection: timeouts, 503s, invalid JSON, hallucinations.
//    Each fails at the right stage, fast, without crashing, and releases quota.
// ---------------------------------------------------------------------------
const hang = (init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
const proseReply = async () => new Response(JSON.stringify({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Sure! Here you go:" }] }] }), { status: 200 });
for (const [label, scenario, handlers, stage, reason, code, expectedCalls] of [
  ["Cycle 1 timeout", EN, { job_requirements: hang }, "requirements", "provider_timeout", null, 1],
  ["Cycle 1 HTTP 503", AR, { job_requirements: async () => new Response("{}", { status: 503 }) }, "requirements", "provider_failure", "provider_http_503", 1],
  ["Cycle 1 output not JSON", EN, { job_requirements: proseReply }, "requirements", "malformed_provider_response", "provider_output_not_json", 1],
  ["Cycle 1 body not JSON", EN, { job_requirements: async () => new Response("<html>", { status: 200 }) }, "requirements", "malformed_provider_response", "provider_body_not_json", 1],
  ["Cycle 1 hallucinated snippet", EN, { job_requirements: async () => openAIReply("job_requirements", { requirements: toProviderSnakeCase([{ ...ENGLISH_ME_OFFICER.providerRequirements[0], sourceSnippet: "PhD in Statistics required." }]) }) }, "requirements", "unverified_source_snippet", "snippet_not_in_source", 1],
  ["Cycle 1 network error", AR, { job_requirements: async () => { throw new TypeError("fetch failed"); } }, "requirements", "provider_failure", null, 1],
  ["extraction HTTP 503", EN, { candidate_evidence: async () => new Response("{}", { status: 503 }) }, "evidence", "provider_failure", "provider_http_503", 2],
  ["extraction timeout", AR, { candidate_evidence: hang }, "evidence", "evidence_timeout", null, 2],
  ["matching timeout", EN, { requirement_matches: hang }, "evidence", "matching_timeout", null, 3],
  ["matching output not JSON", AR, { requirement_matches: proseReply }, "evidence", "malformed_match_response", "provider_output_not_json", 3],
  ["matching invented evidence id", EN, { requirement_matches: async () => openAIReply("requirement_matches", providerMatches(ENGLISH_ME_CANDIDATE.providerMatches.map((x) => x.requirementId === "req_3" ? { ...x, matchedEvidenceIds: ["ev_99"] } : x))) }, "evidence", "invalid_evidence_reference", "unknown_evidence_id", 3],
]) {
  const started = Date.now();
  const repos = fakeRepositories(scenario);
  const { outcome, openai } = await run(scenario, { repos, openai: fakeOpenAI(scenario, handlers) });
  assert.equal(outcome.ok, false, label);
  assert.deepEqual([outcome.stage, outcome.reason], [stage, reason], label);
  assert.ok(Date.now() - started < 2_000, `${label}: bounded`);
  assert.equal(openai.sent.length, expectedCalls, `${label}: later steps never run`);
  if (reason.endsWith("timeout")) assert.equal(openai.sent.at(-1).init.signal.aborted, true, `${label}: request aborted`);
  const record = repos.calls.evaluation.complete[0].record;
  assert.equal(record.succeeded, false, `${label}: run released, not charged`);
  assert.deepEqual([record.outcome, record.failedStage, record.result], [reason, stage, null], label);
  if (code) assert.ok(record.validationErrorCodes.includes(code), `${label}: ${record.validationErrorCodes}`);
  if (stage === "requirements") {
    assert.equal(record.jobRequirementParseAttemptId, "parse-attempt-1", `${label}: linked to the failed parse attempt`);
    assert.equal(repos.calls.match.reserve.length, 0, `${label}: no Cycle 2 quota consumed`);
  } else {
    assert.equal(record.evidenceMatchingAttemptId, "match-attempt-1", label);
  }
  // The HTTP mapping never leaks internal codes and marks transient failures retryable.
  const mapped = m.jobEvaluationFailureResponse(outcome);
  assert.equal(mapped.status, reason.endsWith("timeout") ? 504 : 503, label);
  assert.equal(mapped.retryable, true, label);
}
{
  // A per-cycle kill switch still applies inside the pipeline.
  const parseOff = fakeRepositories(EN, { parse: { async readConfiguration() { return { ...m.DEFAULT_JOB_PARSE_CONFIGURATION }; } } });
  const off = await run(EN, { repos: parseOff });
  assert.deepEqual([off.outcome.stage, off.outcome.reason], ["requirements", "disabled"]);
  assert.equal(off.openai.sent.length, 0);

  const matchOff = fakeRepositories(EN, { match: { async readConfiguration() { return { ...m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION }; } } });
  const off2 = await run(EN, { repos: matchOff });
  assert.deepEqual([off2.outcome.stage, off2.outcome.reason], ["evidence", "disabled"]);
  assert.deepEqual(off2.openai.sent.map((entry) => entry.step), ["job_requirements"]);

  // Missing API keys fail as unconfigured, before any fetch or cycle quota.
  const repos = fakeRepositories(EN);
  const noFetch = async () => { throw new Error("must not fetch"); };
  const outcome = await m.runJobEvaluationForUser("verified-user", requestBody(EN), {
    repository: repos.evaluation,
    jobParsing: { repository: repos.parse, provider: m.createOpenAIJobRequirementProvider("", noFetch) },
    evidenceMatching: { repository: repos.match, provider: m.createOpenAIEvidenceMatchingProvider("", noFetch) },
    now: NOW,
  });
  assert.deepEqual([outcome.stage, outcome.reason], ["requirements", "provider_unconfigured"]);
  assert.equal(repos.calls.parse.reserve.length, 0);
  assert.equal(m.jobEvaluationFailureResponse(outcome).retryable, false);
}

// ---------------------------------------------------------------------------
// 4. Request validation, tampering, and user isolation. All rejected before
//    quota is reserved or any provider is called.
// ---------------------------------------------------------------------------
async function assertRejectedEarly(label, scenario, body, { stage = "request", reason = "invalid_request", code } = {}) {
  const repos = fakeRepositories(scenario);
  const { outcome, openai } = await run(scenario, { repos, body });
  assert.equal(outcome.ok, false, label);
  assert.deepEqual([outcome.stage, outcome.reason], [stage, reason], `${label}: ${JSON.stringify(outcome)}`);
  if (code) assert.ok(outcome.errors.some((error) => error.code === code), `${label}: ${JSON.stringify(outcome.errors)}`);
  assert.equal(repos.calls.evaluation.reserve.length, 0, `${label}: no quota consumed`);
  assert.equal(openai.sent.length, 0, `${label}: no provider call`);
  return { outcome, repos };
}
{
  const first = firstRuns.get(EN);
  const withSupplied = (mutate) => {
    const requirementParseResult = clone(first.requirementParseResult);
    const candidateEvidence = clone(first.candidateEvidence);
    mutate({ requirementParseResult, candidateEvidence });
    return requestBody(EN, { requirementParseResult, candidateEvidence });
  };

  const isolation = await assertRejectedEarly("body carries a user id", EN, requestBody(EN, { userId: "someone-else" }), { code: "unknown_key" });
  assert.equal(isolation.repos.calls.evaluation.config, 0, "rejected before configuration is read");
  assert.equal(isolation.repos.calls.match.loadProfile.length, 0, "and before any profile is loaded");
  await assertRejectedEarly("body carries a profile", EN, requestBody(EN, { profile: { skills: ["Everything"] } }), { code: "unknown_key" });
  await assertRejectedEarly("not an object", EN, null, { code: "not_an_object" });
  await assertRejectedEarly("bad language", EN, requestBody(EN, { language: "fr" }), { code: "invalid_enum" });
  await assertRejectedEarly("empty posting", EN, requestBody(EN, { jobDescription: "   " }));
  await assertRejectedEarly("evidence without requirements", EN, requestBody(EN, { candidateEvidence: clone(first.candidateEvidence) }), { code: "requires_requirement_parse_result" });
  await assertRejectedEarly("future asOf inflates 'present'", EN, withSupplied(({ candidateEvidence }) => { candidateEvidence.evidence.asOf = "2031-01"; }), { code: "as_of_in_future" });
  await assertRejectedEarly("invented requirement snippet", EN, withSupplied(({ requirementParseResult }) => { requirementParseResult.requirements[1].sourceSnippet = "Minimum 1 year of experience."; }), { code: "snippet_not_in_source" });
  await assertRejectedEarly("invented evidence excerpt", EN, withSupplied(({ candidateEvidence }) => { candidateEvidence.evidence.evidence[0].sourceExcerpt = "Led M&E for the UN for ten years"; }), { code: "excerpt_not_in_source_field" });
  await assertRejectedEarly("inflated verified period", EN, withSupplied(({ candidateEvidence }) => { candidateEvidence.evidence.evidence[0].period.months = 72; }), { code: "period_mismatch" });
  await assertRejectedEarly("MET on a claim only", EN, withSupplied(({ candidateEvidence }) => {
    const match = candidateEvidence.matches.matches.find((x) => x.requirementId === "req_4");
    Object.assign(match, { status: "MET", matchedEvidenceIds: ["ev_9"], gapSeverity: "NONE", gapResolution: "NONE", gapNote: null });
  }), { code: "met_without_substantiated_evidence" });
  await assertRejectedEarly("inflated match years", EN, withSupplied(({ candidateEvidence }) => {
    candidateEvidence.matches.matches.find((x) => x.requirementId === "req_2").actualWorkYears = 5;
  }));
  await assertRejectedEarly("empty requirement list", EN, requestBody(EN, { requirementParseResult: { contractVersion: m.JOB_REQUIREMENT_CONTRACT_VERSION, requirements: [] } }), { reason: "no_requirements" });

  // Evidence produced for another person's profile fails against this user's stored profile.
  const foreign = firstRuns.get(AR);
  await assertRejectedEarly("evidence from another profile", EN, requestBody(EN, {
    requirementParseResult: clone(first.requirementParseResult),
    candidateEvidence: { evidence: clone(foreign.candidateEvidence.evidence), matches: clone(first.candidateEvidence.matches) },
  }), { code: "excerpt_not_in_source_field" });
}
{
  // The application form is the one input checked by Cycle 3 itself.
  const first = firstRuns.get(EN);
  const { outcome, repos } = await run(EN, { body: requestBody(EN, { requirementParseResult: clone(first.requirementParseResult), candidateEvidence: clone(first.candidateEvidence), applicationForm: { knockoutRequirementIds: ["req_99"] } }) });
  assert.deepEqual([outcome.stage, outcome.reason], ["request", "invalid_request"]);
  assert.ok(outcome.errors.some((error) => error.code === "unknown_requirement_id"));
  assert.equal(repos.calls.evaluation.complete[0].record.succeeded, false);

  const formed = await run(EN, { body: requestBody(EN, { requirementParseResult: clone(first.requirementParseResult), candidateEvidence: clone(first.candidateEvidence), applicationForm: { knockoutRequirementIds: ["req_2"] } }) });
  assert.equal(formed.outcome.ok, true);
  assert.equal(formed.outcome.result.screeningAssessment.applicationFormKnown, true);
}

// ---------------------------------------------------------------------------
// 5. Pipeline configuration, profile, quota, and persistence failures.
// ---------------------------------------------------------------------------
{
  for (const readConfiguration of [async () => { throw new Error("db down"); }, () => new Promise(() => {})]) {
    const repos = fakeRepositories(EN, { evaluation: { readConfiguration } });
    const { outcome, openai } = await run(EN, { repos });
    assert.deepEqual([outcome.stage, outcome.reason], ["pipeline", "configuration_unavailable"]);
    assert.equal(repos.calls.match.loadProfile.length + openai.sent.length, 0);
  }
  const off = fakeRepositories(EN, { evaluation: { async readConfiguration() { return { ...m.DEFAULT_JOB_EVALUATION_CONFIGURATION }; } } });
  const offRun = await run(EN, { repos: off });
  assert.equal(m.DEFAULT_JOB_EVALUATION_CONFIGURATION.mode, "off", "ships disabled");
  assert.deepEqual([offRun.outcome.stage, offRun.outcome.reason], ["pipeline", "disabled"]);
  assert.equal(off.calls.match.loadProfile.length + off.calls.evaluation.reserve.length + offRun.openai.sent.length, 0, "kill switch stops everything");

  for (const [label, loadProfile, reason] of [
    ["no saved profile", async () => null, "profile_incomplete"],
    ["only target roles", async () => ({ target_roles: ["Accountant"], skills: [] }), "profile_incomplete"],
    ["corrupt stored profile", async () => ({ skills: "Excel" }), "profile_incomplete"],
    ["profile load fails", async () => { throw new Error("rls"); }, "profile_unavailable"],
    ["profile load hangs", () => new Promise(() => {}), "profile_unavailable"],
  ]) {
    const repos = fakeRepositories(EN, { match: { loadProfile } });
    const { outcome, openai } = await run(EN, { repos });
    assert.deepEqual([outcome.stage, outcome.reason], ["pipeline", reason], label);
    assert.equal(repos.calls.evaluation.reserve.length + openai.sent.length, 0, `${label}: nothing spent`);
  }

  const exhausted = fakeRepositories(EN, { evaluation: { async reserveEvaluation() { return null; } } });
  const exhaustedRun = await run(EN, { repos: exhausted });
  assert.deepEqual([exhaustedRun.outcome.reason, exhaustedRun.openai.sent.length, exhausted.calls.evaluation.complete.length], ["quota_exceeded", 0, 0]);
  const down = fakeRepositories(EN, { evaluation: { async reserveEvaluation() { throw new Error("rpc"); } } });
  const downRun = await run(EN, { repos: down });
  assert.deepEqual([downRun.outcome.reason, downRun.openai.sent.length], ["quota_unavailable", 0], "fails closed without a reservation");

  // Persistence failure never discards a valid result.
  for (const completeEvaluation of [async () => { throw new Error("insert failed"); }, () => new Promise(() => {})]) {
    const repos = fakeRepositories(EN, { evaluation: { completeEvaluation } });
    const { outcome } = await run(EN, { repos });
    assert.equal(outcome.ok, true);
    assert.equal(outcome.persisted, false);
    assert.deepEqual(outcome.result, firstRuns.get(EN).result);
  }
  const invalidUser = await m.runJobEvaluationForUser("", requestBody(EN), { repository: fakeRepositories(EN).evaluation, jobParsing: {}, evidenceMatching: {}, now: NOW });
  assert.deepEqual([invalidUser.ok, invalidUser.reason], [false, "invalid_request"]);
}

// ---------------------------------------------------------------------------
// 6. HTTP handler: method, auth, access, body limits, coded responses.
// ---------------------------------------------------------------------------
function handlerWith(overrides = {}) {
  const calls = { access: [], evaluate: [] };
  const handler = m.createJobEvaluationHandler({
    async authenticate(request) { return request.headers.get("authorization") === "Bearer good" ? "user-1" : null; },
    async hasAccess(userId) { calls.access.push(userId); return true; },
    async evaluate(userId, body) {
      calls.evaluate.push({ userId, body });
      return (await run(EN, { body, userId })).outcome;
    },
    ...overrides,
  });
  return { calls, handler };
}
const post = (payload, headers = { authorization: "Bearer good" }) =>
  new Request("http://localhost/evaluate-job-fit", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof payload === "string" ? payload : JSON.stringify(payload) });
const json = async (response) => ({ status: response.status, body: await response.json() });
{
  const { handler } = handlerWith();
  const preflight = await handler(new Request("http://localhost/x", { method: "OPTIONS" }));
  assert.equal(preflight.status, 200);
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
  assert.equal((await handler(new Request("http://localhost/x", { method: "GET" }))).status, 405);
}
{
  // Unauthorized: missing, forged, wrong scheme, empty. Nothing else runs.
  const { calls, handler } = handlerWith();
  for (const headers of [{}, { authorization: "Bearer forged" }, { authorization: "Basic good" }, { authorization: "Bearer " }]) {
    const result = await json(await handler(post(requestBody(EN), headers)));
    assert.equal(result.status, 401);
    assert.equal(result.body.error, "unauthorized");
  }
  assert.equal(calls.access.length + calls.evaluate.length, 0);
  const throwing = handlerWith({ async authenticate() { throw new Error("auth service down"); } });
  const authDown = await json(await throwing.handler(post(requestBody(EN))));
  assert.equal(authDown.status, 500);
  assert.equal(throwing.calls.evaluate.length, 0);
}
{
  const { calls, handler } = handlerWith({ async hasAccess() { return false; } });
  const result = await json(await handler(post(requestBody(EN))));
  assert.deepEqual([result.status, result.body.error], [403, "job_analysis_access_denied"]);
  assert.equal(calls.evaluate.length, 0);
}
{
  const { calls, handler } = handlerWith();
  assert.equal((await handler(post("{nope"))).status, 400);
  const oversized = await json(await handler(post({ ...requestBody(EN), jobDescription: "م".repeat(140_000) })));
  assert.deepEqual([oversized.status, oversized.body.fieldErrors[0].code], [400, "too_long"]);
  assert.equal(calls.evaluate.length, 0);

  const ok = await json(await handler(post(requestBody(EN))));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.evaluationId, "evaluation-1");
  assert.equal(ok.body.evaluation.contractVersion, m.EVALUATION_DECISION_CONTRACT_VERSION);
  assert.equal(ok.body.requirementParseResult.contractVersion, m.JOB_REQUIREMENT_CONTRACT_VERSION);
  assert.equal(ok.body.candidateEvidence.matches.contractVersion, m.REQUIREMENT_MATCH_CONTRACT_VERSION);
  assert.equal(JSON.stringify(ok.body.evaluation), JSON.stringify(firstRuns.get(EN).result), "HTTP output is the deterministic result");
  assert.equal(calls.evaluate[0].userId, "user-1", "the verified id, never the body");

  const bad = await json(await handler(post(requestBody(EN, { userId: "someone-else" }))));
  assert.deepEqual([bad.status, bad.body.stage, bad.body.fieldErrors[0].code], [400, "request", "unknown_key"]);
}
for (const [failure, status, error, retryable] of [
  [{ stage: "request", reason: "invalid_request", errors: [{ path: "language", code: "invalid_enum" }] }, 400, "invalid_request", false],
  [{ stage: "pipeline", reason: "profile_incomplete", errors: [{ path: "profile", code: "not_found" }] }, 422, "career_profile_incomplete", false],
  [{ stage: "pipeline", reason: "disabled" }, 503, "job_evaluation_disabled", false],
  [{ stage: "requirements", reason: "disabled" }, 503, "job_evaluation_disabled", false],
  [{ stage: "pipeline", reason: "quota_exceeded" }, 429, "job_evaluation_quota_exceeded", false],
  [{ stage: "evidence", reason: "quota_exceeded" }, 429, "job_evaluation_quota_exceeded", false],
  [{ stage: "requirements", reason: "provider_timeout", validationErrorCodes: ["internal_code"] }, 504, "job_evaluation_timeout", true],
  [{ stage: "evidence", reason: "unsupported_match_claim", validationErrorCodes: ["internal_code"] }, 503, "job_evaluation_unavailable", true],
  [{ stage: "evidence", reason: "provider_unconfigured" }, 503, "job_evaluation_unavailable", false],
  [{ stage: "evidence", reason: "invalid_request", errors: [{ path: "internal", code: "internal_code" }] }, 400, "invalid_request", false],
  [{ stage: "evaluation", reason: "no_assessable_requirements", errors: [{ path: "matches", code: "internal_code" }] }, 422, "no_assessable_requirements", false],
  [{ stage: "evaluation", reason: "grounding_violation", errors: [{ path: "x", code: "internal_code" }] }, 503, "job_evaluation_unavailable", true],
  [{ stage: "evaluation", reason: "invalid_matches", errors: [{ path: "x", code: "internal_code" }] }, 503, "job_evaluation_unavailable", true],
]) {
  const { handler } = handlerWith({ async evaluate() { return { ok: false, ...failure }; } });
  const result = await json(await handler(post(requestBody(EN))));
  const label = `${failure.stage}/${failure.reason}`;
  assert.equal(result.status, status, label);
  assert.deepEqual({ error: result.body.error, stage: result.body.stage, retryable: result.body.retryable }, { error, stage: failure.stage, retryable }, label);
  assert.ok(!JSON.stringify(result.body).includes("internal_code"), `${label}: internal codes are not leaked`);
}
{
  const { handler } = handlerWith({ async evaluate() { throw new Error("boom"); } });
  const result = await json(await handler(post(requestBody(EN))));
  assert.deepEqual([result.status, result.body.error], [500, "job_evaluation_unavailable"]);
}

// ---------------------------------------------------------------------------
// 7. Supabase repository mapping (fake client).
// ---------------------------------------------------------------------------
{
  assert.equal(m.readJobEvaluationConfigurationRow({ mode: "enforced" }).mode, "off", "unknown modes fail closed");
  assert.equal(m.readJobEvaluationConfigurationRow(null).mode, "off");
  assert.equal(m.readJobEvaluationConfigurationRow({ mode: "on", support_operation_timeout_ms: 99_999 }).supportOperationTimeoutMs, m.DEFAULT_JOB_EVALUATION_CONFIGURATION.supportOperationTimeoutMs);

  const queries = [];
  const rpcCalls = [];
  const client = {
    from(table) {
      const query = { table, filters: [] };
      queries.push(query);
      const chain = {
        select(columns) { query.columns = columns; return chain; },
        eq(column, value) { query.filters.push([column, value]); return chain; },
        async maybeSingle() { return { data: { mode: "on", support_operation_timeout_ms: 900 }, error: null }; },
      };
      return chain;
    },
    async rpc(name, args) { rpcCalls.push({ name, args }); return { data: name === "reserve_job_evaluation" ? "evaluation-9" : true, error: null }; },
  };
  const repo = m.createSupabaseJobEvaluationRepository(client);
  assert.deepEqual(await repo.readConfiguration(), { mode: "on", supportOperationTimeoutMs: 900 });
  assert.deepEqual(queries[0], { table: "job_evaluation_configuration", filters: [["singleton", true]], columns: "mode, support_operation_timeout_ms" });
  assert.equal(await repo.reserveEvaluation("user-1"), "evaluation-9");
  assert.deepEqual(rpcCalls[0], { name: "reserve_job_evaluation", args: { p_user_id: "user-1" } });

  const firstRecord = (await run(EN)).repos.calls.evaluation.complete[0].record;
  await repo.completeEvaluation("evaluation-9", { ...firstRecord, validationErrorCodes: Array(25).fill("x") });
  const args = rpcCalls[1].args;
  assert.equal(rpcCalls[1].name, "complete_job_evaluation");
  assert.equal(args.p_evaluation_id, "evaluation-9");
  assert.equal(args.p_validation_error_codes.length, 20);
  assert.deepEqual(args.p_result, firstRuns.get(EN).result);
  assert.deepEqual([args.p_parse_total_tokens, args.p_matching_total_tokens], [1000, 3100]);
  assert.deepEqual([args.p_job_requirement_parse_attempt_id, args.p_evidence_matching_attempt_id], ["parse-attempt-1", "match-attempt-1"]);
  assert.ok(!("p_user_id" in args), "completion cannot re-target another user");

  const failing = m.createSupabaseJobEvaluationRepository({ from: () => ({ select() { return this; }, eq() { return this; }, async maybeSingle() { return { data: null, error: null }; } }), async rpc() { return { data: 42, error: null }; } });
  await assert.rejects(failing.readConfiguration(), "missing configuration row fails");
  await assert.rejects(failing.reserveEvaluation("user-1"), "non-uuid reservation fails");

  // The SQL's RPC parameter list matches what the repository sends.
  const sql = await readFile(path.resolve("supabase/job_evaluation_phase_3_review.sql"), "utf8");
  const definition = sql.match(/create or replace function public\.complete_job_evaluation\(([\s\S]*?)\)\s*returns/)[1];
  const params = definition.split(",").map((part) => part.trim().split(/\s+/)[0]);
  assert.deepEqual([...params].sort(), Object.keys(args).sort(), "RPC parameters match the repository call");
}

// ---------------------------------------------------------------------------
// 8. Review SQL invariants.
// ---------------------------------------------------------------------------
{
  const sql = await readFile(path.resolve("supabase/job_evaluation_phase_3_review.sql"), "utf8");
  const code = sql.replace(/^\s*--.*$/gm, "");
  assert.match(sql, /^-- REVIEW ONLY/);
  assert.match(sql, /NEVER run against Production/);
  assert.match(code, /mode text not null default 'off'/);
  assert.match(code, /alter table public\.job_evaluation_configuration enable row level security/);
  assert.match(code, /alter table public\.job_evaluations enable row level security/);
  assert.match(code, /revoke all on table public\.job_evaluations from public, anon, authenticated/);
  // Users read only their own rows; no client writes of any kind.
  const policies = [...code.matchAll(/create policy\s+(\w+)\s+on public\.(\w+)\s+for (\w+)\s+to (\w+)\s+using \(([^;]*)\);/g)];
  assert.equal(policies.length, 1, "exactly one policy");
  assert.deepEqual(policies[0].slice(2, 5), ["job_evaluations", "select", "authenticated"]);
  assert.match(policies[0][5], /\(select auth\.uid\(\)\) = user_id/);
  assert.equal((code.match(/create policy/gi) || []).length, 1, "no other policy, so no write policy");
  assert.doesNotMatch(code, /grant [^;]*(insert|update|delete)[^;]*to [^;]*(anon|authenticated|public)/i, "no write grants to clients");
  assert.doesNotMatch(code, /grant [^;]* on table public\.job_evaluation_configuration to [^;]*authenticated/i);
  assert.doesNotMatch(code, /grant execute[^;]*to [^;]*(anon|authenticated|public)/i);
  // The authenticated column grant excludes internal metering / diagnostics.
  const columnGrant = code.match(/grant select \(([\s\S]*?)\) on table public\.job_evaluations to authenticated/)[1];
  for (const internal of ["validation_error_codes", "total_tokens", "estimated_cost_usd", "latency_ms", "provider_model"]) {
    assert.ok(!columnGrant.includes(internal), `${internal} is not user-readable`);
  }
  assert.equal((code.match(/if auth\.role\(\) <> 'service_role' then/g) || []).length, 2, "both RPCs are service-role only");
  assert.match(code, /status in \('reserved', 'succeeded'\)/, "failed runs are not charged");
  assert.match(code, /pg_advisory_xact_lock/);
  assert.match(code, /references public\.job_requirement_parse_attempts\(id\)/);
  assert.match(code, /references public\.evidence_matching_attempts\(id\)/);
  assert.match(code, /a\.user_id = v_user_id/, "linked attempts must belong to the same user");
  // Token / cost metadata for metering.
  for (const column of ["parse_input_tokens", "parse_output_tokens", "matching_input_tokens", "matching_output_tokens", "total_tokens", "estimated_cost_usd"]) {
    assert.match(code, new RegExp(`\\b${column}\\b`), column);
  }
  // The posting and the profile are never stored: only the posting's hash.
  assert.doesNotMatch(code, /\bjob_description\b(?!_sha256)/);
  assert.doesNotMatch(code, /profile_data|career_profiles/);
  // grant / revoke / rollback reference the exact function signature.
  const definition = sql.match(/create or replace function public\.complete_job_evaluation\(([\s\S]*?)\)\s*returns/)[1];
  const signature = definition.split(",").map((part) => part.trim().split(/\s+/)[1]).join(", ");
  const references = [...sql.matchAll(/complete_job_evaluation\(\s*(uuid, [^)]*)\)/g)].map((match) => match[1].replace(/\s+/g, " ").trim());
  assert.equal(references.length, 3);
  assert.ok(references.every((reference) => reference === signature), "signature mismatch in grant/revoke/rollback");
}

await rm(dir, { recursive: true, force: true });
console.log("evaluation pipeline: PASS");
