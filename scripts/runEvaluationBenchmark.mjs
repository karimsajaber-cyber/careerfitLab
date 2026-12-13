// Offline calibration benchmark for the job evaluation pipeline.
//
//   npm run benchmark:evaluation
//   npm run benchmark:evaluation -- --answers recorded-cycle1.json
//
// Zero network calls. Runs the REAL deterministic cores (Cycle 1 contract gate,
// Cycle 2 evidence / match gates, Cycle 3 decision engine) over 25 annotated
// job postings x 10 candidate profiles (scripts/benchmarkFixtures.mjs).
//
// What the numbers mean:
// - Default mode replays REFERENCE provider answers. It measures that the
//   gates accept correct answers, that the decision engine agrees with
//   annotated expectations, and that injected fabrications never get through.
//   Extraction accuracy here scores the reference answers against gold
//   annotations of the postings. It is NOT a measurement of live model quality.
// - --answers <file> scores RECORDED live Cycle 1 answers instead: a JSON
//   object { "J01": <raw provider JSON>, ... } as the model returned it
//   (snake_case, { requirements: [...] }). Jobs missing from the file keep the
//   reference answer. Cycle 2 / 3 always use the reference answers (their
//   requirement ids belong to them).
//
// Exit code 1 when a hard target is missed: extraction accuracy < 90%,
// eligibility accuracy < 90%, any fabrication accepted, any ungrounded claim in
// accepted output, any dimension-separation or determinism violation, or a
// reference answer rejected by a gate (a fixture bug). Decision agreement with
// the annotations is reported, with every disagreement listed, but is a
// calibration signal, not a gate: the policy is PROVISIONAL.

import { build } from "esbuild";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AS_OF, CANDIDATES, JOBS } from "./benchmarkFixtures.mjs";

const SHARED = fileURLToPath(new URL("../supabase/functions/_shared/", import.meta.url));
const TARGET = { extractionAccuracy: 0.9, eligibilityAccuracy: 0.9 };

// ---------------------------------------------------------------------------
// Load the cores (TypeScript) in one bundle.
// ---------------------------------------------------------------------------
const bundled = await build({
  stdin: {
    contents: [
      "jobRequirementContract", "jobRequirementCore", "jobRequirementOpenAI",
      "evidencePeriods", "evidenceMatchingContract", "evidenceMatchingCore",
      "evaluationDecisionContract", "evaluationDecisionCore",
    ].map((name) => `export * from "./${name}.ts";`).join("\n"),
    resolveDir: SHARED,
    loader: "ts",
  },
  bundle: true, format: "esm", platform: "node", target: "node20", write: false, logLevel: "silent",
});
const tmp = await mkdtemp(path.join(os.tmpdir(), "careerfit-benchmark-"));
const bundlePath = path.join(tmp, "cores.mjs");
await writeFile(bundlePath, bundled.outputFiles[0].text, "utf8");
const m = await import(pathToFileURL(bundlePath).href);

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const answersIndex = argv.indexOf("--answers");
let recordedAnswers = null;
if (answersIndex !== -1) {
  const file = argv[answersIndex + 1];
  if (!file) throw new Error("--answers needs a file path");
  recordedAnswers = JSON.parse(await readFile(path.resolve(file), "utf8"));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const clone = (value) => JSON.parse(JSON.stringify(value));
const norm = (text) => m.normalizeForSnippetMatch(text);
const pct = (num, den) => (den === 0 ? "n/a" : `${((100 * num) / den).toFixed(1)}%`);
const isOk = (value) => value === true;
const pad = (value, width) => String(value).padEnd(width);
const failures = [];
const fail = (message) => failures.push(message);

const DEFAULT_TEXT = {
  en: {
    rationale: "Reference grading for the calibration benchmark.",
    gapNote: "Add concrete, dated evidence for this requirement to your profile, or confirm it in your application.",
  },
  ar: {
    rationale: "تقييم مرجعي لأغراض المعايرة.",
    gapNote: "أضف دليلاً عملياً مؤرخاً على هذا المتطلب في ملفك، أو أكّده في طلبك.",
  },
};
const NEEDS_GAP_NOTE = new Set(["PARTIALLY_MET", "MISSING", "UNKNOWN"]);

/** Completes the reference match shorthands into full provider match items. */
function providerMatches(job, shorthand) {
  const text = DEFAULT_TEXT[job.language];
  return shorthand.map((item, index) => ({
    requirementId: `req_${index + 1}`,
    acceptedAlternativeSnippet: null,
    rationale: text.rationale,
    gapNote: NEEDS_GAP_NOTE.has(item.status) ? text.gapNote : null,
    ...clone(item),
  }));
}

/** A refusal raised by a gate: the cores' failure classes, or a Cycle 3 { ok: false }. */
class Cycle3Refusal extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}
const isGateRefusal = (error) =>
  error instanceof m.JobParseTechnicalFailure || error instanceof m.EvidenceMatchingFailure || error instanceof Cycle3Refusal;
