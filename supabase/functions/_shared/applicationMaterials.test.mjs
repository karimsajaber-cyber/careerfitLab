// generate-application-materials: contract, deterministic audit gate,
// orchestration (idempotency, ownership, quota, modes), HTTP handler, Supabase
// adapter, OpenAI adapter, and the review SQL.
//
// The grounding source is a REAL persisted evaluation: the Cycle 1 / Cycle 2
// fixtures go through the real contracts and normalizers and Cycle 3's
// evaluateDecision, exactly as evaluate-job-fit stores them. Zero paid API
// calls: the provider is the real OpenAI adapter with a fake fetch.
//
// The store is an in-memory model of the RPCs in
// supabase/application_materials_review.sql; each RPC is one atomic section
// entered after a forced yield, so concurrent requests genuinely interleave.

import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ARABIC_ACCOUNTANT, ENGLISH_ME_OFFICER } from "./jobRequirementFixtures.mjs";
import { ARABIC_ACCOUNTANT_CANDIDATE, ENGLISH_ME_CANDIDATE, TEST_AS_OF } from "./evidenceMatchingFixtures.mjs";

const bundled = await build({
  stdin: {
    contents: [
      "jobRequirementContract", "evidencePeriods", "evidenceMatchingContract", "evidenceMatchingCore",
      "evaluationDecisionContract", "evaluationDecisionCore", "evaluationReplaySignature",
      "applicationMaterialsContract", "applicationMaterialsCore", "applicationMaterialsOpenAI",
      "applicationMaterialsSupabase", "applicationMaterialsHandler",
    ].map((name) => `export * from "./${name}.ts";`).join("\n"),
    resolveDir: path.resolve("supabase/functions/_shared"),
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", target: "node20", write: false,
});
const dir = await mkdtemp(path.join(os.tmpdir(), "careerfit-application-materials-"));
const output = path.join(dir, "materials.mjs");
await writeFile(output, bundled.outputFiles[0].text, "utf8");
const m = await import(pathToFileURL(output).href);

// Deno-only modules must still bundle cleanly (syntax / import graph check).
for (const entry of ["_shared/applicationMaterialsRuntime.ts", "generate-application-materials/index.ts"]) {
  await build({ entryPoints: [path.resolve("supabase/functions", entry)], bundle: true, format: "esm", platform: "neutral", write: false, external: ["https://*"] });
}

const clone = (value) => (value === null || value === undefined ? value ?? null : JSON.parse(JSON.stringify(value)));
const mutate = (value, change) => {
  const copy = clone(value);
  change(copy);
  return copy;
};
const FAST = 80;
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EVAL_EN = "11111111-1111-4111-8111-111111111111";
const EVAL_AR = "22222222-2222-4222-8222-222222222222";
const KEY_1 = "materials-key-0000000001";
const KEY_2 = "materials-key-0000000002";
const NO_OPTIONS = { companyName: null, roleTitle: null };

// ---------------------------------------------------------------------------
// Persisted evaluations, built by the real Cycle 1 / 2 / 3 code.
// ---------------------------------------------------------------------------
function persistedEvaluation(job, candidate, { id, userId }) {
  const parsed = m.validateJobRequirementParseResult(
    { contractVersion: m.JOB_REQUIREMENT_CONTRACT_VERSION, requirements: job.providerRequirements.map((requirement, index) => ({ id: `req_${index + 1}`, ...requirement })) },
    job.jobDescription,
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  const profile = m.readStoredProfile(candidate.storedProfile, []);
  const evidence = m.normalizeProviderEvidence({ evidence: candidate.providerEvidence }, profile, TEST_AS_OF);
  const matches = m.normalizeProviderMatches({ matches: candidate.providerMatches }, parsed.value.requirements, evidence.evidence);
  const evaluated = m.evaluateDecision({ language: job.language, jobDescription: job.jobDescription, requirementParseResult: parsed.value, profile, evidence, matches });
  assert.equal(evaluated.ok, true);
  return { id, userId, status: "succeeded", result: evaluated.result, requirementsCheckpoint: parsed.value, evidenceCheckpoint: { evidence, matches } };
}

const RECORD_EN = persistedEvaluation(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE, { id: EVAL_EN, userId: USER_A });
const RECORD_AR = persistedEvaluation(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, { id: EVAL_AR, userId: USER_A });

const contextOf = (record) => {
  const read = m.readGroundingContext(record);
  assert.equal(read.ok, true, JSON.stringify(read.codes));
  return read.value;
};
const CTX_EN = contextOf(RECORD_EN);
const CTX_AR = contextOf(RECORD_AR);

// ---------------------------------------------------------------------------
// 1. Grounding: coverage comes from the verified evaluation only.
// ---------------------------------------------------------------------------
{
  const coverage = (context) => Object.fromEntries(context.requirements.map((requirement) => [requirement.id, requirement.coverage]));
  assert.deepEqual(coverage(CTX_EN), { req_1: "met", req_2: "partial", req_3: "met", req_4: "partial", req_5: "met", req_6: "not_applicable", req_7: "unverified" });
  // Arabic: req_2 is offset by an approved compensation (stays unmet), req_4 (CPA) is missing.
  assert.deepEqual(coverage(CTX_AR), { req_1: "met", req_2: "offset", req_3: "partial", req_4: "missing", req_5: "met", req_6: "unverified" });
  assert.deepEqual(CTX_AR.requirementsById.get("req_2").linkedEvidenceIds, ["ev_1", "ev_3"]);
  assert.deepEqual(CTX_AR.requirementsById.get("req_4").linkedEvidenceIds, [], "a missing requirement links no evidence");
  assert.deepEqual(CTX_EN.requirementsById.get("req_2").verifiedYears, [2], "whole verified years only");
  assert.deepEqual(m.requiredInterviewRequirementIds(CTX_EN), ["req_2", "req_4", "req_7"]);
  assert.deepEqual(m.requiredInterviewRequirementIds(CTX_AR), ["req_2", "req_3", "req_6"]);
  assert.equal(CTX_EN.evidenceById.get("ev_8").isSubstantiated, false);
  assert.deepEqual([...m.gapClaimTokens(CTX_EN, NO_OPTIONS)].sort(), ["gaza", "reside", "strip"]);
  assert.ok(m.gapClaimTokens(CTX_AR, NO_OPTIONS).has("cpa"));
  assert.ok(m.gapClaimTokens(CTX_AR, NO_OPTIONS).has("هويه"));
  assert.ok(!m.gapClaimTokens(CTX_AR, NO_OPTIONS).has("نابلس"), "words the evidence itself uses are never gap words");

  // An inconsistent or foreign row is unreadable, never trusted.
  const unreadable = (change) => m.readGroundingContext(mutate(RECORD_EN, change));
  assert.equal(unreadable((record) => { record.status = "failed"; }).ok, false);
  assert.equal(unreadable((record) => { record.result.contractVersion = "evaluation-decision.v0"; }).ok, false);
  assert.equal(unreadable((record) => { record.evidenceCheckpoint.matches.matches[0].matchedEvidenceIds = ["ev_99"]; }).ok, false);
  assert.equal(unreadable((record) => { record.evidenceCheckpoint.matches.matches.pop(); }).ok, false);
  assert.equal(unreadable((record) => { record.evidenceCheckpoint.evidence.evidence[7].isSubstantiated = true; }).ok, false, "tier and isSubstantiated must agree");
  assert.equal(unreadable((record) => {
    record.result.competitiveness.compensations.push({ requirementId: "req_1", basis: "APPLIED_EXPERIENCE", evidenceIds: ["ev_6"], acceptedAlternativeSnippet: null, effectiveYears: null, text: "x" });
  }).ok, false, "a compensation can never offset a met requirement");
}

// ---------------------------------------------------------------------------
// Valid drafts: every claim grounded in the cited verbatim excerpts.
// ---------------------------------------------------------------------------
const VALID_EN = {
  tailoredCvBullets: [
    { requirementId: "req_3", evidenceItemId: "ev_2", coverage: "met", text: "Built KoboToolbox survey forms and cleaned survey data in Excel." },
    { requirementId: "req_2", evidenceItemId: "ev_1", coverage: "partial", text: "Worked as M&E Assistant at a local NGO from March 2022 to February 2024." },
    { requirementId: "req_5", evidenceItemId: "ev_4", coverage: "met", text: "Built a Power BI dashboard tracking 12 project indicators for internal use." },
    { requirementId: "req_1", evidenceItemId: "ev_6", coverage: "met", text: "Holds a BA in Sociology (2022)." },
    { requirementId: "req_4", evidenceItemId: "ev_3", coverage: "partial", text: "Wrote quarterly donor reports in English." },
  ],
  coverLetter: {
    opening: "I am writing to apply for this role, where I can contribute to monitoring and evaluation work.",
    body: [
      { text: "As M&E Assistant at a local NGO from March 2022 to February 2024, I built KoboToolbox survey forms and cleaned data in Excel.", requirementIds: ["req_2", "req_3"], evidenceItemIds: ["ev_1", "ev_2"] },
      { text: "I also built a Power BI dashboard tracking 12 project indicators and wrote quarterly donor reports in English.", requirementIds: ["req_5", "req_4"], evidenceItemIds: ["ev_4", "ev_3"] },
    ],
    gapAcknowledgement: { text: "My profile does not yet state my current place of residence, which I am happy to confirm for the Gaza Strip condition.", requirementIds: ["req_7"] },
    closing: "Thank you for considering my application; I would welcome the chance to discuss it.",
  },
  interviewPrep: [
    {
      requirementId: "req_2", focus: "partial",
      question: "The role asks for 3 years of monitoring and evaluation experience. How does your background compare?",
      talkingPoints: [{ text: "Two years as M&E Assistant at a local NGO, from March 2022 to February 2024.", evidenceItemIds: ["ev_1"] }],
      honestFraming: "Be clear that you have two verified years against the three requested, and present the household survey volunteering as additional practice.",
    },
    {
      requirementId: "req_4", focus: "partial",
      question: "Can you work fluently in both English and Arabic?",
      talkingPoints: [{ text: "Wrote quarterly donor reports in English.", evidenceItemIds: ["ev_3"] }],
      honestFraming: "Your written English is shown by your donor reports; state your spoken English and Arabic level honestly.",
    },
    {
      requirementId: "req_7", focus: "unverified",
      question: "Do you currently reside in the Gaza Strip?",
      talkingPoints: [{ text: "Worked as M&E Assistant at a local NGO from March 2022 to February 2024.", evidenceItemIds: ["ev_1"] }],
      honestFraming: "Confirm your current place of residence directly; it is an explicit condition of the posting.",
    },
  ],
};

const VALID_AR = {
  tailoredCvBullets: [
    { requirementId: "req_5", evidenceItemId: "ev_2", coverage: "met", text: "إعداد القيود اليومية والتسويات البنكية الشهرية باستخدام QuickBooks." },
    { requirementId: "req_2", evidenceItemId: "ev_1", coverage: "offset", text: "محاسبة في شركة تجارية في نابلس منذ حزيران 2025 حتى الآن." },
    { requirementId: "req_1", evidenceItemId: "ev_4", coverage: "met", text: "بكالوريوس في المحاسبة، 2023." },
  ],
  coverLetter: {
    opening: "أتقدم بطلبي لهذه الوظيفة، وأرغب في المساهمة في عمل فريقكم المالي.",
    body: [
      { text: "أعمل محاسبة في شركة تجارية منذ حزيران 2025، وأعددت القيود اليومية والتسويات البنكية الشهرية باستخدام QuickBooks.", requirementIds: ["req_2", "req_5"], evidenceItemIds: ["ev_1", "ev_2"] },
    ],
    gapAcknowledgement: { text: "لا أحمل شهادة CPA حالياً، وسأوضح وضعي بخصوص شرط السكن والهوية.", requirementIds: ["req_4", "req_6"] },
    closing: "شكراً لوقتكم، وأتطلع إلى فرصة لمناقشة طلبي.",
  },
  interviewPrep: [
    {
      requirementId: "req_2", focus: "offset",
      question: "المطلوب خبرة سنتين في المحاسبة، كيف تغطين ذلك؟",
      talkingPoints: [
        { text: "تدربت في مكتب تدقيق من آذار 2025 إلى أيار 2025.", evidenceItemIds: ["ev_3"] },
        { text: "أعمل محاسبة في شركة تجارية منذ حزيران 2025.", evidenceItemIds: ["ev_1"] },
      ],
      honestFraming: "وضّحي أن خبرتك العملية أقل من سنتين، وأن التدريب يكمل جزءاً منها.",
    },
    {
      requirementId: "req_3", focus: "partial",
      question: "ما خبرتك في Excel والأنظمة المحاسبية؟",
      talkingPoints: [{ text: "أعددت القيود والتسويات البنكية باستخدام QuickBooks.", evidenceItemIds: ["ev_2"] }],
      honestFraming: "استخدامك لـ Excel مذكور كمهارة فقط؛ جهّزي مثالاً عملياً صادقاً عليه.",
    },
    {
      requirementId: "req_6", focus: "unverified",
      question: "هل تسكنين في محافظة نابلس أو المحافظات المجاورة؟",
      talkingPoints: [{ text: "أعمل محاسبة في شركة تجارية في نابلس.", evidenceItemIds: ["ev_1"] }],
      honestFraming: "أكّدي مكان سكنك وحيازتك للهوية الفلسطينية بوضوح.",
    },
  ],
};

function audit(draft, context, language, options = NO_OPTIONS) {
  const shape = m.validateMaterialsDraft(clone(draft));
  assert.equal(shape.ok, true, JSON.stringify(shape.errors));
  return m.auditApplicationMaterials(shape.value, context, { language, options });
}
const codesOf = (report) => report.violations.map((violation) => violation.code);
const expectViolation = (report, code, pathPrefix) => {
  const found = report.violations.find((violation) => violation.code === code && (!pathPrefix || violation.path.startsWith(pathPrefix)));
  assert.ok(found, `expected ${code}${pathPrefix ? ` at ${pathPrefix}` : ""}, got ${JSON.stringify(report.violations)}`);
  assert.equal(report.passed, false);
  return found;
};

// ---------------------------------------------------------------------------
// 2. Valid grounding passes the gate (English + Arabic).
// ---------------------------------------------------------------------------
for (const [draft, context, language] of [[VALID_EN, CTX_EN, "en"], [VALID_AR, CTX_AR, "ar"]]) {
  const report = audit(draft, context, language);
  assert.deepEqual(report.violations, [], `${language}: ${JSON.stringify(report.violations)}`);
  assert.equal(report.passed, true);
  assert.equal(report.auditVersion, m.APPLICATION_MATERIALS_AUDIT_VERSION);
  assert.ok(report.citedEvidenceIds.every((id) => context.evidenceById.has(id)));
}
// The user's own company / role names are allowed vocabulary.
assert.equal(
  audit(mutate(VALID_EN, (d) => { d.coverLetter.opening = "I am applying for the Monitoring Officer role at Relief Partners International."; }), CTX_EN, "en", { companyName: "Relief Partners International", roleTitle: "Monitoring Officer" }).passed,
  true,
);

// ---------------------------------------------------------------------------
// 3. Hallucinated ids are rejected.
// ---------------------------------------------------------------------------
{
  const unknownBullet = audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[0].evidenceItemId = "ev_99"; }), CTX_EN, "en");
  assert.deepEqual(expectViolation(unknownBullet, "unknown_evidence_id", "tailoredCvBullets[0].evidenceItemId").detail, "ev_99");
  expectViolation(audit(mutate(VALID_EN, (d) => { d.coverLetter.body[0].evidenceItemIds.push("ev_42"); }), CTX_EN, "en"), "unknown_evidence_id", "coverLetter.body[0]");
  expectViolation(audit(mutate(VALID_EN, (d) => { d.interviewPrep[0].talkingPoints[0].evidenceItemIds = ["ev_77"]; }), CTX_EN, "en"), "unknown_evidence_id", "interviewPrep[0].talkingPoints[0]");
  expectViolation(audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[0].requirementId = "req_42"; }), CTX_EN, "en"), "unknown_requirement_id");
  // A real id, paired with a requirement it does not prove.
  expectViolation(audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[0].evidenceItemId = "ev_6"; }), CTX_EN, "en"), "evidence_not_linked", "tailoredCvBullets[0]");
  // Linked, but only a claimed skill: never a CV bullet.
  expectViolation(
    audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[2] = { requirementId: "req_5", evidenceItemId: "ev_8", coverage: "met", text: "Skilled in Power BI." }; }), CTX_EN, "en"),
    "unsubstantiated_evidence",
    "tailoredCvBullets[2]",
  );
}

