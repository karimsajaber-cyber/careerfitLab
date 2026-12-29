import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ARABIC_ACCOUNTANT, ENGLISH_FRONTEND_DEVELOPER, ENGLISH_ME_OFFICER } from "./jobRequirementFixtures.mjs";
import { ARABIC_ACCOUNTANT_CANDIDATE, ENGLISH_ME_CANDIDATE, TEST_AS_OF } from "./evidenceMatchingFixtures.mjs";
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
    contents: ["jobRequirementContract", "evidencePeriods", "evidenceMatchingContract", "evidenceMatchingCore", "evaluationDecisionContract", "evaluationDecisionCore"]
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
function prepare(job, candidate, { matchOverrides = {}, requirementOverrides = {}, applicationForm, applicationWindowDays } = {}) {
  const requirementParseResult = parseResult(job, requirementOverrides);
  const built = m.buildEvidenceMatchingInput({ storedProfile: candidate.storedProfile, jobDescription: job.jobDescription, requirementParseResult, language: job.language, asOf: TEST_AS_OF });
  assert.equal(built.ok, true, JSON.stringify(built));
  const evidence = m.normalizeProviderEvidence({ evidence: clone(candidate.providerEvidence) }, built.input.profile, TEST_AS_OF);
  const providerMatches = candidate.providerMatches.map((match) => ({ ...clone(match), ...(matchOverrides[match.requirementId] ?? {}) }));
  const matches = m.normalizeProviderMatches({ matches: providerMatches }, built.input.requirements, evidence.evidence);
  const input = { language: job.language, jobDescription: job.jobDescription, requirementParseResult, profile: built.input.profile, evidence, matches };
  if (applicationForm !== undefined) input.applicationForm = applicationForm;
  if (applicationWindowDays !== undefined) input.applicationWindowDays = applicationWindowDays;
  return input;
}
const evaluate = (job, candidate, options) => {
  const input = prepare(job, candidate, options);
  const outcome = m.evaluateDecision(input);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assertGrounded({ input, result: outcome.result });
  return { input, result: outcome.result };
};

const RESULT_KEYS = ["contractVersion", "language", "policy", "experienceAsOf", "eligibility", "fit", "competitiveness", "readiness", "screeningAssessment", "gapAnalysis", "decision", "linkedEvidence", "applicationWindow", "postingDetails"];

/** Every id in the output must trace back to the inputs; checked on every result. */
function assertGrounded({ input, result }) {
  const requirementsById = new Map(input.requirementParseResult.requirements.map((r) => [r.id, r]));
  const matchById = new Map(input.matches.matches.map((match) => [match.requirementId, match]));
  const evidenceById = new Map(input.evidence.evidence.map((item) => [item.id, item]));
  assert.deepEqual(m.findGroundingViolations(result, input.requirementParseResult.requirements, input.evidence.evidence, input.matches.matches, input.jobDescription), []);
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
  // Policy numbers are provisional, and every result says so.
  assert.deepEqual(result.policy, { version: m.EVALUATION_POLICY.version, calibrationStatus: "PROVISIONAL" });
  assert.equal(result.experienceAsOf, input.evidence.asOf);
  // Screening is never about barriers, and never claims a rejection.
  for (const check of result.screeningAssessment.knockoutChecks) assert.notEqual(requirementsById.get(check.requirementId).priority, "DISQUALIFIER");
  for (const id of result.screeningAssessment.eligibilityConditionIds) assert.equal(requirementsById.get(id).priority, "DISQUALIFIER");
  assert.equal(result.screeningAssessment.unknownReasons.includes("FORM_UNAVAILABLE"), !result.screeningAssessment.applicationFormKnown);
  if (result.decision.decision === "DO_NOT_APPLY") assert.equal(result.eligibility.status, "INELIGIBLE", "only a proven barrier rejects");
  // Years in the output are the server's, re-derived from verified periods.
  for (const entry of result.gapAnalysis) {
    const match = matchById.get(entry.requirementId);
    assert.deepEqual([entry.actualWorkYears, entry.equivalentAppliedYears], [match.actualWorkYears, match.equivalentAppliedYears]);
  }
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
  // Without the application form, screening is honestly UNKNOWN (FORM_UNAVAILABLE) and lists the
  // likely knockouts. The barrier is Eligibility's, not a screening check; with nothing at risk
  // or unresolved, an unknown form alone does not block APPLY_NOW.
  const screening = result.screeningAssessment;
  assert.equal(screening.status, "UNKNOWN");
  assert.equal(screening.applicationFormKnown, false);
  assert.deepEqual(screening.unknownReasons, ["FORM_UNAVAILABLE"]);
  assert.ok(!ids(screening.knockoutChecks).includes(barrier));
  assert.deepEqual(screening.eligibilityConditionIds, [barrier]);
  assert.ok(screening.knockoutChecks.length > 0 && screening.knockoutChecks.every((check) => check.outcome === "PASS" && !check.confirmedByForm));
  assert.deepEqual([screening.riskRequirementIds, screening.unresolvedRequirementIds], [[], []]);
  // Verified work years from "since January 2021 – currently" (asOf 2026-12): 6 years.
  assert.deepEqual(result.linkedEvidence[0].period, { start: "2021-01", end: "2026-12", months: 72 });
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
  // A proven barrier is Eligibility's alone: even when the form screens on it, screening does not
  // report it as a FAIL, and the only reason given is the barrier itself.
  for (const [label, { job, strong, barrier, missing }] of Object.entries(RESIDENCY)) {
    const { result } = evaluate(job, strong, { matchOverrides: { [barrier]: missing }, applicationForm: { knockoutRequirementIds: [barrier] } });
    assert.equal(result.decision.decision, "DO_NOT_APPLY", label);
    assert.deepEqual(result.screeningAssessment.knockoutChecks, [], label);
    assert.deepEqual(result.screeningAssessment.eligibilityConditionIds, [barrier]);
    assert.notEqual(result.screeningAssessment.status, "LIKELY_FILTERED");
    assert.deepEqual(result.screeningAssessment.riskRequirementIds, []);
    assert.deepEqual(codes(result), ["BARRIER_NOT_MET"]);
  }
  // Conversely, a screening filter risk is never a disqualification: a mandatory requirement the
  // form screens on, matched MISSING, is LIKELY_FILTERED, yet the decision is not DO_NOT_APPLY.
  const KOBO_MISSING = (gapSeverity) => ({ req_3: { status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity, gapResolution: "BRIDGEABLE", gapNote: "Build and run a KoboToolbox or ODK survey form." } });
  for (const [gapSeverity, decision] of [["MODERATE", "APPLY_WITH_CONDITIONS"], ["CRITICAL", "IMPROVE_FIRST"]]) {
    const { result } = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { matchOverrides: KOBO_MISSING(gapSeverity), applicationForm: { knockoutRequirementIds: ["req_3", "req_7"] } });
    assert.equal(result.eligibility.status, "ELIGIBLE");
    assert.equal(result.screeningAssessment.status, "LIKELY_FILTERED");
    assert.deepEqual(result.screeningAssessment.riskRequirementIds, ["req_3"]);
    assert.equal(result.decision.decision, decision, gapSeverity);
    assert.ok(codes(result).includes("SCREENING_RISK") && !codes(result).includes("BARRIER_NOT_MET"));
    assert.match(result.screeningAssessment.explanation, /not a proven disqualifier/);
  }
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
  // Screening is UNKNOWN for both reasons: no form, and an unverified condition.
  assert.equal(unknown.screeningAssessment.status, "UNKNOWN");
  assert.deepEqual(unknown.screeningAssessment.unknownReasons, ["FORM_UNAVAILABLE", "CONDITION_UNVERIFIED"]);
  assert.deepEqual(unknown.screeningAssessment.unresolvedRequirementIds, [barrier]);
  assert.ok(!ids(unknown.screeningAssessment.knockoutChecks).includes(barrier), "the barrier is not a screening check");
  assert.ok(!codes(unknown).includes("SCREENING_UNRESOLVED"), "an unverified barrier is reported once, as CONDITION_UNRESOLVED");

  // Form known to screen on the barrier: still UNKNOWN (CONDITION_UNVERIFIED only), never filtered.
  const withForm = evaluate(job, strong, { matchOverrides: { [barrier]: UNKNOWN_BARRIER }, applicationForm: { knockoutRequirementIds: [barrier] } }).result;
  assert.equal(withForm.screeningAssessment.status, "UNKNOWN");
  assert.equal(withForm.screeningAssessment.applicationFormKnown, true);
  assert.deepEqual(withForm.screeningAssessment.unknownReasons, ["CONDITION_UNVERIFIED"]);
  assert.deepEqual(withForm.screeningAssessment.knockoutChecks, []);
  assert.deepEqual(withForm.screeningAssessment.eligibilityConditionIds, [barrier]);
  assert.notEqual(withForm.decision.decision, "DO_NOT_APPLY");
  assert.notEqual(withForm.decision.decision, "APPLY_NOW");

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
  // An unresolved likely knockout (a mandatory years condition the profile does not state) blocks
  // APPLY_NOW even when it is graded MINOR, but is surfaced, never a rejection.
  const { result } = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, {
    matchOverrides: { req_2: { status: "UNKNOWN", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", gapNote: "State how many years of M&E work you have." } },
  });
  assert.deepEqual(result.screeningAssessment.unresolvedRequirementIds, ["req_2"]);
  assert.deepEqual(result.screeningAssessment.unknownReasons, ["FORM_UNAVAILABLE", "CONDITION_UNVERIFIED"]);
  assert.equal(result.screeningAssessment.knockoutChecks.find((check) => check.requirementId === "req_2").outcome, "UNKNOWN");
  assert.equal(result.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.ok(codes(result).includes("SCREENING_UNRESOLVED"));
  // decide() itself: an unresolved or at-risk knockout alone is enough to withhold APPLY_NOW.
  const ready = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE).result;
  const context = { eligibility: ready.eligibility, competitiveness: ready.competitiveness, readiness: ready.readiness, screening: ready.screeningAssessment };
  assert.equal(m.decide(context), "APPLY_NOW");
  assert.equal(m.decide({ ...context, screening: { ...context.screening, unresolvedRequirementIds: ["req_2"] } }), "APPLY_WITH_CONDITIONS");
  assert.equal(m.decide({ ...context, screening: { ...context.screening, riskRequirementIds: ["req_2"], status: "LIKELY_FILTERED" } }), "APPLY_WITH_CONDITIONS");
}
{
  // Form known: a FAIL on a screened requirement -> LIKELY_FILTERED; all PASS -> LIKELY_PASS.
  const pass = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, { applicationForm: { knockoutRequirementIds: ["req_1", "req_2", "req_6"] } }).result;
  assert.equal(pass.screeningAssessment.status, "LIKELY_PASS", "an alternative the posting states passes its own screen");
  assert.deepEqual(ids(pass.screeningAssessment.knockoutChecks), ["req_1", "req_2"]);
  assert.deepEqual(pass.screeningAssessment.eligibilityConditionIds, ["req_6"]);
  assert.deepEqual(pass.screeningAssessment.unknownReasons, []);
  const empty = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, { applicationForm: { knockoutRequirementIds: [] } }).result;
  assert.equal(empty.screeningAssessment.status, "LIKELY_PASS");
  const filtered = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, { applicationForm: { knockoutRequirementIds: ["req_2"] } }).result;
  assert.equal(filtered.screeningAssessment.status, "LIKELY_FILTERED");
  assert.ok(codes(filtered).includes("SCREENING_RISK"));
}