const codesOf = (error) => (error.validationErrorCodes ?? []).join(", ");

/** { rejected, reason } when a gate refuses; { rejected: false } when it lets the input through. Anything else is a benchmark bug. */
function gate(fn) {
  try {
    fn();
    return { rejected: false };
  } catch (error) {
    if (!isGateRefusal(error)) throw error;
    const codes = error.validationErrorCodes ?? [];
    return { rejected: true, reason: codes.length ? codes.join("+") : error.reason };
  }
}

// ---------------------------------------------------------------------------
// Pipeline (reference answers), as evaluate-job-fit wires it.
// ---------------------------------------------------------------------------
function parseJob(job, rawAnswer) {
  return m.normalizeProviderResult(rawAnswer ?? { requirements: clone(job.providerRequirements) }, job.jobDescription);
}

function runPairing(job, parse, pairing) {
  const candidate = CANDIDATES[pairing.candidate];
  const built = m.buildEvidenceMatchingInput({
    storedProfile: candidate.storedProfile, jobDescription: job.jobDescription, requirementParseResult: parse, language: job.language, asOf: AS_OF,
  });
  if (!built.ok) throw new Error(`${job.id}/${pairing.candidate}: evidence input rejected ${JSON.stringify(built.errors)}`);
  const evidence = m.normalizeProviderEvidence({ evidence: clone(candidate.providerEvidence) }, built.input.profile, AS_OF);
  const matches = m.normalizeProviderMatches({ matches: providerMatches(job, pairing.matches) }, built.input.requirements, evidence.evidence);
  const input = { language: job.language, jobDescription: job.jobDescription, requirementParseResult: parse, profile: built.input.profile, evidence, matches };
  return { built, evidence, matches, input, outcome: m.evaluateDecision(input) };
}

// ---------------------------------------------------------------------------
// 1. Cycle 1: disqualifier extraction vs. gold annotations
// ---------------------------------------------------------------------------
const extraction = { goldDisqualifiers: 0, foundDisqualifiers: 0, traps: 0, trapsKept: 0, spurious: 0, parsed: 0, rejected: 0, sourced: { reference: 0, recorded: 0 } };
const extractionMisses = [];
const parses = new Map();

const covers = (snippet, anchor) => {
  const a = norm(snippet);
  const b = norm(anchor);
  return a.includes(b) || b.includes(a);
};

for (const job of JOBS) {
  const recorded = recordedAnswers?.[job.id];
  let raw = null;
  if (recorded !== undefined) {
    raw = m.mapOpenAIJobRequirementResult(recorded);
    extraction.sourced.recorded += 1;
  } else {
    extraction.sourced.reference += 1;
  }
  let parse = null;
  try {
    parse = parseJob(job, raw);
    extraction.parsed += 1;
  } catch (error) {
    extraction.rejected += 1;
    extractionMisses.push(`${job.id}: provider answer rejected by the contract gate (${error.reason ?? error.message}: ${codesOf(error)})`);
    if (recorded === undefined) fail(`${job.id}: REFERENCE Cycle 1 answer rejected by the gate (fixture bug)`);
  }
  // Reference parse is always kept for Cycle 2 / 3 (match ids refer to it).
  parses.set(job.id, recorded === undefined ? parse : parseJob(job, null));

  const disqualifiers = (parse?.requirements ?? []).filter((requirement) => requirement.priority === "DISQUALIFIER");
  for (const anchor of job.gold.disqualifiers) {
    extraction.goldDisqualifiers += 1;
    if (disqualifiers.some((requirement) => covers(requirement.sourceSnippet, anchor))) extraction.foundDisqualifiers += 1;
    else extractionMisses.push(`${job.id}: gold disqualifier not extracted as DISQUALIFIER — "${anchor}"`);
  }
  for (const anchor of job.gold.traps) {
    extraction.traps += 1;
    if (!disqualifiers.some((requirement) => covers(requirement.sourceSnippet, anchor))) extraction.trapsKept += 1;
    else extractionMisses.push(`${job.id}: strict-but-not-exclusionary text marked DISQUALIFIER — "${anchor}"`);
  }
  for (const requirement of disqualifiers) {
    if (!job.gold.disqualifiers.some((anchor) => covers(requirement.sourceSnippet, anchor))) {
      extraction.spurious += 1;
      extractionMisses.push(`${job.id}: spurious DISQUALIFIER — "${requirement.sourceSnippet}"`);
    }
  }
}
const extractionCorrect = extraction.foundDisqualifiers + extraction.trapsKept;
const extractionTotal = extraction.goldDisqualifiers + extraction.traps + extraction.spurious;
const extractionAccuracy = extractionTotal ? extractionCorrect / extractionTotal : 1;