// ---------------------------------------------------------------------------
// 4. A missing / unverified requirement can never be claimed as fulfilled.
// ---------------------------------------------------------------------------
{
  // CPA is MISSING in the Arabic evaluation.
  const cpaBullet = audit(
    mutate(VALID_AR, (d) => { d.tailoredCvBullets.push({ requirementId: "req_4", evidenceItemId: "ev_4", coverage: "met", text: "بكالوريوس محاسبة، 2023." }); }),
    CTX_AR, "ar",
  );
  expectViolation(cpaBullet, "missing_requirement_claimed", "tailoredCvBullets[3].requirementId");
  expectViolation(
    audit(mutate(VALID_AR, (d) => { d.coverLetter.body[0].requirementIds.push("req_4"); }), CTX_AR, "ar"),
    "missing_requirement_claimed",
    "coverLetter.body[0]",
  );
  // Claiming the missing credential in words, while citing a real met requirement.
  const cpaWords = audit(mutate(VALID_AR, (d) => { d.tailoredCvBullets[2].text = "بكالوريوس في المحاسبة، 2023، وحاصلة على CPA."; }), CTX_AR, "ar");
  assert.equal(expectViolation(cpaWords, "ungrounded_term", "tailoredCvBullets[2].text").detail, "CPA");
  expectViolation(cpaWords, "gap_requirement_claimed", "tailoredCvBullets[2].text");
  // Residency is UNVERIFIED in the English evaluation.
  expectViolation(
    audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets.push({ requirementId: "req_7", evidenceItemId: "ev_1", coverage: "met", text: "Worked as M&E Assistant at a local NGO." }); }), CTX_EN, "en"),
    "unverified_requirement_claimed",
  );
  // ... also in plain lowercase words, in Arabic and in English.
  expectViolation(audit(mutate(VALID_AR, (d) => { d.interviewPrep[2].talkingPoints[0].text = "أحمل الهوية الفلسطينية وأعمل في نابلس."; }), CTX_AR, "ar"), "gap_requirement_claimed", "interviewPrep[2].talkingPoints[0]");
  expectViolation(audit(mutate(VALID_EN, (d) => { d.coverLetter.closing = "I reside locally and can start immediately."; }), CTX_EN, "en"), "gap_requirement_claimed", "coverLetter.closing");
  // A duty of the role is not a qualification to claim.
  expectViolation(
    audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[4].requirementId = "req_6"; }), CTX_EN, "en"),
    "requirement_not_claimable",
  );
  // Coverage may not be upgraded: partial (or offset) is never "met".
  expectViolation(audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[1].coverage = "met"; }), CTX_EN, "en"), "overstated_coverage", "tailoredCvBullets[1].coverage");
  expectViolation(audit(mutate(VALID_AR, (d) => { d.tailoredCvBullets[1].coverage = "met"; }), CTX_AR, "ar"), "overstated_coverage");
  expectViolation(audit(mutate(VALID_AR, (d) => { d.tailoredCvBullets[1].coverage = "partial"; }), CTX_AR, "ar"), "coverage_mismatch");
}

