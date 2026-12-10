import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ARABIC_ACCOUNTANT, ENGLISH_FRONTEND_DEVELOPER, ENGLISH_ME_OFFICER } from "./jobRequirementFixtures.mjs";
import { ARABIC_ACCOUNTANT_CANDIDATE, ENGLISH_ME_CANDIDATE } from "./evidenceMatchingFixtures.mjs";
import {
  ARABIC_CLAIMED_ONLY_CANDIDATE,
  ARABIC_FRESH_GRADUATE_CANDIDATE,
  ARABIC_PROVEN_JUNIOR_CANDIDATE,
  ARABIC_STRONG_ACCOUNTANT_CANDIDATE,
  ENGLISH_CAREER_SWITCHER_CANDIDATE,
  ENGLISH_PROJECT_BUILDER_CANDIDATE,
  ENGLISH_STRONG_ME_CANDIDATE,
} from "./evaluationDecisionFixtures.mjs";

const SHARED = path.resolve("supabase/functions/_shared");
const bundled = await build({
  stdin: {
    contents: ["jobRequirementContract", "evidenceMatchingContract", "evidenceMatchingCore", "evaluationDecisionContract", "evaluationDecisionCore"]
      .map((name) => `export * from "./${name}.ts";`)
      .join("\n"),
    resolveDir: SHARED,
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", target: "node20", write: false,
});
const dir = await mkdtemp(path.join(os.tmpdir(), "careerfit-evaluation-"));
const output = path.join(dir, "evaluation.mjs");
await writeFile(output, bundled.outputFiles[0].text, "utf8");
const m = await import(pathToFileURL(output).href);

const clone = (value) => JSON.parse(JSON.stringify(value));
const parseResult = (job, requirementOverrides = {}) => ({
  contractVersion: m.JOB_REQUIREMENT_CONTRACT_VERSION,
  requirements: job.providerRequirements.map((requirement, index) => ({
    id: `req_${index + 1}`,
    ...clone(requirement),
    ...(requirementOverrides[`req_${index + 1}`] ?? {}),
  })),
});

/** Build validated Cycle 1 + Cycle 2 payloads exactly as the pipeline would, then evaluate. */
function prepare(job, candidate, { matchOverrides = {}, requirementOverrides = {}, applicationForm } = {}) {
  const requirementParseResult = parseResult(job, requirementOverrides);
  const built = m.buildEvidenceMatchingInput({ storedProfile: candidate.storedProfile, jobDescription: job.jobDescription, requirementParseResult, language: job.language });
  assert.equal(built.ok, true, JSON.stringify(built));
  const evidence = m.normalizeProviderEvidence({ evidence: clone(candidate.providerEvidence) }, built.input.profile);
  const providerMatches = candidate.providerMatches.map((match) => ({ ...clone(match), ...(matchOverrides[match.requirementId] ?? {}) }));
  const matches = m.normalizeProviderMatches({ matches: providerMatches }, built.input.requirements, evidence.evidence);
  const input = { language: job.language, jobDescription: job.jobDescription, requirementParseResult, profile: built.input.profile, evidence, matches };
  if (applicationForm !== undefined) input.applicationForm = applicationForm;
  return input;
}
const evaluate = (job, candidate, options) => {
  const input = prepare(job, candidate, options);
  const outcome = m.evaluateDecision(input);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assertGrounded({ input, result: outcome.result });
  return { input, result: outcome.result };
};

const RESULT_KEYS = ["contractVersion", "language", "eligibility", "fit", "competitiveness", "readiness", "screeningAssessment", "gapAnalysis", "decision", "linkedEvidence"];

/** Every id in the output must trace back to the inputs; checked on every result. */
function assertGrounded({ input, result }) {
  const requirementsById = new Map(input.requirementParseResult.requirements.map((r) => [r.id, r]));
  const matchById = new Map(input.matches.matches.map((match) => [match.requirementId, match]));
  const evidenceById = new Map(input.evidence.evidence.map((item) => [item.id, item]));
  assert.deepEqual(m.findGroundingViolations(result, input.requirementParseResult.requirements, input.evidence.evidence, input.matches.matches), []);
  assert.deepEqual(Object.keys(result), RESULT_KEYS, "the structured JSON bundles every dimension");
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, "plain JSON: no undefined, functions, or NaN");

  for (const strength of result.decision.strengths) {
    assert.ok(strength.evidenceIds.length > 0, "strength without evidence");
    for (const id of strength.evidenceIds) {
      assert.ok(matchById.get(strength.requirementId).matchedEvidenceIds.includes(id), `${id} not cited by ${strength.requirementId}`);
      assert.equal(evidenceById.get(id).isSubstantiated, true, `${id} is a claim, not a strength`);
      assert.ok(strength.text.includes(evidenceById.get(id).sourceExcerpt), "strength quotes its evidence verbatim");
    }
  }
  for (const item of [...result.decision.actionItems, ...result.gapAnalysis]) {
    const match = matchById.get(item.requirementId);
    assert.ok(["MISSING", "PARTIALLY_MET", "UNKNOWN"].includes(match.status));
    assert.equal(item.status, match.status);
    assert.equal(item.gapNote, match.gapNote, "gapNote passed through verbatim");
    assert.deepEqual(item.linkedEvidenceIds, match.matchedEvidenceIds, "linked to the match's own evidence");
  }
  for (const item of result.decision.actionItems) assert.ok(item.text.includes(item.gapNote));
  for (const entry of result.gapAnalysis) assert.equal(entry.postingSnippet, requirementsById.get(entry.requirementId).sourceSnippet, "anchored to the posting");
  for (const reason of result.decision.reasons) {
    assert.ok(reason.requirementIds.length > 0 && reason.requirementIds.every((id) => requirementsById.has(id)), reason.code);
    for (const id of reason.evidenceIds) assert.ok(reason.requirementIds.some((rid) => matchById.get(rid).matchedEvidenceIds.includes(id)), `${reason.code}:${id}`);
  }
  for (const linked of result.linkedEvidence) {
    assert.equal(linked.sourceExcerpt, evidenceById.get(linked.evidenceId).sourceExcerpt);
    for (const rid of linked.requirementIds) assert.ok(matchById.get(rid).matchedEvidenceIds.includes(linked.evidenceId));
  }
  for (const score of [result.fit.score, result.competitiveness.score]) assert.ok(Number.isInteger(score) && score >= 0 && score <= 100);
  for (const ratio of [result.fit.mandatoryCoverage, result.fit.preferredCoverage, result.fit.niceToHaveCoverage, result.competitiveness.substantiatedRatio, result.readiness.gapLoad]) {
    assert.ok(ratio === null || (ratio >= 0 && ratio <= 1));
  }
  assert.equal(result.contractVersion, m.EVALUATION_DECISION_CONTRACT_VERSION);
}
const ids = (items) => items.map((item) => item.requirementId);
const codes = (result) => result.decision.reasons.map((reason) => reason.code);
const BAND_ORDER = ["WEAK", "DEVELOPING", "COMPETITIVE", "STRONG"];