// ===========================================================================
// ACCEPTANCE 3: explicit fulfillment vs compensation.
// - Applied years satisfy a years requirement only where the posting itself
//   accepts them (a stated alternative, or RELEVANT experience): then it is MET.
// - Otherwise strong applied projects can only COMPENSATE: the requirement stays
//   PARTIALLY_MET, the decision avoids an unfair IMPROVE_FIRST, but a compensated
//   MANDATORY gap is never an unconditional APPLY_NOW.
// ===========================================================================
const YEARS_GAP = (experienceType, change = {}) => ({
  requirementOverrides: { req_1: { acceptedAlternatives: [], experience: { minYears: 2, experienceType, domain: "Web applications with React" } } },
  matchOverrides: {
    req_1: {
      status: "PARTIALLY_MET", requirementSpecificStrength: "STRONG", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE", acceptedAlternativeSnippet: null,
      gapNote: "Two professional years are required; lead with the three production applications.", ...change,
    },
  },
});
const NO_PROJECT_ALTERNATIVE = YEARS_GAP("PROFESSIONAL");
{
  // The posting states "or equivalent applied project experience": 0 paid years, 2.5 verified
  // applied years (6 + 24 months) -> explicitly MET, no gap and no compensation needed.
  const { input, result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE);
  const req1 = input.matches.matches[0];
  assert.deepEqual([req1.status, req1.actualWorkYears, req1.equivalentAppliedYears], ["MET", 0, 2.5]);
  assert.equal(result.eligibility.status, "ELIGIBLE");
  assert.deepEqual(result.competitiveness.compensations, []);
  assert.ok(!ids(result.gapAnalysis).includes("req_1"));
  assert.equal(result.readiness.status, "READY_NOW");
  assert.equal(result.decision.decision, "APPLY_NOW");
  assert.deepEqual(ids(result.decision.actionItems), ["req_5"]);
  assert.ok(ids(result.decision.strengths).includes("req_1"));

  // Overlap: also citing a side project inside the internship months (Apr–Jun 2022) adds nothing.
  const overlapping = prepare(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, { matchOverrides: { req_1: { matchedEvidenceIds: ["ev_1", "ev_2", "ev_8"] } } });
  assert.deepEqual([overlapping.matches.matches[0].actualWorkYears, overlapping.matches.matches[0].equivalentAppliedYears], [0, 2.5], "overlapping periods counted once");

  // Missing dates are never assumed: without the "From January 2025 to the present" dates, the
  // projects prove 0 years, so the same MET claim is refused...
  const undatedProjects = { ...ENGLISH_PROJECT_BUILDER_CANDIDATE, providerEvidence: ENGLISH_PROJECT_BUILDER_CANDIDATE.providerEvidence.map((item, index) => (index === 1 ? { ...item, dateText: null } : item)) };
  const refused = m.buildEvidenceMatchingInput({ storedProfile: undatedProjects.storedProfile, jobDescription: ENGLISH_FRONTEND_DEVELOPER.jobDescription, requirementParseResult: parseResult(ENGLISH_FRONTEND_DEVELOPER), language: "en", asOf: TEST_AS_OF });
  const undatedEvidence = m.normalizeProviderEvidence({ evidence: clone(undatedProjects.providerEvidence) }, refused.input.profile, TEST_AS_OF);
  assert.throws(() => m.normalizeProviderMatches({ matches: clone(undatedProjects.providerMatches) }, refused.input.requirements, undatedEvidence.evidence), (error) => error.validationErrorCodes.includes("met_below_min_years"));
  // ...and graded as a compensable gap, 0.5 verified years cannot offset 2: IMPROVE_FIRST.
  const undated = evaluate(ENGLISH_FRONTEND_DEVELOPER, undatedProjects, {
    matchOverrides: { req_1: { status: "PARTIALLY_MET", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE", gapNote: "Add the dates of your project work." } },
  }).result;
  assert.deepEqual(undated.gapAnalysis.find((entry) => entry.requirementId === "req_1").equivalentAppliedYears, 0.5);
  assert.deepEqual(undated.competitiveness.compensations, []);
  assert.equal(undated.decision.decision, "IMPROVE_FIRST");
}
{
  // No alternative, UNSPECIFIED years: the same 2.5 applied years are compensation, not fulfillment.
  // 2.5 x 0.75 (PROVISIONAL credit) = 1.875 >= 75% of 2 -> offset; the requirement stays PARTIALLY_MET.
  const { input, result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, YEARS_GAP("UNSPECIFIED"));
  assert.equal(input.matches.matches[0].status, "PARTIALLY_MET");
  assert.deepEqual(result.competitiveness.compensations.map((c) => [c.requirementId, c.basis, c.effectiveYears, c.evidenceIds]), [["req_1", "APPLIED_EXPERIENCE", 1.875, ["ev_1", "ev_2"]]]);
  assert.match(result.competitiveness.compensations[0].text, /offset, but do not meet/);
  const req1 = result.gapAnalysis.find((entry) => entry.requirementId === "req_1");
  assert.deepEqual([req1.status, req1.compensated, req1.actualWorkYears, req1.equivalentAppliedYears, req1.fulfilledYears], ["PARTIALLY_MET", true, 0, 2.5, 0], "compensation is not fulfillment");
  assert.ok(result.fit.mandatoryCoverage < 1, "fit counts only explicit fulfillment");
  // No unfair automatic rejection...
  assert.deepEqual(result.readiness.criticalGapIds, [], "a compensated CRITICAL gap no longer forces IMPROVE_FIRST");
  assert.notEqual(result.decision.decision, "IMPROVE_FIRST");
  assert.notEqual(result.decision.decision, "DO_NOT_APPLY");
  // ...but no unconditional APPLY_NOW on an unmet mandatory condition.
  assert.deepEqual(result.readiness.compensatedMandatoryGapIds, ["req_1"]);
  assert.equal(result.readiness.status, "NEEDS_TARGETED_PREP");
  assert.equal(result.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.ok(codes(result).includes("GAP_COMPENSATED"));
  assert.match(result.decision.reasons.find((r) => r.code === "GAP_COMPENSATED").text, /^Not met as written/);
  assert.match(result.decision.headline, /do not meet .* as written, but your evidence offsets it/);
  // The likely knockout is still at risk: a screener reads the requirement as written.
  assert.equal(result.screeningAssessment.knockoutChecks.find((check) => check.requirementId === "req_1").outcome, "AT_RISK");
  const item = result.decision.actionItems.find((entry) => entry.requirementId === "req_1");
  assert.equal(item.kind, "FRAME_COMPENSATION", "the remediation is to frame the projects, not to go get 2 years");
  assert.match(item.text, /offset, not met/);
  assert.deepEqual(ids(result.decision.actionItems), ["req_5", "req_1"], "open gaps first, compensated last");

  // Compensation can never be promoted to MET: the contract refuses it.
  const promoted = prepare(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, YEARS_GAP("UNSPECIFIED"));
  Object.assign(promoted.matches.matches[0], { status: "MET", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null });
  const outcome = m.evaluateDecision(promoted);
  assert.equal(outcome.reason, "invalid_matches");
  assert.ok(outcome.errors.some((error) => error.code === "met_below_min_years"));
  // ...and decide() keeps the cap even if readiness and screening were clear.
  const context = { eligibility: result.eligibility, competitiveness: result.competitiveness, readiness: { ...result.readiness, status: "READY_NOW" }, screening: { ...result.screeningAssessment, riskRequirementIds: [] } };
  assert.equal(m.decide(context), "APPLY_WITH_CONDITIONS");
}
{
  // PROFESSIONAL years without an alternative: applied years credited at 0.5 (PROVISIONAL) ->
  // 1.25 of 2, below the 75% share: not offset, IMPROVE_FIRST.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, NO_PROJECT_ALTERNATIVE);
  assert.deepEqual(result.competitiveness.compensations, []);
  assert.deepEqual(result.readiness.criticalGapIds, ["req_1"]);
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
  assert.ok(codes(result).includes("CRITICAL_GAP"));
  assert.equal(result.decision.actionItems[0].requirementId, "req_1");
  assert.equal(result.decision.actionItems[0].kind, "CLOSE_GAP");
}
{
  // RELEVANT experience: the posting itself counts applied years, so MET is explicit fulfillment.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, {
    requirementOverrides: { req_1: { acceptedAlternatives: [], experience: { minYears: 2, experienceType: "RELEVANT", domain: "Web applications with React" } } },
    matchOverrides: { req_1: { acceptedAlternativeSnippet: null } },
  });
  assert.ok(!ids(result.gapAnalysis).includes("req_1"));
  assert.deepEqual(result.competitiveness.compensations, []);
  assert.equal(result.decision.decision, "APPLY_NOW");
}
{
  // Compensation needs strong proof: the same years graded WEAK are not an offset.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, YEARS_GAP("UNSPECIFIED", { requirementSpecificStrength: "WEAK" }));
  assert.deepEqual(result.competitiveness.compensations, []);
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
}
{
  // Too few applied years (a 6-month internship, Feb–Jul 2026, against 2 years) is not an offset either.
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
  const req2 = result.gapAnalysis.find((entry) => entry.requirementId === "req_2");
  assert.deepEqual([req2.actualWorkYears, req2.equivalentAppliedYears, req2.fulfilledYears], [0, 0.5, 0]);
  // Graduation project + internship are transferable evidence, and real strengths.
  assert.ok(result.competitiveness.transferabilityNotes.some((n) => n.requirementId === "req_3" && n.basis === "APPLIED_PROJECT"));
  assert.ok(ids(result.decision.strengths).includes("req_3"));
  assert.match(result.decision.headline, /[؀-ۿ]/);
}
{
  // Arabic: 19 verified work months (حزيران 2025 – حتى الآن) + a 3-month internship against 2 years
  // (COMPENSABLE, MINOR): 1.5833 + 0.25 x 0.75 = 1.7708 >= 1.5 -> offset, still not met.
  const { result } = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE);
  assert.deepEqual(result.competitiveness.compensations.map((c) => [c.requirementId, c.basis, c.effectiveYears]), [["req_2", "APPLIED_EXPERIENCE", 1.7708]]);
  assert.match(result.competitiveness.compensations[0].text, /[؀-ۿ]/);
  assert.deepEqual(result.readiness.compensatedMandatoryGapIds, ["req_2"]);
  assert.equal(result.gapAnalysis.find((entry) => entry.requirementId === "req_2").fulfilledYears, 1.5833);
  assert.equal(result.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.match(result.competitiveness.compensations[0].text, /تعوّض جزئياً نقص سنوات الخبرة/, "work years below the minimum keep the years wording");
}
{
  // Experience gap causes: the underlying reason a years requirement is short, read from the
  // cited evidence (tier, verified period, verbatim excerpt) and never from the AI's gapNote.
  const causeOf = (result, id) => result.gapAnalysis.find((entry) => entry.requirementId === id).gapCause;
  const actionCauseOf = (result, id) => result.decision.actionItems.find((item) => item.requirementId === id).gapCause;

  // WORK_DOMAIN_NOT_NAMED: the same 19 verified work months (1.5833 years) against a 1-year
  // minimum. The years are covered, so the cause is the domain missing from the work entry,
  // and nothing may claim the years are unmet (live E2E: 1.8333 of 1 years read as "not met").
  const oneYear = { requirementOverrides: { req_2: { experience: { minYears: 1, experienceType: "UNSPECIFIED", domain: "المحاسبة" } } } };
  const ar = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, oneYear).result;
  assert.deepEqual(ar.competitiveness.compensations.map((c) => [c.requirementId, c.basis, c.effectiveYears]), [["req_2", "APPLIED_EXPERIENCE", 1.7708]]);
  assert.deepEqual([causeOf(ar, "req_2").code, causeOf(ar, "req_2").evidenceIds], ["WORK_DOMAIN_NOT_NAMED", ["ev_1"]], "only the cited work entry");
  assert.deepEqual(actionCauseOf(ar, "req_2"), causeOf(ar, "req_2"), "the action item carries the same cause");
  assert.match(causeOf(ar, "req_2").text, /يغطي الحد الأدنى من سنة واحدة/);
  assert.match(causeOf(ar, "req_2").text, /\(1\.6 سنة\)/);
  assert.match(causeOf(ar, "req_2").text, /لا تذكر «المحاسبة» صراحةً/);
  const arText = ar.competitiveness.compensations[0].text;
  assert.ok(arText.startsWith(causeOf(ar, "req_2").text), "the compensation explains the cause first");
  assert.doesNotMatch(arText, /نقص سنوات الخبرة|غير مستوفى/);

  const en = evaluate({ ...ARABIC_ACCOUNTANT, language: "en" }, ARABIC_ACCOUNTANT_CANDIDATE, oneYear).result;
  assert.equal(causeOf(en, "req_2").code, "WORK_DOMAIN_NOT_NAMED");
  assert.match(causeOf(en, "req_2").text, /covers the 1-year minimum/);
  assert.match(causeOf(en, "req_2").text, /\(1\.6 years\)/);
  assert.match(causeOf(en, "req_2").text, /doesn't name “المحاسبة” explicitly/);
  assert.doesNotMatch(en.competitiveness.compensations[0].text, /do not meet|credited for compensation/);

  // The domain is always quoted: "Your React applications projects" can never be produced.
  const react = { requirementOverrides: { req_2: { experience: { minYears: 1, experienceType: "UNSPECIFIED", domain: "React applications" } } } };
  const reactResult = evaluate({ ...ARABIC_ACCOUNTANT, language: "en" }, ARABIC_ACCOUNTANT_CANDIDATE, react).result;
  const reactText = reactResult.competitiveness.compensations[0].text;
  assert.match(reactText, /doesn't name “React applications” explicitly\. If that role really involved “React applications”, say so in its description\. Your cited projects back it up; point to them in your application\./);
  assert.doesNotMatch(reactText, /React applications projects/);
  for (const text of [reactText, causeOf(reactResult, "req_2").text]) assert.doesNotMatch(text, /\b\w+ applications projects\b/);

  // A work excerpt that does name the domain shows no cause: the gapNote stands alone and the
  // compensation keeps the years wording.
  const named = { requirementOverrides: { req_2: { experience: { minYears: 1, experienceType: "UNSPECIFIED", domain: "محاسبة" } } } };
  const namedResult = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, named).result;
  assert.equal(causeOf(namedResult, "req_2"), undefined);
  assert.equal("gapCause" in namedResult.decision.actionItems.find((item) => item.requirementId === "req_2"), false, "absent, not null");
  assert.match(namedResult.competitiveness.compensations[0].text, /تعوّض جزئياً نقص سنوات الخبرة/);

  // No domain named by the posting: generic wording, still no contradiction.
  const noDomain = { requirementOverrides: { req_2: { experience: { minYears: 1, experienceType: "UNSPECIFIED", domain: null } } } };
  const generic = evaluate({ ...ARABIC_ACCOUNTANT, language: "en" }, ARABIC_ACCOUNTANT_CANDIDATE, noDomain).result;
  assert.equal(causeOf(generic, "req_2").code, "WORK_DOMAIN_NOT_NAMED");
  assert.match(causeOf(generic, "req_2").text, /doesn't show this work was in the area the posting asks for/);
  assert.doesNotMatch(generic.competitiveness.compensations[0].text, /do not meet/);
}
{
  // WORK_TOO_SHORT: the cited work is dated and its verified years are below the minimum (1.6 of 2).
  const ar = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE).result;
  const cause = ar.gapAnalysis.find((entry) => entry.requirementId === "req_2").gapCause;
  assert.deepEqual([cause.code, cause.evidenceIds], ["WORK_TOO_SHORT", ["ev_1"]]);
  assert.match(cause.text, /يُظهر 1\.6 من سنتين/);
  const en = evaluate({ ...ARABIC_ACCOUNTANT, language: "en" }, ARABIC_ACCOUNTANT_CANDIDATE).result;
  assert.match(en.gapAnalysis.find((entry) => entry.requirementId === "req_2").gapCause.text, /Your dated work history shows 1\.6 of the 2 years required by “/);
  assert.match(en.competitiveness.compensations[0].text, /offset, but do not meet, the formal years required/);
}
{
  // WORK_UNDATED: a cited work entry states no dates, so it proves 0 years. That is the cause,
  // even though another (dated) work entry is cited too; only the undated entry is named.
  const withUndated = { matchOverrides: { req_2: { matchedEvidenceIds: ["ev_1", "ev_2", "ev_3"] } } };
  for (const language of ["ar", "en"]) {
    const result = evaluate({ ...ARABIC_ACCOUNTANT, language }, ARABIC_ACCOUNTANT_CANDIDATE, withUndated).result;
    const cause = result.gapAnalysis.find((entry) => entry.requirementId === "req_2").gapCause;
    assert.deepEqual([cause.code, cause.evidenceIds], ["WORK_UNDATED", ["ev_2"]], language);
    assert.match(cause.text, language === "ar" ? /بلا تاريخ بداية ونهاية.*\(1\.6 من سنتين موثّقة\)/ : /has no start and end dates.*\(1\.6 of the 2 required years are verified\)\. Add the dates to that entry\./);
  }
}
{
  // APPLIED_ONLY: only projects are cited for a professional years requirement.
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, YEARS_GAP("UNSPECIFIED"));
  const cause = result.gapAnalysis.find((entry) => entry.requirementId === "req_1").gapCause;
  assert.deepEqual([cause.code, cause.evidenceIds], ["APPLIED_ONLY", ["ev_1", "ev_2"]]);
  assert.match(cause.text, /only through projects or hands-on practice \(2\.5 years\), not through paid or formal work\./);
  const arResult = evaluate({ ...ENGLISH_FRONTEND_DEVELOPER, language: "ar" }, ENGLISH_PROJECT_BUILDER_CANDIDATE, YEARS_GAP("UNSPECIFIED")).result;
  assert.match(arResult.gapAnalysis.find((entry) => entry.requirementId === "req_1").gapCause.text, /من خلال المشاريع أو الممارسة التطبيقية فقط \(2\.5 سنة\)/);
}
{
  // Requirements without years, MET, MISSING, and UNKNOWN entries never carry a cause, and a
  // forged cause is a grounding violation.
  const input = prepare(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE);
  const outcome = m.evaluateDecision(input);
  for (const entry of outcome.result.gapAnalysis.filter((item) => item.requirementId !== "req_2")) assert.equal(entry.gapCause, undefined, entry.requirementId);
  const forged = clone(outcome.result);
  forged.gapAnalysis.find((entry) => entry.requirementId === "req_2").gapCause.code = "APPLIED_ONLY";
  assert.deepEqual(m.findGroundingViolations(forged, input.requirementParseResult.requirements, input.evidence.evidence, input.matches.matches), ["gapCause:req_2"]);
  const invented = clone(outcome.result);
  invented.gapAnalysis.find((entry) => entry.requirementId === "req_4").gapCause = { code: "WORK_TOO_SHORT", evidenceIds: [], text: "x" };
  assert.deepEqual(m.findGroundingViolations(invented, input.requirementParseResult.requirements, input.evidence.evidence, input.matches.matches), ["gapCause:req_4"]);
}
{
  // Cycle 3 re-verifies the years itself: a payload whose years disagree with the cited
  // evidence periods is rejected, as is a forged period or a shifted asOf.
  const tamper = (mutate, reason, code) => {
    const input = prepare(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE);
    mutate(input);
    const outcome = m.evaluateDecision(input);
    assert.equal(outcome.reason, reason, code);
    assert.ok(outcome.errors.some((error) => error.code === code), JSON.stringify(outcome.errors));
  };
  tamper((i) => (i.matches.matches[0].equivalentAppliedYears = 3), "invalid_matches", "years_mismatch");
  tamper((i) => (i.matches.matches[0].actualWorkYears = 2), "invalid_matches", "years_mismatch");
  tamper((i) => (i.evidence.evidence[1].period = { start: "2020-01", end: "2026-12", months: 84 }), "invalid_evidence", "period_mismatch");
  tamper((i) => (i.evidence.evidence[1].dateText = { start: "January 2020", end: "the present" }), "invalid_evidence", "date_text_not_in_excerpt");
  tamper((i) => (i.evidence.asOf = "2030-12"), "invalid_evidence", "period_mismatch");
  // The grounding self-check recomputes years independently of the contract validation.
  const { input, result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE);
  const forged = clone(input.matches.matches); forged[0].equivalentAppliedYears = 4;
  assert.ok(m.findGroundingViolations(result, input.requirementParseResult.requirements, input.evidence.evidence, forged).includes("years:req_1"));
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
  // Still PARTIALLY_MET: a mandatory degree not met as written caps the decision and stays a screening risk.
  assert.equal(result.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.equal(result.screeningAssessment.knockoutChecks.find((check) => check.requirementId === "req_2").outcome, "AT_RISK");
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
        const empty = { requirementSpecificStrength: "NONE", acceptedAlternativeSnippet: null };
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
          rationale: "Related evidence.",
          gapNote: "Describe the specific scope.",
        };
      }),
    };
    if (!substantiated) {
      candidate.providerEvidence = [{ sourceField: "skills", tier, sourceExcerpt: "Survey data collection", dateText: null }];
    } else {
      const field = tier === "DIRECT_WORK" ? "experience_summary" : "professional_summary";
      candidate.storedProfile[field] = narrative;
      candidate.providerEvidence = [{ sourceField: field === "experience_summary" ? "experienceSummary" : "professionalSummary", tier, sourceExcerpt: narrative, dateText: null }];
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
  // Weights 7,9,7,6,2 = 31. Fulfillment: 1, 2 verified work years / 3 = 0.6667 (the volunteering
  // overlaps the job and adds nothing; no compensation credit in Fit), 1, 0.5, 1 -> 25 / 31.
  assert.equal(result.fit.score, 81);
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
  // The missing years are also a likely knockout: surfaced as a screening risk, not a rejection.
  assert.deepEqual(codes(result), ["CONDITION_UNRESOLVED", "CRITICAL_GAP", "HIGH_GAP_LOAD", "LOW_FIT", "SCREENING_RISK"]);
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
  reject((i) => (i.profile.languages = "English"), "invalid_profile", "wrong_type");
  {
    // languages is optional: a profile read before languages were evidence still evaluates.
    const legacy = base();
    delete legacy.profile.languages;
    assert.equal(m.evaluateDecision(legacy).ok, true, "a profile without languages is accepted");
  }
  reject((i) => (i.evidence.evidence[0].sourceExcerpt = "Ten years at the UN"), "invalid_evidence", "excerpt_not_in_source_field");
  reject((i) => (i.evidence.evidence[6].isSubstantiated = true), "invalid_evidence", "substantiation_mismatch");
  // MET backed only by a claim is rejected, so claims can never reach APPLY_NOW through a MET.
  reject((i) => (i.matches.matches[2].matchedEvidenceIds = ["ev_7"]), "invalid_matches", "met_without_substantiated_evidence");
  reject((i) => (i.matches.matches[0].requirementId = "req_99"), "invalid_matches", "unknown_requirement_id");
  reject((i) => i.matches.matches.pop(), "invalid_matches", "requirement_not_matched");
  reject((i) => (i.matches.matches[1].matchedEvidenceIds = ["ev_42"]), "invalid_matches", "unknown_evidence_id");
  reject((i) => Object.assign(i.matches.matches[6], { status: "NOT_APPLICABLE", matchedEvidenceIds: [], gapNote: null }), "invalid_matches", "disqualifier_not_applicable");
  reject((i) => Object.assign(i.matches.matches[0], { status: "MISSING", matchedEvidenceIds: [], gapNote: null }), "invalid_matches", "gap_note_required");
  reject((i) => (i.matches.matches[1].actualWorkYears = 2), "invalid_matches", "years_mismatch");
  reject((i) => (i.evidence.evidence[0].period.months = 120), "invalid_evidence", "period_mismatch");
  reject((i) => delete i.evidence.asOf, "invalid_evidence", "missing_field");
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
  for (const name of ["evaluationDecisionCore.ts", "evaluationDecisionContract.ts", "evidencePeriods.ts", "evidenceMatchingContract.ts"]) {
    const source = await readFile(path.join(SHARED, name), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const banned of [/\bfetch\s*\(/, /openai/i, /supabase/i, /Date\.now|new Date/, /Math\.random/, /\bawait\b|\basync\b|Promise/, /Deno\./, /setTimeout|setInterval/]) {
      assert.doesNotMatch(code, banned, `${name} must stay pure: ${banned}`);
    }
    // Imports stay inside the deterministic contracts.
    for (const [, specifier] of code.matchAll(/from\s+"([^"]+)"/g)) {
      assert.ok(["./jobRequirementContract.ts", "./evidencePeriods.ts", "./evidenceMatchingContract.ts", "./evaluationDecisionContract.ts"].includes(specifier), `${name} imports ${specifier}`);
    }
  }
}
{
  // Policy is a single frozen-shape object; thresholds are ordered sensibly.
  const policy = m.EVALUATION_POLICY;
  assert.ok(policy.fitBandMin.HIGH > policy.fitBandMin.MODERATE);
  assert.ok(policy.competitivenessBandMin.STRONG > policy.competitivenessBandMin.COMPETITIVE && policy.competitivenessBandMin.COMPETITIVE > policy.competitivenessBandMin.DEVELOPING);
  assert.ok(policy.severityLoad.CRITICAL > policy.severityLoad.MODERATE && policy.severityLoad.MODERATE > policy.severityLoad.MINOR);
  assert.ok(policy.compensationYearsCredit.PROFESSIONAL < policy.compensationYearsCredit.UNSPECIFIED && policy.compensationYearsCredit.UNSPECIFIED <= policy.compensationYearsCredit.RELEVANT);
  // Every number is tagged PROVISIONAL pending calibration, and the list is complete.
  assert.equal(policy.calibrationStatus, "PROVISIONAL");
  const meta = new Set(["version", "calibrationStatus", "provisionalKeys", "naturalProofTiers"]);
  assert.deepEqual([...policy.provisionalKeys].sort(), Object.keys(policy).filter((key) => !meta.has(key)).sort());
  assert.ok(!("equivalentYearsCredit" in policy) && !("postingAlternativeYearsCredit" in policy), "no policy knob can grant fulfillment");
}

