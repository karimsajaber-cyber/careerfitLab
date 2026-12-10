import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const bundled = await build({ entryPoints: [path.resolve("supabase/functions/_shared/jobRequirementContract.ts")], bundle: true, format: "esm", platform: "node", target: "node20", write: false });
const dir = await mkdtemp(path.join(os.tmpdir(), "careerfit-job-contract-"));
const output = path.join(dir, "contract.mjs");
await writeFile(output, bundled.outputFiles[0].text, "utf8");
const c = await import(pathToFileURL(output).href);

const jd = `We are hiring a Data Analyst in Ramallah.
Requirements:
- At least 2 years of experience with   SQL and Power BI, or equivalent applied projects.
- Fluent English; Arabic is a plus.
- Applicants must be residents of the West Bank.
المؤهلات: بكالوريوس في الإحصاء أو مجال ذي صلة.
Preferred: a Power BI certification.`;

const req = (overrides = {}) => ({
  id: "req_1",
  category: "experience",
  text: "2+ years of SQL and Power BI experience",
  priority: "MANDATORY",
  weight: 8,
  sourceSnippet: "At least 2 years of experience with SQL and Power BI",
  expectedEvidence: "work_experience",
  experience: { minYears: 2, experienceType: "UNSPECIFIED", domain: "SQL and Power BI" },
  qualification: null,
  acceptedAlternatives: [{ kind: "APPLIED_PROJECTS", sourceSnippet: "or equivalent applied projects" }],
  confidence: 0.9,
  ...overrides,
});
const plain = { experience: null, qualification: null, acceptedAlternatives: [] };
const result = (requirements) => ({ contractVersion: c.JOB_REQUIREMENT_CONTRACT_VERSION, requirements });
const codes = (validation) => (validation.ok ? [] : validation.errors.map((e) => e.code));

// Valid: whitespace differences and Arabic text match verbatim; all four priorities.
const ok = c.validateJobRequirementParseResult(result([
  req(),
  req({ id: "req_2", category: "eligibility", text: "West Bank residency", priority: "DISQUALIFIER", weight: 10, sourceSnippet: "Applicants must be residents of the West Bank.", expectedEvidence: "self_declaration", ...plain, confidence: null }),
  req({ id: "req_3", category: "education", text: "Bachelor's in Statistics or related", weight: 6, sourceSnippet: "بكالوريوس في الإحصاء أو مجال ذي صلة", expectedEvidence: "education_credential", ...plain, qualification: { level: "BACHELOR", fields: ["الإحصاء"], relatedFieldsAccepted: true } }),
  req({ id: "req_4", category: "language", text: "Arabic", priority: "NICE_TO_HAVE", weight: 2, sourceSnippet: "Arabic is a plus", expectedEvidence: "language_proficiency", ...plain }),
  req({ id: "req_5", category: "skill", text: "Power BI certification", priority: "PREFERRED", weight: 4, sourceSnippet: "Preferred: a Power BI certification.", expectedEvidence: "certification", ...plain, qualification: { level: "CERTIFICATION", fields: ["Power BI"], relatedFieldsAccepted: false } }),
]), jd);
assert.equal(ok.ok, true, JSON.stringify(ok.errors));
assert.equal(ok.value.requirements.length, 5);
assert.deepEqual(ok.value.requirements.map((r) => r.priority), ["MANDATORY", "DISQUALIFIER", "MANDATORY", "NICE_TO_HAVE", "PREFERRED"]);
assert.deepEqual(ok.value.requirements[0].experience, { minYears: 2, experienceType: "UNSPECIFIED", domain: "SQL and Power BI" });
assert.equal(ok.value.requirements[0].acceptedAlternatives[0].kind, "APPLIED_PROJECTS");
assert.equal(c.isDisqualifier(ok.value.requirements[1]), true);
assert.equal(c.isDisqualifier(ok.value.requirements[0]), false);