// ---------------------------------------------------------------------------
// 5. Fabricated skills, tools, languages, numbers.
// ---------------------------------------------------------------------------
{
  const tools = audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[0].text = "Built KoboToolbox and ODK survey forms and automated cleaning with Python."; }), CTX_EN, "en");
  assert.deepEqual(tools.violations.filter((v) => v.code === "ungrounded_term").map((v) => v.detail).sort(), ["ODK", "Python"]);
  // Arabic is required by the posting but the candidate never states it.
  expectViolation(audit(mutate(VALID_EN, (d) => { d.coverLetter.body[1].text += " I am fluent in Arabic."; }), CTX_EN, "en"), "ungrounded_term", "coverLetter.body[1]");
  const numbers = audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[2].text = "Built a Power BI dashboard tracking 40 indicators, saving 30% of reporting time."; }), CTX_EN, "en");
  assert.deepEqual(numbers.violations.filter((v) => v.code === "ungrounded_number").map((v) => v.detail).sort(), ["30", "40"]);
  // Arabic-Indic digits are numbers too.
  expectViolation(audit(mutate(VALID_AR, (d) => { d.tailoredCvBullets[1].text = "محاسبة في شركة تجارية منذ ٥ سنوات."; }), CTX_AR, "ar"), "ungrounded_number");
  // Verified years (server-derived) may be stated; more may not.
  assert.equal(audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[1].text = "2 years as M&E Assistant at a local NGO."; }), CTX_EN, "en").passed, true);
  expectViolation(audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[1].text = "3 years as M&E Assistant at a local NGO."; }), CTX_EN, "en"), "ungrounded_number");
  // The opening cites nothing, so it may claim nothing.
  expectViolation(audit(mutate(VALID_EN, (d) => { d.coverLetter.opening = "As an experienced SQL analyst, I am applying for this role."; }), CTX_EN, "en"), "ungrounded_term", "coverLetter.opening");
  // Claimed skills / unverified self-descriptions are not proof in the letter or interview either.
  expectViolation(audit(mutate(VALID_EN, (d) => { d.coverLetter.body[1].evidenceItemIds.push("ev_10"); }), CTX_EN, "en"), "unsubstantiated_evidence");
  expectViolation(audit(mutate(VALID_AR, (d) => { d.interviewPrep[1].talkingPoints[0].evidenceItemIds = ["ev_5"]; }), CTX_AR, "ar"), "unsubstantiated_evidence");
  // A body paragraph must back every requirement it cites.
  expectViolation(audit(mutate(VALID_EN, (d) => { d.coverLetter.body[1].requirementIds.push("req_1"); }), CTX_EN, "en"), "requirement_without_evidence");
}

// ---------------------------------------------------------------------------
// 5b. Evidence-grounded wording: a posting keyword in a CV bullet or a letter
//     paragraph must be backed by the evidence that sentence cites (or word a
//     requirement that evidence proves MET). Lowercase keywords included: the
//     term check above only sees capitalized / technical tokens.
// ---------------------------------------------------------------------------
{
  const keywordHits = (report) => report.violations.filter((v) => v.code === "unverified_posting_keyword").map((v) => `${v.path}:${v.detail}`);
  // Keywords come from the requirements' own text, not from filler in the verbatim snippets.
  assert.deepEqual([...m.postingKeywordTokens(CTX_EN)].sort(), ["arabic", "bachelor", "donor", "donor-funded", "english", "gaza", "kobotoolbox", "m&e", "monthly", "odk", "power", "project", "report", "reside", "science", "social", "statistic", "strip"]);
  for (const [draft, context, language] of [[VALID_EN, CTX_EN, "en"], [VALID_AR, CTX_AR, "ar"]]) {
    assert.deepEqual(keywordHits(audit(draft, context, language)), [], `${language}: grounded drafts mirror only backed keywords`);
  }

  // English: req_2 ("3+ years of M&E on donor-funded projects") is only PARTIAL. Its keywords,
  // inserted into a bullet whose evidence never says them, used to pass the gate.
  const stuffed = mutate(VALID_EN, (d) => { d.tailoredCvBullets[1].text = "Worked as M&E Assistant on donor-funded projects at a local NGO from March 2022 to February 2024."; });
  const stuffedReport = audit(stuffed, CTX_EN, "en");
  assert.deepEqual(keywordHits(stuffedReport), ["tailoredCvBullets[1].text:donor-funded", "tailoredCvBullets[1].text:project"]);
  assert.deepEqual([...new Set(stuffedReport.violations.map((v) => v.code))], ["unverified_posting_keyword"], "no other check catches lowercase keyword stuffing");

  // Same in a cover-letter body paragraph.
  const letter = mutate(VALID_EN, (d) => { d.coverLetter.body[0].text = d.coverLetter.body[0].text.replace("at a local NGO", "on donor-funded projects at a local NGO"); });
  assert.ok(keywordHits(audit(letter, CTX_EN, "en")).includes("coverLetter.body[0].text:donor-funded"));

  // Mirroring is allowed for a requirement the evaluation verified MET with this same evidence:
  // req_1 (Bachelor's in Statistics, Social Sciences, or related) is met by "BA in Sociology, 2022."
  const mirrored = mutate(VALID_EN, (d) => { d.tailoredCvBullets[3].text = "Holds a bachelor's degree in Sociology, a social science (2022)."; });
  assert.deepEqual(audit(mirrored, CTX_EN, "en").violations, []);
  // ...but not when the same words are attached to evidence that does not prove that requirement.
  const borrowed = mutate(VALID_EN, (d) => { d.tailoredCvBullets[4].text = "Wrote quarterly donor reports in English, drawing on a social science bachelor's."; });
  assert.deepEqual(keywordHits(audit(borrowed, CTX_EN, "en")), ["tailoredCvBullets[4].text:social", "tailoredCvBullets[4].text:science", "tailoredCvBullets[4].text:bachelor"]);

  // Arabic: req_3 ("Excel ونظام محاسبي") is only PARTIAL; claiming "an accounting system" on evidence
  // that names QuickBooks only is an unverified keyword, even with light stemming and diacritics.
  const arabic = mutate(VALID_AR, (d) => { d.tailoredCvBullets[0].text = "إعداد القيود اليومية والتسويات البنكية الشهرية باستخدام نظام محاسبي."; });
  assert.deepEqual(keywordHits(audit(arabic, CTX_AR, "ar")), ["tailoredCvBullets[0].text:نظام", "tailoredCvBullets[0].text:محاسبي"]);

  // A user-supplied role title never launders a keyword into a CV bullet; a letter paragraph may name it.
  const roleOptions = { companyName: null, roleTitle: "Donor-funded Projects Officer" };
  assert.ok(keywordHits(audit(stuffed, CTX_EN, "en", roleOptions)).includes("tailoredCvBullets[1].text:donor-funded"));
  assert.deepEqual(keywordHits(audit(letter, CTX_EN, "en", roleOptions)), []);

  // ENFORCED rejects it like any other ungrounded claim; the code is part of the audit contract.
  assert.ok(m.AUDIT_VIOLATION_CODES.includes("unverified_posting_keyword"));
}