// ===========================================================================
// Flexible experience compensation (policy v2): no fixed 75% share. The
// tolerated shortfall depends on what the posting says: priority, scale
// (absolute floor / cap in years), and a stated accepted alternative.
// ===========================================================================
{
  const policy = m.EVALUATION_POLICY;
  assert.ok(!("compensationMinYearsShare" in policy), "the fixed 75% share is gone");
  assert.notEqual(policy.version, "evaluation-policy.v1-draft", "a policy change is a new version (new idempotent runs)");
  const entry = ({ priority = "MANDATORY", minYears, work, applied = 0, alternatives = [], experienceType = "PROFESSIONAL" }) => ({
    requirement: { priority, experience: { minYears, experienceType, domain: null }, acceptedAlternatives: alternatives },
    match: { actualWorkYears: work, equivalentAppliedYears: applied, acceptedAlternativeSnippet: null },
    cited: [],
  });
  // Scale cap: 8 of 10 years is 80% (offset under the old rule) but still 2 years short.
  assert.deepEqual(m.compensationTolerance(entry({ minYears: 10, work: 8 })), { shortfallYears: 2, allowedShortfallYears: 1.5, postingStatesAlternative: false });
  // Priority: the same 0.75-year shortfall of 2 years is too much for MANDATORY / PREFERRED, fine for NICE_TO_HAVE.
  assert.equal(m.compensationTolerance(entry({ minYears: 2, work: 1.25 })).allowedShortfallYears, 0.4);
  assert.equal(m.compensationTolerance(entry({ priority: "PREFERRED", minYears: 2, work: 1.25 })).allowedShortfallYears, 0.7);
  assert.equal(m.compensationTolerance(entry({ priority: "NICE_TO_HAVE", minYears: 2, work: 1.25 })).allowedShortfallYears, 1);
  // Floor: a few months short of a 1-year requirement is tolerated (0.2 x 1 < 0.25).
  assert.equal(m.compensationTolerance(entry({ minYears: 1, work: 0.75 })).allowedShortfallYears, 0.25);
  // The posting's own stated alternative ("or equivalent") widens the share, even when the match does not cite it.
  const stated = m.compensationTolerance(entry({ minYears: 2, work: 1.25, alternatives: [{ kind: "EQUIVALENT_EXPERIENCE", sourceSnippet: "or equivalent" }] }));
  assert.deepEqual(stated, { shortfallYears: 0.75, allowedShortfallYears: 0.7, postingStatesAlternative: true });
  // Barriers are never compensated, so they have no tolerance.
  assert.equal(m.compensationTolerance(entry({ priority: "DISQUALIFIER", minYears: 2, work: 1 })), null);

  // End to end: PROFESSIONAL years, 1.25 of 2 credited. MANDATORY: not offset (IMPROVE_FIRST, as before);
  // the same gap on a NICE_TO_HAVE requirement is offset and says how far short it is.
  const niceToHave = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, {
    requirementOverrides: { req_1: { ...NO_PROJECT_ALTERNATIVE.requirementOverrides.req_1, priority: "NICE_TO_HAVE", weight: 4 } },
    matchOverrides: { req_1: { ...NO_PROJECT_ALTERNATIVE.matchOverrides.req_1, gapSeverity: "MINOR" } },
  }).result;
  const offset = niceToHave.competitiveness.compensations.find((c) => c.requirementId === "req_1");
  assert.deepEqual(offset.tolerance, { shortfallYears: 0.75, allowedShortfallYears: 1, postingStatesAlternative: false });
  const mandatory = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, NO_PROJECT_ALTERNATIVE).result;
  assert.deepEqual(mandatory.competitiveness.compensations, []);

  // Every compensation of a years requirement records its tolerance; the grounding check refuses one that exceeds it.
  const { input, result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, YEARS_GAP("UNSPECIFIED"));
  assert.deepEqual(result.competitiveness.compensations[0].tolerance, { shortfallYears: 0.125, allowedShortfallYears: 0.4, postingStatesAlternative: false });
  const forged = clone(result);
  forged.competitiveness.compensations[0].tolerance.shortfallYears = 0.9;
  assert.ok(m.findGroundingViolations(forged, input.requirementParseResult.requirements, input.evidence.evidence, input.matches.matches).includes("compensation:req_1:tolerance"));
}

