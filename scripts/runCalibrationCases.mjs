// Realistic calibration cases for evaluation-policy.v2-draft and the
// application-materials audit (meaning + keyword guards).
//
//   npm run calibrate:evaluation
//
// Zero network calls. Each case runs the REAL deterministic cores on the
// shared Cycle 1 / Cycle 2 fixtures (with small, labelled overrides) and checks
// the outcome a reviewer would expect. It does NOT tune anything: the
// compensation tolerances and time-to-close ranges stay PROVISIONAL. The
// printed observations are for review (Karim + Nesma) before calibration.
//
// Exit code 1 when a case's expectation is not met.

import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SHARED = fileURLToPath(new URL("../supabase/functions/_shared/", import.meta.url));
const fixture = (name) => import(pathToFileURL(path.join(SHARED, name)).href);
const { ARABIC_ACCOUNTANT, ENGLISH_FRONTEND_DEVELOPER, ENGLISH_ME_OFFICER } = await fixture("jobRequirementFixtures.mjs");
const { ARABIC_ACCOUNTANT_CANDIDATE, ENGLISH_ME_CANDIDATE, TEST_AS_OF } = await fixture("evidenceMatchingFixtures.mjs");
const { ENGLISH_CAREER_SWITCHER_CANDIDATE, ENGLISH_PROJECT_BUILDER_CANDIDATE, ENGLISH_STRONG_ME_CANDIDATE } = await fixture("evaluationDecisionFixtures.mjs");