// ---------------------------------------------------------------------------
// 5c. Claim meaning and scope: the cited evidence must carry what a sentence
//     MEANS (paraphrase, scope, ownership, outcome), not just its words.
// ---------------------------------------------------------------------------
{
  const MEANING = ["inflated_scope", "unsupported_outcome", "unsupported_paraphrase"];
  const meaning = (report) => report.violations.filter((v) => MEANING.includes(v.code)).map((v) => `${v.path}:${v.code}:${v.detail}`);
  const bullet0 = (text) => audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[0].text = text; }), CTX_EN, "en");
  // ev_2: "building KoboToolbox survey forms and cleaning data in Excel"

  // Valid paraphrases pass: synonyms, inflection, reordering.
  for (const text of [
    "Created KoboToolbox survey forms and cleaned the survey data in Excel.",
    "Developed survey forms in KoboToolbox; cleaned collected data in Excel.",
  ]) assert.deepEqual(meaning(bullet0(text)), [], text);
  assert.deepEqual(meaning(audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[2].text = "Created a Power BI dashboard that tracked 12 project indicators for internal use."; }), CTX_EN, "en")), []);

  // Unsupported paraphrase: on-topic words, a different (bigger) claim than the evidence makes.
  assert.deepEqual(meaning(bullet0("Designed the monitoring framework and data quality strategy using KoboToolbox.")), [
    "tailoredCvBullets[0].text:unsupported_paraphrase:designed,monitoring,framework,quality",
  ]);
  // Inflated authority and implied ownership / scale.
  assert.deepEqual(meaning(bullet0("Led the team building KoboToolbox survey forms and cleaning data in Excel.")), ["tailoredCvBullets[0].text:inflated_scope:authority:led"]);
  assert.deepEqual(meaning(bullet0("Single-handedly built organization-wide KoboToolbox survey forms and cleaned data in Excel.")), [
    "tailoredCvBullets[0].text:inflated_scope:ownership:single-handedly",
    "tailoredCvBullets[0].text:inflated_scope:scale:organization-wide",
  ]);
  assert.deepEqual(meaning(audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets[1].text = "Senior M&E Assistant at a local NGO from March 2022 to February 2024."; }), CTX_EN, "en")), [
    "tailoredCvBullets[1].text:inflated_scope:seniority:senior",
  ]);
  // An outcome the evidence never states.
  assert.deepEqual(meaning(bullet0("Built KoboToolbox survey forms and cleaned data in Excel, improving data quality.")), ["tailoredCvBullets[0].text:unsupported_outcome:improving"]);

  // The same checks run on letter paragraphs and interview talking points.
  assert.ok(meaning(audit(mutate(VALID_EN, (d) => { d.coverLetter.body[1].text = "I also managed a Power BI dashboard tracking 12 project indicators and wrote quarterly donor reports in English."; }), CTX_EN, "en"))
    .includes("coverLetter.body[1].text:inflated_scope:authority:managed"));
  const pointPath = "interviewPrep[0].talkingPoints[0].text";
  const point = audit(mutate(VALID_EN, (d) => { d.interviewPrep[0].talkingPoints[0].text = "I led the NGO's M&E work and successfully reduced reporting delays."; }), CTX_EN, "en");
  assert.ok(meaning(point).some((v) => v.startsWith(`${pointPath}:inflated_scope:authority`)), JSON.stringify(meaning(point)));
  assert.ok(meaning(point).some((v) => v.startsWith(`${pointPath}:unsupported_outcome`)));

  // Arabic: inflated authority and outcome are caught; honest rewording of ev_2 passes.
  const arBullet0 = (text) => audit(mutate(VALID_AR, (d) => { d.tailoredCvBullets[0].text = text; }), CTX_AR, "ar");
  // ev_2: "أعددت القيود اليومية والتسويات البنكية الشهرية باستخدام QuickBooks."
  assert.deepEqual(meaning(arBullet0("أعددت القيود اليومية والتسويات البنكية الشهرية باستخدام QuickBooks.")), []);
  assert.deepEqual(meaning(arBullet0("قدت فريق إعداد القيود اليومية والتسويات البنكية الشهرية باستخدام QuickBooks.")), ["tailoredCvBullets[0].text:inflated_scope:authority:قدت"]);
  assert.deepEqual(meaning(arBullet0("أعددت القيود اليومية والتسويات البنكية باستخدام QuickBooks، ما أدى إلى تحسين دقة الحسابات.")), ["tailoredCvBullets[0].text:unsupported_outcome:تحسين"], "an outcome word is judged once, as an outcome");

  // Scope the evidence itself states is allowed (helper, direct).
  assert.deepEqual(m.claimMeaningIssues("Led a team of 5 enumerators on a household survey.", ["Supervised 5 enumerators on a household survey."]), []);
  assert.deepEqual(m.claimMeaningIssues("Reduced reporting time by automating the survey cleaning.", ["Automated survey cleaning, which reduced reporting time."]), []);
  for (const code of MEANING) assert.ok(m.AUDIT_VIOLATION_CODES.includes(code));
}

// ---------------------------------------------------------------------------
// 6. Interview preparation: gaps only, honest focus, every key gap covered.
// ---------------------------------------------------------------------------
{
  expectViolation(audit(mutate(VALID_EN, (d) => { d.interviewPrep.push({ ...clone(d.interviewPrep[0]), requirementId: "req_1", focus: "partial" }); }), CTX_EN, "en"), "interview_not_gap_requirement");
  expectViolation(audit(mutate(VALID_EN, (d) => { d.interviewPrep[0].focus = "missing"; }), CTX_EN, "en"), "interview_focus_mismatch");
  expectViolation(audit(mutate(VALID_AR, (d) => { d.interviewPrep[0].focus = "partial"; }), CTX_AR, "ar"), "interview_focus_mismatch", "interviewPrep[0].focus");
  const dropped = audit(mutate(VALID_EN, (d) => { d.interviewPrep.pop(); }), CTX_EN, "en");
  assert.equal(expectViolation(dropped, "missing_interview_coverage").detail, "req_7");
  expectViolation(audit(mutate(VALID_EN, (d) => { d.interviewPrep.push(clone(d.interviewPrep[0])); }), CTX_EN, "en"), "duplicate_interview_requirement");
  // A gap acknowledgement only names gaps.
  expectViolation(audit(mutate(VALID_EN, (d) => { d.coverLetter.gapAcknowledgement.requirementIds = ["req_1"]; }), CTX_EN, "en"), "gap_acknowledgement_not_gap");
  // No CV bullets at all although proven requirements exist.
  expectViolation(audit(mutate(VALID_EN, (d) => { d.tailoredCvBullets = []; }), CTX_EN, "en"), "missing_cv_bullets");
}

// ---------------------------------------------------------------------------
// 7. Arabic / English output contract.
// ---------------------------------------------------------------------------
{
  expectViolation(audit(VALID_EN, CTX_EN, "ar"), "language_mismatch");
  expectViolation(audit(VALID_AR, CTX_AR, "en"), "language_mismatch");
  expectViolation(audit(mutate(VALID_AR, (d) => { d.coverLetter.closing = "Thank you for your time and consideration."; }), CTX_AR, "ar"), "language_mismatch", "coverLetter.closing");
  // Latin tool names inside Arabic text are fine, but must be grounded like any term.
  assert.equal(m.matchesLanguage("أعددت التسويات باستخدام QuickBooks.", "ar"), true);
  assert.deepEqual(m.extractClaimTerms("أعددت التسويات باستخدام QuickBooks وSAP.", "ar"), ["QuickBooks", "SAP"]);
  assert.deepEqual(m.extractNumbers("منذ ٢٠٢٥ و 1,200 حالة"), ["2025", "1200"]);
  // Shape: server-owned fields and unknown keys are refused, text is bounded.
  const shape = (change) => m.validateMaterialsDraft(mutate(VALID_EN, change));
  assert.deepEqual(shape((d) => { d.tailoredCvBullets[0].id = "cvb_1"; }).errors, [{ path: "$.tailoredCvBullets[0].id", code: "unknown_key" }]);
  assert.deepEqual(shape((d) => { d.coverLetter.greeting = "Dear Sir,"; }).errors, [{ path: "$.coverLetter.greeting", code: "unknown_key" }]);
  assert.equal(shape((d) => { d.coverLetter.body = []; }).ok, false);
  assert.equal(shape((d) => { d.tailoredCvBullets[0].coverage = "missing"; }).ok, false, "a bullet can never declare a gap coverage");
  assert.equal(shape((d) => { d.tailoredCvBullets[0].text = "x".repeat(301); }).ok, false);
  assert.equal(shape((d) => { d.interviewPrep[0].talkingPoints = []; }).ok, false);
  assert.equal(shape((d) => { d.coverLetter.opening = "Hidden\u0007text in the opening line."; }).ok, false);

  // Assembly: fixed greeting / sign-off per language, deterministic text.
  const en = m.assembleApplicationMaterials(m.validateMaterialsDraft(clone(VALID_EN)).value, { language: "en", evaluationId: EVAL_EN, options: NO_OPTIONS });
  assert.equal(en.contractVersion, m.APPLICATION_MATERIALS_CONTRACT_VERSION);
  assert.deepEqual(en.tailoredCvBullets.map((bullet) => bullet.id), ["cvb_1", "cvb_2", "cvb_3", "cvb_4", "cvb_5"]);
  assert.ok(en.coverLetter.text.startsWith("Dear Hiring Manager,\n\nI am writing"));
  assert.ok(en.coverLetter.text.endsWith("\n\nSincerely,"));
  const ar = m.assembleApplicationMaterials(m.validateMaterialsDraft(clone(VALID_AR)).value, { language: "ar", evaluationId: EVAL_AR, options: { companyName: "شركة النور", roleTitle: null } });
  assert.ok(ar.coverLetter.text.startsWith("السادة فريق التوظيف في شركة النور المحترمين،"));
  assert.ok(ar.coverLetter.text.endsWith("مع خالص الاحترام،"));
  assert.deepEqual(m.draftFromStoredMaterials(m.toStoredMaterials(ar)), m.validateMaterialsDraft(clone(VALID_AR)).value, "stored form round-trips");
}