// ===========================================================================
// Gap cause vs. defensibility vs. learnability, and time-to-close vs. the
// application window. The window never changes the decision code.
// ===========================================================================
{
  const closureOf = (result, id) => result.gapAnalysis.find((entry) => entry.requirementId === id).closure;
  const summary = (closure) => [closure.defensibility, closure.path, closure.learnable, closure.estimatedDays, closure.windowFit];

  // Fresh graduate (no window): every gap is classified, nothing compared to a window.
  const open = evaluate(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE).result;
  assert.deepEqual(open.applicationWindow, { daysRemaining: null, notCloseableInWindowIds: [], decisiveGapIds: [], effect: "NONE" });
  // Years: graded COMPENSABLE with real proof, so arguable, but only time in a role closes it.
  assert.deepEqual(summary(closureOf(open, "req_2")), ["ARGUABLE", "EXPERIENCE_TIME", false, { min: 730, max: 730 }, "NO_WINDOW"]);
  assert.match(closureOf(open, "req_2").text, /لا يسدّها التعلّم/);
  // CPA certificate: learnable, but only by obtaining it.
  assert.deepEqual(summary(closureOf(open, "req_4")), ["NOT_DEFENSIBLE", "CREDENTIAL", true, { min: 30, max: 180 }, "NO_WINDOW"]);
  // A skill gap graded MODERATE: learnable in weeks.
  assert.deepEqual(summary(closureOf(open, "req_5")), ["NOT_DEFENSIBLE", "SKILL_BUILDING", true, { min: 21, max: 60 }, "NO_WINDOW"]);
  for (const item of open.decision.actionItems) assert.deepEqual(item.closure, closureOf(open, item.requirementId), "action items carry the same closure");
  // The cause stays separate: closure never replaces gapCause.
  assert.equal(closureOf(open, "req_2").text.includes("gapCause"), false);

  // Same profile, 30 days left: the years gap cannot close in time, the others can (tightly).
  const windowed = evaluate(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE, { applicationWindowDays: 30 }).result;
  assert.equal(windowed.decision.decision, open.decision.decision, "already IMPROVE_FIRST: the window adds no new effect");
  // req_2 is MANDATORY and out of reach, but ARGUABLE (compensable proof): capped, not forced.
  assert.deepEqual(windowed.applicationWindow, { daysRemaining: 30, notCloseableInWindowIds: ["req_2"], decisiveGapIds: ["req_2"], effect: "CAPPED_AT_CONDITIONS" });
  assert.equal(closureOf(windowed, "req_2").windowFit, "EXCEEDS_WINDOW");
  assert.equal(closureOf(windowed, "req_4").windowFit, "TIGHT");
  assert.equal(closureOf(windowed, "req_5").windowFit, "TIGHT");
  assert.match(closureOf(windowed, "req_2").text, /يتجاوز 30 يوماً المتبقية للتقديم/);
  assert.ok(codes(windowed).includes("NOT_CLOSEABLE_IN_WINDOW"));
  assert.deepEqual(windowed.decision.reasons.find((r) => r.code === "NOT_CLOSEABLE_IN_WINDOW").requirementIds, ["req_2"]);
  assert.match(windowed.decision.headline, /خلال 30 يوماً المتبقية للتقديم/, "IMPROVE_FIRST says honestly that the gap can't close in time");

  // English, 45 days: the switcher's missing 3 years are already NON_BRIDGEABLE (not repeated as a reason),
  // but the headline still says the posting is a longer-term target.
  const switcher = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, { applicationWindowDays: 45 }).result;
  assert.equal(switcher.decision.decision, "IMPROVE_FIRST");
  assert.deepEqual(switcher.applicationWindow.notCloseableInWindowIds, ["req_2"]);
  assert.ok(!codes(switcher).includes("NOT_CLOSEABLE_IN_WINDOW"));
  assert.match(switcher.decision.headline, /can't realistically be closed in the 45 days left to apply/);
  assert.match(closureOf(switcher, "req_2").text, /^Nothing in your profile argues for this yet\. Study can't close this: it needs about 3 more years of verified work \(1095 days\)\. That does not fit the 45 days left to apply\.$/);
  // An unstated condition is a profile update, not a skill: closeable in days, if it is true.
  assert.deepEqual(summary(closureOf(switcher, "req_7")), ["NOT_DEFENSIBLE", "PROFILE_UPDATE", false, { min: 0, max: 2 }, "WITHIN_WINDOW"]);
  // Not stated is unconfirmed, not a proven gap: the text says so instead of "nothing argues for it".
  assert.match(closureOf(switcher, "req_7").text, /^Your profile doesn't say either way: this is unconfirmed, not a proven gap\. If it is true, stating it/);

  // A compensated gap is defensible and never a window blocker, even when time alone could not close it.
  const compensated = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, { applicationWindowDays: 30 }).result;
  assert.equal(closureOf(compensated, "req_2").defensibility, "DEFENSIBLE");
  assert.deepEqual(compensated.applicationWindow.notCloseableInWindowIds, []);
  assert.equal(closureOf(compensated, "req_3").defensibility, "ARGUABLE", "TRANSFERABLE with proof, below the policy");

  // A proven-missing barrier cannot be closed or defended.
  const barrier = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE, { matchOverrides: { req_7: RESIDENCY.en.missing } }).result;
  assert.deepEqual(summary(closureOf(barrier, "req_7")), ["NOT_DEFENSIBLE", "NOT_CLOSEABLE", false, null, "NOT_CLOSEABLE"]);

  // Boundaries: max <= window fits, min <= window is tight.
  assert.equal(closureOf(evaluate(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE, { applicationWindowDays: 60 }).result, "req_5").windowFit, "WITHIN_WINDOW");
  assert.equal(closureOf(evaluate(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE, { applicationWindowDays: 21 }).result, "req_5").windowFit, "TIGHT");
  assert.equal(closureOf(evaluate(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE, { applicationWindowDays: 20 }).result, "req_5").windowFit, "EXCEEDS_WINDOW");

  // The window is validated: whole days, 0..365.
  for (const [value, code] of [[-1, "out_of_range"], [366, "out_of_range"], [1.5, "wrong_type"], ["30", "wrong_type"]]) {
    const outcome = m.evaluateDecision({ ...prepare(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE), applicationWindowDays: value });
    assert.deepEqual([outcome.ok, outcome.reason, outcome.errors], [false, "invalid_application_window", [{ path: "applicationWindowDays", code }]], String(value));
  }
  assert.equal(m.evaluateDecision({ ...prepare(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE), applicationWindowDays: 0 }).ok, true);

  // A forged closure or window list is a grounding violation.
  const input = prepare(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE, { applicationWindowDays: 30 });
  const violationsOf = (change) => {
    const result = clone(m.evaluateDecision(input).result);
    change(result);
    return m.findGroundingViolations(result, input.requirementParseResult.requirements, input.evidence.evidence, input.matches.matches);
  };
  assert.ok(violationsOf((r) => { r.gapAnalysis.find((e) => e.requirementId === "req_2").closure.windowFit = "WITHIN_WINDOW"; }).includes("closure:req_2"));
  assert.ok(violationsOf((r) => { r.decision.actionItems[0].closure.learnable = true; }).some((v) => v.startsWith("closure:")));
  assert.ok(violationsOf((r) => { r.applicationWindow.notCloseableInWindowIds.push("req_1"); }).includes("applicationWindow:req_1"));
}