const bundled = await build({
  stdin: {
    contents: ["jobRequirementContract", "evidencePeriods", "evidenceMatchingContract", "evidenceMatchingCore", "evaluationDecisionContract", "evaluationDecisionCore", "applicationMaterialsCore"]
      .map((name) => `export * from "./${name}.ts";`).join("\n"),
    resolveDir: SHARED,
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", target: "node20", write: false, logLevel: "silent",
});
const tmp = await mkdtemp(path.join(os.tmpdir(), "careerfit-calibration-"));
const bundlePath = path.join(tmp, "cores.mjs");
await writeFile(bundlePath, bundled.outputFiles[0].text, "utf8");
const m = await import(pathToFileURL(bundlePath).href);

const clone = (value) => JSON.parse(JSON.stringify(value));

/** Cycle 1 + 2 payloads exactly as the pipeline validates them, then Cycle 3. */
function evaluate(job, candidate, { requirementOverrides = {}, matchOverrides = {}, applicationWindowDays } = {}) {
  const requirementParseResult = {
    contractVersion: m.JOB_REQUIREMENT_CONTRACT_VERSION,
    requirements: job.providerRequirements.map((requirement, index) => ({ id: `req_${index + 1}`, ...clone(requirement), ...(requirementOverrides[`req_${index + 1}`] ?? {}) })),
  };
  const built = m.buildEvidenceMatchingInput({ storedProfile: candidate.storedProfile, jobDescription: job.jobDescription, requirementParseResult, language: job.language, asOf: TEST_AS_OF });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const evidence = m.normalizeProviderEvidence({ evidence: clone(candidate.providerEvidence) }, built.input.profile, TEST_AS_OF);
  const providerMatches = candidate.providerMatches.map((match) => ({ ...clone(match), ...(matchOverrides[match.requirementId] ?? {}) }));
  const matches = m.normalizeProviderMatches({ matches: providerMatches }, built.input.requirements, evidence.evidence);
  const outcome = m.evaluateDecision({ language: job.language, jobDescription: job.jobDescription, requirementParseResult, profile: built.input.profile, evidence, matches, applicationWindowDays });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return { result: outcome.result, evidence: evidence.evidence };
}

const rows = [];
const observations = [];
function check(group, label, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  rows.push({ group, label, actual: JSON.stringify(actual), expected: JSON.stringify(expected), pass });
}
const gap = (result, id) => result.gapAnalysis.find((entry) => entry.requirementId === id);
const fitOf = (result, id) => gap(result, id)?.closure.windowFit;
const summary = (result) => [result.decision.decision, result.applicationWindow.effect];

// ---------------------------------------------------------------------------
// A. Strong fit, minor gap inside the window.
// ---------------------------------------------------------------------------
{
  const { result } = evaluate(ENGLISH_FRONTEND_DEVELOPER, ENGLISH_PROJECT_BUILDER_CANDIDATE, { applicationWindowDays: 14 });
  check("A strong fit", "frontend + project builder, 14 days: decision / window effect", summary(result), ["APPLY_NOW", "NONE"]);
  check("A strong fit", "the only gap (NICE_TO_HAVE tool, profile update) fits", [gap(result, "req_5").closure.path, fitOf(result, "req_5")], ["PROFILE_UPDATE", "WITHIN_WINDOW"]);
}

// ---------------------------------------------------------------------------
// B. Years shortfall near the tolerance boundary: 6 verified years vs 8 required.
// v1's fixed rule (>= 75%) offset it for every priority; v2 depends on priority.
// ---------------------------------------------------------------------------
{
  const eightYears = (priority, weight, gapSeverity) => ({
    requirementOverrides: { req_2: { priority, weight, experience: { minYears: 8, experienceType: "PROFESSIONAL", domain: null } } },
    matchOverrides: { req_2: { status: "PARTIALLY_MET", gapSeverity, gapResolution: "COMPENSABLE", requirementSpecificStrength: "STRONG", gapNote: "Eight years are required; you have six verified." } },
  });
  const mandatory = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, eightYears("MANDATORY", 8, "CRITICAL")).result;
  const preferred = evaluate(ENGLISH_ME_OFFICER, ENGLISH_STRONG_ME_CANDIDATE, eightYears("PREFERRED", 6, "MODERATE")).result;
  const tol = (result) => result.competitiveness.compensations.find((c) => c.requirementId === "req_2")?.tolerance ?? m.compensationTolerance;
  check("B years boundary", "6 of 8, MANDATORY: offset? / decision", [mandatory.competitiveness.compensations.length > 0, mandatory.decision.decision], [false, "IMPROVE_FIRST"]);
  check("B years boundary", "6 of 8, PREFERRED: offset? / decision", [preferred.competitiveness.compensations.length > 0, preferred.decision.decision], [true, "APPLY_NOW"]);
  check("B years boundary", "PREFERRED tolerance recorded", tol(preferred), { shortfallYears: 2, allowedShortfallYears: 2, postingStatesAlternative: false });

  // Sweep: 10 required years, verified work 7.0–9.5, v1 rule vs v2 by priority.
  const priorities = ["MANDATORY", "PREFERRED", "NICE_TO_HAVE"];
  const sweep = [];
  for (let work = 7; work <= 9.5; work += 0.5) {
    const entry = (priority) => ({ requirement: { priority, experience: { minYears: 10, experienceType: "PROFESSIONAL", domain: null }, acceptedAlternatives: [] }, match: { actualWorkYears: work, equivalentAppliedYears: 0, acceptedAlternativeSnippet: null }, cited: [] });
    const v2 = priorities.map((priority) => {
      const tolerance = m.compensationTolerance(entry(priority));
      return tolerance.shortfallYears <= tolerance.allowedShortfallYears;
    });
    sweep.push({ work, v1: work >= 7.5, v2 });
  }
  check("B years boundary", "8 of 10 MANDATORY (v1 offset, v2 not: 2 years short > 1.5 cap)", sweep.find((row) => row.work === 8).v2[0], false);
  observations.push(
    "B. 10 required years, offset by verified work (v1 = fixed 75% | v2 MANDATORY / PREFERRED / NICE_TO_HAVE):",
    ...sweep.map((row) => `     ${row.work.toFixed(1)} yrs: v1 ${row.v1 ? "offset" : "  -   "} | v2 ${row.v2.map((ok) => (ok ? "offset" : "  -   ")).join(" / ")}`),
    "   -> v2 is stricter than v1 for MANDATORY senior requirements (capped at 1.5 years short) and looser for NICE_TO_HAVE.",
    `   -> 6 of 8 PREFERRED sits exactly on the 2-year cap (shortfall ${tol(preferred).shortfallYears} = allowed ${tol(preferred).allowedShortfallYears}): one month less would flip it.`,
  );
}

