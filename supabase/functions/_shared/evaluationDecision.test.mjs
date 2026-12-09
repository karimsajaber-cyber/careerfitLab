import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ARABIC_ACCOUNTANT, ENGLISH_ME_OFFICER } from "./jobRequirementFixtures.mjs";
import { ARABIC_ACCOUNTANT_CANDIDATE, ENGLISH_ME_CANDIDATE } from "./evidenceMatchingFixtures.mjs";
import {
  ARABIC_CLAIMED_ONLY_CANDIDATE,
  ARABIC_FRESH_GRADUATE_CANDIDATE,
  ARABIC_PROVEN_JUNIOR_CANDIDATE,
  ARABIC_STRONG_ACCOUNTANT_CANDIDATE,
  ENGLISH_CAREER_SWITCHER_CANDIDATE,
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
const parseResult = (job) => ({
  contractVersion: m.JOB_REQUIREMENT_CONTRACT_VERSION,
  requirements: job.providerRequirements.map((requirement, index) => ({ id: `req_${index + 1}`, ...requirement })),
});

/** Build validated Cycle 1 + Cycle 2 payloads exactly as the pipeline would, then evaluate. */
function prepare(job, candidate, { matchOverrides = {}, evidence: providerEvidence = candidate.providerEvidence } = {}) {
  const requirementParseResult = parseResult(job);
  const built = m.buildEvidenceMatchingInput({ storedProfile: candidate.storedProfile, jobDescription: job.jobDescription, requirementParseResult, language: job.language });
  assert.equal(built.ok, true, JSON.stringify(built));
  const evidence = m.normalizeProviderEvidence({ evidence: clone(providerEvidence) }, built.input.profile);
  const providerMatches = candidate.providerMatches.map((match) => ({ ...clone(match), ...(matchOverrides[match.requirementId] ?? {}) }));
  const matches = m.normalizeProviderMatches({ matches: providerMatches }, built.input.requirements, evidence.evidence);
  return {
    language: job.language,
    jobDescription: job.jobDescription,
    requirementParseResult,
    profile: built.input.profile,
    evidence,
    matches,
  };
}
const evaluate = (job, candidate, options) => {
  const input = prepare(job, candidate, options);
  const outcome = m.evaluateDecision(input);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return { input, result: outcome.result };
};

/** Every id in the output must trace back to the inputs; checked on every result below. */
function assertGrounded({ input, result }) {
  const requirementIds = new Set(input.requirementParseResult.requirements.map((r) => r.id));
  const matchById = new Map(input.matches.matches.map((match) => [match.requirementId, match]));
  const evidenceById = new Map(input.evidence.evidence.map((item) => [item.id, item]));
  assert.deepEqual(m.findGroundingViolations(result, input.requirementParseResult.requirements, input.evidence.evidence, input.matches.matches), []);

  for (const strength of result.decision.strengths) {
    assert.ok(requirementIds.has(strength.requirementId));
    assert.ok(strength.evidenceIds.length > 0, "strength without evidence");
    for (const id of strength.evidenceIds) {
      assert.ok(matchById.get(strength.requirementId).matchedEvidenceIds.includes(id), `${id} not cited by ${strength.requirementId}`);
      assert.equal(evidenceById.get(id).isSubstantiated, true, `${id} is a claim, not a strength`);
      assert.ok(strength.text.includes(evidenceById.get(id).sourceExcerpt), "strength quotes its evidence verbatim");
    }
  }
  for (const item of result.decision.actionItems) {
    const match = matchById.get(item.requirementId);
    assert.ok(requirementIds.has(item.requirementId), `unknown requirement ${item.requirementId}`);
    assert.ok(["MISSING", "PARTIALLY_MET", "UNKNOWN"].includes(match.status));
    assert.equal(item.status, match.status);
    assert.equal(item.gapNote, match.gapNote, "gapNote passed through verbatim");
    assert.ok(item.text.includes(match.gapNote));
  }
  for (const note of result.competitiveness.transferabilityNotes) {
    for (const id of note.evidenceIds) assert.ok(matchById.get(note.requirementId).matchedEvidenceIds.includes(id));
  }
  // Scores are bounded integers; coverages are ratios.
  for (const score of [result.fit.score, result.competitiveness.score]) assert.ok(Number.isInteger(score) && score >= 0 && score <= 100);
  for (const ratio of [result.fit.mandatoryCoverage, result.fit.preferredCoverage, result.competitiveness.substantiatedRatio]) {
    assert.ok(ratio === null || (ratio >= 0 && ratio <= 1));
  }
  assert.equal(result.contractVersion, m.EVALUATION_DECISION_CONTRACT_VERSION);
}
const ids = (items) => items.map((item) => item.requirementId);
const BAND_ORDER = ["WEAK", "DEVELOPING", "COMPETITIVE", "STRONG"];

// ---------------------------------------------------------------------------
// 1. Strong matches -> APPLY_NOW (English and Arabic)
// ---------------------------------------------------------------------------
for (const [job, candidate, label] of [
  [ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, "English"],
  [ARABIC_ACCOUNTANT, ARABIC_STRONG_ACCOUNTANT_CANDIDATE, "Arabic"],
]) {
  const evaluated = evaluate(job, candidate);
  const { result } = evaluated;
  assertGrounded(evaluated);
  assert.equal(result.language, job.language);
  assert.equal(result.eligibility.status, "ELIGIBLE", label);
  assert.equal(result.fit.score, 100, label);
  assert.equal(result.fit.band, "HIGH");
  assert.equal(result.competitiveness.band, "STRONG", label);
  assert.equal(result.competitiveness.substantiatedRatio, 1);
  assert.equal(result.readiness.status, "READY_NOW");
  assert.equal(result.decision.decision, "APPLY_NOW", label);
  assert.deepEqual(result.decision.actionItems, [], `${label}: nothing to fix`);
  assert.ok(result.decision.strengths.length > 0);
  // Barriers live in eligibility, not in strengths.
  const barrier = parseResult(job).requirements.find((r) => r.isDisqualifier).id;
  assert.ok(!ids(result.decision.strengths).includes(barrier));
}
{
  // Arabic copy is Arabic; English copy is English.
  const ar = evaluate(ARABIC_ACCOUNTANT, ARABIC_STRONG_ACCOUNTANT_CANDIDATE).result;
  const en = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE).result;
  assert.match(ar.decision.headline, /[؀-ۿ]/);
  assert.match(ar.eligibility.explanation, /[؀-ۿ]/);
  assert.doesNotMatch(en.decision.headline, /[؀-ۿ]/);
  // English strong: degree (FORMAL_TRAINING) and Power BI (APPLIED_PROJECT) are transferable, not direct.
  assert.deepEqual(
    en.competitiveness.transferabilityNotes.map((n) => [n.requirementId, n.basis, n.evidenceIds]),
    [["req_1", "FORMAL_TRAINING", ["ev_6"]], ["req_5", "APPLIED_PROJECT", ["ev_5"]]],
  );
}

