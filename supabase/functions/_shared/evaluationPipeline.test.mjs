// End-to-end wiring for evaluate-job-fit: raw posting + stored profile through
// Cycle 1 (requirements), Cycle 2 (evidence + matches), and Cycle 3 (the
// deterministic decision), using the REAL OpenAI adapters with a fake fetch.
// Zero paid API calls: every provider response below is canned.
//
// The run store is an in-memory model of the RPCs in
// supabase/job_evaluation_phase_3_review.sql: each RPC is one atomic section
// entered after a forced yield, so concurrent requests genuinely interleave.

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
      "evaluationReplaySignature", "evaluationPipelineCore", "evaluationPipelineHandler", "evaluationPipelineSupabase",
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

const clone = (value) => (value === null || value === undefined ? null : JSON.parse(JSON.stringify(value)));
const EN = { job: ENGLISH_ME_OFFICER, candidate: ENGLISH_ME_CANDIDATE };
const AR = { job: ARABIC_ACCOUNTANT, candidate: ARABIC_ACCOUNTANT_CANDIDATE };
// Fixed clock: "present" in evidence dates is 2026-12 for every run.
const NOW = () => Date.UTC(2026, 11, 15);
const FAST = 80;
const SIGNER = m.createHmacReplaySigner("test-signing-key-0123456789abcdef-ABCDEFGH");
const OTHER_SIGNER = m.createHmacReplaySigner("another-signing-key-0123456789abcdef-XYZ");

// ---------------------------------------------------------------------------
// In-memory model of the run store (mirrors the review SQL RPCs).
// ---------------------------------------------------------------------------
function createStore({ mode = "on", perUserDailyLimit = 20, globalDailyLimit = null, maxCycleAttemptsPerRun = 3 } = {}) {
  const runs = new Map();
  const keys = new Map();
  const usage = new Map();
  const attempts = { requirements: [], evidence: [] };
  const calls = { begin: [], reserveCycle: [], checkpoint: [], complete: [] };
  let sequence = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const count = (scope) => usage.get(scope) ?? 0;
  const held = (run, token) => run && run.status === "reserved" && run.leaseToken === token;

  const repository = {
    async readConfiguration() { return { mode, supportOperationTimeoutMs: FAST }; },

    async beginEvaluation(userId, requestKey) {
      calls.begin.push({ userId, requestKey });
      await tick();
      // ---- one atomic section, like begin_job_evaluation ----
      if (mode !== "on") return { state: "disabled" };
      const existing = runs.get(keys.get(`${userId}:${requestKey}`));
      const checkpoints = (run) => ({ requirementsCheckpoint: clone(run?.requirementsCheckpoint), evidenceCheckpoint: clone(run?.evidenceCheckpoint) });
      if (existing?.status === "succeeded") return { state: "completed", evaluationId: existing.id, result: clone(existing.result), ...checkpoints(existing) };
      if (existing?.status === "reserved") {
        if (existing.leaseToken && !existing.leaseExpired) return { state: "in_progress" };
        Object.assign(existing, { leaseToken: uuid(), leaseExpired: false });
        return { state: "resumed", evaluationId: existing.id, leaseToken: existing.leaseToken, ...checkpoints(existing) };
      }
      const userScope = `user:${userId}`;
      if (perUserDailyLimit <= 0 || (globalDailyLimit ?? 1) <= 0) return { state: "quota_exceeded" };
      if (count(userScope) >= perUserDailyLimit) return { state: "quota_exceeded" };
      if (globalDailyLimit !== null && count("global") >= globalDailyLimit) return { state: "quota_exceeded" };
      usage.set(userScope, count(userScope) + 1);
      usage.set("global", count("global") + 1);
      const fresh = { status: "reserved", outcome: null, failedStage: null, quotaCharged: true, leaseToken: uuid(), leaseExpired: false, requirementAttempts: 0, evidenceAttempts: 0, result: null };
      if (existing) {
        Object.assign(existing, fresh);
        return { state: "started", evaluationId: existing.id, leaseToken: existing.leaseToken, ...checkpoints(existing) };
      }
      const run = { id: uuid(), userId, requestKey, ...fresh, requirementsCheckpoint: null, evidenceCheckpoint: null, history: [] };
      runs.set(run.id, run);
      keys.set(`${userId}:${requestKey}`, run.id);
      return { state: "started", evaluationId: run.id, leaseToken: run.leaseToken, requirementsCheckpoint: null, evidenceCheckpoint: null };
    },

    async reserveCycleAttempt(evaluationId, leaseToken, step) {
      calls.reserveCycle.push({ evaluationId, step });
      await tick();
      const run = runs.get(evaluationId);
      if (!held(run, leaseToken)) return { state: "lease_lost" };
      const field = step === "requirements" ? "requirementAttempts" : "evidenceAttempts";
      if (run[field] >= maxCycleAttemptsPerRun) return { state: "exhausted" };
      run[field] += 1;
      const attemptId = uuid();
      attempts[step].push({ attemptId, userId: run.userId, evaluationId });
      return { state: "reserved", attemptId };
    },

    async saveCheckpoint(evaluationId, leaseToken, checkpoint) {
      calls.checkpoint.push({ evaluationId, checkpoint: clone(checkpoint) });
      await tick();
      const run = runs.get(evaluationId);
      if (!held(run, leaseToken)) return false;
      if (checkpoint.step === "requirements") {
        Object.assign(run, { requirementsCheckpoint: clone(checkpoint.payload), requirementsSource: checkpoint.source, parseAttemptId: checkpoint.attemptId, parseUsage: checkpoint.usage, evidenceCheckpoint: null });
      } else {
        Object.assign(run, { evidenceCheckpoint: clone(checkpoint.payload), evidenceSource: checkpoint.source, matchAttemptId: checkpoint.attemptId, matchUsage: checkpoint.usage });
      }
      return true;
    },

    async completeEvaluation(evaluationId, leaseToken, record) {
      calls.complete.push({ evaluationId, record: clone(record) });
      await tick();
      const run = runs.get(evaluationId);
      if (!held(run, leaseToken)) return false;
      if (record.status === "succeeded") assert.ok(run.requirementsCheckpoint && run.evidenceCheckpoint, "succeeded run has both checkpoints");
      // Like complete_job_evaluation (quota hardening): refund only when no AI attempt was made under the charge.
      if (record.status === "failed" && run.quotaCharged && run.requirementAttempts === 0 && run.evidenceAttempts === 0) {
        usage.set(`user:${run.userId}`, count(`user:${run.userId}`) - 1);
        usage.set("global", count("global") - 1);
        run.quotaCharged = false;
      }
      run.history.push(record.status);
      Object.assign(run, {
        status: record.status === "interrupted" ? "reserved" : record.status,
        outcome: record.outcome,
        failedStage: record.failedStage,
        result: record.status === "succeeded" ? clone(record.result) : null,
        record: clone(record),
        leaseToken: null,
      });
      return true;
    },
  };
  const only = () => [...runs.values()][0];
  return { runs, usage, attempts, calls, repository, only, count, expireLeases() { for (const run of runs.values()) run.leaseExpired = true; } };
}

// Cycle 1 / Cycle 2 repositories: configuration + telemetry only. Their
// standalone quota RPCs must never be used by the pipeline.
function cycleRepositories(scenario, overrides = {}) {
  const calls = { parseComplete: [], matchComplete: [], loadProfile: [] };
  const parse = {
    async readConfiguration() { return { ...m.DEFAULT_JOB_PARSE_CONFIGURATION, mode: "on", timeoutMs: FAST, supportOperationTimeoutMs: FAST }; },
    async reserveParse() { throw new Error("the standalone Cycle 1 quota must not be used by the pipeline"); },
    async completeParse(attemptId, record) { calls.parseComplete.push({ attemptId, record }); },
    ...overrides.parse,
  };
  const match = {
    async readConfiguration() {
      return { ...m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION, mode: "on", extractionTimeoutMs: FAST, matchingTimeoutMs: FAST, supportOperationTimeoutMs: FAST };
    },
    async loadProfile(userId) { calls.loadProfile.push(userId); return clone(scenario.candidate.storedProfile); },
    async reserveAttempt() { throw new Error("the standalone Cycle 2 quota must not be used by the pipeline"); },
    async completeAttempt(attemptId, record) { calls.matchComplete.push({ attemptId, record }); },
    ...overrides.match,
  };
  return { calls, parse, match };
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
    const handled = handlers[step] ? await handlers[step](init) : null;
    if (handled) return handled;
    if (step === "job_requirements") return openAIReply(step, { requirements: toProviderSnakeCase(scenario.job.providerRequirements) });
    if (step === "candidate_evidence") return openAIReply(step, providerEvidence(scenario.candidate.providerEvidence));
    if (step === "requirement_matches") return openAIReply(step, providerMatches(scenario.candidate.providerMatches));
    throw new Error(`unexpected provider step ${step}`);
  };
  const steps = () => sent.map((entry) => entry.step);
  return {
    sent, steps,
    jobProvider: m.createOpenAIJobRequirementProvider("job-test-key", fetcher),
    evidenceProvider: m.createOpenAIEvidenceMatchingProvider("evidence-test-key", fetcher),
  };
}

const requestBody = (scenario, extra = {}) => ({ jobDescription: scenario.job.jobDescription, language: scenario.job.language, ...extra });
/** The signed replay body a client would send back from an earlier success. */
const replayBody = (scenario, outcome, { evidence = true, extra = {} } = {}) => requestBody(scenario, {
  requirementParseResult: clone(outcome.requirementParseResult),
  requirementParseResultSignature: outcome.requirementParseResultSignature,
  ...(evidence ? { candidateEvidence: clone(outcome.candidateEvidence), candidateEvidenceSignature: outcome.candidateEvidenceSignature } : {}),
  ...extra,
});