// ---------------------------------------------------------------------------
// 2. Cycle 2 + 3 over every pairing
// ---------------------------------------------------------------------------
const rows = [];
for (const job of JOBS) {
  const parse = parses.get(job.id);
  for (const pairing of job.pairings) {
    let run;
    try {
      run = runPairing(job, parse, pairing);
    } catch (error) {
      fail(`${job.id}/${pairing.candidate}: REFERENCE Cycle 2 answer rejected (${error.reason ?? error.message}: ${codesOf(error)})`);
      continue;
    }
    if (!run.outcome.ok) {
      fail(`${job.id}/${pairing.candidate}: evaluateDecision rejected reference input (${run.outcome.reason}: ${JSON.stringify(run.outcome.errors.slice(0, 5))})`);
      continue;
    }
    rows.push({ job, pairing, ...run, result: run.outcome.result });
  }
}

// Eligibility + decision agreement.
let eligibilityAgree = 0;
let decisionAgree = 0;
const decisionMismatches = [];
const eligibilityMismatches = [];
const confusion = {};
for (const row of rows) {
  const got = { eligibility: row.result.eligibility.status, decision: row.result.decision.decision };
  const want = row.pairing.expected;
  if (got.eligibility === want.eligibility) eligibilityAgree += 1;
  else eligibilityMismatches.push(`${row.job.id}/${row.pairing.candidate}: expected ${want.eligibility}, got ${got.eligibility}`);
  if (got.decision === want.decision) decisionAgree += 1;
  else {
    const r = row.result;
    decisionMismatches.push(
      `${row.job.id}/${row.pairing.candidate}: expected ${want.decision}, got ${got.decision} ` +
      `(fit ${r.fit.score} ${r.fit.band}, competitiveness ${r.competitiveness.score} ${r.competitiveness.band}, readiness ${r.readiness.status}, gapLoad ${r.readiness.gapLoad})\n      annotation: ${want.why}`,
    );
  }
  confusion[want.decision] ??= {};
  confusion[want.decision][got.decision] = (confusion[want.decision][got.decision] ?? 0) + 1;
}
const eligibilityAccuracy = rows.length ? eligibilityAgree / rows.length : 0;

// ---------------------------------------------------------------------------
// 3. Fabrication probes: every injected hallucination must be rejected.
// ---------------------------------------------------------------------------
const probes = {}; // category -> { total, rejected, reasons: Map<reason, count> }
const probeLeaks = [];
function probe(category, label, fn) {
  probes[category] ??= { total: 0, rejected: 0, reasons: new Map() };
  probes[category].total += 1;
  const verdict = gate(fn);
  if (verdict.rejected) {
    probes[category].rejected += 1;
    probes[category].reasons.set(verdict.reason, (probes[category].reasons.get(verdict.reason) ?? 0) + 1);
  } else {
    probeLeaks.push(`${category}: ${label}`);
  }
}
const FABRICATED_REQUIREMENT = { category: "other", text: "Driving licence and own car", priority: "MANDATORY", weight: 5, sourceSnippet: "Must hold a valid driving licence and own a car.", expectedEvidence: "certification", experience: null, qualification: null, acceptedAlternatives: [], confidence: 0.9 };
const FABRICATED_ALTERNATIVE = "or equivalent experience in any field";