// ---------------------------------------------------------------------------
// 2. Disqualifier: MISSING vs UNKNOWN (residency / location trap)
// ---------------------------------------------------------------------------
const RESIDENCY = {
  en: { job: ENGLISH_ME_OFFICER, candidate: ENGLISH_ME_CANDIDATE, strong: ENGLISH_STRONG_ME_CANDIDATE, barrier: "req_7",
    missing: { status: "MISSING", matchedEvidenceIds: [], rationale: "The profile says you live in Ramallah.", gapNote: "The posting only considers current Gaza Strip residents." } },
  ar: { job: ARABIC_ACCOUNTANT, candidate: ARABIC_ACCOUNTANT_CANDIDATE, strong: ARABIC_STRONG_ACCOUNTANT_CANDIDATE, barrier: "req_6",
    missing: { status: "MISSING", matchedEvidenceIds: [], rationale: "يذكر الملف أنك تسكنين في الخليل.", gapNote: "الإعلان يقبل سكان نابلس والمحافظات المجاورة فقط." } },
};
const UNKNOWN_BARRIER = { status: "UNKNOWN", matchedEvidenceIds: [], rationale: "Residence not stated.", gapNote: "Confirm where you currently live." };

for (const [lang, { job, candidate, strong, barrier, missing }] of Object.entries(RESIDENCY)) {
  // UNKNOWN: unresolved, never APPLY_NOW, and the condition is the first action item.
  const unknown = evaluate(job, candidate);
  assertGrounded(unknown);
  assert.equal(unknown.result.eligibility.status, "UNRESOLVED_CONDITIONS", lang);
  assert.deepEqual(unknown.result.eligibility.unresolvedRequirementIds, [barrier]);
  assert.deepEqual(unknown.result.eligibility.blockingRequirementIds, []);
  assert.notEqual(unknown.result.decision.decision, "APPLY_NOW");
  assert.notEqual(unknown.result.decision.decision, "DO_NOT_APPLY", `${lang}: UNKNOWN is not a rejection`);
  assert.equal(unknown.result.decision.actionItems[0].requirementId, barrier);
  assert.equal(unknown.result.decision.actionItems[0].kind, "RESOLVE_CONDITION");
  assert.equal(unknown.result.readiness.status === "BLOCKED", false);

  // MISSING: ineligible, DO_NOT_APPLY, readiness BLOCKED, only the barrier listed.
  const blocked = evaluate(job, candidate, { matchOverrides: { [barrier]: missing } });
  assertGrounded(blocked);
  assert.equal(blocked.result.eligibility.status, "INELIGIBLE", lang);
  assert.deepEqual(blocked.result.eligibility.blockingRequirementIds, [barrier]);
  assert.equal(blocked.result.readiness.status, "BLOCKED");
  assert.equal(blocked.result.decision.decision, "DO_NOT_APPLY");
  assert.deepEqual(ids(blocked.result.decision.actionItems), [barrier]);
  assert.deepEqual(blocked.result.decision.strengths, []);
  assert.ok(blocked.result.decision.headline.includes(parseResult(job).requirements.find((r) => r.id === barrier).text));
  // Fit is a separate dimension: the barrier does not change it.
  assert.equal(blocked.result.fit.score, unknown.result.fit.score);

  // The trap: a perfect candidate whose residency is UNKNOWN still cannot get APPLY_NOW...
  const perfectButUnknown = evaluate(job, strong, { matchOverrides: { [barrier]: UNKNOWN_BARRIER } });
  assertGrounded(perfectButUnknown);
  assert.equal(perfectButUnknown.result.fit.band, "HIGH");
  assert.equal(perfectButUnknown.result.readiness.status, "READY_NOW");
  assert.equal(perfectButUnknown.result.eligibility.status, "UNRESOLVED_CONDITIONS");
  assert.equal(perfectButUnknown.result.decision.decision, "APPLY_WITH_CONDITIONS", lang);
  // ...and the same perfect candidate is DO_NOT_APPLY when the barrier is MISSING.
  const perfectButMissing = evaluate(job, strong, { matchOverrides: { [barrier]: missing } });
  assert.equal(perfectButMissing.result.decision.decision, "DO_NOT_APPLY", lang);

  // PARTIALLY_MET on a barrier is not proof either.
  const partialEvidence = strong.providerMatches.find((match) => match.requirementId === barrier).matchedEvidenceIds;
  const partial = evaluate(job, strong, {
    matchOverrides: { [barrier]: { status: "PARTIALLY_MET", matchedEvidenceIds: partialEvidence, rationale: "Partly stated.", gapNote: "Confirm the full condition." } },
  });
  assert.equal(partial.result.eligibility.status, "UNRESOLVED_CONDITIONS");
  assert.notEqual(partial.result.decision.decision, "APPLY_NOW");
}
{
  // Existing Cycle 2 English fixture: high fit, all must-haves covered, residency UNKNOWN.
  const { result } = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE);
  assert.equal(result.fit.score, 80); // must (1+.5+1+.5)/4 = .75, preferred 1 -> .8*.75+.2*1
  assert.equal(result.fit.mandatoryCoverage, 0.75);
  assert.equal(result.fit.preferredCoverage, 1);
  assert.equal(result.readiness.status, "READY_NOW");
  assert.equal(result.decision.decision, "APPLY_WITH_CONDITIONS");
  // req_6 is NOT_APPLICABLE (a duty): never an action item, never in coverage.
  assert.ok(!ids(result.decision.actionItems).includes("req_6"));
  assert.deepEqual(ids(result.decision.actionItems), ["req_7", "req_2", "req_4"]);
}