// ===========================================================================
// Gap-closure feasibility in the decision. Only with a window, only MANDATORY
// gaps: out of reach + NOT_DEFENSIBLE -> IMPROVE_FIRST; out of reach + ARGUABLE
// -> at most APPLY_WITH_CONDITIONS. Never DO_NOT_APPLY; no window = unchanged.
// ===========================================================================
{
  // English M&E officer: 2 of 3 required years (MANDATORY, MODERATE, nothing argues for it).
  const none = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE).result;
  const roomy = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE, { applicationWindowDays: 365 }).result;
  const short = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE, { applicationWindowDays: 30 }).result;
  assert.equal(none.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.deepEqual([roomy.applicationWindow.effect, roomy.decision.decision], ["NONE", "APPLY_WITH_CONDITIONS"], "the year fits in 365 days: unchanged");
  assert.deepEqual(short.applicationWindow, { daysRemaining: 30, notCloseableInWindowIds: ["req_2"], decisiveGapIds: ["req_2"], effect: "IMPROVE_FIRST" });
  assert.equal(short.decision.decision, "IMPROVE_FIRST");
  assert.match(short.decision.headline, /can't realistically be closed in the 30 days left to apply/);
  assert.ok(codes(short).includes("NOT_CLOSEABLE_IN_WINDOW"));
  // Every other dimension is untouched: the window acts on the decision only.
  for (const key of ["eligibility", "fit", "competitiveness", "readiness", "screeningAssessment"]) assert.deepEqual(short[key], none[key], key);

  // A learnable skill gap (Arabic accountant, accounting system graded MODERATE + BRIDGEABLE: 21–60 days).
  const skill = { matchOverrides: { req_3: { gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE" } } };
  const fits = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, { ...skill, applicationWindowDays: 90 }).result;
  const tooLate = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, { ...skill, applicationWindowDays: 14 }).result;
  assert.deepEqual([fits.applicationWindow.effect, fits.decision.decision], ["NONE", "APPLY_WITH_CONDITIONS"]);
  assert.deepEqual([tooLate.applicationWindow.decisiveGapIds, tooLate.applicationWindow.effect, tooLate.decision.decision], [["req_3"], "IMPROVE_FIRST", "IMPROVE_FIRST"]);
  // The same gap graded TRANSFERABLE with real proof is ARGUABLE: capped, not forced to IMPROVE_FIRST.
  const arguable = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, { matchOverrides: { req_3: { gapSeverity: "MODERATE" } }, applicationWindowDays: 14 }).result;
  assert.deepEqual([arguable.applicationWindow.effect, arguable.decision.decision], ["CAPPED_AT_CONDITIONS", "APPLY_WITH_CONDITIONS"]);

  // A PREFERRED gap out of reach is reported but never decisive.
  const preferred = evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, {
    requirementOverrides: { req_3: { priority: "PREFERRED", weight: 5 } },
    matchOverrides: { req_3: { gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE" } },
    applicationWindowDays: 14,
  }).result;
  assert.deepEqual([preferred.applicationWindow.notCloseableInWindowIds, preferred.applicationWindow.effect], [["req_3"], "NONE"]);

  // decide(): the cap removes APPLY_NOW; IMPROVE_FIRST wins; a barrier still decides DO_NOT_APPLY first.
  const strong = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE).result;
  const ctx = { eligibility: strong.eligibility, competitiveness: strong.competitiveness, readiness: strong.readiness, screening: strong.screeningAssessment };
  const windowOf = (effect) => ({ daysRemaining: 10, notCloseableInWindowIds: ["req_2"], decisiveGapIds: ["req_2"], effect });
  assert.equal(m.decide(ctx), "APPLY_NOW");
  assert.equal(m.decide({ ...ctx, applicationWindow: windowOf("NONE") }), "APPLY_NOW");
  assert.equal(m.decide({ ...ctx, applicationWindow: windowOf("CAPPED_AT_CONDITIONS") }), "APPLY_WITH_CONDITIONS");
  assert.equal(m.decide({ ...ctx, applicationWindow: windowOf("IMPROVE_FIRST") }), "IMPROVE_FIRST");
  assert.equal(m.decide({ ...ctx, eligibility: { ...ctx.eligibility, status: "INELIGIBLE" }, applicationWindow: windowOf("IMPROVE_FIRST") }), "DO_NOT_APPLY");

  // The effect is re-derived by the grounding check: it cannot be softened.
  const input = prepare(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE, { applicationWindowDays: 30 });
  const forged = clone(m.evaluateDecision(input).result);
  forged.applicationWindow.effect = "NONE";
  assert.ok(m.findGroundingViolations(forged, input.requirementParseResult.requirements, input.evidence.evidence, input.matches.matches).includes("applicationWindow:assessment"));
}

// ---------------------------------------------------------------------------
// Phase 1 calibration: closure mapping, evidence-aware wording, counts,
// unknown vs. gap, and posting details kept out of every assessment.
// ---------------------------------------------------------------------------
{
  const closureOf = (result, id) => result.gapAnalysis.find((entry) => entry.requirementId === id).closure;
  const summary = (closure) => [closure.defensibility, closure.path, closure.learnable, closure.estimatedDays, closure.windowFit];

  // NON_BRIDGEABLE on a skill or tool means "not with short effort", never "unlearnable":
  // still SKILL_BUILDING, on the next slower estimate (MINOR -> the MODERATE range).
  const slowSkill = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, {
    matchOverrides: { req_5: { gapResolution: "NON_BRIDGEABLE" } },
  }).result;
  assert.deepEqual(summary(closureOf(slowSkill, "req_5")), ["NOT_DEFENSIBLE", "SKILL_BUILDING", true, { min: 21, max: 60 }, "NO_WINDOW"]);
  assert.match(closureOf(slowSkill, "req_5").text, /^Nothing in your profile argues for this yet\. Learnable, but not with short effort: about 21–60 days/);
  const bridgeable = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE).result;
  assert.deepEqual(summary(closureOf(bridgeable, "req_5")), ["NOT_DEFENSIBLE", "SKILL_BUILDING", true, { min: 7, max: 21 }, "NO_WINDOW"]);
  assert.match(closureOf(bridgeable, "req_5").text, /Learnable: about 7–21 days/);
  // The NON_BRIDGEABLE reason now says what Cycle 2 judged, not that learning can't close it.
  const slowReason = slowSkill.decision.reasons.find((reason) => reason.code === "NON_BRIDGEABLE_GAP");
  if (slowReason) assert.match(slowReason.text, /^Gaps that short, targeted effort won't close before applying: /);
  // With a window, the slow estimate is compared, not treated as never closeable.
  const slowWindowed = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, {
    matchOverrides: { req_5: { gapResolution: "NON_BRIDGEABLE" } },
    applicationWindowDays: 90,
  }).result;
  assert.equal(closureOf(slowWindowed, "req_5").windowFit, "WITHIN_WINDOW");

  // A personal circumstance stays not closeable whatever Cycle 2 graded: it is stated, never learned.
  const located = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, {
    requirementOverrides: { req_5: { category: "location" } },
  }).result;
  assert.deepEqual(summary(closureOf(located, "req_5")), ["NOT_DEFENSIBLE", "NOT_CLOSEABLE", false, null, "NOT_CLOSEABLE"]);
  assert.match(closureOf(located, "req_5").text, /personal circumstance or a fixed condition, not something learning closes\.$/);

  // Cited but only claimed: the text names the claim instead of saying nothing argues for it.
  const claimed = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE).result;
  assert.match(closureOf(claimed, "req_5").text, /^Your profile mentions this, but doesn't show it in use yet\. If you have used it, describing a real example in your profile closes this quickly \(within about 2 days\)\.$/);
  const claimedAr = evaluate(ARABIC_ACCOUNTANT, ARABIC_CLAIMED_ONLY_CANDIDATE).result;
  for (const entry of claimedAr.gapAnalysis.filter((item) => item.status !== "UNKNOWN" && item.linkedEvidenceIds.length)) {
    assert.doesNotMatch(entry.closure.text, /^لا شيء في ملفك يدعم/, `${entry.requirementId}: cited evidence is never described as nothing`);
  }

  // Counts agree in number: "1 more year", "1 day left".
  const oneYear = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, {
    requirementOverrides: { req_2: { experience: { minYears: 1, experienceType: "PROFESSIONAL", domain: "M&E on donor-funded projects" } } },
    applicationWindowDays: 1,
  }).result;
  assert.match(closureOf(oneYear, "req_2").text, /it needs about 1 more year of verified work \(365 days\)\. That does not fit the 1 day left to apply\.$/);
  assert.doesNotMatch(JSON.stringify(oneYear), /\b1 (years|days)\b|\(s\)/);

  // Unknown is not a gap: the IMPROVE_FIRST headline counts details to confirm apart from gaps.
  const split = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE).result;
  assert.equal(split.decision.decision, "IMPROVE_FIRST");
  const open = split.decision.actionItems.filter((item) => item.priority !== "DISQUALIFIER" && !item.compensated);
  const unknownCount = open.filter((item) => item.status === "UNKNOWN").length;
  assert.ok(unknownCount > 0);
  const workCount = open.length - unknownCount;
  assert.equal(
    split.decision.headline,
    `Improve first: ${workCount} of the job's requirements ${workCount === 1 ? "needs" : "need"} work before you apply; ${unknownCount} more ${unknownCount === 1 ? "needs" : "need"} confirming in your profile.`,
  );

  // A Cycle 1 "other" requirement that is a posting detail is set aside from every
  // assessment and still listed, by its excerpt, with the requirement it accounts for.
  const salary = { category: "other", text: "Salary: 900 USD per month" };
  const withDetail = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { requirementOverrides: { req_5: salary } });
  const detail = withDetail.result;
  const req5 = withDetail.input.requirementParseResult.requirements.find((r) => r.id === "req_5");
  assert.deepEqual(detail.postingDetails, [{ kind: "PAY_OFFERED", text: req5.sourceSnippet, requirementIds: ["req_5"] }]);
  const mentioned = JSON.stringify([detail.gapAnalysis, detail.decision, detail.linkedEvidence, detail.screeningAssessment, detail.competitiveness]);
  assert.doesNotMatch(mentioned, /"req_5"/);
  const withoutDetail = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { requirementOverrides: { req_5: { priority: "NICE_TO_HAVE" } } }).result;
  assert.equal(withoutDetail.postingDetails.length, 0);
  assert.equal(detail.fit.niceToHaveCoverage, null, "the only nice-to-have was a posting detail: no coverage to report");
  assert.notEqual(withoutDetail.fit.niceToHaveCoverage, null);
  for (const [kind, text] of [["OPENINGS", "3 open positions"], ["DEADLINE", "Applications close on 30 January"], ["APPLICATION_METHOD", "Send your CV to the HR office"]]) {
    const result = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { requirementOverrides: { req_5: { category: "other", text } } }).result;
    assert.equal(result.postingDetails[0]?.kind, kind, text);
  }
  // Only "other" lines, and never a barrier: a real requirement is never hidden.
  assert.equal(evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { requirementOverrides: { req_5: { text: "Salary: 900 USD per month" } } }).result.postingDetails.length, 0);
  const barrier = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, { requirementOverrides: { req_7: { category: "other", text: "Send your CV; only Gaza Strip residents" } } }).result;
  assert.equal(barrier.postingDetails.length, 0);
  assert.ok(barrier.eligibility.unresolvedRequirementIds.includes("req_7"));

  // Grounding: a set-aside requirement can be neither dropped from the list nor smuggled into a gap.
  const groundingOf = (result) => m.findGroundingViolations(result, withDetail.input.requirementParseResult.requirements, withDetail.input.evidence.evidence, withDetail.input.matches.matches, withDetail.input.jobDescription);
  const forged = clone(detail);
  forged.postingDetails = [];
  assert.ok(groundingOf(forged).includes("postingDetails:requirements"));
  const smuggled = clone(detail);
  smuggled.decision.reasons.push({ code: "TARGETED_GAPS", requirementIds: ["req_5"], evidenceIds: [], text: "x" });
  assert.ok(groundingOf(smuggled).includes("postingDetails:req_5:assessed"));
}