// ---------------------------------------------------------------------------
// C. Learnable skill gap within vs exceeding the window (Arabic accountant:
// the accounting system graded MODERATE + BRIDGEABLE, 21–60 days).
// ---------------------------------------------------------------------------
{
  const skill = { matchOverrides: { req_3: { gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE" } } };
  const results = Object.fromEntries([null, 90, 45, 14].map((days) => [String(days), evaluate(ARABIC_ACCOUNTANT, ARABIC_ACCOUNTANT_CANDIDATE, { ...skill, applicationWindowDays: days ?? undefined }).result]));
  check("C learnable skill", "no window: decision unchanged", summary(results.null), ["APPLY_WITH_CONDITIONS", "NONE"]);
  check("C learnable skill", "90 days: fits", [fitOf(results["90"], "req_3"), ...summary(results["90"])], ["WITHIN_WINDOW", "APPLY_WITH_CONDITIONS", "NONE"]);
  check("C learnable skill", "45 days: tight (fast estimate fits) -> not decisive", [fitOf(results["45"], "req_3"), ...summary(results["45"])], ["TIGHT", "APPLY_WITH_CONDITIONS", "NONE"]);
  check("C learnable skill", "14 days: exceeds, nothing argues for it", [fitOf(results["14"], "req_3"), ...summary(results["14"])], ["EXCEEDS_WINDOW", "IMPROVE_FIRST", "IMPROVE_FIRST"]);
  observations.push(
    "C. A MODERATE skill gap (21–60 days) only changes the decision below 21 days; TIGHT (21–59) never does.",
    "   -> Review: should TIGHT on a MANDATORY gap also cap the decision? Today it does not.",
  );
}

// ---------------------------------------------------------------------------
// D. Non-closeable years gap with a short deadline.
// ---------------------------------------------------------------------------
{
  const none = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE).result;
  const short = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE, { applicationWindowDays: 30 }).result;
  check("D years, short deadline", "2 of 3 years, no window", summary(none), ["APPLY_WITH_CONDITIONS", "NONE"]);
  check("D years, short deadline", "2 of 3 years, 30 days: time-bound, not learnable", [gap(short, "req_2").closure.path, gap(short, "req_2").closure.learnable, ...summary(short)], ["EXPERIENCE_TIME", false, "IMPROVE_FIRST", "IMPROVE_FIRST"]);
  const switcher = evaluate(ENGLISH_ME_OFFICER, ENGLISH_CAREER_SWITCHER_CANDIDATE, { applicationWindowDays: 45 }).result;
  check("D years, short deadline", "career switcher, 0 of 3 years, 45 days", [gap(switcher, "req_2").closure.windowFit, switcher.decision.decision], ["EXCEEDS_WINDOW", "IMPROVE_FIRST"]);
  observations.push(
    `D. 1 year short of 3 (MANDATORY, MODERATE): "${short.decision.headline}"`,
    "   -> Without a window this is APPLY_WITH_CONDITIONS; any window under 365 days turns it into IMPROVE_FIRST.",
    "   -> Review: for a MODERATE years gap, is IMPROVE_FIRST right, or should a years gap only cap at APPLY_WITH_CONDITIONS?",
  );
}

// ---------------------------------------------------------------------------
// E. CV bullets: valid paraphrase vs unsupported paraphrase / inflated claim,
// against the real verbatim excerpt "building KoboToolbox survey forms and
// cleaning data in Excel" (English M&E candidate, ev_2).
// ---------------------------------------------------------------------------
{
  const { evidence } = evaluate(ENGLISH_ME_OFFICER, ENGLISH_ME_CANDIDATE);
  const excerpt = evidence.find((item) => item.sourceExcerpt.startsWith("building KoboToolbox")).sourceExcerpt;
  const issues = (text) => m.claimMeaningIssues(text, [excerpt]).map((issue) => issue.code);
  const bullets = [
    ["valid paraphrase", "Created KoboToolbox survey forms and cleaned the survey data in Excel.", []],
    ["valid paraphrase", "Developed survey forms in KoboToolbox; cleaned collected data in Excel.", []],
    ["unsupported paraphrase", "Designed the monitoring framework and data quality strategy using KoboToolbox.", ["unsupported_paraphrase"]],
    ["inflated authority", "Led the team building KoboToolbox survey forms and cleaning data in Excel.", ["inflated_scope"]],
    ["inflated scale + ownership", "Single-handedly built organization-wide KoboToolbox survey forms.", ["inflated_scope", "inflated_scope"]],
    ["unsupported outcome", "Built KoboToolbox survey forms and cleaned data in Excel, improving data quality.", ["unsupported_outcome"]],
  ];
  for (const [kind, text, expected] of bullets) check("E CV meaning", `${kind}: ${text}`, issues(text), expected);
  observations.push(
    "E. Borderline wording that still PASSES (lexicon-based, not semantic understanding):",
    ...[
      "Owned the survey forms built in KoboToolbox and cleaned data in Excel.",
      "Took charge of building KoboToolbox survey forms and cleaning data in Excel.",
    ].map((text) => `     ${issues(text).length ? "flagged" : "passes "}: ${text}`),
    "   -> Idioms of ownership not in the lexicon (\"took charge of\") pass; SHADOW audit reports should measure how often the model uses them.",
  );
}

// ---------------------------------------------------------------------------
await rm(tmp, { recursive: true, force: true });
const width = Math.max(...rows.map((row) => row.group.length));
for (const row of rows) {
  console.log(`${row.pass ? "PASS" : "FAIL"}  ${row.group.padEnd(width)}  ${row.label}${row.pass ? "" : `\n        expected ${row.expected}\n        actual   ${row.actual}`}`);
}
console.log("\nCalibration observations (PROVISIONAL policy, nothing tuned):");
for (const line of observations) console.log(line);
const failed = rows.filter((row) => !row.pass).length;
console.log(`\nRESULT: ${failed ? "FAIL" : "PASS"} (${rows.length - failed}/${rows.length} cases)`);
if (failed) process.exit(1);