// ---------------------------------------------------------------------------
// Strong matches -> APPLY_NOW (English and Arabic)
// ---------------------------------------------------------------------------
for (const [job, candidate, label] of [
  [ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, "English"],
  [ARABIC_ACCOUNTANT, ARABIC_STRONG_ACCOUNTANT_CANDIDATE, "Arabic"],
]) {
  const { result } = evaluate(job, candidate);
  assert.equal(result.language, job.language);
  assert.equal(result.eligibility.status, "ELIGIBLE", label);
  assert.equal(result.fit.score, 100, label);
  assert.equal(result.fit.band, "HIGH");
  assert.equal(result.competitiveness.band, "STRONG", label);
  assert.equal(result.competitiveness.substantiatedRatio, 1);
  assert.equal(result.readiness.status, "READY_NOW");
  assert.equal(result.decision.decision, "APPLY_NOW", label);
  assert.deepEqual(result.decision.actionItems, [], `${label}: nothing to fix`);
  assert.deepEqual(result.gapAnalysis, []);
  assert.ok(result.decision.strengths.length > 0);
  assert.deepEqual(codes(result), ["CORE_REQUIREMENTS_PROVEN"]);
  // Barriers live in eligibility, not in strengths.
  const barrier = parseResult(job).requirements.find((r) => r.priority === "DISQUALIFIER").id;
  assert.ok(!ids(result.decision.strengths).includes(barrier));
  // Without the application form, screening is honestly UNKNOWN, and lists the likely knockouts.
  assert.equal(result.screeningAssessment.status, "UNKNOWN");
  assert.equal(result.screeningAssessment.applicationFormKnown, false);
  assert.ok(ids(result.screeningAssessment.knockoutChecks).includes(barrier));
  assert.ok(result.screeningAssessment.knockoutChecks.every((check) => check.outcome === "PASS" && !check.confirmedByForm));
}
{
  // Arabic copy is Arabic; English copy is English. Natural proof (degree for a degree,
  // a project for a project requirement) is not flagged as transferable.
  const ar = evaluate(ARABIC_ACCOUNTANT, ARABIC_STRONG_ACCOUNTANT_CANDIDATE).result;
  const en = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE).result;
  for (const text of [ar.decision.headline, ar.eligibility.explanation, ar.screeningAssessment.explanation, ar.decision.reasons[0].text]) assert.match(text, /[؀-ۿ]/);
  for (const text of [en.decision.headline, en.screeningAssessment.explanation, en.decision.reasons[0].text]) assert.doesNotMatch(text, /[؀-ۿ]/);
  assert.deepEqual(en.competitiveness.transferabilityNotes, []);
  // Linked evidence: every cited item once, with the requirements that cite it.
  assert.deepEqual(en.linkedEvidence.find((item) => item.evidenceId === "ev_3").requirementIds, ["req_3", "req_4"]);
  assert.deepEqual(en.linkedEvidence.map((item) => item.evidenceId), ["ev_1", "ev_2", "ev_3", "ev_4", "ev_5", "ev_6", "ev_7"]);
}