// Weight: integer 1–10, inside its priority's band (a nice-to-have never outweighs a mandatory).
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ weight: 3 })]), jd)), ["weight_out_of_priority_range"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ priority: "NICE_TO_HAVE", weight: 9 })]), jd)), ["weight_out_of_priority_range"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ priority: "DISQUALIFIER", weight: 9 })]), jd)), ["weight_out_of_priority_range"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ weight: 11 })]), jd)), ["out_of_range"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ weight: 7.5 })]), jd)), ["wrong_type"]);
for (const [priority, [min, max]] of Object.entries(c.REQUIREMENT_WEIGHT_RANGE)) {
  assert.ok(min >= 1 && max <= 10 && min <= max, priority);
}
assert.ok(c.REQUIREMENT_WEIGHT_RANGE.NICE_TO_HAVE[1] < c.REQUIREMENT_WEIGHT_RANGE.MANDATORY[0], "bands never invert");
assert.ok(codes(c.validateJobRequirementParseResult(result([req({ priority: "must_have" })]), jd)).includes("invalid_enum"), "v0 importance values are gone");
assert.ok(codes(c.validateJobRequirementParseResult(result([req({ isDisqualifier: false })]), jd)).includes("unknown_key"), "v0 isDisqualifier is gone");

// Structured constraints: only where they make sense, and well-formed.
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ category: "skill" })]), jd)), ["constraint_not_allowed"], "years only on experience");
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ qualification: { level: "BACHELOR", fields: [], relatedFieldsAccepted: false } })]), jd)), ["constraint_not_allowed"], "qualification only on credentials");
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ experience: { minYears: 0, experienceType: "UNSPECIFIED", domain: null } })]), jd)), ["out_of_range"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ experience: { minYears: 2, experienceType: "PAID", domain: null } })]), jd)), ["invalid_enum"]);
assert.ok(codes(c.validateJobRequirementParseResult(result([req({ experience: { minYears: 2, experienceType: "RELEVANT" } })]), jd)).includes("missing_field"));
assert.equal(c.validateJobRequirementParseResult(result([req({ experience: null })]), jd).ok, true, "experience without stated years");

// Accepted alternatives must be stated by the posting, verbatim: no invented leniency.
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ acceptedAlternatives: [{ kind: "PORTFOLIO", sourceSnippet: "or a strong portfolio" }] })]), jd)), ["snippet_not_in_source"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ acceptedAlternatives: [{ kind: "BOOTCAMP", sourceSnippet: "or equivalent applied projects" }] })]), jd)), ["invalid_enum"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ acceptedAlternatives: Array(6).fill({ kind: "OTHER", sourceSnippet: "or equivalent applied projects" }) })]), jd)), ["too_many_items"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ acceptedAlternatives: null })]), jd)), ["wrong_type"]);

// Empty list is a valid parse (the Edge Function decides how to present it).
assert.equal(c.validateJobRequirementParseResult(result([]), jd).ok, true);

// Anti-hallucination: snippet must be the employer's words.
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ sourceSnippet: "5 years of Python experience" })]), jd)), ["snippet_not_in_source"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ sourceSnippet: "at least 2 years" })]), jd)), ["snippet_not_in_source"], "case is not folded");
assert.ok(codes(c.validateJobRequirementParseResult({ ...result([req()]), contractVersion: "job-requirements.v0" }, jd)).includes("wrong_contract_version"), "v0 payloads are rejected");
assert.equal(c.isVerbatimSnippet("بكالوريوس في الإحـــصاء", jd), true, "tatweel is ignored");

// The parser does not score.
assert.ok(codes(c.validateJobRequirementParseResult(result([req({ score: 80 })]), jd)).includes("unknown_key"));
assert.ok(codes(c.validateJobRequirementParseResult({ ...result([req()]), matchScore: 70 }, jd)).includes("unknown_key"));