// ---------------------------------------------------------------------------
// In-memory model of the run store (mirrors the review SQL RPCs).
// ---------------------------------------------------------------------------
function createStore({ mode = "enforced", perUserDailyLimit = 10, globalDailyLimit = null, evaluations = [RECORD_EN, RECORD_AR] } = {}) {
  const config = { mode };
  const evaluationsById = new Map(evaluations.map((record) => [record.id, clone(record)]));
  const rows = new Map();
  const keys = new Map();
  const usage = new Map();
  const calls = { load: [], begin: [], complete: [] };
  let sequence = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const count = (scope) => usage.get(scope) ?? 0;

  const repository = {
    async readConfiguration() {
      return { ...m.DEFAULT_APPLICATION_MATERIALS_CONFIGURATION, mode: config.mode, providerTimeoutMs: FAST * 4, supportOperationTimeoutMs: FAST };
    },
    async loadEvaluation(userId, evaluationId) {
      calls.load.push({ userId, evaluationId });
      const record = evaluationsById.get(evaluationId);
      return record && record.userId === userId ? clone(record) : null;
    },
    async beginGeneration(input) {
      calls.begin.push(clone(input));
      await tick();
      // ---- one atomic section, like begin_application_materials ----
      if (config.mode !== "shadow" && config.mode !== "enforced") return { state: "disabled" };
      const evaluation = evaluationsById.get(input.evaluationId);
      if (!evaluation || evaluation.userId !== input.userId || evaluation.status !== "succeeded") return { state: "evaluation_not_found" };
      const key = `${input.userId}:${input.evaluationId}:${input.language}:${input.idempotencyKey}`;
      const existing = rows.get(keys.get(key));
      if (existing && existing.requestSha256 !== input.requestSha256) return { state: "idempotency_conflict" };
      if (existing?.status === "succeeded") {
        const { tailoredCvBullets, coverLetter, coverLetterSections, interviewPrep } = existing;
        return { state: "completed", materialsId: existing.id, stored: clone({ tailoredCvBullets, coverLetter, coverLetterSections, interviewPrep }) };
      }
      if (existing?.status === "reserved") {
        if (!existing.leaseExpired) return { state: "in_progress" };
        Object.assign(existing, { leaseToken: uuid(), leaseExpired: false });
        return { state: "resumed", materialsId: existing.id, leaseToken: existing.leaseToken };
      }
      const userScope = `user:${input.userId}`;
      if (perUserDailyLimit <= 0 || (globalDailyLimit ?? 1) <= 0) return { state: "quota_exceeded" };
      if (count(userScope) >= perUserDailyLimit) return { state: "quota_exceeded" };
      if (globalDailyLimit !== null && count("global") >= globalDailyLimit) return { state: "quota_exceeded" };
      usage.set(userScope, count(userScope) + 1);
      usage.set("global", count("global") + 1);
      const fresh = { status: "reserved", quotaCharged: true, leaseToken: uuid(), leaseExpired: false, tailoredCvBullets: null, coverLetter: null, coverLetterSections: null, interviewPrep: null, auditPassed: null, auditReport: null };
      if (existing) {
        Object.assign(existing, fresh);
        return { state: "started", materialsId: existing.id, leaseToken: existing.leaseToken };
      }
      const row = { id: uuid(), userId: input.userId, evaluationId: input.evaluationId, language: input.language, idempotencyKey: input.idempotencyKey, requestSha256: input.requestSha256, ...fresh, history: [] };
      rows.set(row.id, row);
      keys.set(key, row.id);
      return { state: "started", materialsId: row.id, leaseToken: row.leaseToken };
    },
    async completeGeneration(materialsId, leaseToken, record) {
      calls.complete.push({ materialsId, record: clone(record) });
      await tick();
      const row = rows.get(materialsId);
      if (!row || row.status !== "reserved" || row.leaseToken !== leaseToken) return false;
      const succeeded = record.status === "succeeded";
      // The SQL refuses these outright.
      assert.ok(!succeeded || (record.stored && record.auditReport && record.auditPassed !== null), "a succeeded run carries materials and audit");
      assert.ok(!(succeeded && record.mode === "enforced" && !record.auditPassed), "ENFORCED never stores failed materials");
      if (!succeeded && !record.providerCalled && row.quotaCharged) {
        usage.set(`user:${row.userId}`, count(`user:${row.userId}`) - 1);
        usage.set("global", count("global") - 1);
        row.quotaCharged = false;
      }
      row.history.push(record.outcome);
      Object.assign(row, {
        status: record.status,
        outcome: record.outcome,
        mode: record.mode,
        record: clone(record),
        tailoredCvBullets: succeeded ? clone(record.stored.tailoredCvBullets) : null,
        coverLetter: succeeded ? record.stored.coverLetter : null,
        coverLetterSections: succeeded ? clone(record.stored.coverLetterSections) : null,
        interviewPrep: succeeded ? clone(record.stored.interviewPrep) : null,
        auditPassed: record.auditPassed,
        auditReport: clone(record.auditReport),
        leaseToken: null,
      });
      return true;
    },
  };
  const all = () => [...rows.values()];
  return { config, rows, usage, calls, repository, all, count, expireLeases() { for (const row of rows.values()) row.leaseExpired = true; } };
}

const SNAKE = {
  tailoredCvBullets: "tailored_cv_bullets", coverLetter: "cover_letter", interviewPrep: "interview_prep",
  requirementId: "requirement_id", evidenceItemId: "evidence_item_id", requirementIds: "requirement_ids", evidenceItemIds: "evidence_item_ids",
  gapAcknowledgement: "gap_acknowledgement", talkingPoints: "talking_points", honestFraming: "honest_framing",
};
const toProviderSnakeCase = (value) => Array.isArray(value)
  ? value.map(toProviderSnakeCase)
  : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).map(([key, item]) => [SNAKE[key] || key, toProviderSnakeCase(item)]))
  : value;

const openAIReply = (draft) => new Response(JSON.stringify({
  status: "completed",
  model: "gpt-5-mini-2026-08-07",
  output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(toProviderSnakeCase(draft)) }] }],
  usage: { input_tokens: 3000, output_tokens: 1200, total_tokens: 4200 },
}), { status: 200 });

/** answers: one draft (or Response, or async function) per provider call; the last repeats. */
function fakeOpenAI(answers, { apiKey = "materials-test-key" } = {}) {
  const sent = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ url, init, body });
    const answer = answers[Math.min(sent.length - 1, answers.length - 1)];
    const value = typeof answer === "function" ? await answer(init) : answer;
    return value instanceof Response ? value : openAIReply(value);
  };
  return { sent, provider: m.createOpenAIApplicationMaterialsProvider(apiKey, fetcher) };
}

const bodyFor = (evaluationId, language, extra = {}) => ({ evaluationId, language, idempotencyKey: KEY_1, ...extra });

async function run({ store = createStore(), openai = fakeOpenAI([VALID_EN]), userId = USER_A, body = bodyFor(EVAL_EN, "en") } = {}) {
  const outcome = await m.runApplicationMaterialsForUser(userId, body, { repository: store.repository, provider: openai.provider, now: () => Date.UTC(2026, 11, 15) });
  return { outcome, store, openai };
}

// ---------------------------------------------------------------------------
// 8. End to end (ENFORCED): grounded generation, stored once, charged once.
// ---------------------------------------------------------------------------
{
  const { outcome, store, openai } = await run();
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(outcome.idempotentReplay, false);
  assert.equal(outcome.mode, "enforced");
  assert.deepEqual(outcome.audit, { passed: true, enforced: true, violations: [] });
  assert.equal(outcome.materials.evaluationId, EVAL_EN);
  assert.equal(outcome.materials.language, "en");
  assert.equal(outcome.materials.tailoredCvBullets[0].requirementId, "req_3");
  assert.equal(outcome.materials.tailoredCvBullets[0].evidenceItemId, "ev_2");

  // One provider call through the real adapter.
  assert.equal(openai.sent.length, 1);
  const sent = openai.sent[0];
  assert.equal(sent.url, "https://api.openai.com/v1/responses");
  assert.equal(sent.init.headers.Authorization, "Bearer materials-test-key");
  assert.ok(sent.init.signal instanceof AbortSignal);
  assert.equal(sent.body.store, false);
  assert.equal(sent.body.text.format.strict, true);
  assert.equal(sent.body.text.format.name, "application_materials");
  const input = JSON.parse(sent.body.input);
  assert.deepEqual(input.required_interview_requirement_ids, ["req_2", "req_4", "req_7"]);
  assert.ok(!input.requirements.some((requirement) => requirement.id === "req_6"), "duties of the role are not sent");
  assert.deepEqual(input.evidence.find((item) => item.id === "ev_1").linked_requirement_ids, ["req_2"]);
  // Data minimization: no identity data, no ids of the user or the run.
  for (const secret of ["candidate@example.test", "Test Candidate", USER_A, EVAL_EN, KEY_1, "full_name", "target_roles"]) {
    assert.ok(!sent.init.body.includes(secret), `provider never receives ${secret}`);
  }

  // Persisted: one charge, materials + audit + usage.
  const [row] = store.all();
  assert.equal(outcome.materialsId, row.id);
  assert.equal(row.status, "succeeded");
  assert.equal(row.auditPassed, true);
  assert.equal(row.coverLetter, outcome.materials.coverLetter.text);
  assert.deepEqual(row.tailoredCvBullets, outcome.materials.tailoredCvBullets);
  assert.deepEqual([store.count(`user:${USER_A}`), store.count("global")], [1, 1]);
  const record = row.record;
  assert.deepEqual(record.usage, { inputTokens: 3000, outputTokens: 1200, totalTokens: 4200 });
  assert.equal(record.providerModel, "gpt-5-mini-2026-08-07");
  assert.equal(record.providerCalled, true);
  assert.equal(record.contractVersion, m.APPLICATION_MATERIALS_CONTRACT_VERSION);
  assert.deepEqual(store.calls.load, [{ userId: USER_A, evaluationId: EVAL_EN }], "loaded by id AND the verified user");
  assert.match(store.calls.begin[0].requestSha256, /^[0-9a-f]{64}$/);

  // Arabic, with the user's company name in the fixed greeting.
  const arabic = await run({ openai: fakeOpenAI([VALID_AR]), body: bodyFor(EVAL_AR, "ar", { companyName: "  شركة   النور ", roleTitle: "محاسب/ة مالي/ة" }) });
  assert.equal(arabic.outcome.ok, true, JSON.stringify(arabic.outcome));
  assert.ok(arabic.outcome.materials.coverLetter.text.startsWith("السادة فريق التوظيف في شركة النور المحترمين،"));
  assert.equal(JSON.parse(arabic.openai.sent[0].body.input).company_name, "شركة النور");
  assert.match(arabic.openai.sent[0].body.instructions, /Write every text in Arabic/);
}