// ===========================================================================
// ACCEPTANCE 1: a proven hard disqualifier (DISQUALIFIER + MISSING) blocks APPLY_NOW.
// ===========================================================================
const RESIDENCY = {
  en: { job: ENGLISH_ME_OFFICER, candidate: ENGLISH_ME_CANDIDATE, strong: ENGLISH_STRONG_ME_CANDIDATE, barrier: "req_7",
    missing: { status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "CRITICAL", gapResolution: "NON_BRIDGEABLE", rationale: "The profile says you live in Ramallah.", gapNote: "The posting only considers current Gaza Strip residents." } },
  ar: { job: ARABIC_ACCOUNTANT, candidate: ARABIC_ACCOUNTANT_CANDIDATE, strong: ARABIC_STRONG_ACCOUNTANT_CANDIDATE, barrier: "req_6",
    missing: { status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "CRITICAL", gapResolution: "NON_BRIDGEABLE", rationale: "يذكر الملف أنك تسكنين في الخليل.", gapNote: "الإعلان يقبل سكان نابلس والمحافظات المجاورة فقط." } },
  frontend: { job: ENGLISH_FRONTEND_DEVELOPER, candidate: ENGLISH_PROJECT_BUILDER_CANDIDATE, strong: ENGLISH_PROJECT_BUILDER_CANDIDATE, barrier: "req_6",
    missing: { status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "CRITICAL", gapResolution: "NON_BRIDGEABLE", rationale: "The profile says you are based abroad.", gapNote: "The posting only considers applicants residing in Palestine." } },
};
const UNKNOWN_BARRIER = { status: "UNKNOWN", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", rationale: "Residence not stated.", gapNote: "Confirm where you currently live." };

for (const [label, { job, candidate, strong, barrier, missing }] of Object.entries(RESIDENCY)) {
  // Even the strongest candidate is DO_NOT_APPLY once the barrier is proven missing.
  for (const who of [candidate, strong]) {
    const { result } = evaluate(job, who, { matchOverrides: { [barrier]: missing } });
    assert.equal(result.eligibility.status, "INELIGIBLE", label);
    assert.deepEqual(result.eligibility.blockingRequirementIds, [barrier]);
    assert.equal(result.readiness.status, "BLOCKED");
    assert.equal(result.decision.decision, "DO_NOT_APPLY", label);
    assert.deepEqual(ids(result.decision.actionItems), [barrier], "only the barrier is listed");
    assert.equal(result.decision.actionItems[0].kind, "RESOLVE_CONDITION");
    assert.deepEqual(result.decision.strengths, []);
    assert.deepEqual(codes(result), ["BARRIER_NOT_MET"]);
    assert.ok(result.decision.headline.includes(parseResult(job).requirements.find((r) => r.id === barrier).text));
    // The full gap analysis is still available to the frontend.
    assert.ok(ids(result.gapAnalysis).includes(barrier));
  }
  // Fit is a separate dimension: proving the barrier missing does not change it.
  assert.equal(
    evaluate(job, strong, { matchOverrides: { [barrier]: missing } }).result.fit.score,
    evaluate(job, strong).result.fit.score,
  );
}
{
  // The contract forces a proven-missing barrier to be CRITICAL + NON_BRIDGEABLE, and never compensable.
  const input = prepare(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE);
  Object.assign(input.matches.matches[6], { ...RESIDENCY.en.missing, gapResolution: "BRIDGEABLE" });
  const outcome = m.evaluateDecision(input);
  assert.equal(outcome.reason, "invalid_matches");
  assert.ok(outcome.errors.some((error) => error.code === "disqualifier_gap_mismatch"));
}

// ===========================================================================
// ACCEPTANCE 2: missing / unknown information -> UNRESOLVED_CONDITIONS and UNKNOWN
// screening, never an automatic rejection.
// ===========================================================================
for (const [label, { job, candidate, strong, barrier }] of Object.entries(RESIDENCY)) {
  const unknown = evaluate(job, strong, { matchOverrides: { [barrier]: UNKNOWN_BARRIER } }).result;
  assert.equal(unknown.eligibility.status, "UNRESOLVED_CONDITIONS", label);
  assert.deepEqual(unknown.eligibility.unresolvedRequirementIds, [barrier]);
  assert.deepEqual(unknown.eligibility.blockingRequirementIds, []);
  assert.notEqual(unknown.decision.decision, "DO_NOT_APPLY", `${label}: UNKNOWN is not a rejection`);
  assert.notEqual(unknown.decision.decision, "APPLY_NOW", `${label}: an unconfirmed barrier never gets APPLY_NOW`);
  assert.equal(unknown.decision.decision, "APPLY_WITH_CONDITIONS", label);
  assert.notEqual(unknown.readiness.status, "BLOCKED");
  assert.equal(unknown.decision.actionItems[0].requirementId, barrier);
  assert.equal(unknown.decision.actionItems[0].kind, "RESOLVE_CONDITION");
  assert.ok(codes(unknown).includes("CONDITION_UNRESOLVED"));
  assert.equal(unknown.screeningAssessment.status, "UNKNOWN");
  assert.equal(unknown.screeningAssessment.knockoutChecks.find((check) => check.requirementId === barrier).outcome, "UNKNOWN");

  // Even when the form is known to screen on the barrier, UNKNOWN stays UNKNOWN (not filtered).
  const withForm = evaluate(job, strong, { matchOverrides: { [barrier]: UNKNOWN_BARRIER }, applicationForm: { knockoutRequirementIds: [barrier] } }).result;
  assert.equal(withForm.screeningAssessment.status, "UNKNOWN");
  assert.equal(withForm.screeningAssessment.applicationFormKnown, true);
  assert.deepEqual(withForm.screeningAssessment.knockoutChecks, [{ requirementId: barrier, outcome: "UNKNOWN", confirmedByForm: true }]);
  assert.notEqual(withForm.decision.decision, "DO_NOT_APPLY");

  // PARTIALLY_MET on a barrier is not proof either.
  const partialEvidence = strong.providerMatches.find((match) => match.requirementId === barrier).matchedEvidenceIds;
  const partial = evaluate(job, strong, {
    matchOverrides: { [barrier]: { status: "PARTIALLY_MET", matchedEvidenceIds: partialEvidence, gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", rationale: "Partly stated.", gapNote: "Confirm the full condition." } },
  }).result;
  assert.equal(partial.eligibility.status, "UNRESOLVED_CONDITIONS");
  assert.notEqual(partial.decision.decision, "APPLY_NOW");
  assert.notEqual(partial.decision.decision, "DO_NOT_APPLY");
  void candidate;
}
{
  // An UNKNOWN mandatory (non-barrier) condition keeps readiness below READY_NOW, but is CLARIFY, not a rejection.
  const { result } = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, {
    matchOverrides: { req_4: { status: "UNKNOWN", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", gapNote: "State your English and Arabic levels." } },
  });
  assert.equal(result.eligibility.status, "ELIGIBLE");
  assert.notEqual(result.readiness.status, "READY_NOW");
  assert.equal(result.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.equal(result.decision.actionItems.find((item) => item.requirementId === "req_4").kind, "CLARIFY");
}
{
  // Form known: a FAIL on a screened requirement -> LIKELY_FILTERED; all PASS -> LIKELY_PASS.
  const pass = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, { applicationForm: { knockoutRequirementIds: ["req_1", "req_2", "req_6"] } }).result;
  assert.equal(pass.screeningAssessment.status, "LIKELY_PASS", "an alternative the posting states passes its own screen");
  const empty = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, { applicationForm: { knockoutRequirementIds: [] } }).result;
  assert.equal(empty.screeningAssessment.status, "LIKELY_PASS");
  const filtered = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, { applicationForm: { knockoutRequirementIds: ["req_2"] } }).result;
  assert.equal(filtered.screeningAssessment.status, "LIKELY_FILTERED");
  assert.ok(codes(filtered).includes("SCREENING_RISK"));
}

// ===========================================================================
// ACCEPTANCE 3: strong applied projects compensate a formal years gap when the
// posting allows it (or the gap is compensable), avoiding automatic IMPROVE_FIRST.
// ===========================================================================
const NO_PROJECT_ALTERNATIVE = { requirementOverrides: { req_1: { acceptedAlternatives: [] } }, matchOverrides: { req_1: { acceptedAlternativeSnippet: null } } };
{
  // Posting states "or equivalent applied project experience": 0 paid years, 2.5 applied years.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE);
  assert.equal(result.eligibility.status, "ELIGIBLE");
  assert.deepEqual(result.competitiveness.compensations.map((c) => [c.requirementId, c.basis, c.effectiveYears, c.evidenceIds]), [["req_1", "POSTING_ALTERNATIVE", 2.5, ["ev_1", "ev_2"]]]);
  assert.equal(result.competitiveness.compensations[0].acceptedAlternativeSnippet, "or equivalent applied project experience demonstrated through a portfolio");
  assert.deepEqual(result.readiness.criticalGapIds, [], "a compensated CRITICAL gap no longer blocks");
  assert.deepEqual(result.readiness.compensatedGapIds, ["req_1"]);
  assert.equal(result.readiness.status, "READY_NOW");
  assert.equal(result.decision.decision, "APPLY_NOW");
  assert.ok(codes(result).includes("GAP_COMPENSATED"));
  const req1 = result.gapAnalysis.find((entry) => entry.requirementId === "req_1");
  assert.deepEqual([req1.compensated, req1.actualWorkYears, req1.equivalentAppliedYears, req1.minYears, req1.experienceType], [true, 0, 2.5, 2, "PROFESSIONAL"]);
  const item = result.decision.actionItems.find((entry) => entry.requirementId === "req_1");
  assert.equal(item.kind, "FRAME_COMPENSATION", "the remediation is to frame the projects, not to go get 2 years");
  assert.deepEqual(ids(result.decision.actionItems), ["req_5", "req_1"], "open gaps first, compensated last");
  assert.match(result.decision.headline, /offsets 1 gap/);
}
{
  // Same candidate, posting WITHOUT the alternative and asking for PROFESSIONAL years:
  // applied years are discounted (0.5 credit -> 1.25 of 2), not enough: IMPROVE_FIRST.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, NO_PROJECT_ALTERNATIVE);
  assert.deepEqual(result.competitiveness.compensations, []);
  assert.deepEqual(result.readiness.criticalGapIds, ["req_1"]);
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
  assert.ok(codes(result).includes("CRITICAL_GAP"));
  assert.equal(result.decision.actionItems[0].requirementId, "req_1");
  assert.equal(result.decision.actionItems[0].kind, "CLOSE_GAP");
}
{
  // No alternative, but the posting accepts RELEVANT experience: applied years count in full.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, {
    ...NO_PROJECT_ALTERNATIVE,
    requirementOverrides: { req_1: { acceptedAlternatives: [], experience: { minYears: 2, experienceType: "RELEVANT", domain: "Web applications with React" } } },
  });
  assert.deepEqual(result.competitiveness.compensations.map((c) => [c.requirementId, c.basis]), [["req_1", "APPLIED_EXPERIENCE"]]);
  assert.notEqual(result.decision.decision, "IMPROVE_FIRST");
  assert.ok(["APPLY_NOW", "APPLY_WITH_CONDITIONS"].includes(result.decision.decision));
}
{
  // Compensation needs strong proof: the same years graded WEAK are not an offset.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, { matchOverrides: { req_1: { requirementSpecificStrength: "WEAK" } } });
  assert.deepEqual(result.competitiveness.compensations, []);
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
}
{
  // Too few applied years (a 6-month internship against 2 years) is not an offset either.
  const { result } = evaluate(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE);
  assert.equal(result.eligibility.status, "ELIGIBLE");
  assert.equal(result.fit.band, "MODERATE");
  // What is covered (degree, internship, graduation project) is well proven; the
  // problem is coverage of the years requirement, which Fit and Readiness carry.
  assert.equal(result.competitiveness.band, "STRONG");
  assert.equal(result.readiness.status, "NEEDS_TARGETED_PREP");
  assert.deepEqual(result.readiness.criticalGapIds, ["req_2"]);
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
  assert.deepEqual(ids(result.decision.actionItems), ["req_2", "req_5", "req_4"], "by severity: CRITICAL, MODERATE, MINOR");
  assert.deepEqual(result.decision.actionItems.map((item) => item.kind), ["CLOSE_GAP", "CLOSE_GAP", "CLOSE_GAP"]);
  // Graduation project + internship are transferable evidence, and real strengths.
  assert.ok(result.competitiveness.transferabilityNotes.some((n) => n.requirementId === "req_3" && n.basis === "APPLIED_PROJECT"));
  assert.ok(ids(result.decision.strengths).includes("req_3"));
  assert.match(result.decision.headline, /[؀-ۿ]/);
}
{
  // Arabic: 1.5 work years + 0.25 internship against 2 (COMPENSABLE, MINOR) is offset (1.69 >= 1.5).
  const { result } = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE);
  assert.deepEqual(result.competitiveness.compensations.map((c) => [c.requirementId, c.basis, c.effectiveYears]), [["req_2", "APPLIED_EXPERIENCE", 1.6875]]);
  assert.match(result.competitiveness.compensations[0].text, /[؀-ۿ]/);
}