// ---------------------------------------------------------------------------
// Posting details read word for word from the posting, with no AI step: shown
// even when Cycle 1 leaves them out (as the prompt asks), never scored.
// ---------------------------------------------------------------------------
{
  const META_LINES = [
    "Salary: 900–1,200 USD per month",
    "Application deadline: 15 January 2027",
    "- To apply, send your CV to careers@example.com",
    "3 open positions",
    "Comfortable in a deadline-driven environment.",
  ];
  const withMeta = { ...ENGLISH_ME_OFFICER, jobDescription: `${ENGLISH_ME_OFFICER.jobDescription}\n\n${META_LINES.join("\n")}` };
  const base = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE).result;
  const meta = evaluate(withMeta, ENGLISH_STRONG_ME_CANDIDATE);
  // Cycle 1 returned none of these lines; every one that names the posting is still listed, verbatim, in posting order.
  assert.deepEqual(meta.result.postingDetails, [
    { kind: "PAY_OFFERED", text: "Salary: 900–1,200 USD per month", requirementIds: [] },
    { kind: "DEADLINE", text: "Application deadline: 15 January 2027", requirementIds: [] },
    { kind: "APPLICATION_METHOD", text: "To apply, send your CV to careers@example.com", requirementIds: [] },
    { kind: "OPENINGS", text: "3 open positions", requirementIds: [] },
  ], "a deadline-driven duty is not a deadline");
  for (const item of meta.result.postingDetails) assert.ok(withMeta.jobDescription.includes(item.text), "the employer's words");
  // They change nothing else: every score, gap, reason, and the decision are identical.
  const { postingDetails: _ignored, ...rest } = meta.result;
  const { postingDetails: _none, ...baseRest } = base;
  assert.deepEqual(rest, baseRest);

  // The controlled-run posting of 2026-12-28 (requirements returned without these lines).
  const VERIFY_POSTING = [
    "Frontend Developer (React) — Remote",
    "Salary: 900–1,200 USD per month",
    "Application deadline: 15 January 2027",
    "To apply, send your CV to careers@example.com",
    "",
    "Requirements:",
    "- At least 2 years of experience building web applications with React and TypeScript.",
    "- Must be available to work UTC+2 business hours.",
    "Familiarity with automated testing is a plus.",
  ].join("\n");
  assert.deepEqual(m.extractPostingDetails(VERIFY_POSTING, []).map((item) => [item.kind, item.text]), [
    ["PAY_OFFERED", "Salary: 900–1,200 USD per month"],
    ["DEADLINE", "Application deadline: 15 January 2027"],
    ["APPLICATION_METHOD", "To apply, send your CV to careers@example.com"],
  ]);

  // A line Cycle 1 read as a requirement about the candidate stays a requirement, never a posting detail.
  const ACCOUNTANT = "Accountant\nPrepare monthly salary and payroll reports for the finance team.\nSalary: 700 USD per month";
  const payroll = { id: "req_1", category: "skill", priority: "MANDATORY", text: "Payroll reporting", sourceSnippet: "Prepare monthly salary and payroll reports for the finance team." };
  assert.deepEqual(m.extractPostingDetails(ACCOUNTANT, [payroll]).map((item) => item.text), ["Salary: 700 USD per month"]);

  // Grounding re-derives the list from the posting and checks every line word for word.
  const groundingOf = (result) => m.findGroundingViolations(result, meta.input.requirementParseResult.requirements, meta.input.evidence.evidence, meta.input.matches.matches, meta.input.jobDescription);
  assert.deepEqual(groundingOf(meta.result), []);
  const dropped = clone(meta.result);
  dropped.postingDetails = dropped.postingDetails.slice(1);
  assert.ok(groundingOf(dropped).includes("postingDetails"));
  const invented = clone(meta.result);
  invented.postingDetails[0].text = "Salary: 5,000 USD per month";
  assert.ok(groundingOf(invented).includes("postingDetails:not_verbatim"));
}