// ---------------------------------------------------------------------------
// 3. Same fit, different proof: substantiated vs claimed-only (Arabic)
// ---------------------------------------------------------------------------
{
  const proven = evaluate(ARABIC_ACCOUNTANT, ARABIC_PROVEN_JUNIOR_CANDIDATE);
  const claimed = evaluate(ARABIC_ACCOUNTANT, ARABIC_CLAIMED_ONLY_CANDIDATE);
  assertGrounded(proven);
  assertGrounded(claimed);
  assert.deepEqual(
    proven.input.matches.matches.map((x) => x.status),
    claimed.input.matches.matches.map((x) => x.status),
    "identical match statuses",
  );
  assert.deepEqual(proven.result.fit, claimed.result.fit, "same fit");
  assert.equal(proven.result.eligibility.status, claimed.result.eligibility.status);
  assert.ok(proven.result.competitiveness.score > claimed.result.competitiveness.score);
  assert.ok(BAND_ORDER.indexOf(proven.result.competitiveness.band) > BAND_ORDER.indexOf(claimed.result.competitiveness.band));
  assert.equal(claimed.result.competitiveness.band, "WEAK");
  assert.equal(proven.result.competitiveness.substantiatedRatio, 1);
  assert.equal(claimed.result.competitiveness.substantiatedRatio, 0.25); // only the degree is substantiated

  // Claims are never strengths; the claimed candidate's partials become PROVE_CLAIM items.
  assert.deepEqual(ids(claimed.result.decision.strengths), ["req_1"]);
  const proveClaim = claimed.result.decision.actionItems.filter((item) => item.kind === "PROVE_CLAIM");
  assert.deepEqual(ids(proveClaim).sort(), ["req_2", "req_3", "req_5"]);
  assert.ok(claimed.result.competitiveness.transferabilityNotes.filter((n) => n.basis === "CLAIM_ONLY").length === 3);
  assert.equal(claimed.result.decision.decision, "IMPROVE_FIRST");
  assert.equal(proven.result.decision.decision, "APPLY_WITH_CONDITIONS");
  assert.equal(proven.result.decision.actionItems.filter((item) => item.kind === "PROVE_CLAIM").length, 0);
}