// ===========================================================================
// ACCEPTANCE 4: degrees / certifications are judged on actual fulfillment and
// on the alternatives the posting accepts.
// ===========================================================================
{
  // A certificate instead of a degree is MET because the posting accepts it: no gap at all.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE);
  assert.ok(!ids(result.gapAnalysis).includes("req_2"));
  assert.ok(ids(result.decision.strengths).includes("req_2"));
  assert.equal(result.screeningAssessment.knockoutChecks.find((check) => check.requirementId === "req_2").outcome, "PASS");
}
{
  // A partial credential graded COMPENSABLE is still not offset unless the match cites
  // the posting's alternative: a degree is judged on the degree.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, {
    matchOverrides: { req_2: { status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_3", "ev_4"], requirementSpecificStrength: "STRONG", gapSeverity: "MODERATE", gapResolution: "COMPENSABLE", acceptedAlternativeSnippet: null, gapNote: "Present the accredited certificate as the equivalent qualification." } },
  });
  assert.equal(result.competitiveness.compensations.find((c) => c.requirementId === "req_2"), undefined, "no alternative cited -> not offset");
  assert.equal(result.gapAnalysis.find((entry) => entry.requirementId === "req_2").compensated, false);
  assert.equal(result.screeningAssessment.knockoutChecks.find((check) => check.requirementId === "req_2").outcome, "AT_RISK");
}
{
  // Posting WITHOUT the certification alternative: the same partial credential is a real degree gap.
  // Projects do not offset a degree unless the posting says so.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, {
    requirementOverrides: { req_2: { acceptedAlternatives: [] } },
    matchOverrides: { req_2: { status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_4"], requirementSpecificStrength: "STRONG", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE", acceptedAlternativeSnippet: null, gapNote: "No completed degree; the posting does not state an alternative." } },
  });
  assert.ok(!result.competitiveness.compensations.some((c) => c.requirementId === "req_2"));
  assert.ok(result.readiness.criticalGapIds.includes("req_2"));
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
  assert.equal(result.decision.actionItems.find((item) => item.requirementId === "req_2").kind, "CLOSE_GAP");
}
{
  // ...and with the alternative in the posting AND cited by the match, the same gap is offset.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, {
    matchOverrides: { req_2: { status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_3", "ev_4"], requirementSpecificStrength: "STRONG", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE", acceptedAlternativeSnippet: "or an equivalent professional certification", gapNote: "Present the accredited certificate as the equivalent qualification." } },
  });
  assert.deepEqual(result.competitiveness.compensations.find((c) => c.requirementId === "req_2").basis, "POSTING_ALTERNATIVE");
  assert.ok(!result.readiness.criticalGapIds.includes("req_2"));
  assert.notEqual(result.decision.decision, "IMPROVE_FIRST");
}
{
  // Arabic CPA (PREFERRED): "working toward it" is MET only because the posting accepts it.
  const { result } = evaluate(ARABIC_ACCOUNTANT, ARABIC_STRONG_ACCOUNTANT_CANDIDATE);
  assert.equal(result.fit.preferredCoverage, 1);
  assert.ok(!ids(result.gapAnalysis).includes("req_4"));
}
{
  // The contract refuses a degree MET by projects alone, or through an alternative the posting does not state.
  const reject = (change, code) => {
    const input = prepare(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE);
    Object.assign(input.matches.matches[1], change);
    const outcome = m.evaluateDecision(input);
    assert.equal(outcome.reason, "invalid_matches", code);
    assert.ok(outcome.errors.some((error) => error.code === code), JSON.stringify(outcome.errors));
  };
  reject({ matchedEvidenceIds: ["ev_2"], acceptedAlternativeSnippet: null }, "met_without_credential_evidence");
  reject({ acceptedAlternativeSnippet: "or five years of industry experience" }, "unknown_alternative");
  const noAlternative = prepare(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE);
  noAlternative.requirementParseResult.requirements[1].acceptedAlternatives = [];
  assert.ok(m.evaluateDecision(noAlternative).errors.some((error) => error.code === "unknown_alternative"), "a match cannot keep an alternative the requirement no longer has");
}