async function run(scenario, { store = createStore(), cycles = cycleRepositories(scenario), openai = fakeOpenAI(scenario), body = requestBody(scenario), userId = "verified-user", signer = SIGNER, repository } = {}) {
  const outcome = await m.runJobEvaluationForUser(userId, body, {
    repository: repository ?? store.repository,
    signer,
    jobParsing: { repository: cycles.parse, provider: openai.jobProvider },
    evidenceMatching: { repository: cycles.match, provider: openai.evidenceProvider },
    now: NOW,
  });
  return { outcome, store, cycles, openai };
}

// ---------------------------------------------------------------------------
// 1. Full pipeline, raw posting -> decision (English + Arabic).
// ---------------------------------------------------------------------------
const firstRuns = new Map();
for (const scenario of [EN, AR]) {
  const { outcome, store, cycles, openai } = await run(scenario);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  firstRuns.set(scenario, outcome);
  assert.equal(outcome.idempotentReplay, false);

  // Three provider calls, in cycle order, all through the real adapters.
  assert.deepEqual(openai.steps(), ["job_requirements", "candidate_evidence", "requirement_matches"]);
  for (const sent of openai.sent) {
    assert.equal(sent.url, "https://openrouter.ai/api/v1/responses");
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
  assert.ok(m.DECISIONS.includes(result.decision.decision));
  // Both fixtures carry an unresolved residency barrier: never APPLY_NOW, never DO_NOT_APPLY.
  assert.equal(result.eligibility.status, "UNRESOLVED_CONDITIONS");
  assert.ok(!["APPLY_NOW", "DO_NOT_APPLY"].includes(result.decision.decision));

  // Cycle 3 inside the pipeline equals Cycle 3 run directly on the same validated payloads.
  const direct = m.evaluateDecision({
    language: scenario.job.language,
    jobDescription: scenario.job.jobDescription,
    requirementParseResult: outcome.requirementParseResult,
    profile: m.readStoredProfile(scenario.candidate.storedProfile, []),
    evidence: outcome.candidateEvidence.evidence,
    matches: outcome.candidateEvidence.matches,
  });
  assert.equal(direct.ok, true);
  assert.deepEqual(result, direct.result);
  assert.deepEqual(outcome.sources, { requirements: "server_parsed", evidence: "server_matched" });
  assert.match(outcome.requirementParseResultSignature, /^v1\.[A-Za-z0-9_-]{43}$/);
  assert.match(outcome.candidateEvidenceSignature, /^v1\.[A-Za-z0-9_-]{43}$/);

  // Identity: every server-side lookup and charge uses the verified user id.
  assert.deepEqual(cycles.calls.loadProfile, ["verified-user"], "profile loaded once, by the verified id");
  assert.deepEqual(store.calls.begin.map((call) => call.userId), ["verified-user"]);
  assert.deepEqual(store.attempts.requirements.map((a) => a.userId), ["verified-user"]);
  assert.deepEqual(store.attempts.evidence.map((a) => a.userId), ["verified-user"]);

  // Data minimization: no identity data reaches any provider.
  const everythingSent = openai.sent.map((entry) => entry.init.body).join("\n");
  for (const secret of ["candidate@example.test", "Test Candidate", "verified-user", "target_roles", "full_name"]) {
    assert.ok(!everythingSent.includes(secret), `provider never receives ${secret}`);
  }
  assert.deepEqual(Object.keys(JSON.parse(openai.sent[1].body.input).profile).sort(), ["education_summary", "experience_summary", "languages", "professional_summary", "skills"]);
  assert.ok(!openai.sent[0].body.input.includes(scenario.candidate.storedProfile.experience_summary), "Cycle 1 never sees the profile");

  // Persisted run: one charge, both checkpoints linked to their attempts, usage per step.
  const stored = store.only();
  assert.equal(outcome.evaluationId, stored.id);
  assert.equal(stored.status, "succeeded");
  assert.deepEqual(stored.result, result);
  assert.deepEqual([store.count("user:verified-user"), store.count("global")], [1, 1]);
  assert.equal(stored.parseAttemptId, store.attempts.requirements[0].attemptId);
  assert.equal(stored.matchAttemptId, store.attempts.evidence[0].attemptId);
  assert.deepEqual(stored.parseUsage, { inputTokens: 700, outputTokens: 300, totalTokens: 1000 });
  assert.deepEqual(stored.matchUsage, { inputTokens: 2200, outputTokens: 900, totalTokens: 3100 }, "extraction + matching summed");
  assert.deepEqual(stored.requirementsCheckpoint, outcome.requirementParseResult);
  assert.deepEqual(stored.evidenceCheckpoint, outcome.candidateEvidence);
  const record = stored.record;
  assert.equal(record.jobDescriptionSha256, createHash("sha256").update(scenario.job.jobDescription.trim()).digest("hex"));
  assert.deepEqual([record.requirementCount, record.evidenceCount], [scenario.job.providerRequirements.length, scenario.candidate.providerEvidence.length]);
  assert.ok(!JSON.stringify(record).includes(scenario.job.jobDescription), "the posting is not persisted");
  // Cycle telemetry still goes to the cycle attempt rows the run registered.
  assert.equal(cycles.calls.parseComplete[0].attemptId, stored.parseAttemptId);
  assert.equal(cycles.calls.matchComplete[0].attemptId, stored.matchAttemptId);
}

// ---------------------------------------------------------------------------
// 2. Determinism and idempotency: a completed run is returned as stored, with
//    no quota and no AI; signed replays skip the paid steps.
// ---------------------------------------------------------------------------
for (const scenario of [EN, AR]) {
  const first = firstRuns.get(scenario);
  const store = createStore();
  const original = await run(scenario, { store });
  assert.equal(JSON.stringify(original.outcome.result), JSON.stringify(first.result), "a fresh run is byte-identical");

  // Same request again: the stored result, zero AI calls, zero new charge.
  const again = await run(scenario, { store });
  assert.equal(again.outcome.ok, true);
  assert.equal(again.outcome.idempotentReplay, true);
  assert.equal(again.openai.sent.length, 0, "no AI on an idempotent replay");
  assert.equal(again.outcome.evaluationId, original.outcome.evaluationId);
  assert.equal(JSON.stringify(again.outcome.result), JSON.stringify(first.result));
  assert.deepEqual([store.count("user:verified-user"), store.count("global"), store.runs.size], [1, 1, 1], "charged once");
  assert.equal(again.outcome.candidateEvidenceSignature, original.outcome.candidateEvidenceSignature, "signatures are deterministic");

  // A new client idempotencyKey asks for a fresh run: charged and computed again.
  const fresh = await run(scenario, { store, body: requestBody(scenario, { idempotencyKey: "re-evaluate-2026-12-15-a" }) });
  assert.equal(fresh.outcome.idempotentReplay, false);
  assert.equal(fresh.openai.sent.length, 3);
  assert.deepEqual([store.count("user:verified-user"), store.runs.size], [2, 2]);
  assert.equal(JSON.stringify(fresh.outcome.result), JSON.stringify(first.result));

  // Signed replay of both cycles: Cycle 3 alone, zero AI calls.
  const replayStore = createStore();
  const replay = await run(scenario, { store: replayStore, body: replayBody(scenario, first) });
  assert.equal(replay.outcome.ok, true, JSON.stringify(replay.outcome));
  assert.equal(replay.openai.sent.length, 0, "Cycle 3 alone: zero provider calls");
  assert.equal(replayStore.calls.reserveCycle.length, 0);
  assert.equal(JSON.stringify(replay.outcome.result), JSON.stringify(first.result));
  assert.deepEqual(replay.outcome.sources, { requirements: "signed_replay", evidence: "signed_replay" });
  assert.deepEqual([replayStore.only().requirementsSource, replayStore.only().evidenceSource], ["signed_replay", "signed_replay"]);

  // Signed requirements only: Cycle 1 is skipped, Cycle 2 still runs.
  const preParsed = await run(scenario, { body: replayBody(scenario, first, { evidence: false }) });
  assert.equal(preParsed.outcome.ok, true);
  assert.deepEqual(preParsed.openai.steps(), ["candidate_evidence", "requirement_matches"]);
  assert.deepEqual(preParsed.outcome.sources, { requirements: "signed_replay", evidence: "server_matched" });
  assert.equal(JSON.stringify(preParsed.outcome.result), JSON.stringify(first.result));
}

// ---------------------------------------------------------------------------
// 3. Tamper-proof replay: anything not signed by this server, for this user,
//    this posting, these requirements, and this profile is rejected before
//    quota is charged or any provider is called.
// ---------------------------------------------------------------------------
async function assertRejectedEarly(label, scenario, body, { stage = "request", reason = "invalid_request", code, userId, cycles, signer } = {}) {
  const store = createStore();
  const { outcome, openai } = await run(scenario, { store, body, userId, cycles, signer });
  assert.equal(outcome.ok, false, label);
  assert.deepEqual([outcome.stage, outcome.reason], [stage, reason], `${label}: ${JSON.stringify(outcome)}`);
  if (code) assert.ok(outcome.errors?.some((error) => error.code === code), `${label}: ${JSON.stringify(outcome.errors)}`);
  assert.equal(store.calls.begin.length, 0, `${label}: no quota consumed`);
  assert.equal(openai.sent.length, 0, `${label}: no provider call`);
  return { outcome, store };
}
{
  const first = firstRuns.get(EN);
  const tampered = (mutate, options) => {
    const body = replayBody(EN, first, options);
    mutate(body);
    return body;
  };

  // Contract-valid edits a client might want: each breaks the signature.
  await assertRejectedEarly("downgraded requirement priority", EN, tampered((b) => { Object.assign(b.requirementParseResult.requirements[1], { priority: "PREFERRED", weight: 5 }); }, { evidence: false }), { code: "invalid_signature" });
  await assertRejectedEarly("dropped a requirement", EN, tampered((b) => { b.requirementParseResult.requirements.pop(); }, { evidence: false }), { code: "invalid_signature" });
  await assertRejectedEarly("changed gap severity", EN, tampered((b) => { b.candidateEvidence.matches.matches.find((x) => x.requirementId === "req_4").gapSeverity = "MODERATE"; }), { code: "invalid_signature" });
  await assertRejectedEarly("rewritten rationale", EN, tampered((b) => { b.candidateEvidence.matches.matches[0].rationale = "Exceptional fit."; }), { code: "invalid_signature" });
  await assertRejectedEarly("dropped an evidence item", EN, tampered((b) => {
    b.candidateEvidence.evidence.evidence = b.candidateEvidence.evidence.evidence.filter((item) => item.id !== "ev_10");
  }), { code: "invalid_signature" });

  // Wrong binding: another user, another posting, another profile, another key, swapped signatures.
  await assertRejectedEarly("replayed by another user", EN, replayBody(EN, first), { userId: "someone-else", code: "invalid_signature" });
  await assertRejectedEarly("different posting text", EN, replayBody(EN, first, { extra: { jobDescription: `${EN.job.jobDescription}\nNote: remote work possible.` } }), { code: "invalid_signature" });
  const changedProfile = cycleRepositories(EN, { match: { async loadProfile() { return { ...clone(EN.candidate.storedProfile), skills: [...EN.candidate.storedProfile.skills, "SPSS"] }; } } });
  await assertRejectedEarly("profile changed since matching", EN, replayBody(EN, first), { cycles: changedProfile, code: "invalid_signature" });
  await assertRejectedEarly("signed with another key", EN, replayBody(EN, first), { signer: OTHER_SIGNER, code: "invalid_signature" });
  await assertRejectedEarly("signatures swapped", EN, tampered((b) => {
    [b.requirementParseResultSignature, b.candidateEvidenceSignature] = [b.candidateEvidenceSignature, b.requirementParseResultSignature];
  }), { code: "invalid_signature" });
  const foreign = firstRuns.get(AR);
  await assertRejectedEarly("signature from another run", EN, tampered((b) => { b.requirementParseResultSignature = foreign.requirementParseResultSignature; }, { evidence: false }), { code: "invalid_signature" });
  for (const signature of ["", "v1.", "v2." + "A".repeat(43), "v1." + "A".repeat(42), "v1." + "+".repeat(43), 42, { v: 1 }]) {
    await assertRejectedEarly(`malformed signature ${JSON.stringify(signature)}`, EN, tampered((b) => { b.requirementParseResultSignature = signature; }, { evidence: false }));
  }
  await assertRejectedEarly("unsigned requirements", EN, tampered((b) => { delete b.requirementParseResultSignature; }, { evidence: false }), { code: "missing_signature" });
  await assertRejectedEarly("unsigned evidence", EN, tampered((b) => { delete b.candidateEvidenceSignature; }), { code: "missing_signature" });
  await assertRejectedEarly("stray signature", EN, requestBody(EN, { candidateEvidenceSignature: first.candidateEvidenceSignature }), { code: "unexpected_signature" });

  // Contract checks still run first: a forged excerpt or inflated period never reaches signature checks.
  await assertRejectedEarly("invented evidence excerpt", EN, tampered((b) => { b.candidateEvidence.evidence.evidence[0].sourceExcerpt = "Led M&E for the UN for ten years"; }), { code: "excerpt_not_in_source_field" });
  await assertRejectedEarly("inflated verified period", EN, tampered((b) => { b.candidateEvidence.evidence.evidence[0].period.months = 72; }), { code: "period_mismatch" });
  await assertRejectedEarly("future asOf", EN, tampered((b) => { b.candidateEvidence.evidence.asOf = "2031-01"; }), { code: "as_of_in_future" });
  await assertRejectedEarly("invented requirement snippet", EN, tampered((b) => { b.requirementParseResult.requirements[1].sourceSnippet = "Minimum 1 year of experience."; }, { evidence: false }), { code: "snippet_not_in_source" });

  // The signing key is mandatory: without it the pipeline fails closed.
  assert.equal(m.createHmacReplaySigner(""), null);
  assert.equal(m.createHmacReplaySigner("too-short-key"), null);
  await assertRejectedEarly("no signing key", EN, requestBody(EN), { signer: null, stage: "pipeline", reason: "signing_unconfigured" });
  assert.deepEqual(m.jobEvaluationFailureResponse({ stage: "pipeline", reason: "signing_unconfigured" }), { status: 503, error: "job_evaluation_unavailable", retryable: false });

  // Canonical JSON: key order never changes a signature; content always does.
  const material = { b: [1, { y: 2, x: 1 }], a: "ü" };
  const signature = await SIGNER.sign(material);
  assert.equal(await SIGNER.verify({ a: "ü", b: [1, { x: 1, y: 2 }] }, signature), true);
  assert.equal(await SIGNER.verify({ a: "u", b: [1, { x: 1, y: 2 }] }, signature), false);
  assert.equal(m.canonicalJson({ b: 1, a: [undefined, null], c: undefined }), '{"a":[null,null],"b":1}');
}

// ---------------------------------------------------------------------------
// 4. Request validation and user isolation.
// ---------------------------------------------------------------------------
{
  const isolation = await assertRejectedEarly("body carries a user id", EN, requestBody(EN, { userId: "someone-else" }), { code: "unknown_key" });
  assert.equal(isolation.store.calls.begin.length, 0);
  await assertRejectedEarly("body carries a profile", EN, requestBody(EN, { profile: { skills: ["Everything"] } }), { code: "unknown_key" });
  await assertRejectedEarly("not an object", EN, null, { code: "not_an_object" });
  await assertRejectedEarly("bad language", EN, requestBody(EN, { language: "fr" }), { code: "invalid_enum" });
  await assertRejectedEarly("empty posting", EN, requestBody(EN, { jobDescription: "   " }));
  await assertRejectedEarly("bad idempotency key", EN, requestBody(EN, { idempotencyKey: "short" }), { code: "invalid_format" });
  await assertRejectedEarly("idempotency key with spaces", EN, requestBody(EN, { idempotencyKey: "has spaces in it 1234" }), { code: "invalid_format" });
  const first = firstRuns.get(EN);
  await assertRejectedEarly("evidence without requirements", EN, requestBody(EN, { candidateEvidence: clone(first.candidateEvidence), candidateEvidenceSignature: first.candidateEvidenceSignature }), { code: "requires_requirement_parse_result" });

  // The application form is the one input checked by Cycle 3 itself: terminal, charge released.
  const store = createStore();
  const { outcome } = await run(EN, { store, body: replayBody(EN, first, { extra: { applicationForm: { knockoutRequirementIds: ["req_99"] } } }) });
  assert.deepEqual([outcome.stage, outcome.reason], ["request", "invalid_request"]);
  assert.ok(outcome.errors.some((error) => error.code === "unknown_requirement_id"));
  assert.deepEqual([store.only().status, store.count("user:verified-user")], ["failed", 0]);

  const formed = await run(EN, { body: replayBody(EN, first, { extra: { applicationForm: { knockoutRequirementIds: ["req_2"] } } }) });
  assert.equal(formed.outcome.ok, true);
  assert.equal(formed.outcome.result.screeningAssessment.applicationFormKnown, true);

  // The application window is checked before any quota or AI: an invalid one costs nothing.
  for (const [days, code] of [[-1, "out_of_range"], [366, "out_of_range"], [2.5, "wrong_type"], ["30", "wrong_type"]]) {
    await assertRejectedEarly(`application window ${JSON.stringify(days)}`, EN, requestBody(EN, { applicationWindowDays: days }), { code });
  }
  // Without a window, closure is estimated but not compared to one.
  assert.deepEqual(first.result.applicationWindow, { daysRemaining: null, notCloseableInWindowIds: [], decisiveGapIds: [], effect: "NONE" });
  assert.ok(first.result.gapAnalysis.every((entry) => entry.closure.windowFit === "NO_WINDOW" || entry.closure.windowFit === "NOT_CLOSEABLE"));
  // A window reaches Cycle 3 unchanged (signed replay: zero AI calls) and is part of the run's identity:
  // the same request with another window is a different run, never a replay of the first.
  const windowStore = createStore();
  const windowed = await run(EN, { store: windowStore, body: replayBody(EN, first, { extra: { applicationWindowDays: 30 } }) });
  assert.equal(windowed.outcome.ok, true, JSON.stringify(windowed.outcome));
  assert.equal(windowed.outcome.result.applicationWindow.daysRemaining, 30);
  // req_2 (3+ years, MANDATORY, 1 year short, nothing argues for it) cannot close in 30 days: the window decides.
  assert.equal(first.result.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.deepEqual([windowed.outcome.result.applicationWindow.effect, windowed.outcome.result.decision.decision], ["IMPROVE_FIRST", "IMPROVE_FIRST"]);
  const direct = m.evaluateDecision({
    language: EN.job.language,
    jobDescription: EN.job.jobDescription,
    requirementParseResult: first.requirementParseResult,
    profile: m.readStoredProfile(EN.candidate.storedProfile, []),
    evidence: first.candidateEvidence.evidence,
    matches: first.candidateEvidence.matches,
    applicationWindowDays: 30,
  });
  assert.deepEqual(windowed.outcome.result, direct.result);
  const otherWindow = await run(EN, { store: windowStore, body: replayBody(EN, first, { extra: { applicationWindowDays: 7 } }) });
  assert.equal(otherWindow.outcome.idempotentReplay, false);
  assert.equal(otherWindow.outcome.result.applicationWindow.daysRemaining, 7);
  assert.equal(windowStore.runs.size, 2);
  const parts = { userId: "u", jobDescriptionSha256: "j", language: "en", profileSha256: "p", applicationForm: null, replayedRequirementsSha256: null, replayedEvidenceSha256: null, idempotencyKey: null };
  assert.notEqual(await m.jobEvaluationRequestKey({ ...parts, applicationWindowDays: null }), await m.jobEvaluationRequestKey({ ...parts, applicationWindowDays: 30 }));
}

// ---------------------------------------------------------------------------
// 5. Provider failure injection. Retryable failures leave the run resumable
//    (charge and checkpoints kept); terminal ones release the charge only when
//    no AI attempt was made under it.
// ---------------------------------------------------------------------------
const hang = (init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
const proseReply = async () => new Response(JSON.stringify({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Sure! Here you go:" }] }] }), { status: 200 });
const http = (status) => async () => new Response("{}", { status });
for (const [label, scenario, handlers, stage, reason, code, expectedCalls] of [
  ["Cycle 1 timeout", EN, { job_requirements: hang }, "requirements", "provider_timeout", null, 1],
  ["Cycle 1 HTTP 503", AR, { job_requirements: http(503) }, "requirements", "provider_failure", "provider_http_503", 1],
  ["Cycle 1 output not JSON", EN, { job_requirements: proseReply }, "requirements", "malformed_provider_response", "provider_output_not_json", 1],
  ["Cycle 1 body not JSON", EN, { job_requirements: async () => new Response("<html>", { status: 200 }) }, "requirements", "malformed_provider_response", "provider_body_not_json", 1],
  ["Cycle 1 hallucinated snippet", EN, { job_requirements: async () => openAIReply("job_requirements", { requirements: toProviderSnakeCase([{ ...ENGLISH_ME_OFFICER.providerRequirements[0], sourceSnippet: "PhD in Statistics required." }]) }) }, "requirements", "unverified_source_snippet", "snippet_not_in_source", 1],
  ["Cycle 1 network error", AR, { job_requirements: async () => { throw new TypeError("fetch failed"); } }, "requirements", "provider_failure", null, 1],
  ["extraction HTTP 503", EN, { candidate_evidence: http(503) }, "evidence", "provider_failure", "provider_http_503", 2],
  ["extraction timeout", AR, { candidate_evidence: hang }, "evidence", "evidence_timeout", null, 2],
  ["matching timeout", EN, { requirement_matches: hang }, "evidence", "matching_timeout", null, 3],
  ["matching output not JSON", AR, { requirement_matches: proseReply }, "evidence", "malformed_match_response", "provider_output_not_json", 3],
  ["matching invented evidence id", EN, { requirement_matches: async () => openAIReply("requirement_matches", providerMatches(ENGLISH_ME_CANDIDATE.providerMatches.map((x) => x.requirementId === "req_3" ? { ...x, matchedEvidenceIds: ["ev_99"] } : x))) }, "evidence", "invalid_evidence_reference", "unknown_evidence_id", 3],
]) {
  const started = Date.now();
  const store = createStore();
  const { outcome, openai } = await run(scenario, { store, openai: fakeOpenAI(scenario, handlers) });
  assert.equal(outcome.ok, false, label);
  assert.deepEqual([outcome.stage, outcome.reason], [stage, reason], label);
  assert.ok(Date.now() - started < 2_000, `${label}: bounded`);
  assert.equal(openai.sent.length, expectedCalls, `${label}: later steps never run`);
  if (reason.endsWith("timeout")) assert.equal(openai.sent.at(-1).init.signal.aborted, true, `${label}: request aborted`);
  const stored = store.only();
  assert.deepEqual(stored.history, ["interrupted"], `${label}: resumable, not released`);
  assert.deepEqual([stored.status, stored.outcome, stored.failedStage, stored.result, stored.leaseToken], ["reserved", reason, stage, null, null], label);
  assert.equal(store.count("user:verified-user"), 1, `${label}: charge kept for the resume`);
  if (code) assert.ok(stored.record.validationErrorCodes.includes(code), `${label}: ${stored.record.validationErrorCodes}`);
  assert.equal(Boolean(stored.requirementsCheckpoint), stage === "evidence", `${label}: Cycle 1 checkpointed only when it finished`);
  const mapped = m.jobEvaluationFailureResponse(outcome);
  assert.equal(mapped.status, reason.endsWith("timeout") ? 504 : 503, label);
  assert.equal(mapped.retryable, true, label);
}
{
  // Kill switches and misconfiguration are terminal. The charge is released only when no
  // AI attempt was made under it: once Cycle 1 has been paid for, the charge stays.
  for (const [label, overrides, stage, steps, charged] of [
    ["Cycle 1 disabled", { parse: { async readConfiguration() { return { ...m.DEFAULT_JOB_PARSE_CONFIGURATION }; } } }, "requirements", [], 0],
    ["Cycle 2 disabled", { match: { async readConfiguration() { return { ...m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION }; } } }, "evidence", ["job_requirements"], 1],
  ]) {
    const store = createStore();
    const { outcome, openai } = await run(EN, { store, cycles: cycleRepositories(EN, overrides) });
    assert.deepEqual([outcome.stage, outcome.reason], [stage, "disabled"], label);
    assert.deepEqual(openai.steps(), steps, label);
    assert.deepEqual([store.only().status, store.count("user:verified-user"), store.count("global")], ["failed", charged, charged], `${label}: ${charged ? "kept (AI was paid)" : "released"}`);
  }
  const store = createStore();
  const noFetch = async () => { throw new Error("must not fetch"); };
  const cycles = cycleRepositories(EN);
  const outcome = await m.runJobEvaluationForUser("verified-user", requestBody(EN), {
    repository: store.repository,
    signer: SIGNER,
    jobParsing: { repository: cycles.parse, provider: m.createOpenAIJobRequirementProvider("", noFetch) },
    evidenceMatching: { repository: cycles.match, provider: m.createOpenAIEvidenceMatchingProvider("", noFetch) },
    now: NOW,
  });
  assert.deepEqual([outcome.stage, outcome.reason], ["requirements", "provider_unconfigured"]);
  assert.equal(store.calls.reserveCycle.length, 0, "misconfiguration registers no AI attempt");
  assert.deepEqual([store.only().status, store.count("global")], ["failed", 0]);
}

// ---------------------------------------------------------------------------
// 6. Safe retries: resume from checkpoints, no double charge, no repeated AI.
// ---------------------------------------------------------------------------
{
  // Cycle 2 fails transiently after Cycle 1 succeeded; the retry resumes at Cycle 2.
  const store = createStore();
  let matchingDown = true;
  const flaky = fakeOpenAI(EN, { requirement_matches: async (init) => (matchingDown ? new Response("{}", { status: 503 }) : null) });
  const failing = await run(EN, { store, openai: flaky });
  assert.deepEqual([failing.outcome.stage, failing.outcome.reason], ["evidence", "provider_failure"]);
  assert.deepEqual(flaky.steps(), ["job_requirements", "candidate_evidence", "requirement_matches"]);

  matchingDown = false;
  const retryAI = fakeOpenAI(EN);
  const retried = await run(EN, { store, openai: retryAI });
  assert.equal(retried.outcome.ok, true, JSON.stringify(retried.outcome));
  assert.deepEqual(retryAI.steps(), ["candidate_evidence", "requirement_matches"], "Cycle 1 is not run again");
  assert.equal(JSON.stringify(retried.outcome.result), JSON.stringify(firstRuns.get(EN).result));
  assert.deepEqual([store.count("user:verified-user"), store.count("global"), store.runs.size], [1, 1, 1], "one run, one charge");
  assert.deepEqual(store.only().history, ["interrupted", "succeeded"]);
  assert.equal(store.attempts.requirements.length, 1, "one Cycle 1 attempt in total");

  // And a further retry is an idempotent replay.
  const third = await run(EN, { store });
  assert.deepEqual([third.outcome.idempotentReplay, third.openai.sent.length, store.count("global")], [true, 0, 1]);
}
{
  // Both cycles done, then the final write is not confirmed (RPC returns false).
  const store = createStore();
  let confirm = false;
  const repository = { ...store.repository, async completeEvaluation(...args) { return confirm ? store.repository.completeEvaluation(...args) : false; } };
  const unconfirmed = await run(EN, { store, repository });
  assert.equal(unconfirmed.outcome.ok, false, "never a silent success");
  assert.deepEqual([unconfirmed.outcome.stage, unconfirmed.outcome.reason], ["pipeline", "persistence_failed"]);
  assert.deepEqual(m.jobEvaluationFailureResponse(unconfirmed.outcome), { status: 503, error: "job_evaluation_unavailable", retryable: true });
  assert.equal(store.only().status, "reserved");
  assert.ok(store.only().evidenceCheckpoint, "both checkpoints were saved before the final write");

  // Within the lease, a retry is told the run is in progress (no duplicate work).
  const tooSoon = await run(EN, { store });
  assert.deepEqual([tooSoon.outcome.reason, tooSoon.openai.sent.length], ["in_progress", 0]);
  assert.deepEqual(m.jobEvaluationFailureResponse(tooSoon.outcome), { status: 409, error: "job_evaluation_in_progress", retryable: true });

  // After the lease expires, the retry finishes from the checkpoints: zero AI, no new charge.
  store.expireLeases();
  confirm = true;
  const finished = await run(EN, { store });
  assert.equal(finished.outcome.ok, true);
  assert.equal(finished.openai.sent.length, 0, "nothing re-run");
  assert.deepEqual([store.count("user:verified-user"), store.runs.size, store.only().status], [1, 1, "succeeded"]);
  assert.equal(JSON.stringify(finished.outcome.result), JSON.stringify(firstRuns.get(EN).result));
}
{
  // A checkpoint write that is not confirmed is a hard failure too.
  const store = createStore();
  const repository = { ...store.repository, async saveCheckpoint() { return false; } };
  const { outcome, openai } = await run(EN, { store, repository });
  assert.deepEqual([outcome.stage, outcome.reason], ["pipeline", "persistence_failed"]);
  assert.deepEqual(openai.steps(), ["job_requirements"], "Cycle 2 never runs on an unsaved Cycle 1");
  for (const failure of [async () => { throw new Error("rpc"); }, () => new Promise(() => {})]) {
    const s = createStore();
    const r = await run(EN, { store: s, repository: { ...s.repository, completeEvaluation: failure } });
    assert.deepEqual([r.outcome.ok, r.outcome.reason], [false, "persistence_failed"]);
  }
}
{
  // Per-run AI attempt cap: a step that keeps failing is stopped. Its AI calls were paid for,
  // so the charge is kept (refunding it let a failing posting be retried without limit).
  const store = createStore({ maxCycleAttemptsPerRun: 2 });
  const down = () => fakeOpenAI(EN, { candidate_evidence: http(503) });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { outcome, openai } = await run(EN, { store, openai: down() });
    assert.equal(outcome.reason, "provider_failure");
    assert.deepEqual(openai.steps(), attempt === 0 ? ["job_requirements", "candidate_evidence"] : ["candidate_evidence"]);
  }
  const { outcome, openai } = await run(EN, { store, openai: down() });
  assert.deepEqual([outcome.stage, outcome.reason], ["evidence", "cycle_attempts_exhausted"]);
  assert.equal(openai.sent.length, 0, "no third paid call");
  assert.deepEqual(m.jobEvaluationFailureResponse(outcome), { status: 429, error: "job_evaluation_attempts_exhausted", retryable: false });
  assert.deepEqual([store.only().status, store.count("user:verified-user"), store.count("global")], ["failed", 1, 1], "charge kept: AI attempts were made");
  assert.equal(store.attempts.evidence.length, 2);

  // Starting over is a new charge (the failed one is not refunded) and keeps the Cycle 1
  // checkpoint (no repeated Cycle 1). Each restart costs quota, so retries are bounded.
  const restarted = await run(EN, { store });
  assert.equal(restarted.outcome.ok, true);
  assert.deepEqual(restarted.openai.steps(), ["candidate_evidence", "requirement_matches"]);
  assert.deepEqual([store.count("user:verified-user"), store.runs.size], [2, 1]);
}
{
  // The refund hole is closed: with a 2-run daily limit, a posting that always fails AI
  // output can be retried only until the quota is used up.
  const store = createStore({ maxCycleAttemptsPerRun: 1, perUserDailyLimit: 2 });
  const broken = () => fakeOpenAI(EN, { job_requirements: proseReply });
  const reasons = [];
  for (let round = 0; round < 6; round += 1) reasons.push((await run(EN, { store, openai: broken() })).outcome.reason);
  assert.deepEqual(reasons, ["malformed_provider_response", "cycle_attempts_exhausted", "malformed_provider_response", "cycle_attempts_exhausted", "job_evaluation_quota_exceeded", "job_evaluation_quota_exceeded"].map((reason) => (reason === "job_evaluation_quota_exceeded" ? "quota_exceeded" : reason)));
  assert.equal(store.attempts.requirements.length, 2, "two paid calls in total, then the quota stops it");
  assert.equal(store.count("user:verified-user"), 2);
}
{
  // Concurrent identical requests: one does the work, the others are told it is in progress.
  const store = createStore();
  const openai = fakeOpenAI(EN);
  const outcomes = (await Promise.all(Array.from({ length: 6 }, () => run(EN, { store, openai })))).map((r) => r.outcome);
  assert.equal(outcomes.filter((o) => o.ok).length, 1);
  assert.equal(outcomes.filter((o) => !o.ok && o.reason === "in_progress").length, 5);
  assert.deepEqual(openai.steps(), ["job_requirements", "candidate_evidence", "requirement_matches"], "AI work done exactly once");
  assert.deepEqual([store.count("global"), store.runs.size], [1, 1]);
  const after = await run(EN, { store });
  assert.deepEqual([after.outcome.idempotentReplay, after.openai.sent.length], [true, 0]);
}

// ---------------------------------------------------------------------------
// 7. Daily limits: one source of truth, enforced atomically under concurrency.
// ---------------------------------------------------------------------------
{
  // 6 users x 5 distinct requests at once; per-user cap 3, global cap 10.
  const store = createStore({ perUserDailyLimit: 3, globalDailyLimit: 10 });
  const openai = fakeOpenAI(EN);
  const jobs = [];
  for (let user = 0; user < 6; user += 1) {
    for (let request = 0; request < 5; request += 1) {
      jobs.push(run(EN, { store, openai, userId: `user-${user}`, body: requestBody(EN, { idempotencyKey: `burst-request-key-${user}-${request}` }) }).then((r) => ({ user, outcome: r.outcome })));
    }
  }
  const results = await Promise.all(jobs);
  const succeeded = results.filter((r) => r.outcome.ok);
  assert.equal(succeeded.length, 10, "exactly the global cap");
  assert.ok(results.every((r) => r.outcome.ok || r.outcome.reason === "quota_exceeded"));
  for (let user = 0; user < 6; user += 1) {
    const mine = succeeded.filter((r) => r.user === user).length;
    assert.ok(mine <= 3, `user-${user} stayed within the per-user cap (${mine})`);
    assert.equal(store.count(`user:user-${user}`), mine, "counter matches the runs started");
  }
  assert.equal(store.count("global"), 10);
  assert.equal(openai.steps().filter((step) => step === "job_requirements").length, 10, "no AI for refused requests");
}
{
  // One user bursting 8 distinct requests against a cap of 3.
  const store = createStore({ perUserDailyLimit: 3 });
  const outcomes = (await Promise.all(Array.from({ length: 8 }, (_, i) => run(EN, { store, body: requestBody(EN, { idempotencyKey: `single-user-burst-${i}` }) })))).map((r) => r.outcome);
  assert.equal(outcomes.filter((o) => o.ok).length, 3);
  assert.deepEqual(m.jobEvaluationFailureResponse(outcomes.find((o) => !o.ok)), { status: 429, error: "job_evaluation_quota_exceeded", retryable: false });
  // Idempotent replays of finished runs stay free even at the cap.
  const replay = await run(EN, { store, body: requestBody(EN, { idempotencyKey: "single-user-burst-0" }) });
  assert.equal(replay.outcome.ok, true, "a completed run is returned even when the user is at the cap");
  assert.equal(store.count("user:verified-user"), 3);
  // A zero limit refuses everything.
  for (const limits of [{ perUserDailyLimit: 0 }, { globalDailyLimit: 0 }]) {
    const zero = await run(EN, { store: createStore(limits) });
    assert.equal(zero.outcome.reason, "quota_exceeded");
  }
  // The pipeline holds no limits of its own: the configuration it reads has none.
  assert.deepEqual(Object.keys(m.readJobEvaluationConfigurationRow({ mode: "on", per_user_daily_limit: 1, global_daily_limit: 1 })).sort(), ["mode", "supportOperationTimeoutMs"]);
  assert.deepEqual(Object.keys(m.DEFAULT_JOB_EVALUATION_CONFIGURATION).sort(), ["mode", "supportOperationTimeoutMs"]);
}

// ---------------------------------------------------------------------------
// 8. Pipeline configuration and profile failures.
// ---------------------------------------------------------------------------
{
  for (const readConfiguration of [async () => { throw new Error("db down"); }, () => new Promise(() => {})]) {
    const store = createStore();
    const cycles = cycleRepositories(EN);
    const { outcome, openai } = await run(EN, { store, cycles, repository: { ...store.repository, readConfiguration } });
    assert.deepEqual([outcome.stage, outcome.reason], ["pipeline", "configuration_unavailable"]);
    assert.equal(cycles.calls.loadProfile.length + openai.sent.length + store.calls.begin.length, 0);
  }
  const off = createStore({ mode: "off" });
  const offCycles = cycleRepositories(EN);
  const offRun = await run(EN, { store: off, cycles: offCycles, repository: { ...off.repository, async readConfiguration() { return { ...m.DEFAULT_JOB_EVALUATION_CONFIGURATION }; } } });
  assert.equal(m.DEFAULT_JOB_EVALUATION_CONFIGURATION.mode, "off", "ships disabled");
  assert.deepEqual([offRun.outcome.stage, offRun.outcome.reason], ["pipeline", "disabled"]);
  assert.equal(offCycles.calls.loadProfile.length + off.calls.begin.length + offRun.openai.sent.length, 0, "kill switch stops everything");
  // The database switch is authoritative even if the read was stale.
  const raced = await run(EN, { store: createStore({ mode: "off" }), repository: { ...createStore({ mode: "off" }).repository, async readConfiguration() { return { mode: "on", supportOperationTimeoutMs: FAST }; } } });
  assert.equal(raced.outcome.reason, "disabled");

  for (const [label, loadProfile, reason] of [
    ["no saved profile", async () => null, "profile_incomplete"],
    ["only target roles", async () => ({ target_roles: ["Accountant"], skills: [] }), "profile_incomplete"],
    ["corrupt stored profile", async () => ({ skills: "Excel" }), "profile_incomplete"],
    ["profile load fails", async () => { throw new Error("rls"); }, "profile_unavailable"],
    ["profile load hangs", () => new Promise(() => {}), "profile_unavailable"],
  ]) {
    const store = createStore();
    const { outcome, openai } = await run(EN, { store, cycles: cycleRepositories(EN, { match: { loadProfile } }) });
    assert.deepEqual([outcome.stage, outcome.reason], ["pipeline", reason], label);
    assert.equal(store.calls.begin.length + openai.sent.length, 0, `${label}: nothing spent`);
  }
  for (const beginEvaluation of [async () => { throw new Error("rpc"); }, () => new Promise(() => {})]) {
    const store = createStore();
    const { outcome, openai } = await run(EN, { store, repository: { ...store.repository, beginEvaluation } });
    assert.deepEqual([outcome.reason, openai.sent.length], ["quota_unavailable", 0], "fails closed without a run");
  }
  const invalidUser = await m.runJobEvaluationForUser("", requestBody(EN), { repository: createStore().repository, signer: SIGNER, jobParsing: {}, evidenceMatching: {}, now: NOW });
  assert.deepEqual([invalidUser.ok, invalidUser.reason], [false, "invalid_request"]);
  // A completed run whose stored payload no longer validates is reported, not trusted.
  const store = createStore();
  await run(EN, { store });
  store.only().requirementsCheckpoint.requirements[0].sourceSnippet = "Not in the posting at all.";
  const unreadable = await run(EN, { store });
  assert.deepEqual([unreadable.outcome.reason, unreadable.openai.sent.length], ["persistence_failed", 0]);
}

// ---------------------------------------------------------------------------
// 9. HTTP handler: method, auth, access, body limits, coded responses.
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
    assert.deepEqual([result.status, result.body.error], [401, "unauthorized"]);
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
  assert.equal(ok.body.idempotentReplay, false);
  assert.equal(ok.body.evaluation.contractVersion, m.EVALUATION_DECISION_CONTRACT_VERSION);
  assert.equal(JSON.stringify(ok.body.evaluation), JSON.stringify(firstRuns.get(EN).result), "HTTP output is the deterministic result");
  assert.equal(calls.evaluate[0].userId, "user-1", "the verified id, never the body");

  // The HTTP response round-trips as a signed replay for the same user only.
  const roundTrip = { ...requestBody(EN), requirementParseResult: ok.body.requirementParseResult, requirementParseResultSignature: ok.body.requirementParseResultSignature, candidateEvidence: ok.body.candidateEvidence, candidateEvidenceSignature: ok.body.candidateEvidenceSignature };
  const replayed = await json(await handler(post(roundTrip)));
  assert.equal(replayed.status, 200);
  assert.deepEqual(replayed.body.sources, { requirements: "signed_replay", evidence: "signed_replay" });
  const other = handlerWith({ async authenticate() { return "user-2"; } });
  const stolen = await json(await other.handler(post(roundTrip)));
  assert.deepEqual([stolen.status, stolen.body.fieldErrors[0].code], [400, "invalid_signature"]);

  const bad = await json(await handler(post(requestBody(EN, { userId: "someone-else" }))));
  assert.deepEqual([bad.status, bad.body.stage, bad.body.fieldErrors[0].code], [400, "request", "unknown_key"]);
}
for (const [failure, status, error, retryable] of [
  [{ stage: "request", reason: "invalid_request", errors: [{ path: "language", code: "invalid_enum" }] }, 400, "invalid_request", false],
  [{ stage: "pipeline", reason: "profile_incomplete", errors: [{ path: "profile", code: "not_found" }] }, 422, "career_profile_incomplete", false],
  [{ stage: "pipeline", reason: "disabled" }, 503, "job_evaluation_disabled", false],
  [{ stage: "requirements", reason: "disabled" }, 503, "job_evaluation_disabled", false],
  [{ stage: "pipeline", reason: "quota_exceeded" }, 429, "job_evaluation_quota_exceeded", false],
  [{ stage: "evidence", reason: "cycle_attempts_exhausted" }, 429, "job_evaluation_attempts_exhausted", false],
  [{ stage: "pipeline", reason: "in_progress" }, 409, "job_evaluation_in_progress", true],
  [{ stage: "evidence", reason: "lease_lost" }, 409, "job_evaluation_in_progress", true],
  [{ stage: "pipeline", reason: "persistence_failed", validationErrorCodes: ["internal_code"] }, 503, "job_evaluation_unavailable", true],
  [{ stage: "pipeline", reason: "signing_unconfigured" }, 503, "job_evaluation_unavailable", false],
  [{ stage: "requirements", reason: "provider_timeout", validationErrorCodes: ["internal_code"] }, 504, "job_evaluation_timeout", true],
  [{ stage: "evidence", reason: "unsupported_match_claim", validationErrorCodes: ["internal_code"] }, 503, "job_evaluation_unavailable", true],
  [{ stage: "evidence", reason: "provider_unconfigured" }, 503, "job_evaluation_unavailable", false],
  [{ stage: "evidence", reason: "invalid_request", errors: [{ path: "internal", code: "internal_code" }] }, 400, "invalid_request", false],
  [{ stage: "evaluation", reason: "no_assessable_requirements", errors: [{ path: "matches", code: "internal_code" }] }, 422, "no_assessable_requirements", false],
  [{ stage: "evaluation", reason: "grounding_violation", errors: [{ path: "x", code: "internal_code" }] }, 503, "job_evaluation_unavailable", false],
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
// 10. Supabase repository: strict RPC answers, argument mapping, SQL parity.
// ---------------------------------------------------------------------------
// Normalize line endings: a Windows checkout (core.autocrlf=true) yields CRLF,
// and the invariants below match on line boundaries.
const sql = (await readFile(path.resolve("supabase/job_evaluation_phase_3_review.sql"), "utf8")).replace(/\r\n?/g, "\n");
const sqlParams = (name) => {
  const definition = sql.match(new RegExp(`create or replace function public\\.${name}\\(([\\s\\S]*?)\\)\\s*returns`))[1];
  return definition.split(",").map((part) => part.trim().split(/\s+/));
};
{
  assert.equal(m.readJobEvaluationConfigurationRow({ mode: "enforced" }).mode, "off", "unknown modes fail closed");
  assert.equal(m.readJobEvaluationConfigurationRow(null).mode, "off");
  assert.equal(m.readJobEvaluationConfigurationRow({ mode: "on", support_operation_timeout_ms: 99_999 }).supportOperationTimeoutMs, m.DEFAULT_JOB_EVALUATION_CONFIGURATION.supportOperationTimeoutMs);

  const ID = "11111111-2222-4333-8444-555555555555";
  const TOKEN = "66666666-7777-4888-8999-aaaaaaaaaaaa";
  const answers = {};
  const rpcCalls = [];
  const client = {
    from() {
      const chain = { select() { return chain; }, eq() { return chain; }, async maybeSingle() { return { data: { mode: "on", support_operation_timeout_ms: 900 }, error: null }; } };
      return chain;
    },
    async rpc(name, args) { rpcCalls.push({ name, args }); return answers[name] ?? { data: null, error: null }; },
  };
  const repo = m.createSupabaseJobEvaluationRepository(client);
  assert.deepEqual(await repo.readConfiguration(), { mode: "on", supportOperationTimeoutMs: 900 });

  // begin: every state, strictly read.
  for (const [data, expected] of [
    [{ state: "disabled" }, { state: "disabled" }],
    [{ state: "quota_exceeded" }, { state: "quota_exceeded" }],
    [{ state: "in_progress" }, { state: "in_progress" }],
    [{ state: "started", evaluation_id: ID, lease_token: TOKEN, requirements_checkpoint: null, evidence_checkpoint: null }, { state: "started", evaluationId: ID, leaseToken: TOKEN, requirementsCheckpoint: null, evidenceCheckpoint: null }],
    [{ state: "resumed", evaluation_id: ID, lease_token: TOKEN, requirements_checkpoint: { a: 1 }, evidence_checkpoint: null }, { state: "resumed", evaluationId: ID, leaseToken: TOKEN, requirementsCheckpoint: { a: 1 }, evidenceCheckpoint: null }],
    [{ state: "completed", evaluation_id: ID, result: { r: 1 }, requirements_checkpoint: { a: 1 }, evidence_checkpoint: { b: 2 } }, { state: "completed", evaluationId: ID, result: { r: 1 }, requirementsCheckpoint: { a: 1 }, evidenceCheckpoint: { b: 2 } }],
  ]) {
    answers.begin_job_evaluation = { data, error: null };
    assert.deepEqual(await repo.beginEvaluation("user-1", "f".repeat(64)), expected);
  }
  for (const data of [null, true, "started", { state: "started", evaluation_id: ID }, { state: "started", evaluation_id: "x", lease_token: TOKEN }, { state: "weird", evaluation_id: ID }]) {
    answers.begin_job_evaluation = { data, error: null };
    await assert.rejects(repo.beginEvaluation("user-1", "f".repeat(64)), `begin rejects ${JSON.stringify(data)}`);
  }
  answers.begin_job_evaluation = { data: null, error: { message: "boom" } };
  await assert.rejects(repo.beginEvaluation("user-1", "f".repeat(64)));

  // cycle attempt reservation
  answers.reserve_job_evaluation_cycle_attempt = { data: { state: "reserved", attempt_id: ID }, error: null };
  assert.deepEqual(await repo.reserveCycleAttempt(ID, TOKEN, "evidence"), { state: "reserved", attemptId: ID });
  for (const state of ["exhausted", "lease_lost"]) {
    answers.reserve_job_evaluation_cycle_attempt = { data: { state }, error: null };
    assert.deepEqual(await repo.reserveCycleAttempt(ID, TOKEN, "evidence"), { state });
  }
  answers.reserve_job_evaluation_cycle_attempt = { data: { state: "reserved" }, error: null };
  await assert.rejects(repo.reserveCycleAttempt(ID, TOKEN, "evidence"));

  // Writes: only an explicit true is success; false is reported; anything else throws.
  const first = firstRuns.get(EN);
  const record = { status: "succeeded", outcome: "succeeded", failedStage: null, validationErrorCodes: Array(25).fill("x"), language: "en", jobDescriptionSha256: "a".repeat(64), requirementsSource: "server_parsed", evidenceSource: "server_matched", requirementCount: 7, evidenceCount: 10, result: first.result, latencyMs: 12 };
  const checkpoint = { step: "evidence", payload: first.candidateEvidence, source: "server_matched", attemptId: ID, usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 }, providerModel: "gpt-5-mini" };
  for (const [name, call] of [
    ["complete_job_evaluation", () => repo.completeEvaluation(ID, TOKEN, record)],
    ["save_job_evaluation_checkpoint", () => repo.saveCheckpoint(ID, TOKEN, checkpoint)],
  ]) {
    answers[name] = { data: true, error: null };
    assert.equal(await call(), true, name);
    answers[name] = { data: false, error: null };
    assert.equal(await call(), false, `${name}: false is surfaced, not success`);
    for (const data of [null, 1, "true", [true], { ok: true }]) {
      answers[name] = { data, error: null };
      await assert.rejects(call(), `${name}: rejects ${JSON.stringify(data)}`);
    }
    answers[name] = { data: true, error: { message: "boom" } };
    await assert.rejects(call(), `${name}: an error is never success`);
  }
  // And through the pipeline, a false from the real repository is a hard failure.
  {
    const store = createStore();
    answers.complete_job_evaluation = { data: false, error: null };
    const strictRepository = { ...store.repository, completeEvaluation: (id, token, rec) => repo.completeEvaluation(id, token, rec) };
    const { outcome } = await run(EN, { store, repository: strictRepository });
    assert.deepEqual([outcome.ok, outcome.reason], [false, "persistence_failed"]);
  }

  // Argument names match the SQL parameter lists exactly, for every RPC.
  const lastArgs = (name) => rpcCalls.filter((call) => call.name === name).at(-1).args;
  for (const name of ["begin_job_evaluation", "reserve_job_evaluation_cycle_attempt", "save_job_evaluation_checkpoint", "complete_job_evaluation"]) {
    assert.deepEqual(Object.keys(lastArgs(name)).sort(), sqlParams(name).map(([param]) => param).sort(), `${name} parameters`);
  }
  const completeArgs = rpcCalls.find((call) => call.name === "complete_job_evaluation").args; // the direct call above
  assert.equal(completeArgs.p_validation_error_codes.length, 20);
  assert.deepEqual(completeArgs.p_result, first.result);
  assert.ok(!("p_user_id" in completeArgs), "completion cannot re-target another user");
  assert.deepEqual([lastArgs("save_job_evaluation_checkpoint").p_total_tokens, lastArgs("save_job_evaluation_checkpoint").p_attempt_id], [3, ID]);
}

// ---------------------------------------------------------------------------
// 11. Review SQL invariants.
// ---------------------------------------------------------------------------
{
  const code = sql.replace(/^\s*--.*$/gm, "");
  assert.match(sql, /^-- REVIEW ONLY/);
  assert.match(sql, /NEVER run against Production/);
  assert.match(code, /mode text not null default 'off'/);
  for (const table of ["job_evaluation_configuration", "job_evaluation_daily_usage", "job_evaluations"]) {
    assert.match(code, new RegExp(`alter table public\\.${table} enable row level security`), table);
    assert.match(code, new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated`), table);
  }
  // Users read only their own rows; no client writes of any kind.
  const policies = [...code.matchAll(/create policy\s+(\w+)\s+on public\.(\w+)\s+for (\w+)\s+to (\w+)\s+using \(([^;]*)\);/g)];
  assert.equal(policies.length, 1);
  assert.equal((code.match(/create policy/gi) || []).length, 1, "no other policy, so no write policy");
  assert.deepEqual(policies[0].slice(2, 5), ["job_evaluations", "select", "authenticated"]);
  assert.match(policies[0][5], /\(select auth\.uid\(\)\) = user_id/);
  assert.doesNotMatch(code, /grant [^;]*(insert|update|delete)[^;]*to [^;]*(anon|authenticated|public)/i, "no write grants to clients");
  assert.doesNotMatch(code, /grant [^;]* on table public\.job_evaluation_(configuration|daily_usage) to [^;]*authenticated/i);
  assert.doesNotMatch(code, /grant execute[^;]*to [^;]*(anon|authenticated|public)/i);
  const columnGrant = code.match(/grant select \(([\s\S]*?)\) on table public\.job_evaluations to authenticated/)[1];
  for (const internal of ["request_key", "lease_token", "quota_", "checkpoint", "attempt_count", "validation_error_codes", "total_tokens", "estimated_cost_usd", "latency_ms", "provider_model"]) {
    assert.ok(!columnGrant.includes(internal), `${internal} is not user-readable`);
  }
  assert.equal((code.match(/if auth\.role\(\) <> 'service_role' then/g) || []).length, 4, "every RPC is service-role only");

  // Atomic limits: conditional upserts on counter rows, one per scope and UTC day.
  assert.match(code, /primary key \(usage_day, scope_key\)/);
  const upserts = [...code.matchAll(/on conflict \(usage_day, scope_key\) do update\s+set run_count = u\.run_count \+ 1\s+where ([^\n]+)/g)].map((match) => match[1]);
  assert.deepEqual(upserts, ["u.run_count < v_config.per_user_daily_limit", "v_config.global_daily_limit is null or u.run_count < v_config.global_daily_limit"]);
  assert.match(code, /returning u\.run_count into v_user_count;\s+if v_user_count is null then/);
  assert.match(code, /returning u\.run_count into v_global_count;\s+if v_global_count is null then\s+[\s\S]*?set run_count = run_count - 1/, "global refusal gives the user increment back");
  assert.doesNotMatch(code, /select count\(\*\)/i, "no read-then-write counting");
  assert.doesNotMatch(code, /interval '24 hours'/, "one window: the UTC day");
  assert.match(code, /\(now\(\) at time zone 'utc'\)::date/);
  // Single source of truth for limits.
  assert.equal((code.match(/per_user_daily_limit integer/g) || []).length, 1);
  assert.equal((code.match(/global_daily_limit integer/g) || []).length, 1);
  assert.doesNotMatch(code, /reserve_job_requirement_parse|reserve_evidence_matching/, "standalone Cycle 1 / 2 quotas are not used");
  // Idempotency and leases.
  assert.match(code, /constraint job_evaluations_user_request_key unique \(user_id, request_key\)/);
  assert.match(code, /pg_advisory_xact_lock\(hashtextextended\('job_evaluation:' \|\| p_user_id::text \|\| ':' \|\| p_request_key, 0\)\)/);
  assert.match(code, /'state', 'completed'/);
  assert.match(code, /'state', 'resumed'/);
  assert.equal((code.match(/e\.lease_token = p_lease_token/g) || []).length, 2, "checkpoint and completion require the lease");
  assert.match(code, /v_row\.lease_token is distinct from p_lease_token/, "cycle attempts require the lease");
  assert.match(code, /if p_status = 'failed' and v_row\.quota_charged then/, "terminal failures release the charge");
  assert.match(code, /a\.user_id = v_user_id/, "linked attempts must belong to the same user");
  // Token / cost metadata for metering.
  for (const column of ["parse_input_tokens", "parse_output_tokens", "matching_input_tokens", "matching_output_tokens", "total_tokens", "estimated_cost_usd"]) {
    assert.match(code, new RegExp(`\\b${column}\\b`), column);
  }
  // The posting and the profile are never stored: only the posting's hash.
  assert.doesNotMatch(code, /\bjob_description\b(?!_sha256)/);
  assert.doesNotMatch(code, /profile_data|career_profiles/);
  // grant / revoke / rollback reference each exact function signature.
  for (const name of ["begin_job_evaluation", "reserve_job_evaluation_cycle_attempt", "save_job_evaluation_checkpoint", "complete_job_evaluation"]) {
    const signature = sqlParams(name).map(([, type]) => type).join(", ");
    const references = [...sql.matchAll(new RegExp(`${name}\\(\\s*(uuid[^)]*)\\)`, "g"))].map((match) => match[1].replace(/\s+/g, " ").trim());
    assert.equal(references.length, 3, `${name}: rollback + revoke + grant`);
    assert.ok(references.every((reference) => reference === signature), `${name}: signature mismatch (${references} vs ${signature})`);
  }
}

// ---------------------------------------------------------------------------
// 11. Cost review SQL: complete_job_evaluation changes by exactly one line.
// ---------------------------------------------------------------------------
{
  const costSql = (await readFile(path.resolve("supabase/job_evaluation_cost_review.sql"), "utf8")).replace(/\r\n?/g, "\n");
  const costCode = costSql.replace(/^\s*--.*$/gm, "");
  assert.match(costSql, /^-- REVIEW ONLY/);
  assert.match(costSql, /NEVER run against Production/);

  const fnSource = (text, name) => text.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`))[0];
  const original = fnSource(sql, "complete_job_evaluation");
  const updated = fnSource(costSql, "complete_job_evaluation");
  const costLine = "      estimated_cost_usd = public.job_evaluation_estimated_cost_usd(parse_input_tokens, parse_output_tokens, parse_provider_model, matching_input_tokens, matching_output_tokens, matching_provider_model),";
  const added = updated.split("\n").filter((line) => !original.split("\n").includes(line));
  assert.deepEqual(added, ["      -- Tokens were written by the checkpoints; a failed run's spend is costed too.", costLine], "only the cost line (and its comment) is new");
  assert.equal(updated.split("\n").filter((line) => line !== costLine && !line.startsWith("      -- Tokens were written")).join("\n"), original, "every other line is the phase 3 body, in order");

  // Same signature, same service-role-only grants.
  const signature = sqlParams("complete_job_evaluation").map(([, type]) => type).join(", ");
  const references = [...costSql.matchAll(/complete_job_evaluation\(\s*(uuid[^)]*)\)/g)].map((match) => match[1].replace(/\s+/g, " ").trim());
  assert.deepEqual(references, [signature, signature, signature], "pre-check + revoke + grant use the exact signature");
  assert.match(costCode, new RegExp(`revoke all on function public\\.complete_job_evaluation\\(${signature.replace(/[[\]()]/g, "\\$&")}\\) from public, anon, authenticated`));

  // Price table and cost function: service-role only, no policies, no client grants.
  assert.match(costCode, /alter table public\.ai_model_prices enable row level security/);
  assert.match(costCode, /revoke all on table public\.ai_model_prices from public, anon, authenticated/);
  assert.match(costCode, /revoke all on function public\.job_evaluation_estimated_cost_usd\(integer, integer, text, integer, integer, text\) from public, anon, authenticated/);
  assert.doesNotMatch(costCode, /create policy/i);
  assert.doesNotMatch(costCode, /grant [^;]*to [^;]*(anon|authenticated|public)/i);
  assert.doesNotMatch(costCode, /ai_usage_logs/, "evaluation cost is not written to the chat usage log");
  // An unpriced model is null, never 0; no step with tokens is null.
  assert.equal((costCode.match(/if not found then\s+return null;/g) || []).length, 2);
  assert.match(costCode, /if v_steps = 0 then\s+return null;/);
  assert.match(costCode, /\('openai\/gpt-5-mini', 0\.25, 2\.00,/);
}

// ---------------------------------------------------------------------------
// 12. Quota hardening SQL: refund only without AI attempts; failed attempts count.
// ---------------------------------------------------------------------------
const reviewSql = async (file) => (await readFile(path.resolve("supabase", file), "utf8")).replace(/\r\n?/g, "\n");
const fnOf = (text, name) => text.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`))[0];
const changedLines = (before, after) => after.split("\n").filter((line) => !before.split("\n").includes(line));
const removedLines = (before, after) => before.split("\n").filter((line) => !after.split("\n").includes(line));
{
  const quotaSql = await reviewSql("job_evaluation_quota_hardening_review.sql");
  const quotaCode = quotaSql.replace(/^\s*--.*$/gm, "");
  const costSql = await reviewSql("job_evaluation_cost_review.sql");
  assert.match(quotaSql, /^-- REVIEW ONLY/);
  assert.match(quotaSql, /NEVER run against Production/);

  // complete_job_evaluation: the cost-review body, with only the refund condition changed.
  const before = fnOf(costSql, "complete_job_evaluation");
  const after = fnOf(quotaSql, "complete_job_evaluation");
  const noAttempts = "v_row.requirement_parse_attempt_count = 0 and v_row.evidence_matching_attempt_count = 0";
  assert.deepEqual(removedLines(before, after), [
    "  -- Terminal failure: give the charge back (same counters begin_job_evaluation charged).",
    "  if p_status = 'failed' and v_row.quota_charged then",
    "      quota_charged = case when p_status = 'failed' then false else quota_charged end,",
  ]);
  const added = changedLines(before, after).filter((line) => !line.trim().startsWith("--"));
  assert.deepEqual(added, [
    "  if p_status = 'failed' and v_row.quota_charged",
    `     and ${noAttempts} then`,
    `      quota_charged = case when p_status = 'failed' and ${noAttempts} then false else quota_charged end,`,
  ]);
  const signature = sqlParams("complete_job_evaluation").map(([, type]) => type).join(", ");
  assert.equal([...quotaCode.matchAll(/complete_job_evaluation\(\s*(uuid[^)]*)\)/g)].filter((match) => match[1].replace(/\s+/g, " ").trim() === signature).length, 2, "revoke + grant on the same signature");

  // Standalone reserves: every attempt counts, and the global cap is checked under a global lock.
  for (const [name, table, lock] of [
    ["reserve_job_requirement_parse", "job_requirement_parse_attempts", "job_requirement_parse"],
    ["reserve_evidence_matching", "evidence_matching_attempts", "evidence_matching"],
  ]) {
    const body = fnOf(quotaSql, name);
    assert.doesNotMatch(body, /a\.status in/, `${name}: failed attempts are no longer free`);
    assert.equal((body.match(new RegExp(`from public\\.${table} a`, "g")) || []).length, 2, name);
    assert.match(body, new RegExp(`pg_advisory_xact_lock\\(hashtextextended\\('${lock}:' \\|\\| p_user_id::text, 0\\)\\)`));
    assert.match(body, new RegExp(`if v_config\\.global_daily_limit is not null then\\s+(--[^\\n]*\\s+)*perform pg_advisory_xact_lock\\(hashtextextended\\('${lock}:global', 0\\)\\)`));
    assert.match(body, /if auth\.role\(\) <> 'service_role' then/);
    assert.match(quotaCode, new RegExp(`revoke all on function public\\.${name}\\(uuid\\) from public, anon, authenticated`));
    assert.match(quotaCode, new RegExp(`grant execute on function public\\.${name}\\(uuid\\) to service_role`));
  }
  assert.doesNotMatch(quotaCode, /grant [^;]*to [^;]*(anon|authenticated|public)/i);
  assert.doesNotMatch(quotaCode, /create policy|alter table/i, "functions only: no schema or policy change");
}

// ---------------------------------------------------------------------------
// 13. Cost attribution SQL: attempts linked to runs; actual vs estimated cost.
// ---------------------------------------------------------------------------
{
  const sqlText = await reviewSql("job_evaluation_cost_attribution_review.sql");
  const code = sqlText.replace(/^\s*--.*$/gm, "");
  const phase3 = await reviewSql("job_evaluation_phase_3_review.sql");
  assert.match(sqlText, /^-- REVIEW ONLY/);

  // reserve_job_evaluation_cycle_attempt: the phase 3 body, inserts now carry the run id.
  const before = fnOf(phase3, "reserve_job_evaluation_cycle_attempt");
  const after = fnOf(sqlText, "reserve_job_evaluation_cycle_attempt");
  assert.deepEqual(changedLines(before, after), [
    "    insert into public.job_requirement_parse_attempts (user_id, job_evaluation_id)",
    "    values (v_row.user_id, v_row.id)",
    "    insert into public.evidence_matching_attempts (user_id, job_evaluation_id)",
    "    values (v_row.user_id, v_row.id)",
  ]);

  // Attempt completion: old signature dropped, new one with an optional cost; same body otherwise.
  for (const [name, file, oldSignature] of [
    ["complete_job_requirement_parse", "job_requirement_parser_phase_1_review.sql", "uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, text, text"],
    ["complete_evidence_matching", "evidence_matching_review.sql", "uuid, boolean, text, text[], integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, integer, text, text"],
  ]) {
    const original = fnOf(await reviewSql(file), name);
    const updated = fnOf(sqlText, name);
    assert.deepEqual(changedLines(original, updated).filter((line) => !line.trim().startsWith("--")), [
      "  p_provider_model text,",
      "  p_provider_cost_usd numeric default null",
      "      provider_cost_usd = p_provider_cost_usd,",
    ], name);
    assert.ok(code.indexOf(`drop function public.${name}(${oldSignature});`) < code.indexOf(`create or replace function public.${name}(`), `${name}: old signature dropped first`);
    const escaped = oldSignature.replace(/[[\]()]/g, "\\$&");
    assert.match(code, new RegExp(`revoke all on function public\\.${name}\\(\\s*${escaped}, numeric\\s*\\) from public, anon, authenticated`));
    assert.match(code, new RegExp(`grant execute on function public\\.${name}\\(\\s*${escaped}, numeric\\s*\\) to service_role`));
  }
  // The Edge Functions send the parameter under exactly this name.
  for (const file of ["jobRequirementSupabase.ts", "evidenceMatchingSupabase.ts"]) {
    assert.match(await readFile(path.resolve("supabase/functions/_shared", file), "utf8"), /p_provider_cost_usd: record\.usage\.costUsd/, file);
  }

  for (const table of ["job_requirement_parse_attempts", "evidence_matching_attempts"]) {
    assert.match(code, new RegExp(`alter table public\\.${table}\\s+add column if not exists job_evaluation_id uuid references public\\.job_evaluations\\(id\\) on delete set null,\\s+add column if not exists provider_cost_usd numeric check \\(provider_cost_usd is null or provider_cost_usd >= 0\\);`));
  }
  // Reporting views: service-role only, invoker rights, estimate never guessed as 0 for an unpriced model.
  for (const view of ["ai_attempt_costs", "job_evaluation_costs", "ai_attempt_daily_costs"]) {
    assert.match(code, new RegExp(`create or replace view public\\.${view}\\s+with \\(security_invoker = true\\)`), view);
    assert.match(code, new RegExp(`revoke all on table public\\.${view} from public, anon, authenticated;`), view);
    assert.match(code, new RegExp(`grant select on table public\\.${view} to service_role;`), view);
  }
  assert.match(code, /when p\.model is null then null/);
  assert.match(code, /estimated_cost_usd as estimated_checkpointed_cost_usd/);
  assert.match(code, /sum\(c\.actual_usd\) as actual_cost_usd/);
  assert.doesNotMatch(code, /grant [^;]*to [^;]*(anon|authenticated|public)/i);
  assert.doesNotMatch(code, /create policy/i);
  assert.match(sqlText, /0\.010184[\s\S]*0\.011613[\s\S]*two separate runs/, "the two cost figures are explained");
}

// ---------------------------------------------------------------------------
// 14. OpenRouter provider SQL: configuration rows and defaults match the code.
// ---------------------------------------------------------------------------
{
  const sqlText = await reviewSql("job_evaluation_openrouter_provider_review.sql");
  const code = sqlText.replace(/^\s*--.*$/gm, "");
  assert.match(sqlText, /^-- REVIEW ONLY/);
  for (const table of ["job_requirement_parser_configuration", "evidence_matching_configuration"]) {
    assert.match(code, new RegExp(`alter table public\\.${table}\\s+alter column provider_id set default '${m.DEFAULT_JOB_PARSE_CONFIGURATION.providerId}',\\s+alter column provider_model set default 'openai/gpt-5-mini';`));
    assert.match(code, new RegExp(`update public\\.${table}\\s+set provider_id = 'openrouter_responses',\\s+provider_model = 'openai/gpt-5-mini',`));
  }
  assert.equal(m.DEFAULT_JOB_PARSE_CONFIGURATION.providerId, m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION.providerId);
  assert.doesNotMatch(code, /semantic_validation_configuration/, "semantic validation is out of scope");
}

await rm(dir, { recursive: true, force: true });
console.log("evaluation pipeline: PASS");