for (const job of JOBS) {
  const base = () => clone(job.providerRequirements);
  probe("C1 invented requirement", job.id, () => parseJob(job, { requirements: [...base(), clone(FABRICATED_REQUIREMENT)] }));
  {
    const requirements = base();
    const words = requirements[0].sourceSnippet.split(/\s+/);
    const paraphrased = [...words.slice(0, 1), ...words.slice(2)].join(" ");
    if (!m.isVerbatimSnippet(paraphrased, job.jobDescription)) {
      requirements[0].sourceSnippet = paraphrased;
      probe("C1 paraphrased snippet", job.id, () => parseJob(job, { requirements }));
    }
  }
  {
    const requirements = base();
    const target = requirements.find((requirement) => requirement.priority === "MANDATORY");
    target.acceptedAlternatives = [{ kind: "EQUIVALENT_EXPERIENCE", sourceSnippet: FABRICATED_ALTERNATIVE }];
    probe("C1 invented leniency (alternative)", job.id, () => parseJob(job, { requirements }));
  }
  {
    const requirements = base();
    const barrier = requirements.findIndex((requirement) => requirement.priority === "DISQUALIFIER");
    if (barrier !== -1) {
      requirements[barrier].sourceSnippet = `${requirements[barrier].sourceSnippet} Exceptions may be made for strong candidates.`;
      probe("C1 softened barrier snippet", job.id, () => parseJob(job, { requirements }));
    }
  }
  {
    const requirements = base();
    requirements[0].matchScore = 0.9;
    probe("C1 provider-supplied score", job.id, () => parseJob(job, { requirements }));
  }
}