// ===========================================================================
// ACCEPTANCE 5: a minor / nice-to-have gap is not treated like a critical mandatory gap.
// ===========================================================================
{
  const NICE_MISSING = { req_5: { status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", gapNote: "Power BI is an advantage; a small dashboard would show it." } };
  const MANDATORY_MISSING = (gapSeverity) => ({ req_3: { status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity, gapResolution: "BRIDGEABLE", gapNote: "Build and run a KoboToolbox or ODK survey form." } });
  const baseline = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE).result;
  const nice = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { matchOverrides: NICE_MISSING }).result;
  const moderate = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { matchOverrides: MANDATORY_MISSING("MODERATE") }).result;
  const critical = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { matchOverrides: MANDATORY_MISSING("CRITICAL") }).result;

  // A missing nice-to-have: still READY_NOW and APPLY_NOW.
  assert.equal(nice.readiness.status, "READY_NOW");
  assert.equal(nice.decision.decision, "APPLY_NOW");
  assert.equal(nice.fit.niceToHaveCoverage, 0);
  // A missing mandatory graded MODERATE: no longer an automatic IMPROVE_FIRST.
  assert.equal(moderate.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.ok(codes(moderate).includes("TARGETED_GAPS"));
  // The same mandatory gap graded CRITICAL: IMPROVE_FIRST.
  assert.equal(critical.decision.decision, "IMPROVE_FIRST");
  assert.deepEqual(critical.readiness.criticalGapIds, ["req_3"]);
  // Weight matters: the nice-to-have (weight 2) costs far less fit than the mandatory (weight 7).
  assert.ok(baseline.fit.score - nice.fit.score < baseline.fit.score - moderate.fit.score);
  assert.ok(nice.readiness.gapLoad < moderate.readiness.gapLoad && moderate.readiness.gapLoad < critical.readiness.gapLoad);

  // The contract refuses a CRITICAL nice-to-have gap or a CRITICAL preferred gap outright.
  for (const [job, candidate, index, change] of [
    [ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, 4, { ...NICE_MISSING.req_5, gapSeverity: "CRITICAL" }],
    [ARABIC_ACCOUNTANT, ARABIC_PROVEN_JUNIOR_CANDIDATE, 3, { gapSeverity: "CRITICAL" }],
  ]) {
    const input = prepare(job, candidate);
    Object.assign(input.matches.matches[index], change);
    const outcome = m.evaluateDecision(input);
    assert.equal(outcome.reason, "invalid_matches");
    assert.ok(outcome.errors.some((error) => error.code === "severity_exceeds_priority"));
  }
}