// Structural failures.
assert.deepEqual(codes(c.validateJobRequirementParseResult(null, jd)), ["not_an_object"]);
assert.ok(codes(c.validateJobRequirementParseResult({ requirements: [] }, jd)).includes("missing_field"));
assert.ok(codes(c.validateJobRequirementParseResult({ ...result([]), contractVersion: "v999" }, jd)).includes("wrong_contract_version"));
const { confidence, ...noConfidence } = req();
assert.ok(codes(c.validateJobRequirementParseResult(result([noConfidence]), jd)).includes("missing_field"));
assert.ok(codes(c.validateJobRequirementParseResult(result([req({ category: "salary" })]), jd)).includes("invalid_enum"));
assert.ok(codes(c.validateJobRequirementParseResult(result([req({ confidence: 1.5 })]), jd)).includes("out_of_range"));
assert.ok(codes(c.validateJobRequirementParseResult(result([req({ id: "abc" })]), jd)).includes("invalid_id"));
assert.ok(codes(c.validateJobRequirementParseResult(result([req(), req()]), jd)).includes("duplicate_id"));
assert.ok(codes(c.validateJobRequirementParseResult(result(Array.from({ length: 61 }, (_, i) => req({ id: `req_${i + 1}` }))), jd)).includes("too_many_requirements"));

// The fixture postings carry exactly the inputs Cycles 2 / 3 use to separate explicit fulfillment
// from compensation and screening risk from barriers: minYears + experienceType, the posting's
// own alternatives (verbatim), and DISQUALIFIER only for explicit exclusions.
{
  const fixtures = await import(pathToFileURL(path.resolve("supabase/functions/_shared/jobRequirementFixtures.mjs")).href);
  const parse = (job) => {
    const value = { contractVersion: c.JOB_REQUIREMENT_CONTRACT_VERSION, requirements: job.providerRequirements.map((r, i) => ({ id: `req_${i + 1}`, ...r })) };
    const parsed = c.validateJobRequirementParseResult(value, job.jobDescription);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    return parsed.value.requirements;
  };
  const frontend = parse(fixtures.ENGLISH_FRONTEND_DEVELOPER);
  assert.deepEqual(frontend[0].experience, { minYears: 2, experienceType: "PROFESSIONAL", domain: frontend[0].experience.domain });
  assert.deepEqual(frontend[0].acceptedAlternatives.map((a) => a.kind), ["APPLIED_PROJECTS"]);
  assert.equal(frontend[0].priority, "MANDATORY", "a strict years condition is a screening risk, not a barrier");
  const accountant = parse(fixtures.ARABIC_ACCOUNTANT);
  assert.deepEqual([accountant[1].experience.minYears, accountant[1].experience.experienceType, accountant[1].acceptedAlternatives], [2, "UNSPECIFIED", []], "no alternative stated: applied years can only compensate");
  for (const job of [fixtures.ENGLISH_FRONTEND_DEVELOPER, fixtures.ARABIC_ACCOUNTANT, fixtures.ENGLISH_ME_OFFICER]) {
    const requirements = parse(job);
    assert.deepEqual(requirements.filter((r) => r.priority === "DISQUALIFIER").map((r) => r.category), ["eligibility"], "only the explicit exclusion is a barrier");
    assert.ok(requirements.every((r) => r.experience === null || r.priority !== "DISQUALIFIER"), "a years requirement is never a barrier in the fixtures");
  }
  // An alternative the posting does not state can never be added later to turn compensation into fulfillment.
  const invented = { ...fixtures.ARABIC_ACCOUNTANT.providerRequirements[1], acceptedAlternatives: [{ kind: "APPLIED_PROJECTS", sourceSnippet: "أو خبرة تطبيقية مكافئة" }] };
  const rejected = c.validateJobRequirementParseResult({ contractVersion: c.JOB_REQUIREMENT_CONTRACT_VERSION, requirements: [{ id: "req_1", ...invented }] }, fixtures.ARABIC_ACCOUNTANT.jobDescription);
  assert.deepEqual(codes(rejected), ["snippet_not_in_source"]);
}

// Input validation.
assert.equal(c.validateJobDescriptionInput(jd).ok, true);
assert.deepEqual(codes(c.validateJobDescriptionInput("too short")), ["too_short"]);
assert.deepEqual(codes(c.validateJobDescriptionInput("x".repeat(20_001))), ["too_long"]);
assert.deepEqual(codes(c.validateJobDescriptionInput(42)), ["wrong_type"]);

await rm(dir, { recursive: true, force: true });
console.log("job requirement contract: PASS");