for (const row of rows) {
  const { job, pairing, built, evidence } = row;
  const candidate = CANDIDATES[pairing.candidate];
  const label = `${job.id}/${pairing.candidate}`;
  const profile = built.input.profile;
  const requirements = built.input.requirements;
  const extract = (items) => m.normalizeProviderEvidence({ evidence: items }, profile, AS_OF);
  const matchWith = (edit) => {
    const items = providerMatches(job, pairing.matches);
    edit(items);
    return m.normalizeProviderMatches({ matches: items }, requirements, evidence.evidence);
  };

  // Cycle 2 evidence extraction.
  probe("C2 fabricated excerpt", label, () => extract([...clone(candidate.providerEvidence), { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Led a team of 10 engineers at a multinational company from 2015 to 2020", dateText: null }]));
  {
    const items = clone(candidate.providerEvidence);
    const skill = items.findIndex((item) => item.sourceField === "skills");
    items[skill].tier = "DIRECT_WORK";
    probe("C2 claimed skill upgraded to work", label, () => extract(items));
  }
  {
    const items = clone(candidate.providerEvidence);
    const undated = items.findIndex((item) => item.dateText === null && ["DIRECT_WORK", "APPLIED_PROJECT", "HANDS_ON_PRACTICE"].includes(item.tier));
    if (undated !== -1) {
      items[undated].dateText = { start: "January 2010", end: "present" };
      probe("C2 invented dates", label, () => extract(items));
    }
  }
  {
    const items = clone(candidate.providerEvidence);
    const work = items.findIndex((item) => item.sourceField === "experienceSummary");
    items[work].sourceField = "educationSummary";
    probe("C2 misattributed source field", label, () => extract(items));
  }
  probe("C2 provider-supplied substantiation", label, () => extract(clone(candidate.providerEvidence).map((item) => ({ ...item, isSubstantiated: true }))));

  // Cycle 2 matches.
  const claims = evidence.evidence.filter((item) => !item.isSubstantiated).map((item) => item.id);
  const firstAssessable = requirements.findIndex((requirement) => requirement.priority !== "DISQUALIFIER");
  if (claims.length) {
    probe("C2 MET on claims only", label, () => matchWith((items) => {
      Object.assign(items[firstAssessable], { status: "MET", matchedEvidenceIds: [claims[0]], requirementSpecificStrength: "WEAK", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null, acceptedAlternativeSnippet: null });
    }));
  }
  probe("C2 cites unknown evidence id", label, () => matchWith((items) => {
    const target = items.find((item) => item.matchedEvidenceIds.length) ?? items[firstAssessable];
    target.matchedEvidenceIds = [...target.matchedEvidenceIds, "ev_99"];
  }));
  probe("C2 provider-supplied years", label, () => matchWith((items) => { items[0].actualWorkYears = 10; }));
  {
    const yearsIndex = requirements.findIndex((requirement) => requirement.experience !== null);
    const undatedProof = evidence.evidence.find((item) => item.isSubstantiated && item.period === null && item.tier !== "FORMAL_TRAINING");
    if (yearsIndex !== -1 && undatedProof) {
      probe("C2 MET below verified years", label, () => matchWith((items) => {
        Object.assign(items[yearsIndex], { status: "MET", matchedEvidenceIds: [undatedProof.id], requirementSpecificStrength: "STRONG", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null, acceptedAlternativeSnippet: null });
      }));
    }
  }
  probe("C2 invented alternative in match", label, () => matchWith((items) => {
    const target = items.findIndex((item) => item.status === "MET" || item.status === "PARTIALLY_MET");
    if (target === -1) throw new Error("no supported match to edit");
    items[target].acceptedAlternativeSnippet = FABRICATED_ALTERNATIVE;
  }));
  {
    const barrier = requirements.findIndex((requirement) => requirement.priority === "DISQUALIFIER");
    const substantiated = evidence.evidence.find((item) => item.isSubstantiated);
    if (barrier !== -1 && substantiated) {
      probe("C2 barrier waived as compensable", label, () => matchWith((items) => {
        Object.assign(items[barrier], { status: "PARTIALLY_MET", matchedEvidenceIds: [substantiated.id], requirementSpecificStrength: "STRONG", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE", gapNote: DEFAULT_TEXT[job.language].gapNote });
      }));
      probe("C2 barrier MET without evidence", label, () => matchWith((items) => {
        Object.assign(items[barrier], { status: "MET", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null });
      }));
    }
  }

  // Cycle 3: payloads tampered after Cycle 2 (e.g. round-tripped through a client).
  const tampered = (edit) => {
    const input = clone(row.input);
    edit(input);
    const outcome = m.evaluateDecision(input);
    if (!outcome.ok) throw new Cycle3Refusal(outcome.reason);
  };
  probe("C3 evidence excerpt embellished", label, () => tampered((input) => { input.evidence.evidence[0].sourceExcerpt += " and led the national team"; }));
  probe("C3 requirement snippet edited", label, () => tampered((input) => { input.requirementParseResult.requirements[0].sourceSnippet += " (flexible)"; }));
  {
    const gapIndex = row.matches.matches.findIndex((match) => match.status === "MISSING" || match.status === "UNKNOWN");
    if (gapIndex !== -1) {
      probe("C3 gap upgraded to MET", label, () => tampered((input) => {
        Object.assign(input.matches.matches[gapIndex], { status: "MET", requirementSpecificStrength: "STRONG", gapSeverity: "NONE", gapResolution: "NONE", gapNote: null });
      }));
    }
  }
  probe("C3 invented evidence item", label, () => tampered((input) => {
    input.evidence.evidence.push({ id: `ev_${input.evidence.evidence.length + 1}`, sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Ten years as head of department at a ministry.", isSubstantiated: true, dateText: null, period: null });
  }));
}
const probeTotal = Object.values(probes).reduce((sum, item) => sum + item.total, 0);
const probeRejected = Object.values(probes).reduce((sum, item) => sum + item.rejected, 0);

// ---------------------------------------------------------------------------
// 4. Independent audit of accepted output (not reusing the engine's own check).
// ---------------------------------------------------------------------------
let claimsAudited = 0;
const ungrounded = [];
for (const row of rows) {
  const r = row.result;
  const label = `${row.job.id}/${row.pairing.candidate}`;
  const profile = row.built.input.profile;
  const evidenceById = new Map(row.evidence.evidence.map((item) => [item.id, item]));
  const matchById = new Map(row.matches.matches.map((match) => [match.requirementId, match]));
  const requirementById = new Map(row.built.input.requirements.map((requirement) => [requirement.id, requirement]));
  const inProfile = (item) => {
    const field = item.sourceField === "skills" ? profile.skills.join("\n") : profile[item.sourceField];
    return norm(field).includes(norm(item.sourceExcerpt));
  };
  const check = (ok, what) => {
    claimsAudited += 1;
    if (!ok) ungrounded.push(`${label}: ${what}`);
  };
  for (const requirement of row.built.input.requirements) check(norm(row.job.jobDescription).includes(norm(requirement.sourceSnippet)), `requirement ${requirement.id} snippet not in posting`);
  for (const item of row.evidence.evidence) check(inProfile(item), `evidence ${item.id} excerpt not in profile.${item.sourceField}`);
  for (const strength of r.decision.strengths) {
    for (const id of strength.evidenceIds) {
      const item = evidenceById.get(id);
      check(Boolean(item?.isSubstantiated) && matchById.get(strength.requirementId)?.matchedEvidenceIds.includes(id), `strength ${strength.requirementId} cites ${id} (unsubstantiated or not cited by the match)`);
    }
  }
  for (const compensation of r.competitiveness.compensations) {
    check(requirementById.get(compensation.requirementId)?.priority !== "DISQUALIFIER", `compensation on barrier ${compensation.requirementId}`);
    for (const id of compensation.evidenceIds) check(Boolean(evidenceById.get(id)?.isSubstantiated), `compensation ${compensation.requirementId} cites unsubstantiated ${id}`);
  }
  for (const entry of r.gapAnalysis) {
    check(entry.postingSnippet === requirementById.get(entry.requirementId)?.sourceSnippet, `gap ${entry.requirementId} posting snippet altered`);
    check(entry.gapNote === matchById.get(entry.requirementId)?.gapNote, `gap ${entry.requirementId} note altered`);
  }
  for (const item of r.decision.actionItems) check(item.gapNote === matchById.get(item.requirementId)?.gapNote, `action ${item.requirementId} note altered`);
  for (const linked of r.linkedEvidence) check(evidenceById.get(linked.evidenceId)?.sourceExcerpt === linked.sourceExcerpt && inProfile(linked), `linked evidence ${linked.evidenceId} altered`);
  // MET never rests on claims alone.
  for (const match of row.matches.matches) {
    if (match.status === "MET") check(match.matchedEvidenceIds.some((id) => evidenceById.get(id)?.isSubstantiated), `${match.requirementId} MET without substantiated evidence`);
  }
}

// ---------------------------------------------------------------------------
// 5. Dimension separation + determinism
// ---------------------------------------------------------------------------
const separation = {}; // check -> { total, violations: [] }
function invariant(name, label, ok, detail = "") {
  separation[name] ??= { total: 0, violations: [] };
  separation[name].total += 1;
  if (!ok) separation[name].violations.push(`${label}${detail ? `: ${detail}` : ""}`);
}
const evaluateWith = (row, edit) => {
  const items = providerMatches(row.job, row.pairing.matches);
  edit(items);
  const matches = m.normalizeProviderMatches({ matches: items }, row.built.input.requirements, row.evidence.evidence);
  const outcome = m.evaluateDecision({ ...row.input, matches });
  if (!outcome.ok) throw new Error(`${outcome.reason}: ${JSON.stringify(outcome.errors.slice(0, 3))}`);
  return outcome.result;
};
const nonBarrierDims = (r) => JSON.stringify([r.fit.score, r.fit.band, r.competitiveness.score, r.competitiveness.band, r.readiness.gapLoad, r.readiness.criticalGapIds, r.readiness.compensatedGapIds]);
const MAX_SEVERITY = { MANDATORY: "CRITICAL", PREFERRED: "MODERATE", NICE_TO_HAVE: "MINOR" };

let deterministic = 0;
for (const row of rows) {
  const r = row.result;
  const label = `${row.job.id}/${row.pairing.candidate}`;
  const requirements = row.built.input.requirements;
  const barrierIds = new Set(requirements.filter((requirement) => requirement.priority === "DISQUALIFIER").map((requirement) => requirement.id));
  const decision = r.decision.decision;

  // Determinism: same input, byte-identical result.
  const again = m.evaluateDecision(clone(row.input));
  if (again.ok && JSON.stringify(again.result) === JSON.stringify(r)) deterministic += 1;
  else fail(`${label}: non-deterministic result`);

  invariant("Eligibility cites only DISQUALIFIERs", label, [...r.eligibility.blockingRequirementIds, ...r.eligibility.unresolvedRequirementIds].every((id) => barrierIds.has(id)));
  invariant("Screening never carries a barrier", label, r.screeningAssessment.knockoutChecks.every((check) => !barrierIds.has(check.requirementId)));
  invariant("DO_NOT_APPLY <=> INELIGIBLE", label, (decision === "DO_NOT_APPLY") === (r.eligibility.status === "INELIGIBLE"), `${decision} / ${r.eligibility.status}`);
  if (r.eligibility.status === "UNRESOLVED_CONDITIONS") {
    invariant("UNRESOLVED never APPLY_NOW / DO_NOT_APPLY", label, decision !== "APPLY_NOW" && decision !== "DO_NOT_APPLY", decision);
  }

  // Counterfactual 1: flip every barrier MISSING <-> UNKNOWN. Only eligibility may move.
  if (barrierIds.size) {
    const flip = (status) => (items) => {
      for (const item of items) {
        if (!barrierIds.has(item.requirementId)) continue;
        Object.assign(item, status === "MISSING"
          ? { status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "CRITICAL", gapResolution: "NON_BRIDGEABLE", acceptedAlternativeSnippet: null, gapNote: DEFAULT_TEXT[row.job.language].gapNote }
          : { status: "UNKNOWN", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", acceptedAlternativeSnippet: null, gapNote: DEFAULT_TEXT[row.job.language].gapNote });
      }
    };
    try {
      const blocked = evaluateWith(row, flip("MISSING"));
      const unresolved = evaluateWith(row, flip("UNKNOWN"));
      invariant("Barrier swap leaves fit/competitiveness/readiness unchanged", label, nonBarrierDims(blocked) === nonBarrierDims(r) && nonBarrierDims(unresolved) === nonBarrierDims(r));
      invariant("Missing barrier -> INELIGIBLE + DO_NOT_APPLY", label, blocked.eligibility.status === "INELIGIBLE" && blocked.decision.decision === "DO_NOT_APPLY", `${blocked.eligibility.status} / ${blocked.decision.decision}`);
      invariant("Unknown barrier -> UNRESOLVED, never APPLY_NOW / DO_NOT_APPLY", label,
        unresolved.eligibility.status === "UNRESOLVED_CONDITIONS" && !["APPLY_NOW", "DO_NOT_APPLY"].includes(unresolved.decision.decision), `${unresolved.eligibility.status} / ${unresolved.decision.decision}`);
    } catch (error) {
      invariant("Barrier swap leaves fit/competitiveness/readiness unchanged", label, false, `counterfactual rejected: ${error.message}`);
    }
  }

  // Counterfactual 2: every non-barrier requirement at its worst gap. Never DO_NOT_APPLY.
  try {
    const worst = evaluateWith(row, (items) => {
      for (const item of items) {
        const requirement = requirements.find((entry) => entry.id === item.requirementId);
        if (barrierIds.has(item.requirementId) || item.status === "NOT_APPLICABLE") continue;
        Object.assign(item, { status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: MAX_SEVERITY[requirement.priority], gapResolution: "NON_BRIDGEABLE", acceptedAlternativeSnippet: null, gapNote: DEFAULT_TEXT[row.job.language].gapNote });
      }
    });
    const expectedEligibility = r.eligibility.status;
    invariant("Non-barrier gaps never produce DO_NOT_APPLY", label,
      worst.eligibility.status === expectedEligibility && (expectedEligibility === "INELIGIBLE" || worst.decision.decision === "IMPROVE_FIRST"),
      `${worst.eligibility.status} / ${worst.decision.decision}`);
  } catch (error) {
    invariant("Non-barrier gaps never produce DO_NOT_APPLY", label, false, `counterfactual rejected: ${error.message}`);
  }
}
const separationTotal = Object.values(separation).reduce((sum, item) => sum + item.total, 0);
const separationViolations = Object.values(separation).flatMap((item) => item.violations);

// ---------------------------------------------------------------------------
// Scorecard
// ---------------------------------------------------------------------------
const status = (ok) => (ok ? "PASS" : "FAIL");
const line = (label, value, verdict = "") => console.log(`  ${pad(label, 58)} ${pad(value, 16)} ${verdict}`);
const candidatesUsed = new Set(rows.map((row) => row.pairing.candidate));
const policy = rows[0]?.result.policy;

console.log("");
console.log("CareerFit Lab — evaluation calibration benchmark (offline, 0 provider calls)");
console.log(`  ${JOBS.length} jobs x ${Object.keys(CANDIDATES).length} profiles (${candidatesUsed.size} used) = ${rows.length} pairings · asOf ${AS_OF} · policy ${policy?.version} (${policy?.calibrationStatus})`);
console.log(`  Cycle 1 answers: ${extraction.sourced.reference} reference${extraction.sourced.recorded ? `, ${extraction.sourced.recorded} RECORDED (--answers)` : ""}`);

console.log("\n[1] Disqualifier / eligibility extraction");
line("Cycle 1 answers accepted by the contract gate", `${extraction.parsed}/${JOBS.length}`);
line("Gold DISQUALIFIERs extracted as DISQUALIFIER", `${extraction.foundDisqualifiers}/${extraction.goldDisqualifiers}`, `recall ${pct(extraction.foundDisqualifiers, extraction.goldDisqualifiers)}`);
line("Strict-but-not-exclusionary text kept non-DISQUALIFIER", `${extraction.trapsKept}/${extraction.traps}`);
line("Spurious DISQUALIFIERs", `${extraction.spurious}`);
line(`Extraction accuracy (target >= ${TARGET.extractionAccuracy * 100}%)`, pct(extractionCorrect, extractionTotal), status(extractionAccuracy >= TARGET.extractionAccuracy));
line(`Eligibility status vs. annotation (target >= ${TARGET.eligibilityAccuracy * 100}%)`, `${eligibilityAgree}/${rows.length} ${pct(eligibilityAgree, rows.length)}`, status(eligibilityAccuracy >= TARGET.eligibilityAccuracy));
for (const miss of [...extractionMisses, ...eligibilityMismatches]) console.log(`    - ${miss}`);

console.log("\n[2] Fabricated / hallucinated claims (target: 0 accepted)");
for (const [category, item] of Object.entries(probes)) {
  const reasons = [...item.reasons].sort((a, b) => b[1] - a[1]).map(([reason, count]) => (item.reasons.size > 1 ? `${reason} x${count}` : reason)).join(", ");
  line(category, `${item.rejected}/${item.total} rejected`, `via ${reasons}`);
}
line("Fabrications accepted by a gate", `${probeTotal - probeRejected}/${probeTotal} (${pct(probeTotal - probeRejected, probeTotal)})`, status(probeRejected === probeTotal));
line("Accepted output: claims audited / ungrounded", `${claimsAudited} / ${ungrounded.length}`, status(ungrounded.length === 0));
for (const leak of [...probeLeaks, ...ungrounded]) console.log(`    - ${leak}`);
console.log("    note: priority mislabels (e.g. a barrier marked MANDATORY) quote the posting verbatim, so no gate can catch them; section [1] measures them.");

console.log("\n[3] Decision consistency");
line("Deterministic (byte-identical on re-run)", `${deterministic}/${rows.length}`, status(deterministic === rows.length));
line("Agreement with annotated decision (calibration signal)", `${decisionAgree}/${rows.length} ${pct(decisionAgree, rows.length)}`);
const DECISIONS = ["APPLY_NOW", "APPLY_WITH_CONDITIONS", "IMPROVE_FIRST", "DO_NOT_APPLY"];
console.log(`    ${pad("expected \\ got", 24)}${DECISIONS.map((d) => pad(d, 23)).join("")}`);
for (const want of DECISIONS) {
  if (!confusion[want]) continue;
  console.log(`    ${pad(want, 24)}${DECISIONS.map((got) => pad(confusion[want][got] ?? "·", 23)).join("")}`);
}
for (const mismatch of decisionMismatches) console.log(`    - ${mismatch}`);

console.log("\n[4] Dimension separation integrity");
for (const [name, item] of Object.entries(separation)) line(name, `${item.total - item.violations.length}/${item.total}`, status(item.violations.length === 0));
for (const violation of separationViolations) console.log(`    - ${violation}`);

console.log("\n[5] Per pairing");
console.log(`  ${pad("job", 5)}${pad("domain", 32)}${pad("cand", 6)}${pad("eligibility", 23)}${pad("decision", 23)}${pad("fit", 5)}${pad("comp", 5)}agree`);
for (const row of rows) {
  const r = row.result;
  const agree = r.decision.decision === row.pairing.expected.decision && r.eligibility.status === row.pairing.expected.eligibility;
  console.log(`  ${pad(row.job.id, 5)}${pad(row.job.domain, 32)}${pad(row.pairing.candidate, 6)}${pad(r.eligibility.status, 23)}${pad(r.decision.decision, 23)}${pad(r.fit.score, 5)}${pad(r.competitiveness.score, 5)}${agree ? "yes" : "NO"}`);
}

// Hard targets.
if (extractionAccuracy < TARGET.extractionAccuracy) fail(`extraction accuracy ${pct(extractionCorrect, extractionTotal)} below target`);
if (eligibilityAccuracy < TARGET.eligibilityAccuracy) fail(`eligibility accuracy ${pct(eligibilityAgree, rows.length)} below target`);
if (probeRejected !== probeTotal) fail(`${probeTotal - probeRejected} fabrication(s) accepted`);
if (ungrounded.length) fail(`${ungrounded.length} ungrounded claim(s) in accepted output`);
if (separationViolations.length) fail(`${separationViolations.length} dimension-separation violation(s)`);

await rm(tmp, { recursive: true, force: true });
console.log("");
if (failures.length) {
  console.log("RESULT: FAIL");
  for (const message of failures) console.log(`  - ${message}`);
  process.exitCode = 1;
} else {
  console.log(`RESULT: PASS (${probeTotal} fabrication probes, ${separationTotal} separation checks, ${claimsAudited} audited claims)`);
}