// ---------------------------------------------------------------------------
// Regression (controlled run 2026-12-28, evaluation 8cf5db4d): Cycle 1 filed the
// employer's labelled "How to apply:" line as a "tool" requirement and it was
// assessed as a candidate gap. The employer's own label sets it aside, whatever
// the category; a barrier or a personal circumstance never is.
// ---------------------------------------------------------------------------
{
  const HOW_TO_APPLY = "How to apply: Submit your portfolio and GitHub link through the careers portal.";
  const job = { ...ENGLISH_ME_OFFICER, jobDescription: `${ENGLISH_ME_OFFICER.jobDescription}\n${HOW_TO_APPLY}` };
  const asTool = { category: "tool", text: "Portfolio and GitHub link submission", sourceSnippet: HOW_TO_APPLY };
  const run = evaluate(job, ENGLISH_STRONG_ME_CANDIDATE, { requirementOverrides: { req_5: asTool } });
  assert.deepEqual(run.result.postingDetails, [{ kind: "APPLICATION_METHOD", text: HOW_TO_APPLY, requirementIds: ["req_5"] }]);
  assert.doesNotMatch(JSON.stringify([run.result.gapAnalysis, run.result.decision, run.result.linkedEvidence, run.result.screeningAssessment, run.result.competitiveness]), /"req_5"/,
    "application instructions are never assessed as a candidate gap");
  for (const label of ["To apply, email your CV and portfolio.", "Application process: two interviews and a short task.", "طريقة التقديم: أرسل سيرتك الذاتية عبر البوابة."]) {
    assert.equal(m.postingDetailKind({ id: "req_x", category: "skill", priority: "MANDATORY", text: "CV and portfolio submission", sourceSnippet: label }), "APPLICATION_METHOD", label);
  }

  // Grounding: the labelled requirement can be neither dropped from the list nor smuggled back into a gap.
  const groundingOf = (result) => m.findGroundingViolations(result, run.input.requirementParseResult.requirements, run.input.evidence.evidence, run.input.matches.matches, run.input.jobDescription);
  const dropped = clone(run.result);
  dropped.postingDetails = [];
  assert.ok(groundingOf(dropped).includes("postingDetails:requirements"));

  // Barriers stay protected: a disqualifier, a location or an eligibility condition under the same label is still assessed.
  const kindOf = (overrides) => m.postingDetailKind({ id: "req_x", category: "tool", priority: "MANDATORY", text: "Portfolio and GitHub link submission", sourceSnippet: HOW_TO_APPLY, ...overrides });
  assert.equal(kindOf({ priority: "DISQUALIFIER" }), null);
  assert.equal(kindOf({ category: "location" }), null);
  assert.equal(kindOf({ category: "eligibility" }), null);
  const barrierLine = "How to apply: only Gaza Strip residents may submit a CV.";
  const barrier = evaluate({ ...ENGLISH_ME_OFFICER, jobDescription: `${ENGLISH_ME_OFFICER.jobDescription}\n${barrierLine}` }, ENGLISH_CAREER_SWITCHER_CANDIDATE,
    { requirementOverrides: { req_7: { sourceSnippet: barrierLine } } }).result;
  assert.equal(barrier.postingDetails.some((item) => item.requirementIds.includes("req_7")), false);
  assert.ok(barrier.eligibility.unresolvedRequirementIds.includes("req_7"), "the barrier is still checked by Eligibility");

  // Only the employer's opening label counts: a duty that mentions applying, or a mid-line label, is not caught.
  for (const sourceSnippet of ["Review how to apply for grants and support the team.", "Build dashboards. How to apply: see below.", "To applying teams, provide support."]) {
    assert.equal(m.postingDetailKind({ id: "req_x", category: "skill", priority: "MANDATORY", text: "Submit the application form", sourceSnippet }), null, sourceSnippet);
  }
}