// ---------------------------------------------------------------------------
// 9. Idempotent replay: no AI, no new charge; key reuse with other options refused.
// ---------------------------------------------------------------------------
{
  const store = createStore();
  const openai = fakeOpenAI([VALID_EN]);
  const first = await run({ store, openai });
  const again = await run({ store, openai });
  assert.equal(again.outcome.ok, true);
  assert.equal(again.outcome.idempotentReplay, true);
  assert.equal(again.outcome.materialsId, first.outcome.materialsId);
  assert.deepEqual(again.outcome.materials, first.outcome.materials);
  assert.equal(openai.sent.length, 1, "no second provider call");
  assert.equal(store.count(`user:${USER_A}`), 1, "no second charge");
  assert.equal(store.calls.complete.length, 1);

  // Same key, other options: refused, never silently reused.
  const conflict = await run({ store, openai, body: bodyFor(EVAL_EN, "en", { companyName: "Another Org" }) });
  assert.deepEqual([conflict.outcome.ok, conflict.outcome.reason], [false, "idempotency_conflict"]);
  assert.equal(m.applicationMaterialsFailureResponse(conflict.outcome).status, 409);
  // The same key in the other language is a different run.
  const otherLanguage = await run({ store, openai: fakeOpenAI([VALID_AR]), body: bodyFor(EVAL_AR, "ar") });
  assert.equal(otherLanguage.outcome.ok, true);
  // A new key regenerates (and is charged).
  const fresh = await run({ store, openai, body: bodyFor(EVAL_EN, "en", { idempotencyKey: KEY_2 }) });
  assert.equal(fresh.outcome.ok, true);
  assert.equal(fresh.outcome.idempotentReplay, false);
  assert.notEqual(fresh.outcome.materialsId, first.outcome.materialsId);
  assert.equal(store.count(`user:${USER_A}`), 3);

  // Two concurrent identical requests: one generation, the other is told it is in progress.
  const raceStore = createStore();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = fakeOpenAI([async () => { await gate; return VALID_EN; }]);
  const racing = [run({ store: raceStore, openai: slow }), run({ store: raceStore, openai: slow })];
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  const outcomes = (await Promise.all(racing)).map((item) => item.outcome);
  assert.deepEqual(outcomes.map((item) => (item.ok ? "ok" : item.reason)).sort(), ["in_progress", "ok"]);
  assert.equal(slow.sent.length, 1);
  assert.equal(raceStore.count(`user:${USER_A}`), 1);

  // An interrupted run (completion never confirmed) resumes after its lease without a new charge.
  const crashStore = createStore();
  const confirm = crashStore.repository.completeGeneration;
  crashStore.repository.completeGeneration = async () => { throw new Error("connection reset"); };
  const crashed = await run({ store: crashStore });
  assert.deepEqual([crashed.outcome.ok, crashed.outcome.reason], [false, "persistence_failed"]);
  assert.equal(crashStore.all()[0].status, "reserved");
  const blocked = await run({ store: crashStore });
  assert.equal(blocked.outcome.reason, "in_progress", "the lease is still held");
  crashStore.repository.completeGeneration = confirm;
  crashStore.expireLeases();
  const resumed = await run({ store: crashStore });
  assert.equal(resumed.outcome.ok, true);
  assert.equal(crashStore.count(`user:${USER_A}`), 1, "resumed without a new charge");
}

// ---------------------------------------------------------------------------
// 10. Ownership: another user's evaluation does not exist for you.
// ---------------------------------------------------------------------------
{
  const store = createStore();
  const openai = fakeOpenAI([VALID_EN]);
  const denied = await run({ store, openai, userId: USER_B });
  assert.deepEqual([denied.outcome.ok, denied.outcome.stage, denied.outcome.reason], [false, "request", "evaluation_not_found"]);
  assert.equal(m.applicationMaterialsFailureResponse(denied.outcome).status, 404);
  assert.deepEqual(store.calls.load, [{ userId: USER_B, evaluationId: EVAL_EN }]);
  assert.equal(store.calls.begin.length, 0);
  assert.equal(openai.sent.length, 0);
  assert.equal(store.count(`user:${USER_B}`), 0);
  // Defence in depth: the begin RPC re-checks ownership even if the read were bypassed.
  const direct = await store.repository.beginGeneration({ userId: USER_B, evaluationId: EVAL_EN, language: "en", idempotencyKey: KEY_1, requestSha256: "0".repeat(64) });
  assert.deepEqual(direct, { state: "evaluation_not_found" });
  // User A's completed materials are never replayed to user B under the same key.
  await run({ store, openai });
  const stillDenied = await run({ store, openai, userId: USER_B });
  assert.equal(stillDenied.outcome.reason, "evaluation_not_found");
  // A row that claims another owner is refused too.
  const forged = createStore({ evaluations: [{ ...RECORD_EN, userId: USER_B }] });
  forged.repository.loadEvaluation = async () => clone(RECORD_EN);
  const forgedOutcome = await run({ store: forged, userId: USER_B });
  assert.equal(forgedOutcome.outcome.reason, "evaluation_not_found");
}

// ---------------------------------------------------------------------------
// 11. ENFORCED rejects hallucinations; SHADOW delivers them flagged.
// ---------------------------------------------------------------------------
const HALLUCINATED_EN = mutate(VALID_EN, (d) => {
  d.tailoredCvBullets[0].evidenceItemId = "ev_99";
  d.tailoredCvBullets[1].coverage = "met";
});
const MISSING_CLAIMED_AR = mutate(VALID_AR, (d) => {
  d.tailoredCvBullets.push({ requirementId: "req_4", evidenceItemId: "ev_4", coverage: "met", text: "بكالوريوس محاسبة، 2023." });
});
{
  const store = createStore();
  const openai = fakeOpenAI([HALLUCINATED_EN, VALID_EN]);
  const rejected = await run({ store, openai });
  assert.deepEqual([rejected.outcome.ok, rejected.outcome.stage, rejected.outcome.reason], [false, "audit", "audit_rejected"]);
  assert.deepEqual(rejected.outcome.auditViolationCodes, ["overstated_coverage", "ungrounded_term", "unknown_evidence_id", "unsupported_paraphrase", "unverified_posting_keyword"], "an unknown id also leaves its words, keywords, and meaning ungrounded");
  assert.equal(m.applicationMaterialsFailureResponse(rejected.outcome).status, 502);
  const row = store.all()[0];
  assert.equal(row.status, "failed");
  assert.equal(row.outcome, "audit_rejected");
  assert.equal(row.coverLetter, null, "rejected text is never stored");
  assert.equal(row.tailoredCvBullets, null);
  assert.equal(row.auditPassed, false);
  assert.ok(row.auditReport.violations.some((violation) => violation.code === "unknown_evidence_id"), "the audit report is kept");
  assert.equal(store.count(`user:${USER_A}`), 1, "a paid provider call keeps its charge");
  // Retrying the same key starts over (a new, charged attempt) and can pass.
  const retried = await run({ store, openai });
  assert.equal(retried.outcome.ok, true);
  assert.equal(retried.outcome.materialsId, row.id);
  assert.equal(store.count(`user:${USER_A}`), 2);

  const missing = await run({ openai: fakeOpenAI([MISSING_CLAIMED_AR]), body: bodyFor(EVAL_AR, "ar") });
  assert.equal(missing.outcome.reason, "audit_rejected");
  assert.ok(missing.outcome.auditViolationCodes.includes("missing_requirement_claimed"));

  // SHADOW: the same output is delivered, flagged, and stored with its audit.
  const shadowStore = createStore({ mode: "shadow" });
  const shadowAI = fakeOpenAI([HALLUCINATED_EN]);
  const shadow = await run({ store: shadowStore, openai: shadowAI });
  assert.equal(shadow.outcome.ok, true);
  assert.equal(shadow.outcome.mode, "shadow");
  assert.equal(shadow.outcome.audit.passed, false);
  assert.equal(shadow.outcome.audit.enforced, false);
  assert.deepEqual(shadow.outcome.audit.violations.map((violation) => violation.code).sort(), ["overstated_coverage", "ungrounded_term", "ungrounded_term", "unknown_evidence_id", "unsupported_paraphrase", "unverified_posting_keyword"]);
  assert.deepEqual(shadow.outcome.audit.violations.find((violation) => violation.code === "unverified_posting_keyword"), { path: "tailoredCvBullets[0].text", code: "unverified_posting_keyword", detail: "kobotoolbox" });
  assert.equal(shadowStore.all()[0].status, "succeeded");
  assert.equal(shadowStore.all()[0].auditPassed, false);
  // Enforcement switched on later: the stored shadow output is re-audited and refused, at no cost.
  shadowStore.config.mode = "enforced";
  const replayed = await run({ store: shadowStore, openai: shadowAI });
  assert.equal(replayed.outcome.reason, "audit_rejected");
  assert.equal(shadowAI.sent.length, 1);
  assert.equal(shadowStore.count(`user:${USER_A}`), 1);

  // OFF: nothing happens at all.
  const offStore = createStore({ mode: "off" });
  const offAI = fakeOpenAI([VALID_EN]);
  const off = await run({ store: offStore, openai: offAI });
  assert.deepEqual([off.outcome.reason, m.applicationMaterialsFailureResponse(off.outcome).status], ["disabled", 503]);
  assert.equal(offAI.sent.length + offStore.calls.load.length + offStore.calls.begin.length, 0);
}

