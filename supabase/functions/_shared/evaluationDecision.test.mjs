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
function prepare(job, candidate, { matchOverrides = {}, requirementOverrides = {}, applicationForm } = {}) {
  const requirementParseResult = parseResult(job, requirementOverrides);
  const built = m.buildEvidenceMatchingInput({ storedProfile: candidate.storedProfile, jobDescription: job.jobDescription, requirementParseResult, language: job.language, asOf: TEST_AS_OF });
  assert.equal(built.ok, true, JSON.stringify(built));
  const evidence = m.normalizeProviderEvidence({ evidence: clone(candidate.providerEvidence) }, built.input.profile, TEST_AS_OF);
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

const RESULT_KEYS = ["contractVersion", "language", "policy", "experienceAsOf", "eligibility", "fit", "competitiveness", "readiness", "screeningAssessment", "gapAnalysis", "decision", "linkedEvidence"];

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
  assert.match(causeOf(ar, "req_2").text, /يغطي الحد الأدنى من 1 سنة/);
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
  assert.match(reactText, /doesn't name “React applications” explicitly\. Name “React applications” in that role's description\./);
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
  assert.match(cause.text, /يُظهر 1\.6 من 2 سنوات/);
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
    assert.match(cause.text, language === "ar" ? /بلا تاريخ بداية ونهاية.*\(1\.6 من 2 سنوات موثّقة\)/ : /has no start and end dates.*\(1\.6 of the 2 required years are verified\)\. Add the dates to that entry\./);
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

await rm(dir, { recursive: true, force: true });
console.log("evaluation decision tests passed");
