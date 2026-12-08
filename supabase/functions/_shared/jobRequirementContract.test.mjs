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
- At least 2 years of experience with   SQL and Power BI.
- Fluent English; Arabic is a plus.
- Applicants must be residents of the West Bank.
المؤهلات: بكالوريوس في الإحصاء أو مجال ذي صلة.`;

const req = (overrides = {}) => ({
  id: "req_1",
  category: "experience",
  text: "2+ years of SQL and Power BI experience",
  importance: "must_have",
  sourceSnippet: "At least 2 years of experience with SQL and Power BI.",
  expectedEvidence: "work_experience",
  isDisqualifier: false,
  confidence: 0.9,
  ...overrides,
});
const result = (requirements) => ({ contractVersion: c.JOB_REQUIREMENT_CONTRACT_VERSION, requirements });
const codes = (validation) => (validation.ok ? [] : validation.errors.map((e) => e.code));

// Valid: whitespace differences and Arabic text match verbatim.
const ok = c.validateJobRequirementParseResult(result([
  req(),
  req({ id: "req_2", category: "eligibility", text: "West Bank residency", sourceSnippet: "Applicants must be residents of the West Bank.", expectedEvidence: "self_declaration", isDisqualifier: true, confidence: null }),
  req({ id: "req_3", category: "education", text: "Bachelor's in Statistics or related", sourceSnippet: "بكالوريوس في الإحصاء أو مجال ذي صلة", expectedEvidence: "education_credential" }),
  req({ id: "req_4", category: "language", text: "Arabic", importance: "nice_to_have", sourceSnippet: "Arabic is a plus", expectedEvidence: "language_proficiency" }),
]), jd);
assert.equal(ok.ok, true, JSON.stringify(ok.errors));
assert.equal(ok.value.requirements.length, 4);

// Empty list is a valid parse (the Edge Function decides how to present it).
assert.equal(c.validateJobRequirementParseResult(result([]), jd).ok, true);

// Anti-hallucination: snippet must be the employer's words.
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ sourceSnippet: "5 years of Python experience" })]), jd)), ["snippet_not_in_source"]);
assert.deepEqual(codes(c.validateJobRequirementParseResult(result([req({ sourceSnippet: "at least 2 years" })]), jd)), ["snippet_not_in_source"], "case is not folded");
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
assert.ok(codes(c.validateJobRequirementParseResult(result([req({ isDisqualifier: true, importance: "nice_to_have" })]), jd)).includes("disqualifier_not_must_have"));
assert.ok(codes(c.validateJobRequirementParseResult(result(Array.from({ length: 61 }, (_, i) => req({ id: `req_${i + 1}` }))), jd)).includes("too_many_requirements"));

// Input validation.
assert.equal(c.validateJobDescriptionInput(jd).ok, true);
assert.deepEqual(codes(c.validateJobDescriptionInput("too short")), ["too_short"]);
assert.deepEqual(codes(c.validateJobDescriptionInput("x".repeat(20_001))), ["too_long"]);
assert.deepEqual(codes(c.validateJobDescriptionInput(42)), ["wrong_type"]);

await rm(dir, { recursive: true, force: true });
console.log("job requirement contract: PASS");