// ---------------------------------------------------------------------------
// 12. Failures: fail closed, charge only for paid calls.
// ---------------------------------------------------------------------------
{
  // No API key: refused before the evaluation is read or anything is charged.
  const store = createStore();
  const keyless = fakeOpenAI([VALID_EN], { apiKey: "" });
  const unconfigured = await run({ store, openai: keyless });
  assert.equal(unconfigured.outcome.reason, "provider_unconfigured");
  assert.deepEqual([keyless.sent.length, store.calls.begin.length, store.count(`user:${USER_A}`)], [0, 0, 0]);

  // Provider HTTP failure after the charge: kept (the call was made), and reported as retryable.
  const httpStore = createStore();
  const failing = await run({ store: httpStore, openai: fakeOpenAI([new Response("{}", { status: 500 })]) });
  assert.equal(failing.outcome.reason, "provider_failure");
  assert.deepEqual(httpStore.all()[0].record.validationErrorCodes, ["provider_http_500"]);
  assert.equal(httpStore.count(`user:${USER_A}`), 1);
  assert.equal(m.applicationMaterialsFailureResponse(failing.outcome).retryable, true);

  // Provider unconfigured at call time (no paid call): the charge is given back.
  const releaseStore = createStore();
  const throwing = { provider: { async generate() { throw new m.ApplicationMaterialsFailure("provider_unconfigured"); } }, sent: [] };
  const released = await run({ store: releaseStore, openai: throwing });
  assert.equal(released.outcome.reason, "provider_unconfigured");
  assert.equal(releaseStore.all()[0].record.providerCalled, false);
  assert.equal(releaseStore.count(`user:${USER_A}`), 0);

  // Timeout: aborted and reported.
  const timeout = await run({ openai: fakeOpenAI([async (init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))))]) });
  assert.equal(timeout.outcome.reason, "provider_timeout");

  // Malformed / truncated output.
  const malformed = await run({ openai: fakeOpenAI([mutate(VALID_EN, (d) => { delete d.interviewPrep; })]) });
  assert.equal(malformed.outcome.reason, "malformed_response");
  const truncated = await run({ openai: fakeOpenAI([new Response(JSON.stringify({ status: "incomplete", output: [] }), { status: 200 })]) });
  assert.equal(truncated.outcome.reason, "malformed_response");

  // Daily quota (atomic, in the store).
  const quotaStore = createStore({ perUserDailyLimit: 1 });
  assert.equal((await run({ store: quotaStore })).outcome.ok, true);
  const over = await run({ store: quotaStore, body: bodyFor(EVAL_EN, "en", { idempotencyKey: KEY_2 }) });
  assert.deepEqual([over.outcome.reason, m.applicationMaterialsFailureResponse(over.outcome).status], ["quota_exceeded", 429]);
  // ... but a replay of a completed run is still free.
  assert.equal((await run({ store: quotaStore })).outcome.idempotentReplay, true);

  // Evaluations that cannot ground anything.
  const notDone = await run({ store: createStore({ evaluations: [{ ...RECORD_EN, status: "failed", result: null }] }) });
  assert.equal(notDone.outcome.reason, "evaluation_not_completed");
  const broken = await run({ store: createStore({ evaluations: [mutate(RECORD_EN, (r) => { r.result.contractVersion = "x"; })] }) });
  assert.equal(broken.outcome.reason, "evaluation_unreadable");
  const claimsOnly = mutate(RECORD_EN, (r) => {
    for (const item of r.evidenceCheckpoint.evidence.evidence) Object.assign(item, { tier: "CLAIMED_SKILL", isSubstantiated: false });
  });
  const nothing = createStore({ evaluations: [claimsOnly] });
  const ungrounded = await run({ store: nothing });
  assert.deepEqual([ungrounded.outcome.reason, nothing.calls.begin.length], ["no_grounded_evidence", 0], "refused before any charge");

  // Infrastructure down: fail closed.
  const down = createStore();
  down.repository.readConfiguration = async () => { throw new Error("down"); };
  assert.equal((await run({ store: down })).outcome.reason, "configuration_unavailable");
  const slowBegin = createStore();
  slowBegin.repository.beginGeneration = () => new Promise(() => {});
  assert.equal((await run({ store: slowBegin })).outcome.reason, "quota_unavailable");

  // Untrusted request body.
  for (const [body, path, code] of [
    [{ ...bodyFor(EVAL_EN, "en"), userId: USER_B }, "userId", "unknown_key"],
    [{ ...bodyFor(EVAL_EN, "en"), profile: {} }, "profile", "unknown_key"],
    [bodyFor("not-a-uuid", "en"), "evaluationId", "invalid_format"],
    [bodyFor(EVAL_EN, "fr"), "language", "invalid_enum"],
    [{ evaluationId: EVAL_EN, language: "en" }, "idempotencyKey", "invalid_format"],
    [bodyFor(EVAL_EN, "en", { idempotencyKey: "short" }), "idempotencyKey", "invalid_format"],
    [bodyFor(EVAL_EN, "en", { companyName: "<script>" }), "companyName", "invalid_characters"],
    [bodyFor(EVAL_EN, "en", { roleTitle: "x".repeat(121) }), "roleTitle", "too_long"],
  ]) {
    const invalid = await run({ body });
    assert.equal(invalid.outcome.reason, "invalid_request", JSON.stringify(body));
    assert.ok(invalid.outcome.errors.some((error) => error.path === path && error.code === code), `${path}: ${JSON.stringify(invalid.outcome.errors)}`);
  }
}

// ---------------------------------------------------------------------------
// 13. HTTP handler.
// ---------------------------------------------------------------------------
{
  const success = (await run()).outcome;
  const rejected = { ok: false, stage: "audit", reason: "audit_rejected", auditViolationCodes: ["unknown_evidence_id"], validationErrorCodes: ["internal"] };
  const handler = (overrides = {}) => m.createApplicationMaterialsHandler({
    authenticate: async (request) => (request.headers.get("Authorization") === "Bearer good" ? USER_A : null),
    hasAccess: async () => true,
    generate: async () => success,
    ...overrides,
  });
  const post = (body, headers = { Authorization: "Bearer good" }) =>
    new Request("http://localhost/generate-application-materials", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  const json = async (response) => ({ status: response.status, body: await response.json() });

  assert.equal((await handler()(new Request("http://localhost/", { method: "OPTIONS" }))).status, 200);
  assert.equal((await handler()(new Request("http://localhost/", { method: "GET" }))).status, 405);
  assert.deepEqual(await json(await handler()(post(bodyFor(EVAL_EN, "en"), {}))), { status: 401, body: { ok: false, error: "unauthorized" } });
  const denied = await json(await handler({ hasAccess: async () => false })(post(bodyFor(EVAL_EN, "en"))));
  assert.deepEqual(denied, { status: 403, body: { ok: false, error: "application_materials_access_denied" } });
  assert.equal((await handler()(post("x".repeat(m.APPLICATION_MATERIALS_MAX_REQUEST_BYTES + 1)))).status, 400);
  assert.equal((await handler()(post("{not json"))).status, 400);

  const ok = await json(await handler()(post(bodyFor(EVAL_EN, "en"))));
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.body).sort(), ["audit", "idempotentReplay", "materials", "materialsId", "mode", "ok"]);
  assert.equal(ok.body.materials.coverLetter.text, success.materials.coverLetter.text);

  const refused = await json(await handler({ generate: async () => rejected })(post(bodyFor(EVAL_EN, "en"))));
  assert.deepEqual(refused, { status: 502, body: { ok: false, error: "application_materials_rejected", stage: "audit", retryable: true, auditViolationCodes: ["unknown_evidence_id"] } });
  const notFound = await json(await handler({ generate: async () => ({ ok: false, stage: "request", reason: "evaluation_not_found" }) })(post(bodyFor(EVAL_EN, "en"))));
  assert.deepEqual(notFound, { status: 404, body: { ok: false, error: "evaluation_not_found", stage: "request", retryable: false } });
  const crashed = await json(await handler({ generate: async () => { throw new Error("boom"); } })(post(bodyFor(EVAL_EN, "en"))));
  assert.deepEqual(crashed, { status: 500, body: { ok: false, error: "application_materials_unavailable", retryable: true } });
}