// ---------------------------------------------------------------------------
// Regression (Karim, PR #14 review): a real candidate requirement under a "How to
// apply:" / "طريقة التقديم:" label, even on the same line as the submission step,
// is never stripped from evaluation. Only the procedural step is set aside.
// ---------------------------------------------------------------------------
{
  const assessedIds = (result) => result.gapAnalysis.map((entry) => entry.requirementId);
  const statusOf = (result, id) => result.gapAnalysis.find((entry) => entry.requirementId === id)?.status;
  const sameLine = (job, candidate, line, procedural, candidateIds, stepText) => {
    const base = evaluate(job, candidate).result;
    const onLine = Object.fromEntries(candidateIds.map((id) => [id, { sourceSnippet: line }]));
    const run = evaluate({ ...job, jobDescription: `${job.jobDescription}\n${line}` }, candidate,
      { requirementOverrides: { ...onLine, [procedural]: { category: "tool", text: stepText, sourceSnippet: line } } }).result;
    // The submission step alone is set aside; the line is still shown word for word.
    assert.deepEqual(run.postingDetails, [{ kind: "APPLICATION_METHOD", text: line, requirementIds: [procedural] }]);
    assert.deepEqual(assessedIds(run), assessedIds(base).filter((id) => id !== procedural));
    const { postingDetails: _shown, ...assessment } = run;
    const assessedText = JSON.stringify(assessment);
    for (const id of candidateIds) {
      assert.ok(!run.postingDetails.some((item) => item.requirementIds.includes(id)), `${id} is not set aside`);
      assert.ok(assessedText.includes(`"${id}"`), `${id} on the labelled line is still assessed`);
      assert.equal(statusOf(run, id), statusOf(base, id), `${id} is assessed exactly as before`);
    }
    // Control: the same step set aside on its own line. Every score and the decision match,
    // so the degree and experience on the labelled line count exactly as they would anywhere else.
    const stepOnly = "How to apply: Submit your CV through the careers portal.";
    const control = evaluate({ ...job, jobDescription: `${job.jobDescription}\n${stepOnly}` }, candidate,
      { requirementOverrides: { [procedural]: { category: "tool", text: stepText, sourceSnippet: stepOnly } } }).result;
    assert.deepEqual(control.postingDetails.flatMap((item) => item.requirementIds), [procedural]);
    for (const key of ["eligibility", "fit", "competitiveness", "readiness", "screeningAssessment"]) assert.deepEqual(run[key], control[key], key);
    assert.equal(run.decision.decision, control.decision.decision);
    assert.notDeepEqual(run.fit, base.fit, "the procedural step itself no longer counts");
  };
  // English: degree and years of experience on the same "How to apply:" line as the CV step.
  sameLine(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE,
    "How to apply: Submit your CV through the careers portal; applicants must hold a bachelor's degree in Statistics and at least 3 years of M&E experience.",
    "req_5", ["req_1", "req_2"], "CV submission through the careers portal");
  // Arabic: degree and experience under "طريقة التقديم:" with the submission step.
  sameLine(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE,
    "طريقة التقديم: أرسل سيرتك الذاتية عبر البوابة، ويشترط بكالوريوس في المحاسبة وخبرة لا تقل عن سنتين.",
    "req_5", ["req_1", "req_2"], "إرسال السيرة الذاتية عبر البوابة");

  // A mandatory qualification filed in a procedural category under the label stays assessed,
  // even when worded as something to send, and so does a step merged with a qualification.
  const HOW = "How to apply: Send your CV, a copy of your professional license and proof of 2 years of experience to hr@example.com.";
  const kindOf = (category, text) => m.postingDetailKind({ id: "req_x", category, priority: "MANDATORY", text, sourceSnippet: HOW });
  for (const [category, text] of [
    ["tool", "Valid professional license (copy required)"],
    ["skill", "Proof of 2 years of experience"],
    ["tool", "Send CV; bachelor's degree required"],
    ["other", "Must hold a teaching certificate"],
    ["education", "CV submission"], // candidate categories are always assessed
    ["experience", "CV submission"],
    ["language", "CV submission"],
    ["tool", "KoboToolbox"], // no submission step in Cycle 1's wording
  ]) assert.equal(kindOf(category, text), null, `${category}: ${text}`);
  // End to end: an "other" qualification sharing the labelled line is assessed, not shown as a posting detail.
  const NO_CERTIFICATE = {
    status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE",
    rationale: "The profile does not mention a teaching certificate.", gapNote: "State whether you hold a teaching certificate.",
  };
  const certificateLine = "How to apply: Send your CV to hr@example.com; applicants must hold a teaching certificate.";
  const certificate = evaluate({ ...ENGLISH_ME_OFFICER, jobDescription: `${ENGLISH_ME_OFFICER.jobDescription}\n${certificateLine}` }, ENGLISH_STRONG_ME_CANDIDATE,
    { matchOverrides: { req_6: NO_CERTIFICATE }, requirementOverrides: { req_6: { category: "other", text: "Must hold a teaching certificate", sourceSnippet: certificateLine } } }).result;
  assert.ok(!certificate.postingDetails.some((item) => item.requirementIds.includes("req_6")));
  const certificateAside = evaluate({ ...ENGLISH_ME_OFFICER, jobDescription: `${ENGLISH_ME_OFFICER.jobDescription}\n${certificateLine}` }, ENGLISH_STRONG_ME_CANDIDATE,
    { matchOverrides: { req_6: NO_CERTIFICATE }, requirementOverrides: { req_6: { category: "other", text: "Send your CV to hr@example.com", sourceSnippet: certificateLine } } }).result;
  assert.ok(certificateAside.postingDetails.some((item) => item.requirementIds.includes("req_6")), "control: a pure submission step on the same line is set aside");
  assert.ok(certificate.gapAnalysis.some((entry) => entry.requirementId === "req_6"), "the missing certificate is assessed as a gap");
  assert.ok(!certificateAside.gapAnalysis.some((entry) => entry.requirementId === "req_6"), "control: the set-aside step is not");
  assert.ok(certificate.fit.assessedWeight > certificateAside.fit.assessedWeight, "the certificate counts in Fit");
  const kindOfAr = (text) => m.postingDetailKind({ id: "req_x", category: "tool", priority: "MANDATORY", text, sourceSnippet: "طريقة التقديم: أرسل سيرتك وشهادة الخبرة." });
  assert.equal(kindOfAr("إرسال شهادة خبرة لا تقل عن سنتين"), null);
  assert.equal(kindOfAr("إرسال السيرة الذاتية"), "APPLICATION_METHOD");
}

// ---------------------------------------------------------------------------
// Headline: "Apply with conditions" counts gaps to address apart from details to confirm.
// ---------------------------------------------------------------------------
{
  const UNSTATED_KOBO = {
    status: "UNKNOWN", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE",
    rationale: "The profile does not mention KoboToolbox or ODK.", gapNote: "State whether you have used KoboToolbox or ODK.",
  };
  const onlyUnstated = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { matchOverrides: { req_3: UNSTATED_KOBO } }).result;
  assert.equal(onlyUnstated.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.equal(onlyUnstated.decision.headline, "You can apply once you confirm 1 detail in your profile.");

  const powerBiPartial = {
    status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_4"], requirementSpecificStrength: "MODERATE", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE",
    rationale: "Power BI appears in a project only.", gapNote: "Describe a Power BI dashboard you built.",
  };
  const mixed = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, { matchOverrides: { req_3: UNSTATED_KOBO, req_5: powerBiPartial } }).result;
  assert.equal(mixed.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.equal(mixed.decision.headline, "You can apply; address 1 gap in your application and confirm 1 detail in your profile.");
  assert.doesNotMatch(mixed.decision.headline, /2 gaps/, "the unstated item is never counted as a gap");
}

// ---------------------------------------------------------------------------
// Regression: UNKNOWN (not stated) is missing information, never a missing
// capability. It adds no readiness gap load, is never a critical gap, is never
// listed by HIGH_GAP_LOAD / LOW_FIT / CRITICAL_GAP, and still blocks APPLY_NOW.
// ---------------------------------------------------------------------------
{
  const GAP_LIST_REASONS = ["HIGH_GAP_LOAD", "LOW_FIT", "CRITICAL_GAP"];
  const unknownIds = (result, input) => new Set(input.matches.matches.filter((match) => match.status === "UNKNOWN").map((match) => match.requirementId));
  const assertUnknownNotAGap = ({ input, result }, label) => {
    const unknown = unknownIds(result, input);
    assert.ok(!result.readiness.criticalGapIds.some((id) => unknown.has(id)), `${label}: UNKNOWN counted as a critical gap`);
    for (const reason of result.decision.reasons.filter((r) => GAP_LIST_REASONS.includes(r.code))) {
      assert.ok(!reason.requirementIds.some((id) => unknown.has(id)), `${label}: ${reason.code} lists an UNKNOWN item`);
    }
  };

  // The switcher leaves "Fluent English and Arabic" (req_4, MANDATORY) unstated.
  const moderate = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE);
  assert.equal(moderate.input.matches.matches.find((m) => m.requirementId === "req_4").status, "UNKNOWN");
  assertUnknownNotAGap(moderate, "MODERATE unknown");
  // Its severity cannot move the gap load or the critical list: it adds nothing to either.
  const critical = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, { matchOverrides: { req_4: { gapSeverity: "CRITICAL" } } });
  assertUnknownNotAGap(critical, "CRITICAL unknown");
  assert.equal(critical.result.readiness.gapLoad, moderate.result.readiness.gapLoad, "UNKNOWN adds no readiness gap load");
  assert.deepEqual(critical.result.readiness.criticalGapIds, moderate.result.readiness.criticalGapIds);
  // It is still something to confirm: listed as an action to clarify, and counted as such in the headline.
  assert.equal(moderate.result.decision.actionItems.find((item) => item.requirementId === "req_4").kind, "CLARIFY");

  // Every fixture pairing in this suite holds the same rule.
  for (const [job, candidate, label] of [
    [ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE, "ME candidate"],
    [ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, "switcher"],
    [ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, "builder"],
    [ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, "Arabic accountant"],
    [ARABIC_ACCOUNTANT, ARABIC_CLAIMED_ONLY_CANDIDATE, "Arabic claimed-only"],
  ]) assertUnknownNotAGap(evaluate(job, candidate), label);

  // Still blocks APPLY_NOW: a strong profile with one unstated must-have is not READY_NOW.
  const strong = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE).result;
  assert.equal(strong.decision.decision, "APPLY_NOW");
  const unstated = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, {
    matchOverrides: {
      req_3: {
        status: "UNKNOWN", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE",
        rationale: "The profile does not mention KoboToolbox or ODK.", gapNote: "State whether you have used KoboToolbox or ODK.",
      },
    },
  });
  assertUnknownNotAGap(unstated, "strong + unstated must-have");
  assert.equal(unstated.result.readiness.gapLoad, 0, "the only open item is unstated: no gap load");
  assert.notEqual(unstated.result.readiness.status, "READY_NOW");
  assert.notEqual(unstated.result.decision.decision, "APPLY_NOW", "an unstated must-have still blocks APPLY_NOW");
}

await rm(dir, { recursive: true, force: true });
console.log("evaluation decision tests passed");