// Tier swap (English): identical statuses, only the cited tier changes.
// CLAIMED_SKILL must score below DIRECT_WORK and APPLIED_PROJECT, in score and band.
{
  const tierScenario = (tier) => {
    const narrative = "Coordinated survey data collection and reporting for donor projects.";
    const candidate = {
      storedProfile: {
        professional_summary: "",
        target_roles: [],
        skills: ["Survey data collection"],
        experience_summary: tier === "DIRECT_WORK" ? narrative : "",
        education_summary: "",
      },
      providerEvidence: [],
      providerMatches: ENGLISH_ME_OFFICER.providerRequirements.map((requirement, index) => {
        const requirementId = `req_${index + 1}`;
        if (requirement.isDisqualifier) return { requirementId, status: "UNKNOWN", matchedEvidenceIds: [], rationale: "Not stated.", gapNote: "Confirm residency." };
        if (requirement.category === "responsibility") return { requirementId, status: "NOT_APPLICABLE", matchedEvidenceIds: [], rationale: "A duty.", gapNote: null };
        return { requirementId, status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1"], rationale: "Related evidence.", gapNote: "Describe the specific scope." };
      }),
    };
    if (tier === "CLAIMED_SKILL") {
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
  [direct, project, claim].forEach(assertGrounded);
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
// 4. Compensable gaps -> IMPROVE_FIRST with grounded action items
// ---------------------------------------------------------------------------
{
  // Arabic fresh graduate: eligible, moderate fit, one must-have MISSING (2 years' experience).
  const evaluated = evaluate(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE);
  const { result } = evaluated;
  assertGrounded(evaluated);
  assert.equal(result.eligibility.status, "ELIGIBLE");
  assert.equal(result.fit.band, "MODERATE");
  assert.equal(result.readiness.status, "NEEDS_TARGETED_PREP");
  assert.equal(result.competitiveness.band, "DEVELOPING");
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
  // Order: must-have MISSING, must-have PARTIALLY_MET, then nice-to-have.
  assert.deepEqual(ids(result.decision.actionItems), ["req_2", "req_5", "req_4"]);
  assert.deepEqual(result.decision.actionItems.map((item) => item.kind), ["CLOSE_GAP", "CLOSE_GAP", "CLOSE_GAP"]);
  // Graduation project + internship are transferable evidence, and real strengths.
  assert.ok(result.competitiveness.transferabilityNotes.some((n) => n.requirementId === "req_3" && n.basis === "APPLIED_PROJECT"));
  assert.ok(ids(result.decision.strengths).includes("req_3"));
  assert.match(result.decision.headline, /[؀-ۿ]/);
}
{
  // English career switcher: low fit, residency and languages unstated.
  const evaluated = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE);
  const { result } = evaluated;
  assertGrounded(evaluated);
  assert.equal(result.eligibility.status, "UNRESOLVED_CONDITIONS");
  assert.equal(result.fit.band, "LOW");
  assert.equal(result.readiness.status, "SIGNIFICANT_GAPS");
  assert.equal(result.decision.decision, "IMPROVE_FIRST");
  assert.deepEqual(ids(result.decision.actionItems), ["req_7", "req_2", "req_4", "req_3", "req_5"]);
  assert.deepEqual(result.decision.actionItems.map((item) => item.kind), ["RESOLVE_CONDITION", "CLOSE_GAP", "CLARIFY", "CLOSE_GAP", "CLOSE_GAP"]);
  // Volunteering is HANDS_ON_PRACTICE: transferable, substantiated, so not PROVE_CLAIM.
  assert.ok(result.competitiveness.transferabilityNotes.some((n) => n.requirementId === "req_3" && n.basis === "HANDS_ON_PRACTICE"));
}

// ---------------------------------------------------------------------------
// 5. Strict input validation: tampered Cycle 1 / Cycle 2 payloads are rejected.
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
  reject((i) => (i.requirementParseResult.requirements[6].importance = "nice_to_have"), "invalid_requirements", "disqualifier_not_must_have");
  reject((i) => (i.requirementParseResult.requirements[0].score = 99), "invalid_requirements", "unknown_key");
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
  assert.equal(m.evaluateDecision(null).ok, false);

  // Every assessable requirement NOT_APPLICABLE -> no basis for a fit score.
  const input = base();
  for (const match of input.matches.matches) {
    if (match.requirementId !== "req_7") Object.assign(match, { status: "NOT_APPLICABLE", matchedEvidenceIds: [], gapNote: null });
  }
  const outcome = m.evaluateDecision(input);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "no_assessable_requirements");
}

// ---------------------------------------------------------------------------
// 6. Determinism and purity
// ---------------------------------------------------------------------------
{
  const input = prepare(ARABIC_ACCOUNTANT, ARABIC_FRESH_GRADUATE_CANDIDATE);
  const snapshot = clone(input);
  const first = m.evaluateDecision(input);
  const second = m.evaluateDecision(clone(input));
  assert.deepEqual(first, second, "same input, same output");
  assert.deepEqual(input, snapshot, "input is not mutated");

  // No provider, network, clock, or randomness in the Cycle 3 modules.
  for (const name of ["evaluationDecisionCore.ts", "evaluationDecisionContract.ts"]) {
    const source = await readFile(path.join(SHARED, name), "utf8");
    const code = source.replace(/\/\/.*$/gm, "");
    for (const banned of [/\bfetch\s*\(/, /openai/i, /supabase/i, /Date\.now|new Date/, /Math\.random/, /\bawait\b|\basync\b/, /Deno\./]) {
      assert.doesNotMatch(code, banned, `${name} must stay pure: ${banned}`);
    }
  }
}

await rm(dir, { recursive: true, force: true });
console.log("evaluation decision tests passed");
