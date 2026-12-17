import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ARABIC_ACCOUNTANT, ENGLISH_ME_OFFICER } from "./jobRequirementFixtures.mjs";
import { ARABIC_ACCOUNTANT_CANDIDATE, ENGLISH_ME_CANDIDATE, TEST_AS_OF } from "./evidenceMatchingFixtures.mjs";

const bundled = await build({
  stdin: {
    contents: ["jobRequirementContract", "evidencePeriods", "evidenceMatchingContract", "evidenceMatchingCore"].map((name) => `export * from "./${name}.ts";`).join("\n"),
    resolveDir: path.resolve("supabase/functions/_shared"),
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", target: "node20", write: false,
});
const dir = await mkdtemp(path.join(os.tmpdir(), "careerfit-evidence-"));
const output = path.join(dir, "evidence.mjs");
await writeFile(output, bundled.outputFiles[0].text, "utf8");
const m = await import(pathToFileURL(output).href);

const clone = (value) => JSON.parse(JSON.stringify(value));
const parseResult = (job) => ({
  contractVersion: m.JOB_REQUIREMENT_CONTRACT_VERSION,
  requirements: job.providerRequirements.map((requirement, index) => ({ id: `req_${index + 1}`, ...requirement })),
});
const SCENARIOS = [
  { label: "English", job: ENGLISH_ME_OFFICER, candidate: ENGLISH_ME_CANDIDATE },
  { label: "Arabic", job: ARABIC_ACCOUNTANT, candidate: ARABIC_ACCOUNTANT_CANDIDATE },
];
const CONFIG = { ...m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION, mode: "on", extractionTimeoutMs: 60, matchingTimeoutMs: 60 };

const inputFor = ({ job, candidate }, overrides = {}) => m.buildEvidenceMatchingInput({
  storedProfile: candidate.storedProfile, jobDescription: job.jobDescription, requirementParseResult: parseResult(job), language: job.language, asOf: TEST_AS_OF, ...overrides,
});

function fakeProvider({ evidence, matches }) {
  const calls = { extract: [], match: [], signals: [] };
  const answer = (value, request, signal) => (typeof value === "function" ? value(request, signal) : { result: clone(value), usage: { inputTokens: 500, outputTokens: 300, totalTokens: 800 } });
  return {
    calls,
    provider: {
      async extractEvidence(request, signal) { calls.extract.push(request); calls.signals.push(signal); return answer(evidence, request, signal); },
      async matchRequirements(request, signal) { calls.match.push(request); calls.signals.push(signal); return answer(matches, request, signal); },
    },
  };
}
const run = (scenario, answers, { overrides, configuration = CONFIG } = {}) => {
  const fake = fakeProvider({ evidence: { evidence: scenario.candidate.providerEvidence }, matches: { matches: scenario.candidate.providerMatches }, ...answers });
  return m.orchestrateEvidenceMatching(inputFor(scenario, overrides), { provider: fake.provider, configuration }).then((outcome) => ({ outcome, calls: fake.calls }));
};
const withMatch = (scenario, requirementId, change) => ({
  matches: { matches: scenario.candidate.providerMatches.map((match) => (match.requirementId === requirementId ? { ...clone(match), ...change } : clone(match))) },
});
const [EN, AR] = SCENARIOS;

// ---------------------------------------------------------------------------
// Happy paths: Arabic and English, all six tiers, all five statuses.
// ---------------------------------------------------------------------------
const seenStatuses = new Set();
const seenTiers = new Set();
for (const scenario of SCENARIOS) {
  const { outcome, calls } = await run(scenario);
  assert.equal(outcome.ok, true, `${scenario.label}: ${JSON.stringify(outcome)}`);
  const { evidence, matches, summary } = outcome.result;

  assert.deepEqual(evidence.evidence.map((item) => item.id), scenario.candidate.providerEvidence.map((_, i) => `ev_${i + 1}`), "server assigns ev_N");
  for (const item of evidence.evidence) {
    assert.equal(item.isSubstantiated, !["CLAIMED_SKILL", "UNVERIFIED"].includes(item.tier), `${item.id} substantiation derived from tier`);
    seenTiers.add(item.tier);
  }
  assert.equal(matches.matches.length, parseResult(scenario.job).requirements.length, "every requirement answered once");
  matches.matches.forEach((match) => seenStatuses.add(match.status));

  // UNKNOWN is never treated as MET: the residency condition stays unresolved.
  const disqualifierId = parseResult(scenario.job).requirements.find((r) => r.priority === "DISQUALIFIER").id;
  assert.equal(matches.matches.find((match) => match.requirementId === disqualifierId).status, "UNKNOWN");
  assert.deepEqual(summary.unresolvedDisqualifierIds, [disqualifierId]);
  assert.ok(!summary.metRequirementIds.includes(disqualifierId));
  assert.equal(summary.counts.MET, summary.metRequirementIds.length);
  assert.equal(Object.values(summary.counts).reduce((a, b) => a + b, 0), matches.matches.length);

  // Privacy: only the evidence fields reach the provider.
  const sent = JSON.stringify(calls.extract[0]);
  assert.deepEqual(Object.keys(calls.extract[0].profile).sort(), ["educationSummary", "experienceSummary", "languages", "professionalSummary", "skills"]);
  assert.ok(!sent.includes("candidate@example.test") && !sent.includes("Test Candidate"), "no name or email");
  assert.ok(!sent.includes(scenario.candidate.storedProfile.target_roles[0]), "target roles are not evidence");
  assert.equal(calls.extract[0].language, scenario.job.language);
  // Matching sees validated evidence (with server ids) and requirement metadata, not raw postings.
  assert.equal(calls.match[0].evidence[0].id, "ev_1");
  assert.ok(!("sourceSnippet" in calls.match[0].requirements[0]));
  assert.deepEqual(Object.keys(calls.match[0].requirements[0]).sort(), ["acceptedAlternatives", "category", "expectedEvidence", "experience", "id", "priority", "qualification", "text", "weight"]);
  assert.deepEqual(outcome.usage.extraction, { inputTokens: 500, outputTokens: 300, totalTokens: 800 });
}
assert.deepEqual([...seenStatuses].sort(), [...m.MATCH_STATUSES].sort(), "fixtures cover all five statuses");
assert.deepEqual([...seenTiers].sort(), [...m.EVIDENCE_TIERS].sort(), "fixtures cover all six tiers");

// ---------------------------------------------------------------------------
// Input building: stored profile shape, empty profile, tampered requirements.
// ---------------------------------------------------------------------------
{
  const built = inputFor(EN);
  assert.equal(built.ok, true);
  assert.deepEqual(Object.keys(built.input.profile).sort(), ["educationSummary", "experienceSummary", "languages", "professionalSummary", "skills", "targetRoles"], "extra stored keys are dropped");

  const empty = inputFor(EN, { storedProfile: { target_roles: ["M&E Officer"], skills: [], professional_summary: "  " } });
  assert.equal(empty.ok, false); assert.equal(empty.reason, "profile_incomplete", "target roles alone are not evidence");

  const wrongType = inputFor(EN, { storedProfile: { experience_summary: 42, skills: "Excel" } });
  assert.equal(wrongType.reason, "invalid_request");
  assert.deepEqual(wrongType.errors.map((e) => e.code), ["wrong_type", "wrong_type"]);

  assert.equal(inputFor(EN, { storedProfile: null }).reason, "invalid_request");
  assert.equal(inputFor(EN, { language: "fr" }).reason, "invalid_request");
  assert.equal(inputFor(EN, { storedProfile: { experience_summary: "x".repeat(6_001) } }).reason, "invalid_request");

  // Requirements that round-tripped through a client are re-checked against the posting.
  const tampered = parseResult(EN.job); tampered.requirements[0].sourceSnippet = "PhD in Statistics required.";
  const tamperedBuild = inputFor(EN, { requirementParseResult: tampered });
  assert.equal(tamperedBuild.reason, "invalid_request");
  assert.ok(tamperedBuild.errors.some((e) => e.code === "snippet_not_in_source" && e.path.startsWith("requirementParseResult.requirements[0]")));
  const scored = parseResult(EN.job); scored.requirements[0].score = 90;
  assert.equal(inputFor(EN, { requirementParseResult: scored }).reason, "invalid_request");

  const none = inputFor(EN, { requirementParseResult: { contractVersion: m.JOB_REQUIREMENT_CONTRACT_VERSION, requirements: [] } });
  assert.equal(none.reason, "no_requirements");

  // Invalid input never reaches the provider.
  const { outcome, calls } = await run(EN, {}, { overrides: { storedProfile: {} } });
  assert.equal(outcome.reason, "profile_incomplete");
  assert.equal(calls.extract.length + calls.match.length, 0);
}

// ---------------------------------------------------------------------------
// Evidence extraction: verbatim excerpts, claimed vs substantiated.
// ---------------------------------------------------------------------------
const withEvidence = (scenario, index, change) => {
  const evidence = clone(scenario.candidate.providerEvidence); Object.assign(evidence[index], change); return { evidence: { evidence } };
};
for (const [label, scenario, index, change, reason, code] of [
  ["invented experience", EN, 0, { sourceExcerpt: "Worked 5 years as M&E Officer at the UN", dateText: null }, "unverified_evidence_excerpt", "excerpt_not_in_source_field"],
  ["excerpt from a different field", EN, 5, { sourceExcerpt: "Worked as M&E Assistant at a local NGO" }, "unverified_evidence_excerpt", "excerpt_not_in_source_field"],
  ["Arabic paraphrase", AR, 0, { sourceExcerpt: "عملت سنتين محاسبة في شركة تجارية", dateText: null }, "unverified_evidence_excerpt", "excerpt_not_in_source_field"],
  ["skill not in the list", EN, 7, { sourceExcerpt: "Python" }, "unverified_evidence_excerpt", "excerpt_not_in_source_field"],
  ["skills stitched together", EN, 7, { sourceExcerpt: "Excel KoboToolbox" }, "unverified_evidence_excerpt", "excerpt_not_in_source_field"],
  ["skill promoted to DIRECT_WORK", EN, 7, { tier: "DIRECT_WORK" }, "malformed_evidence_response", "skills_entry_must_be_claimed"],
  ["invalid tier", EN, 0, { tier: "EXPERT" }, "malformed_evidence_response", "invalid_enum"],
  ["invalid source field", EN, 0, { sourceField: "targetRoles" }, "malformed_evidence_response", "invalid_enum"],
  ["extra key", EN, 0, { confidence: 0.9 }, "malformed_evidence_response", "unknown_key"],
  ["provider sets id", EN, 0, { id: "ev_1" }, "malformed_evidence_response", "provider_supplied_server_field"],
  ["provider sets isSubstantiated", EN, 7, { isSubstantiated: true }, "malformed_evidence_response", "provider_supplied_server_field"],
  // Dates: quoted verbatim from the item's own excerpt, only on dated tiers; the period is the server's.
  ["provider sets a period", EN, 0, { period: { start: "2019-01", end: "2024-02", months: 62 } }, "malformed_evidence_response", "provider_supplied_server_field"],
  ["invented start date", EN, 0, { dateText: { start: "January 2019", end: "February 2024" } }, "malformed_evidence_response", "date_text_not_in_excerpt"],
  ["Arabic date not in the excerpt", AR, 0, { dateText: { start: "كانون الثاني 2020", end: "حتى الآن" } }, "malformed_evidence_response", "date_text_not_in_excerpt"],
  ["dates on a degree", EN, 5, { dateText: { start: "2022", end: "2022" } }, "malformed_evidence_response", "dates_not_allowed"],
  ["dates on a claimed skill", EN, 7, { dateText: { start: "Power BI", end: "Power BI" } }, "malformed_evidence_response", "dates_not_allowed"],
  ["dateText missing", EN, 1, { dateText: undefined }, "malformed_evidence_response", "missing_field"],
  ["dateText wrong shape", EN, 0, { dateText: { from: "March 2022", end: "February 2024" } }, "malformed_evidence_response", "unknown_key"],
]) {
  const { outcome, calls } = await run(scenario, withEvidence(scenario, index, change));
  assert.equal(outcome.reason, reason, label);
  assert.ok(outcome.validationErrorCodes.includes(code), `${label}: ${outcome.validationErrorCodes}`);
  assert.equal(calls.match.length, 0, `${label}: matching never runs on unvalidated evidence`);
}
for (const [label, answer] of [["null", null], ["array", []], ["wrong key", { items: [] }], ["extra top-level key", { evidence: [], score: 1 }]]) {
  const { outcome } = await run(EN, { evidence: answer });
  assert.equal(outcome.reason, "malformed_evidence_response", label);
}
{
  // Direct contract check: isSubstantiated must agree with the tier.
  const profile = inputFor(EN).input.profile;
  const forged = { contractVersion: m.CANDIDATE_EVIDENCE_CONTRACT_VERSION, asOf: TEST_AS_OF, evidence: [{ id: "ev_1", sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Power BI", isSubstantiated: true, dateText: null, period: null }] };
  const result = m.validateCandidateEvidenceSet(forged, profile);
  assert.equal(result.ok, false); assert.deepEqual(result.errors.map((e) => e.code), ["substantiation_mismatch"]);
  // The period must be exactly what the server derives from the quoted dates.
  const work = (period, asOf = TEST_AS_OF) => ({
    contractVersion: m.CANDIDATE_EVIDENCE_CONTRACT_VERSION,
    asOf,
    evidence: [{ id: "ev_1", sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Worked as M&E Assistant at a local NGO from March 2022 to February 2024", isSubstantiated: true, dateText: { start: "March 2022", end: "February 2024" }, period }],
  });
  assert.equal(m.validateCandidateEvidenceSet(work({ start: "2022-03", end: "2024-02", months: 24 }), profile).ok, true);
  assert.deepEqual(m.validateCandidateEvidenceSet(work({ start: "2019-03", end: "2024-02", months: 60 }), profile).errors.map((e) => e.code), ["period_mismatch"], "an inflated period is rejected");
  assert.deepEqual(m.validateCandidateEvidenceSet(work(null), profile).errors.map((e) => e.code), ["period_mismatch"]);
  // An end date after asOf proves nothing: the only valid period is null.
  assert.equal(m.validateCandidateEvidenceSet(work(null, "2023-06"), profile).ok, true);
  for (const asOf of [null, "2026-13", "26-12", "2026-12-01"]) {
    assert.ok(m.validateCandidateEvidenceSet(work(null, asOf), profile).errors.some((e) => e.code === "invalid_as_of"), String(asOf));
  }
  const noAsOf = work(null); delete noAsOf.asOf;
  assert.ok(m.validateCandidateEvidenceSet(noAsOf, profile).errors.some((e) => e.code === "missing_field"));
  assert.equal(m.isVerbatimEvidenceExcerpt("QA", "skills", profile), true, "2-character skills are valid excerpts");
  assert.equal(m.isVerbatimEvidenceExcerpt("Ex", "experienceSummary", profile), false, "narrative excerpts need 3+ characters");
}

// ---------------------------------------------------------------------------
// Languages: the profile's languages list is evidence, but only ever a claim.
// (Live E2E: "Good written and spoken English" came back UNKNOWN because the
// list never reached the provider.)
// ---------------------------------------------------------------------------
{
  const withLanguages = { ...clone(EN.candidate.storedProfile), languages: ["Arabic", " English ", "English", ""] };
  const built = inputFor(EN, { storedProfile: withLanguages });
  assert.equal(built.ok, true, JSON.stringify(built));
  assert.deepEqual(built.input.profile.languages, ["Arabic", "English"], "trimmed, de-duplicated, blanks dropped");
  assert.deepEqual(inputFor(EN).input.profile.languages, [], "a profile without languages reads as an empty list");

  const onlyLanguages = inputFor(EN, { storedProfile: { target_roles: ["M&E Officer"], skills: [], languages: ["English"] } });
  assert.equal(onlyLanguages.ok, false);
  assert.equal(onlyLanguages.reason, "profile_incomplete", "listed languages alone are not enough to evaluate");

  const profile = built.input.profile;
  const languageItem = (change = {}) => ({
    contractVersion: m.CANDIDATE_EVIDENCE_CONTRACT_VERSION,
    asOf: TEST_AS_OF,
    evidence: [{ id: "ev_1", sourceField: "languages", tier: "CLAIMED_SKILL", sourceExcerpt: "English", isSubstantiated: false, dateText: null, period: null, ...change }],
  });
  assert.equal(m.validateCandidateEvidenceSet(languageItem(), profile).ok, true);
  assert.deepEqual(m.validateCandidateEvidenceSet(languageItem({ sourceExcerpt: "French" }), profile).errors.map((e) => e.code), ["excerpt_not_in_source_field"], "a language not in the list");
  assert.deepEqual(m.validateCandidateEvidenceSet(languageItem({ sourceExcerpt: "Arabic English" }), profile).errors.map((e) => e.code), ["excerpt_not_in_source_field"], "entries cannot be stitched together");
  assert.deepEqual(m.validateCandidateEvidenceSet(languageItem({ tier: "FORMAL_TRAINING", isSubstantiated: true }), profile).errors.map((e) => e.code), ["languages_entry_must_be_claimed"]);
  assert.deepEqual(m.validateCandidateEvidenceSet(languageItem({ isSubstantiated: true }), profile).errors.map((e) => e.code), ["substantiation_mismatch"]);

  // End to end through the core: the list reaches the provider, and a language claim
  // supports PARTIALLY_MET but never MET on its own.
  const languageEvidenceId = `ev_${EN.candidate.providerEvidence.length + 1}`;
  const evidence = { evidence: [...clone(EN.candidate.providerEvidence), { sourceField: "languages", tier: "CLAIMED_SKILL", sourceExcerpt: "English", dateText: null }] };
  const partial = await run(EN, { evidence, ...withMatch(EN, "req_5", { status: "PARTIALLY_MET", matchedEvidenceIds: [languageEvidenceId], requirementSpecificStrength: "WEAK", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", gapNote: "Show where you use English at work." }) }, { overrides: { storedProfile: withLanguages } });
  assert.equal(partial.outcome.ok, true, JSON.stringify(partial.outcome));
  assert.deepEqual(partial.calls.extract[0].profile.languages, ["Arabic", "English"]);
  const cited = partial.outcome.result.evidence.evidence.find((item) => item.id === languageEvidenceId);
  assert.deepEqual([cited.sourceField, cited.tier, cited.isSubstantiated], ["languages", "CLAIMED_SKILL", false]);

  const met = await run(EN, { evidence, ...withMatch(EN, "req_5", { status: "MET", matchedEvidenceIds: [languageEvidenceId], gapNote: null }) }, { overrides: { storedProfile: withLanguages } });
  assert.equal(met.outcome.reason, "unsupported_match_claim");
  assert.ok(met.outcome.validationErrorCodes.includes("met_without_substantiated_evidence"));

  const promoted = await run(EN, { evidence: { evidence: [...clone(EN.candidate.providerEvidence), { sourceField: "languages", tier: "DIRECT_WORK", sourceExcerpt: "English", dateText: null }] } }, { overrides: { storedProfile: withLanguages } });
  assert.equal(promoted.outcome.reason, "malformed_evidence_response");
  assert.ok(promoted.outcome.validationErrorCodes.includes("languages_entry_must_be_claimed"));
}

// ---------------------------------------------------------------------------
// Matching: hallucinated ids, claim vs proof, evidence on MISSING/UNKNOWN, gap notes.
// ---------------------------------------------------------------------------
for (const [label, scenario, requirementId, change, reason, code] of [
  ["hallucinated evidence id", EN, "req_1", { matchedEvidenceIds: ["ev_99"] }, "invalid_evidence_reference", "unknown_evidence_id"],
  ["hallucinated id beside a real one", AR, "req_1", { matchedEvidenceIds: ["ev_4", "ev_42"] }, "invalid_evidence_reference", "unknown_evidence_id"],
  ["MET on a claimed skill only", EN, "req_5", { matchedEvidenceIds: ["ev_8"] }, "unsupported_match_claim", "met_without_substantiated_evidence"],
  ["MET on an unverified self-description", EN, "req_6", { status: "MET", matchedEvidenceIds: ["ev_10"], gapNote: null }, "unsupported_match_claim", "met_without_substantiated_evidence"],
  ["MET with no evidence", AR, "req_1", { matchedEvidenceIds: [] }, "unsupported_match_claim", "met_without_substantiated_evidence"],
  ["Arabic MET on claimed Excel", AR, "req_3", { status: "MET", matchedEvidenceIds: ["ev_5"], gapNote: null }, "unsupported_match_claim", "met_without_substantiated_evidence"],
  ["MISSING citing evidence", AR, "req_4", { matchedEvidenceIds: ["ev_4"] }, "malformed_match_response", "evidence_on_missing_or_unknown"],
  ["UNKNOWN citing evidence", EN, "req_7", { matchedEvidenceIds: ["ev_10"] }, "malformed_match_response", "evidence_on_missing_or_unknown"],
  ["PARTIALLY_MET without gap note", EN, "req_2", { gapNote: null }, "malformed_match_response", "gap_note_required"],
  ["MISSING without gap note", AR, "req_4", { gapNote: null }, "malformed_match_response", "gap_note_required"],
  ["UNKNOWN with blank gap note", EN, "req_7", { gapNote: "   " }, "malformed_match_response", "too_short"],
  ["MET with a gap note", EN, "req_1", { gapNote: "Nothing missing." }, "malformed_match_response", "gap_note_not_allowed"],
  ["PARTIALLY_MET without evidence", EN, "req_2", { matchedEvidenceIds: [] }, "malformed_match_response", "partial_without_evidence"],
  ["NOT_APPLICABLE on an eligibility barrier", EN, "req_7", { status: "NOT_APPLICABLE", gapNote: null }, "malformed_match_response", "disqualifier_not_applicable"],
  ["NOT_APPLICABLE citing evidence", EN, "req_6", { matchedEvidenceIds: ["ev_3"] }, "malformed_match_response", "evidence_on_not_applicable"],
  ["duplicate evidence reference", EN, "req_5", { matchedEvidenceIds: ["ev_4", "ev_4"] }, "malformed_match_response", "duplicate_evidence_reference"],
  ["unknown requirement id", EN, "req_1", { requirementId: "req_99" }, "malformed_match_response", "unknown_requirement_id"],
  ["invalid status", EN, "req_1", { status: "LIKELY" }, "malformed_match_response", "invalid_enum"],
  ["score added", EN, "req_1", { score: 0.8 }, "malformed_match_response", "unknown_key"],
  ["empty rationale", AR, "req_1", { rationale: "" }, "malformed_match_response", "too_short"],
]) {
  const { outcome } = await run(scenario, withMatch(scenario, requirementId, change));
  assert.equal(outcome.ok, false, label);
  assert.equal(outcome.reason, reason, label);
  assert.ok(outcome.validationErrorCodes.includes(code), `${label}: ${outcome.validationErrorCodes}`);
}
{
  // A claimed skill may support PARTIALLY_MET (with a gap note), never MET.
  const { outcome } = await run(EN, withMatch(EN, "req_5", { status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_8"], requirementSpecificStrength: "WEAK", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", gapNote: "Show where you used Power BI." }));
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.ok(!outcome.result.summary.metRequirementIds.includes("req_5"));
}

// ---------------------------------------------------------------------------
// v1 grading: requirement-specific strength, gap severity / resolution,
// work vs applied years, accepted alternatives. Each case breaks one rule.
// ---------------------------------------------------------------------------
{
  // Fixture grading round-trips, and the summary surfaces critical gaps.
  const { outcome } = await run(EN);
  const req2 = outcome.result.matches.matches.find((match) => match.requirementId === "req_2");
  assert.deepEqual(
    [req2.requirementSpecificStrength, req2.gapSeverity, req2.gapResolution, req2.actualWorkYears, req2.equivalentAppliedYears, req2.acceptedAlternativeSnippet],
    ["MODERATE", "MODERATE", "BRIDGEABLE", 2, 0, null],
    "24 verified work months; the volunteering (Jun–Nov 2023) overlaps the job and is counted once",
  );
  const ev1 = outcome.result.evidence.evidence[0];
  assert.deepEqual([ev1.dateText, ev1.period], [{ start: "March 2022", end: "February 2024" }, { start: "2022-03", end: "2024-02", months: 24 }]);
  assert.equal(outcome.result.evidence.asOf, TEST_AS_OF);
  // Arabic: "من حزيران 2025 حتى الآن" resolves "present" to asOf (19 months); internship آذار–أيار 2025 = 3 months.
  const ar2 = (await run(AR)).outcome.result.matches.matches.find((match) => match.requirementId === "req_2");
  assert.deepEqual([ar2.actualWorkYears, ar2.equivalentAppliedYears], [1.5833, 0.25]);
  assert.deepEqual(outcome.result.summary.criticalGapRequirementIds, ["req_7"]);
  assert.equal(outcome.result.matches.contractVersion, "requirement-match.v1");
}
const gap = (change) => ({ status: "PARTIALLY_MET", gapNote: "Show more.", ...change });
for (const [label, scenario, requirementId, change, reason, code] of [
  ["strength on a MISSING match", AR, "req_4", { requirementSpecificStrength: "WEAK" }, "malformed_match_response", "strength_status_mismatch"],
  ["MET with no strength", EN, "req_1", { requirementSpecificStrength: "NONE" }, "malformed_match_response", "strength_status_mismatch"],
  ["STRONG on a claimed skill", EN, "req_5", gap({ matchedEvidenceIds: ["ev_8"], requirementSpecificStrength: "STRONG", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE" }), "unsupported_match_claim", "strength_exceeds_evidence"],
  ["CRITICAL on a nice-to-have", EN, "req_5", gap({ matchedEvidenceIds: ["ev_4"], requirementSpecificStrength: "MODERATE", gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE" }), "malformed_match_response", "severity_exceeds_priority"],
  ["MODERATE on a nice-to-have", EN, "req_5", gap({ matchedEvidenceIds: ["ev_4"], requirementSpecificStrength: "MODERATE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE" }), "malformed_match_response", "severity_exceeds_priority"],
  ["CRITICAL on a preferred", AR, "req_4", { gapSeverity: "CRITICAL" }, "malformed_match_response", "severity_exceeds_priority"],
  ["severity on a MET match", EN, "req_1", { gapSeverity: "MINOR" }, "malformed_match_response", "severity_status_mismatch"],
  ["no severity on a gap", EN, "req_4", { gapSeverity: "NONE" }, "malformed_match_response", "severity_status_mismatch"],
  ["resolution without severity", EN, "req_1", { gapResolution: "BRIDGEABLE" }, "malformed_match_response", "resolution_severity_mismatch"],
  ["COMPENSABLE on a claim", AR, "req_3", { matchedEvidenceIds: ["ev_5"], requirementSpecificStrength: "WEAK", gapResolution: "COMPENSABLE" }, "unsupported_match_claim", "resolution_without_evidence"],
  ["UNKNOWN not bridgeable", EN, "req_7", { gapResolution: "NON_BRIDGEABLE" }, "malformed_match_response", "unknown_gap_must_be_bridgeable"],
  ["missing barrier not critical", EN, "req_7", { status: "MISSING", gapSeverity: "MODERATE", gapResolution: "NON_BRIDGEABLE" }, "malformed_match_response", "disqualifier_gap_mismatch"],
  ["missing barrier called bridgeable", AR, "req_6", { status: "MISSING", gapResolution: "BRIDGEABLE" }, "malformed_match_response", "disqualifier_gap_mismatch"],
  ["barrier compensated", EN, "req_7", gap({ matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "MODERATE", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE" }), "malformed_match_response", "disqualifier_not_compensable"],
  // Years are server-owned: a provider that states any is rejected outright.
  ["provider states work years", EN, "req_2", { actualWorkYears: 3 }, "malformed_match_response", "provider_supplied_server_field"],
  ["provider states applied years", AR, "req_2", { equivalentAppliedYears: 0.5 }, "malformed_match_response", "provider_supplied_server_field"],
  ["provider states null years", EN, "req_3", { actualWorkYears: null, equivalentAppliedYears: null }, "malformed_match_response", "provider_supplied_server_field"],
  ["MET below minimum years", EN, "req_2", { status: "MET", requirementSpecificStrength: "STRONG", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null }, "unsupported_match_claim", "met_below_min_years"],
  ["Arabic MET below minimum years", AR, "req_2", { status: "MET", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null }, "unsupported_match_claim", "met_below_min_years"],
  ["degree MET by work alone", EN, "req_1", { matchedEvidenceIds: ["ev_1"] }, "unsupported_match_claim", "met_without_credential_evidence"],
  ["invented accepted alternative", EN, "req_2", { acceptedAlternativeSnippet: "or equivalent project experience" }, "invalid_evidence_reference", "unknown_alternative"],
  ["alternative claimed on MISSING", AR, "req_4", { acceptedAlternativeSnippet: "أو العمل على الحصول عليها" }, "unsupported_match_claim", "alternative_without_evidence"],
  ["invalid severity", EN, "req_2", { gapSeverity: "SEVERE" }, "malformed_match_response", "invalid_enum"],
]) {
  const { outcome } = await run(scenario, withMatch(scenario, requirementId, change));
  assert.equal(outcome.ok, false, label);
  assert.equal(outcome.reason, reason, `${label}: ${outcome.validationErrorCodes}`);
  assert.ok(outcome.validationErrorCodes.includes(code), `${label}: ${outcome.validationErrorCodes}`);
}
{
  // A v0 match (no grading fields) is rejected, not silently upgraded.
  const v0 = EN.candidate.providerMatches.map(({ requirementId, status, matchedEvidenceIds, rationale, gapNote }) => ({ requirementId, status, matchedEvidenceIds, rationale, gapNote }));
  const { outcome } = await run(EN, { matches: { matches: v0 } });
  assert.equal(outcome.reason, "malformed_match_response");
  assert.ok(outcome.validationErrorCodes.includes("missing_field"));
}
{
  // Severity caps follow priority: MINOR on a nice-to-have and MODERATE on a preferred are fine.
  const { outcome } = await run(AR, withMatch(AR, "req_4", { gapSeverity: "MODERATE" }));
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.deepEqual(m.MAX_GAP_SEVERITY_BY_PRIORITY, { DISQUALIFIER: "CRITICAL", MANDATORY: "CRITICAL", PREFERRED: "MODERATE", NICE_TO_HAVE: "MINOR" });
}
{
  // Coverage: dropping or duplicating a requirement is rejected.
  const dropped = { matches: { matches: clone(EN.candidate.providerMatches).slice(0, -1) } };
  const droppedOutcome = (await run(EN, dropped)).outcome;
  assert.equal(droppedOutcome.reason, "malformed_match_response");
  assert.deepEqual(droppedOutcome.validationErrorCodes, ["requirement_not_matched"]);
  const doubled = { matches: { matches: [...clone(EN.candidate.providerMatches), clone(EN.candidate.providerMatches[0])] } };
  assert.ok((await run(EN, doubled)).outcome.validationErrorCodes.includes("duplicate_requirement_match"));
  for (const answer of [null, { matches: {} }, { matches: [], summary: {} }]) {
    assert.equal((await run(EN, { matches: answer })).outcome.reason, "malformed_match_response");
  }
}
{
  // UNKNOWN is never MET, even if every other requirement is MET.
  const allMet = EN.candidate.providerMatches.map((match) => match.requirementId === "req_7" ? clone(match) : {
    ...clone(match),
    status: "MET",
    matchedEvidenceIds: [match.requirementId === "req_1" ? "ev_6" : "ev_1"],
    requirementSpecificStrength: "STRONG",
    gapSeverity: "NONE",
    gapResolution: "NONE",
    gapNote: null,
  });
  // req_2 cannot be MET: 2 verified years against 3 (met_below_min_years); it stays PARTIALLY_MET.
  allMet[1] = clone(EN.candidate.providerMatches[1]);
  const { outcome } = await run(EN, { matches: { matches: allMet } });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(outcome.result.summary.counts.MET, 5);
  assert.equal(outcome.result.summary.counts.UNKNOWN, 1);
  assert.deepEqual(outcome.result.summary.unresolvedDisqualifierIds, ["req_7"]);
  assert.ok(!outcome.result.summary.metRequirementIds.includes("req_7"));
}

// ---------------------------------------------------------------------------
// Verified experience periods: deterministic parsing, no guessing, no double counting.
// ---------------------------------------------------------------------------
{
  const read = (text) => m.parseDateText(text);
  // English, numeric, Arabic Gregorian, Levantine (incl. paired names), Arabic-Indic digits.
  assert.deepEqual(read("March 2022"), { year: 2022, month: 3 });
  assert.deepEqual(read("Sept. 2021"), { year: 2021, month: 9 });
  assert.deepEqual(read("03/2022"), { year: 2022, month: 3 });
  assert.deepEqual(read("2022-03"), { year: 2022, month: 3 });
  assert.deepEqual(read("مارس 2022"), { year: 2022, month: 3 });
  assert.deepEqual(read("آذار 2022"), { year: 2022, month: 3 });
  assert.deepEqual(read("كانون الثاني 2021"), { year: 2021, month: 1 });
  assert.deepEqual(read("تشرين الأول ٢٠٢٣"), { year: 2023, month: 10 });
  assert.deepEqual(read("2020"), { year: 2020, month: null });
  for (const present of ["present", "Currently", "to date", "حتى الآن", "حالياً"]) assert.equal(read(present), "PRESENT", present);
  // Unreadable or ambiguous text proves nothing.
  for (const bad of ["two years", "recently", "2019-2021", "March–June 2022", "كانون 2021", "March 2022 / 04/2022", "1920", ""]) assert.equal(read(bad), null, bad);

  const period = (start, end, asOf = TEST_AS_OF) => m.derivePeriod({ start, end }, asOf);
  assert.deepEqual(period("January 2021", "December 2021"), { start: "2021-01", end: "2021-12", months: 12 }, "both months count");
  assert.deepEqual(period("حزيران 2025", "حتى الآن"), { start: "2025-06", end: "2026-12", months: 19 });
  // Year-only dates take the shortest provable span: 2019 – 2021 proves Dec 2019 – Jan 2021.
  assert.deepEqual(period("2019", "2021"), { start: "2019-12", end: "2021-01", months: 14 });
  assert.deepEqual(period("2020", "2020"), { start: "2020-12", end: "2020-12", months: 1 });
  assert.equal(period("June 2024", "March 2024"), null, "start after end");
  assert.equal(period("June 2024", "March 2027"), null, "end after asOf");
  assert.equal(period("present", "June 2024"), null, "start cannot be present");
  assert.equal(period("sometime in 2020", "two years later"), null);
  assert.equal(period("March 2022", "February 2024", "bad"), null);

  // Overlapping and adjacent periods merge; applied months inside work months are not added again.
  const p = (start, end) => ({ start, end, months: 0 });
  assert.deepEqual(m.experienceYearsFromPeriods([p("2022-01", "2022-12"), p("2022-07", "2023-06")], []), { actualWorkYears: 1.5, equivalentAppliedYears: 0 }, "two concurrent jobs are 18 months, not 24");
  assert.deepEqual(m.experienceYearsFromPeriods([p("2022-01", "2022-06"), p("2022-07", "2022-12")], []), { actualWorkYears: 1, equivalentAppliedYears: 0 });
  assert.deepEqual(m.experienceYearsFromPeriods([p("2022-01", "2022-12")], [p("2022-10", "2023-03"), p("2023-01", "2023-06")]), { actualWorkYears: 1, equivalentAppliedYears: 0.5 }, "applied Oct 2022 – Jun 2023 minus the 3 work months");
  assert.deepEqual(m.experienceYearsFromPeriods([], []), { actualWorkYears: 0, equivalentAppliedYears: 0 });
}
{
  // End to end: an undated job proves 0 years; the match still validates, it just cannot be MET.
  const undated = withEvidence(EN, 0, { sourceExcerpt: "Worked as M&E Assistant at a local NGO", dateText: null });
  const { outcome } = await run(EN, undated);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(outcome.result.evidence.evidence[0].period, null);
  const req2 = outcome.result.matches.matches.find((match) => match.requirementId === "req_2");
  assert.deepEqual([req2.actualWorkYears, req2.equivalentAppliedYears], [0, 0.5], "missing dates are never assumed; the non-overlapping volunteering now counts");
  // A future end date is unverified too.
  const future = withEvidence(EN, 0, { sourceExcerpt: "Worked as M&E Assistant at a local NGO from March 2022 to February 2024", dateText: { start: "March 2022", end: "February 2024" } });
  const early = await run(EN, future, { overrides: { asOf: "2023-12" } });
  assert.equal(early.outcome.result.evidence.evidence[0].period, null);
  // ...and MET cannot be claimed on unverified years.
  const metUndated = await run(EN, { ...undated, ...withMatch(EN, "req_2", { status: "MET", requirementSpecificStrength: "STRONG", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null }) });
  assert.equal(metUndated.outcome.reason, "unsupported_match_claim");
  assert.deepEqual(metUndated.outcome.validationErrorCodes, ["met_below_min_years"]);
  // An invalid asOf never reaches the provider.
  assert.equal(inputFor(EN, { asOf: "2026-13" }).reason, "invalid_request");
  assert.equal(inputFor(EN, { asOf: undefined }).reason, "invalid_request");
}
{
  // Contract: years must equal what the cited periods prove (Cycle 3 relies on the same check).
  const { outcome } = await run(EN);
  const { evidence, matches } = outcome.result;
  const requirements = parseResult(EN.job).requirements;
  const tamper = (change) => {
    const forged = clone(matches);
    Object.assign(forged.matches[1], change);
    return m.validateRequirementMatchSet(forged, requirements, evidence.evidence);
  };
  assert.equal(tamper({}).ok, true);
  assert.deepEqual(tamper({ actualWorkYears: 3 }).errors.map((e) => e.code), ["years_mismatch"]);
  assert.deepEqual(tamper({ equivalentAppliedYears: 0.5 }).errors.map((e) => e.code), ["years_mismatch"], "overlapping volunteering cannot be double-counted");
  assert.deepEqual(tamper({ actualWorkYears: null, equivalentAppliedYears: null }).errors.map((e) => e.code), ["years_mismatch", "years_mismatch"]);
  assert.ok(tamper({ actualWorkYears: -1 }).errors.some((e) => e.code === "out_of_range"));
  // Compensation never fulfills: MET with 2 work years against 3 is refused even when graded COMPENSABLE elsewhere.
  assert.ok(tamper({ status: "MET", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null }).errors.some((e) => e.code === "met_below_min_years"));
  const req3 = clone(matches); Object.assign(req3.matches[2], { actualWorkYears: 2, equivalentAppliedYears: 0 });
  assert.deepEqual(m.validateRequirementMatchSet(req3, requirements, evidence.evidence).errors.map((e) => e.code), ["years_mismatch", "years_mismatch"], "no years on a requirement without minYears");
}

// ---------------------------------------------------------------------------
// Time limits, provider failures, kill switch.
// ---------------------------------------------------------------------------
{
  const { outcome, calls } = await run(EN, { evidence: () => new Promise(() => {}) });
  assert.equal(outcome.reason, "evidence_timeout");
  assert.equal(calls.signals[0].aborted, true, "extraction request aborted");
  assert.equal(calls.match.length, 0);
}
{
  const started = Date.now();
  const { outcome, calls } = await run(AR, { matches: () => new Promise(() => {}) });
  assert.equal(outcome.reason, "matching_timeout");
  assert.equal(calls.signals[1].aborted, true, "matching request aborted");
  assert.equal(calls.signals[0].aborted, false, "completed extraction is not aborted");
  assert.ok(Date.now() - started < 1_000);
}
{
  assert.equal((await run(EN, { evidence: () => { throw new Error("socket hang up"); } })).outcome.reason, "provider_failure");
  assert.equal((await run(EN, { matches: () => Promise.reject(new TypeError("fetch failed")) })).outcome.reason, "provider_failure");
}
{
  assert.equal(m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION.mode, "off", "ships disabled");
  const off = await run(EN, {}, { configuration: m.DEFAULT_EVIDENCE_MATCHING_CONFIGURATION });
  assert.equal(off.outcome.reason, "disabled");
  assert.equal(off.calls.extract.length, 0);
  const fake = fakeProvider({ evidence: {}, matches: {} });
  fake.provider.preflight = () => "provider_unconfigured";
  const unconfigured = await m.orchestrateEvidenceMatching(inputFor(EN), { provider: fake.provider, configuration: CONFIG });
  assert.equal(unconfigured.reason, "provider_unconfigured");
  assert.equal(fake.calls.extract.length, 0);
}

await rm(dir, { recursive: true, force: true });
console.log("evidence matching: PASS");