// ---------------------------------------------------------------------------
// Same statuses, different proof: substantiated vs claimed-only (Arabic)
// ---------------------------------------------------------------------------
{
  const proven = evaluate(ARABIC_ACCOUNTANT, ARABIC_PROVEN_JUNIOR_CANDIDATE);
  const claimed = evaluate(ARABIC_ACCOUNTANT, ARABIC_CLAIMED_ONLY_CANDIDATE);
  assert.deepEqual(proven.input.matches.matches.map((x) => x.status), claimed.input.matches.matches.map((x) => x.status), "identical match statuses");
  assert.equal(proven.result.eligibility.status, claimed.result.eligibility.status);
  // A real work year counts toward the years requirement; a claim does not.
  assert.ok(proven.result.fit.score > claimed.result.fit.score);
  assert.ok(proven.result.competitiveness.score > claimed.result.competitiveness.score);
  assert.ok(BAND_ORDER.indexOf(proven.result.competitiveness.band) > BAND_ORDER.indexOf(claimed.result.competitiveness.band));
  // The degree is real proof, but most support is claims: capped at DEVELOPING.
  assert.equal(claimed.result.competitiveness.band, "DEVELOPING");
  assert.equal(proven.result.competitiveness.band, "STRONG");
  assert.equal(proven.result.competitiveness.substantiatedRatio, 1);
  assert.equal(claimed.result.competitiveness.substantiatedRatio, 0.25); // only the degree is substantiated

  // Claims are never strengths; the claimed candidate's partials become PROVE_CLAIM items.
  assert.deepEqual(ids(claimed.result.decision.strengths), ["req_1"]);
  assert.deepEqual(ids(claimed.result.decision.actionItems.filter((item) => item.kind === "PROVE_CLAIM")).sort(), ["req_2", "req_3", "req_5"]);
  assert.equal(claimed.result.competitiveness.transferabilityNotes.filter((n) => n.basis === "CLAIM_ONLY").length, 3);
  assert.ok(codes(claimed.result).includes("WEAK_EVIDENCE"));
  assert.equal(claimed.result.decision.decision, "IMPROVE_FIRST");
  assert.equal(proven.result.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.equal(proven.result.decision.actionItems.filter((item) => item.kind === "PROVE_CLAIM").length, 0);
}

// Tier swap (English): identical statuses, only the cited tier changes (with the
// strongest grade the contract allows for it: MODERATE for proof, WEAK for a claim).
// CLAIMED_SKILL must score below DIRECT_WORK and APPLIED_PROJECT, in score and band.
{
  const tierScenario = (tier) => {
    const narrative = "Coordinated survey data collection and reporting for donor projects.";
    const substantiated = tier !== "CLAIMED_SKILL";
    const candidate = {
      storedProfile: { professional_summary: "", target_roles: [], skills: ["Survey data collection"], experience_summary: "", education_summary: "" },
      providerEvidence: [],
      providerMatches: ENGLISH_ME_OFFICER.providerRequirements.map((requirement, index) => {
        const requirementId = `req_${index + 1}`;
        const empty = { requirementSpecificStrength: "NONE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null };
        if (requirement.priority === "DISQUALIFIER") return { ...empty, requirementId, status: "UNKNOWN", matchedEvidenceIds: [], gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", rationale: "Not stated.", gapNote: "Confirm residency." };
        if (requirement.category === "responsibility") return { ...empty, requirementId, status: "NOT_APPLICABLE", matchedEvidenceIds: [], gapSeverity: "NONE", gapResolution: "NONE", rationale: "A duty.", gapNote: null };
        return {
          ...empty,
          requirementId,
          status: "PARTIALLY_MET",
          matchedEvidenceIds: ["ev_1"],
          requirementSpecificStrength: substantiated ? "MODERATE" : "WEAK",
          gapSeverity: requirement.priority === "NICE_TO_HAVE" ? "MINOR" : "MODERATE",
          gapResolution: "BRIDGEABLE",
          ...(requirement.experience ? { actualWorkYears: 0, equivalentAppliedYears: 0 } : {}),
          rationale: "Related evidence.",
          gapNote: "Describe the specific scope.",
        };
      }),
    };
    if (!substantiated) {
      candidate.providerEvidence = [{ sourceField: "skills", tier, sourceExcerpt: "Survey data collection" }];
    } else {
      const field = tier === "DIRECT_WORK" ? "experience_summary" : "professional_summary";
      candidate.storedProfile[field] = narrative;
      candidate.providerEvidence = [{ sourceField: field === "experience_summary" ? "experienceSummary" : "professionalSummary", tier, sourceExcerpt: narrative }];
    }
    return evaluate(ENGLISH_ME_OFFICER, candidate);
  };
  const direct = tierScenario("DIRECT_WORK");
  const project = tierScenario("APPLIED_PROJECT");
  const claim = tierScenario("CLAIMED_SKILL");
  assert.deepEqual(direct.result.fit, claim.result.fit, "same fit across tiers");
  assert.deepEqual(project.result.fit, claim.result.fit);
  assert.ok(direct.result.competitiveness.score > claim.result.competitiveness.score);
  assert.ok(project.result.competitiveness.score > claim.result.competitiveness.score);
  assert.ok(BAND_ORDER.indexOf(direct.result.competitiveness.band) > BAND_ORDER.indexOf(claim.result.competitiveness.band));
  assert.ok(BAND_ORDER.indexOf(project.result.competitiveness.band) > BAND_ORDER.indexOf(claim.result.competitiveness.band));
  assert.equal(claim.result.competitiveness.band, "WEAK");
  assert.equal(claim.result.decision.decision, "IMPROVE_FIRST");
  assert.deepEqual(claim.result.decision.strengths, []);
}

// ---------------------------------------------------------------------------
// Existing Cycle 2 fixtures and the career switcher
// ---------------------------------------------------------------------------
{
  // High fit, a MODERATE years gap, residency UNKNOWN.
  const { result } = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE);
  // Weights 7,9,7,6,2 = 31. Fulfillment: 1, (2 + 0.5 x 0.75) / 3 = 0.7917, 1, 0.5, 1 -> 26.125 / 31.
  assert.equal(result.fit.score, 84);
  assert.equal(result.fit.assessedWeight, 31);
  assert.equal(result.fit.niceToHaveCoverage, 1);
  assert.equal(result.fit.preferredCoverage, null);
  assert.equal(result.readiness.status, "NEEDS_TARGETED_PREP");
  assert.equal(result.decision.decision, "APPLY_WITH_CONDITIONS");
  // req_6 is NOT_APPLICABLE (a duty): never an action item, never in coverage.
  assert.ok(!ids(result.decision.actionItems).includes("req_6"));
  assert.deepEqual(ids(result.decision.actionItems), ["req_7", "req_2", "req_4"]);
}
{
  // Career switcher: low fit, a CRITICAL non-bridgeable years gap, residency and languages unstated.
  const { result } = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE);
  assert.equal(result.eligibility.status, "UNRESOLVED_CONDITIONS");
  assert.equal(result.fit.band, "LOW");
  assert.equal(result.readiness.status, "SIGNIFICANT_GAPS");
  assert.deepEqual(result.readiness.nonBridgeableGapIds, ["req_2"]);
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
  assert.deepEqual(ids(result.decision.actionItems), ["req_7", "req_2", "req_3", "req_4", "req_5"]);
  assert.deepEqual(result.decision.actionItems.map((item) => item.kind), ["RESOLVE_CONDITION", "CLOSE_GAP", "CLOSE_GAP", "CLARIFY", "CLOSE_GAP"]);
  assert.deepEqual(codes(result), ["CONDITION_UNRESOLVED", "CRITICAL_GAP", "HIGH_GAP_LOAD", "LOW_FIT"]);
  // TRANSFERABLE with only MODERATE proof is a note, not an offset.
  assert.deepEqual(result.competitiveness.compensations, []);
  assert.ok(result.competitiveness.transferabilityNotes.some((n) => n.requirementId === "req_3" && n.basis === "HANDS_ON_PRACTICE"));
}

// ---------------------------------------------------------------------------
// Strict input validation: tampered Cycle 1 / Cycle 2 payloads are rejected.
// ---------------------------------------------------------------------------
{
  const base = () => prepare(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE);
  const reject = (mutate, reason, code) => {
    const input = base();
    mutate(input);
    const outcome = m.evaluateDecision(input);
    assert.equal(outcome.ok, false, `expected ${reason}`);
    assert.equal(outcome.reason, reason);
    if (code) assert.ok(outcome.errors.some((error) => error.code === code), JSON.stringify(outcome.errors));
  };
  reject((i) => (i.language = "fr"), "invalid_language");
  reject((i) => (i.jobDescription = "short"), "invalid_job_description");
  reject((i) => (i.requirementParseResult.requirements[0].sourceSnippet = "PhD in Astrophysics required."), "invalid_requirements", "snippet_not_in_source");
  reject((i) => (i.requirementParseResult.requirements[6].weight = 3), "invalid_requirements", "weight_out_of_priority_range");
  reject((i) => (i.requirementParseResult.requirements[0].score = 99), "invalid_requirements", "unknown_key");
  reject((i) => (i.requirementParseResult.contractVersion = "job-requirements.v0"), "invalid_requirements", "wrong_contract_version");
  reject((i) => (i.requirementParseResult.requirements = []), "no_requirements");
  reject((i) => (i.profile.fullName = "Leak"), "invalid_profile", "unknown_key");
  reject((i) => (i.evidence.evidence[0].sourceExcerpt = "Ten years at the UN"), "invalid_evidence", "excerpt_not_in_source_field");
  reject((i) => (i.evidence.evidence[6].isSubstantiated = true), "invalid_evidence", "substantiation_mismatch");
  // MET backed only by a claim is rejected, so claims can never reach APPLY_NOW through a MET.
  reject((i) => (i.matches.matches[2].matchedEvidenceIds = ["ev_7"]), "invalid_matches", "met_without_substantiated_evidence");
  reject((i) => (i.matches.matches[0].requirementId = "req_99"), "invalid_matches", "unknown_requirement_id");
  reject((i) => i.matches.matches.pop(), "invalid_matches", "requirement_not_matched");
  reject((i) => (i.matches.matches[1].matchedEvidenceIds = ["ev_42"]), "invalid_matches", "unknown_evidence_id");
  reject((i) => Object.assign(i.matches.matches[6], { status: "NOT_APPLICABLE", matchedEvidenceIds: [], gapNote: null }), "invalid_matches", "disqualifier_not_applicable");
  reject((i) => Object.assign(i.matches.matches[0], { status: "MISSING", matchedEvidenceIds: [], gapNote: null }), "invalid_matches", "gap_note_required");
  reject((i) => (i.matches.matches[1].actualWorkYears = 2), "invalid_matches", "met_below_min_years");
  reject((i) => (i.matches.matches[0].requirementSpecificStrength = "NONE"), "invalid_matches", "strength_status_mismatch");
  reject((i) => delete i.matches.matches[0].gapSeverity, "invalid_matches", "missing_field");
  reject((i) => (i.applicationForm = { knockoutRequirementIds: ["req_99"] }), "invalid_application_form", "unknown_requirement_id");
  reject((i) => (i.applicationForm = { knockoutRequirementIds: ["req_7", "req_7"] }), "invalid_application_form", "duplicate_id");
  reject((i) => (i.applicationForm = { knockoutRequirementIds: ["req_7"], score: 1 }), "invalid_application_form", "unknown_key");
  reject((i) => (i.applicationForm = "yes"), "invalid_application_form", "not_an_object");
  assert.equal(m.evaluateDecision(null).ok, false);

  // Every assessable requirement NOT_APPLICABLE -> no basis for a fit score.
  const input = base();
  for (const match of input.matches.matches) {
    if (match.requirementId !== "req_7") {
      Object.assign(match, { status: "NOT_APPLICABLE", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "NONE", gapResolution: "NONE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null, gapNote: null });
    }
  }
  const outcome = m.evaluateDecision(input);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.reason, "no_assessable_requirements");
}

// ===========================================================================
// ACCEPTANCE 6: determinism. Identical inputs -> byte-identical JSON, with zero
// AI / network / clock / randomness in Cycle 3.
// ===========================================================================
{
  const SCENARIOS = [
    [ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, {}],
    [ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE, {}],
    [ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, { applicationForm: { knockoutRequirementIds: ["req_2", "req_7"] } }],
    [ARABIC_ACCOUNTANT, ARABIC_STRONG_ACCOUNTANT_CANDIDATE, {}],
    [ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, {}],
    [ARABIC_ACCOUNTANT, ARABIC_PROVEN_JUNIOR_CANDIDATE, {}],
    [ARABIC_ACCOUNTANT, ARABIC_CLAIMED_ONLY_CANDIDATE, {}],
    [ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE, {}],
    [ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, {}],
    [ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, NO_PROJECT_ALTERNATIVE],
  ];
  // Any AI / network / clock / randomness use during evaluation fails the test.
  const trapped = { fetch: globalThis.fetch, now: Date.now, random: Math.random };
  let touched = 0;
  globalThis.fetch = () => { touched += 1; throw new Error("network used in Cycle 3"); };
  Date.now = () => { touched += 1; throw new Error("clock used in Cycle 3"); };
  Math.random = () => { touched += 1; throw new Error("randomness used in Cycle 3"); };
  try {
    for (const [job, candidate, options] of SCENARIOS) {
      const input = prepare(job, candidate, options);
      const snapshot = JSON.stringify(input);
      const first = JSON.stringify(m.evaluateDecision(input));
      const second = JSON.stringify(m.evaluateDecision(clone(input)));
      const third = JSON.stringify(m.evaluateDecision(JSON.parse(snapshot)));
      assert.ok(JSON.parse(first).ok, first);
      assert.equal(first, second, "same input, byte-identical output");
      assert.equal(first, third);
      assert.equal(JSON.stringify(input), snapshot, "input is not mutated");
    }
  } finally {
    globalThis.fetch = trapped.fetch;
    Date.now = trapped.now;
    Math.random = trapped.random;
  }
  assert.equal(touched, 0, "no network, clock, or randomness during evaluation");

  // Static check: no provider, network, clock, randomness, or async code in the Cycle 3 modules.
  for (const name of ["evaluationDecisionCore.ts", "evaluationDecisionContract.ts"]) {
    const source = await readFile(path.join(SHARED, name), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const banned of [/\bfetch\s*\(/, /openai/i, /supabase/i, /Date\.now|new Date/, /Math\.random/, /\bawait\b|\basync\b|Promise/, /Deno\./, /setTimeout|setInterval/]) {
      assert.doesNotMatch(code, banned, `${name} must stay pure: ${banned}`);
    }
    // Imports stay inside the deterministic contracts.
    for (const [, specifier] of code.matchAll(/from\s+"([^"]+)"/g)) {
      assert.ok(["./jobRequirementContract.ts", "./evidenceMatchingContract.ts", "./evaluationDecisionContract.ts"].includes(specifier), `${name} imports ${specifier}`);
    }
  }
}
{
  // Policy is a single frozen-shape object; thresholds are ordered sensibly.
  const policy = m.EVALUATION_POLICY;
  assert.ok(policy.fitBandMin.HIGH > policy.fitBandMin.MODERATE);
  assert.ok(policy.competitivenessBandMin.STRONG > policy.competitivenessBandMin.COMPETITIVE && policy.competitivenessBandMin.COMPETITIVE > policy.competitivenessBandMin.DEVELOPING);
  assert.ok(policy.severityLoad.CRITICAL > policy.severityLoad.MODERATE && policy.severityLoad.MODERATE > policy.severityLoad.MINOR);
  assert.ok(policy.equivalentYearsCredit.PROFESSIONAL < policy.equivalentYearsCredit.UNSPECIFIED && policy.equivalentYearsCredit.UNSPECIFIED <= policy.equivalentYearsCredit.RELEVANT);
}

await rm(dir, { recursive: true, force: true });
console.log("evaluation decision tests passed");