// ---------------------------------------------------------------------------
// 14. Supabase adapter: exact RPC parameters, strict readers.
// ---------------------------------------------------------------------------
const sql = (await readFile(path.resolve("supabase/application_materials_review.sql"), "utf8")).replace(/\r\n?/g, "\n");
const sqlParams = (name) => {
  const header = sql.match(new RegExp(`create or replace function public\\.${name}\\(([\\s\\S]*?)\\)\\nreturns`));
  assert.ok(header, `${name} defined`);
  return header[1].split(",").map((line) => line.trim().split(/\s+/));
};
{
  const rpcCalls = [];
  const queries = [];
  const client = {
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      if (name === "begin_application_materials") return { data: { state: "started", materials_id: "00000000-0000-4000-8000-000000000001", lease_token: "00000000-0000-4000-8000-000000000002" }, error: null };
      return { data: true, error: null };
    },
    from: (table) => {
      const query = { table, filters: [], select(columns) { this.columns = columns; return this; }, eq(column, value) { this.filters.push([column, value]); return this; }, async maybeSingle() { return { data: null, error: null }; } };
      queries.push(query);
      return query;
    },
  };
  const repository = m.createSupabaseApplicationMaterialsRepository(client);
  assert.equal(await repository.loadEvaluation(USER_B, EVAL_EN), null);
  assert.equal(queries[0].table, "job_evaluations");
  assert.deepEqual(queries[0].filters, [["id", EVAL_EN], ["user_id", USER_B]], "ownership is part of the query");
  await repository.beginGeneration({ userId: USER_A, evaluationId: EVAL_EN, language: "en", idempotencyKey: KEY_1, requestSha256: "a".repeat(64) });
  const { outcome } = await run();
  await repository.completeGeneration("00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", {
    status: "succeeded", outcome: "succeeded", mode: "enforced", providerCalled: true, validationErrorCodes: [],
    contractVersion: m.APPLICATION_MATERIALS_CONTRACT_VERSION, stored: m.toStoredMaterials(outcome.materials),
    auditPassed: true, auditReport: { passed: true }, usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 }, providerModel: "gpt-5-mini", latencyMs: 5,
  });
  for (const name of ["begin_application_materials", "complete_application_materials"]) {
    const args = rpcCalls.find((call) => call.name === name).args;
    assert.deepEqual(Object.keys(args).sort(), sqlParams(name).map(([param]) => param).sort(), `${name} parameters`);
  }
  const completeArgs = rpcCalls.find((call) => call.name === "complete_application_materials").args;
  assert.equal(typeof completeArgs.p_cover_letter, "string");
  assert.ok(Array.isArray(completeArgs.p_tailored_cv_bullets));
  assert.ok(!("text" in completeArgs.p_cover_letter_sections), "sections exclude the rendered text");

  // Strict readers.
  assert.throws(() => m.readBeginMaterialsResult(null));
  assert.throws(() => m.readBeginMaterialsResult({ state: "started", materials_id: "nope", lease_token: "x" }));
  assert.throws(() => m.readBeginMaterialsResult({ state: "weird", materials_id: "00000000-0000-4000-8000-000000000001" }));
  assert.deepEqual(m.readBeginMaterialsResult({ state: "idempotency_conflict" }), { state: "idempotency_conflict" });
  assert.equal(m.readBeginMaterialsResult({ state: "completed", materials_id: "00000000-0000-4000-8000-000000000001", cover_letter: "x" }).stored.coverLetter, "x");
  const failingClient = { ...client, rpc: async () => ({ data: "true", error: null }) };
  await assert.rejects(() => m.createSupabaseApplicationMaterialsRepository(failingClient).completeGeneration("a", "b", { validationErrorCodes: [], stored: null }));
  // Unknown configuration is OFF.
  assert.equal(m.readApplicationMaterialsConfigurationRow({ mode: "ENFORCED" }).mode, "off");
  assert.equal(m.readApplicationMaterialsConfigurationRow({ mode: "shadow", provider_timeout_ms: 1 }).providerTimeoutMs, 60_000);
}

// ---------------------------------------------------------------------------
// 15. OpenAI adapter mapping.
// ---------------------------------------------------------------------------
{
  assert.deepEqual(m.mapOpenAIApplicationMaterials(toProviderSnakeCase(VALID_EN)), VALID_EN);
  const schema = m.OPENAI_APPLICATION_MATERIALS_SCHEMA;
  assert.deepEqual(schema.properties.tailored_cv_bullets.items.properties.coverage.enum, ["met", "partial", "offset"]);
  assert.deepEqual(schema.properties.interview_prep.items.properties.focus.enum, ["partial", "offset", "missing", "unverified"]);
  assert.ok(!("id" in schema.properties.tailored_cv_bullets.items.properties), "the provider never supplies ids");
  assert.equal(m.createOpenAIApplicationMaterialsProvider("").preflight(m.DEFAULT_APPLICATION_MATERIALS_CONFIGURATION), "provider_unconfigured");
  assert.equal(m.createOpenAIApplicationMaterialsProvider("k").preflight(m.DEFAULT_APPLICATION_MATERIALS_CONFIGURATION), null);
}

// ---------------------------------------------------------------------------
// 16. Review SQL: least privilege, RLS, atomic quota, idempotency, ownership.
// ---------------------------------------------------------------------------
{
  const code = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.match(sql, /^-- REVIEW ONLY/);
  assert.match(code, /^begin;$/m);
  assert.match(code, /^commit;$/m);
  for (const table of ["job_application_materials_configuration", "job_application_materials_daily_usage", "job_application_materials"]) {
    assert.match(code, new RegExp(`create table if not exists public\\.${table} \\(`));
    assert.match(code, new RegExp(`alter table public\\.${table} enable row level security;`));
    assert.match(code, new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated;`));
    assert.match(code, new RegExp(`grant select on table public\\.${table} to service_role;`));
  }
  assert.match(code, /evaluation_id uuid not null references public\.job_evaluations\(id\) on delete cascade/);
  assert.match(code, /user_id uuid not null references auth\.users\(id\) on delete cascade/);
  assert.match(code, /language text not null check \(language in \('ar', 'en'\)\)/);
  assert.match(code, /mode text not null default 'off' check \(mode in \('off', 'shadow', 'enforced'\)\)/, "ships OFF");
  for (const column of ["tailored_cv_bullets jsonb", "cover_letter text", "interview_prep jsonb", "audit_report jsonb", "input_tokens integer", "output_tokens integer", "total_tokens integer", "estimated_cost_usd numeric", "created_at timestamptz"]) {
    assert.ok(code.includes(column), column);
  }
  assert.match(code, /constraint job_application_materials_idempotency unique \(user_id, evaluation_id, language, idempotency_key\)/);
  assert.match(code, /constraint job_application_materials_enforced_passed check/);
  // RLS: own rows only; user-facing columns only; no client writes.
  assert.match(code, /create policy job_application_materials_select_own\s+on public\.job_application_materials\s+for select\s+to authenticated\s+using \(\(select auth\.uid\(\)\) = user_id\);/);
  assert.equal((code.match(/create policy/g) || []).length, 1, "a single (select) policy");
  assert.doesNotMatch(code, /grant (insert|update|delete)/i);
  const columnGrant = code.match(/grant select \(([\s\S]*?)\) on table public\.job_application_materials to authenticated;/)[1];
  for (const hidden of ["idempotency_key", "request_sha256", "lease_token", "quota_", "input_tokens", "total_tokens", "estimated_cost_usd", "provider_model", "validation_error_codes", "latency_ms"]) {
    assert.ok(!columnGrant.includes(hidden), `${hidden} stays service-role only`);
  }
  for (const visible of ["tailored_cv_bullets", "cover_letter", "interview_prep", "audit_report", "evaluation_id", "language"]) assert.ok(columnGrant.includes(visible), visible);
  // RPCs: service role only, ownership inside the database, atomic quota, lease, charge rule.
  assert.equal((code.match(/if auth\.role\(\) <> 'service_role' then/g) || []).length, 2);
  assert.equal((code.match(/security definer\nset search_path = pg_catalog, public/g) || []).length, 2);
  assert.match(code, /e\.id = p_evaluation_id\s+and e\.user_id = p_user_id\s+and e\.status = 'succeeded'/);
  assert.match(code, /pg_advisory_xact_lock\(hashtextextended\(/);
  assert.match(code, /'state', 'idempotency_conflict'/);
  assert.match(code, /where u\.run_count < v_config\.per_user_daily_limit/);
  assert.match(code, /m\.lease_token = p_lease_token/);
  assert.match(code, /if not v_succeeded and not coalesce\(p_provider_called, true\) and v_row\.quota_charged then/, "charge given back only without a paid call");
  assert.match(code, /ENFORCED mode never stores materials that failed the audit/);
  // grant / revoke / rollback reference each exact function signature.
  for (const name of ["begin_application_materials", "complete_application_materials"]) {
    const signature = sqlParams(name).map(([, type]) => type).join(", ");
    const references = [...sql.matchAll(new RegExp(`${name}\\(\\s*(uuid[^)]*)\\)`, "g"))].map((match) => match[1].replace(/\s+/g, " ").trim());
    assert.equal(references.length, 3, `${name}: rollback + revoke + grant`);
    assert.ok(references.every((reference) => reference === signature), `${name}: signature mismatch (${references} vs ${signature})`);
  }
  assert.doesNotMatch(code, /profile_data|career_profiles|job_description\b/);
}

await rm(dir, { recursive: true, force: true });
console.log("application materials: PASS");
