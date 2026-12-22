// Evidence-grounded application materials — core (V1.5). No Supabase or
// provider code: every dependency is injected; nothing throws out of here.
//
// One request = one persisted evaluation of the verified user -> one provider
// call -> a deterministic audit -> one stored result.
//
// Rules this module enforces:
// - Identity comes only from the verified user id. The evaluation is loaded by
//   (evaluationId, user id): another user's evaluation is "not found", and the
//   begin RPC re-checks ownership inside PostgreSQL.
// - The only grounding is the stored evaluation (GroundingContext): requirement
//   coverage, verbatim evidence excerpts, approved offsets. Not the live profile.
// - The deterministic audit gate (auditApplicationMaterials) checks every
//   citation and every claim-bearing sentence. ENFORCED: any violation rejects
//   the output; nothing is delivered or stored. SHADOW: delivered with its
//   audit report, for calibration. OFF: no generation at all.
// - Idempotency: (evaluation, language, idempotencyKey) of a user is one run.
//   A completed run is returned as stored and re-audited: no quota, no AI. The
//   same key with different options is refused, never silently reused.
// - Quota: charged once per run, atomically, inside PostgreSQL
//   (begin_application_materials). A charge is given back only when no paid
//   provider call was made.
// - Keyword guard: a CV bullet or letter body paragraph may use a posting
//   keyword only when the evidence it cites uses it, or when it words a
//   requirement that evidence proves MET. Anything else is
//   unverified_posting_keyword: rejected under ENFORCED, flagged under SHADOW.
// - Meaning guard: the same sentences (and talking points) may not inflate
//   scope (authority, ownership, seniority, scale), claim an outcome, or
//   paraphrase beyond what the cited evidence states (claimMeaningIssues).
// - Data minimization: the provider sees requirement texts, coverage, and the
//   evidence excerpts already in the evaluation. No name, email, phone, user
//   id, or profile field outside those excerpts.

import {
  APPLICATION_MATERIALS_AUDIT_VERSION,
  APPLICATION_MATERIALS_CONTRACT_VERSION,
  APPLICATION_MATERIALS_LIMITS,
  ApplicationMaterials,
  ClaimableCoverage,
  GroundedRequirement,
  GroundingContext,
  MaterialsDraft,
  MaterialsLanguage,
  MaterialsOptions,
  RequirementCoverage,
  StoredEvaluationRecord,
  StoredMaterials,
  assembleApplicationMaterials,
  draftFromStoredMaterials,
  groundableRequirements,
  isClaimableCoverage,
  isInterviewFocus,
  readGroundingContext,
  requiredInterviewRequirementIds,
  toStoredMaterials,
  validateMaterialsDraft,
} from "./applicationMaterialsContract.ts";
import { canonicalSha256 } from "./evaluationReplaySignature.ts";
import type { RequirementPriority } from "./jobRequirementContract.ts";
import type { EvidenceSourceField, EvidenceTier } from "./evidenceMatchingContract.ts";

// ---------------------------------------------------------------------------
// Text analysis (deterministic, language-aware, no AI).
// ---------------------------------------------------------------------------
const ARABIC_LETTER = /[ء-غف-يٱ-ۓۺ-ۿ]/g;
const LATIN_LETTER = /[A-Za-z]/g;

/** Grounding comparison form: case, Arabic diacritics / tatweel / letter variants, digits, invisible marks. */
export function normalizeForGrounding(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Words never span scripts: an attached Arabic conjunction ("وSAP") still yields the Latin term "SAP".
const TOKEN = /[ء-غـ-ْ٠-٩ٰ-ۓ۰-ۿ]+|[A-Za-z0-9][A-Za-z0-9+#&.'\-]*|[\p{L}\p{N}]+/gu;
const trimToken = (token: string) => token.replace(/^[.'\-&]+/, "").replace(/[.'\-&]+$/, "").replace(/'s$/i, "");

/** Capitalized words that are never a skill claim on their own. */
const NEUTRAL_CAPITALIZED = new Set([
  "i", "i'm", "i've", "i'd", "i'll", "dear", "sincerely", "regards", "hiring", "manager", "team", "cv", "ok",
  "mr", "mrs", "ms", "dr", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
]);

const isSentenceInitial = (text: string, index: number) => {
  const before = text.slice(0, index).trimEnd();
  return before === "" || /[.!?:;"“«(\n\-–—•]$/.test(before);
};

/**
 * Skill-like terms a sentence asserts: acronyms (SQL, M&E), tool and version
 * names (C++, Node.js, ISO9001), internal capitals (JavaScript), capitalized
 * words mid-sentence (Python, Arabic). In Arabic text every Latin-script token
 * is such a term. Plain lowercase words are not terms (see gap tokens).
 */
export function extractClaimTerms(text: string, language: MaterialsLanguage): string[] {
  const source = text.normalize("NFKC").replace(/[’‘`]/g, "'");
  const terms: string[] = [];
  for (const match of source.matchAll(TOKEN)) {
    const token = trimToken(match[0]);
    if (!token || !/[A-Za-z]/.test(token)) continue;
    if (NEUTRAL_CAPITALIZED.has(token.toLowerCase())) continue;
    const uppercase = (token.match(/[A-Z]/g) || []).length;
    const isTerm = language === "ar" ||
      /\d/.test(token) ||
      /[+#]/.test(token) ||
      /[A-Za-z]\.[A-Za-z]/.test(token) ||
      uppercase >= 2 ||
      /^[a-z]+[A-Z]/.test(token) ||
      (/^[A-Z]/.test(token) && !isSentenceInitial(source, match.index ?? 0));
    if (isTerm) terms.push(token);
  }
  return [...new Set(terms)];
}

/** Numbers a sentence states (Arabic-Indic digits included, thousands separators ignored). */
export function extractNumbers(text: string): string[] {
  const normalized = normalizeForGrounding(text).replace(/(\d)[,٬](?=\d{3}\b)/g, "$1");
  return [...new Set((normalized.match(/\d+(?:[.,٫]\d+)?/g) || []).map((value) => value.replace(/[,٫]/g, ".").replace(/^0+(?=\d)/, "")))];
}

/** Whole-word (not substring) presence of a term in a vocabulary. */
function containsWord(haystack: string, needle: string): boolean {
  if (!needle) return true;
  let from = 0;
  while (true) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) return false;
    const before = index === 0 ? "" : haystack[index - 1];
    const after = haystack[index + needle.length] ?? "";
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    from = index + 1;
  }
}

const ARABIC_PREFIXES = ["وال", "بال", "كال", "فال", "لل", "ال"];

/** Light stemming so "التسويات" / "تسويات" or "reports" / "report" compare equal. */
function stem(token: string): string {
  if (/[؀-ۿ]/.test(token)) {
    let value = token;
    for (const prefix of ARABIC_PREFIXES) {
      if (value.startsWith(prefix) && value.length - prefix.length >= 3) {
        value = value.slice(prefix.length);
        break;
      }
    }
    if (value.startsWith("و") && value.length >= 5) value = value.slice(1);
    return value;
  }
  if (/ies$/.test(token) && token.length > 5) return `${token.slice(0, -3)}y`;
  if (/s$/.test(token) && !/ss$/.test(token) && token.length > 4) return token.slice(0, -1);
  return token;
}

/** Words that say nothing about a specific capability (normalized, stemmed form). */
const GENERIC_WORDS = new Set([
  // English
  "the", "and", "for", "with", "from", "into", "that", "this", "these", "those", "have", "has", "had", "are", "was", "were", "will",
  "must", "should", "least", "minimum", "maximum", "year", "month", "experience", "experienced", "skill", "ability", "able",
  "knowledge", "strong", "excellent", "good", "required", "requirement", "preferred", "advantage", "plus", "work", "working",
  "team", "using", "use", "related", "field", "relevant", "proven", "candidate", "position", "role", "job", "currently",
  "other", "equivalent", "level", "written", "spoken", "fluent", "fluency", "advanced", "basic", "familiarity", "familiar",
  "understanding", "including", "least", "more", "than", "less", "within", "also", "both", "each", "any", "all",
  // Arabic (normalized: ة->ه, ى->ي, hamza-alef -> ا)
  "في", "من", "علي", "الي", "او", "مع", "عن", "ان", "هذا", "هذه", "ذلك", "التي", "الذي", "لا", "تقل", "اقل", "اكثر",
  "خبره", "سنه", "سنتين", "سنوات", "شهر", "اشهر", "مهاره", "مهارات", "قدره", "معرفه", "اتقان", "اجاده", "مطلوب", "يفضل",
  "شرط", "يشترط", "مجال", "عمل", "العمل", "شهاده", "حاصل", "حاصلا", "يكون", "المتقدم", "متقدم", "واحد", "جيد", "ممتاز",
]);

/** Normalized, stemmed word tokens of a text. */
function wordTokens(text: string): string[] {
  return (normalizeForGrounding(text).match(TOKEN) || []).map(trimToken).filter(Boolean).map(stem);
}

/**
 * Distinctive words of the requirements the evaluation found MISSING or
 * UNVERIFIED, that the candidate's evidence never uses: writing them in a
 * claim-bearing sentence asserts something the evaluation did not verify.
 */
export function gapClaimTokens(context: GroundingContext, options: MaterialsOptions): Set<string> {
  const known = new Set<string>([
    ...context.evidence.flatMap((item) => wordTokens(item.sourceExcerpt)),
    ...context.requirements.filter((requirement) => isClaimableCoverage(requirement.coverage)).flatMap((requirement) => wordTokens(requirement.text)),
    ...wordTokens(`${options.companyName ?? ""} ${options.roleTitle ?? ""}`),
  ]);
  const tokens = new Set<string>();
  for (const requirement of context.requirements) {
    if (requirement.coverage !== "missing" && requirement.coverage !== "unverified") continue;
    for (const token of wordTokens(requirement.text)) {
      const isLatin = /^[a-z0-9+#&.'\-]+$/.test(token);
      if (/^\d+$/.test(token) || token.length < 3 || (isLatin && token.length < 3)) continue;
      if (GENERIC_WORDS.has(token) || known.has(token)) continue;
      tokens.add(token);
    }
  }
  return tokens;
}

/**
 * Distinctive words of the posting's requirements, whatever their coverage:
 * the keywords a tailored CV is tempted to mirror. Read from each
 * requirement's concise text (not the verbatim snippet, whose filler words are
 * not keywords). Generic words and numbers are not keywords. The user's own
 * company / role names are NOT exempted here: they are user input, so they may
 * only appear where a sentence is allowed to name them (letter paragraphs).
 */
export function postingKeywordTokens(context: GroundingContext): Set<string> {
  const tokens = new Set<string>();
  for (const requirement of context.requirements) {
    for (const token of wordTokens(requirement.text)) {
      if (/^\d+$/.test(token) || token.length < 3 || GENERIC_WORDS.has(token)) continue;
      tokens.add(token);
    }
  }
  return tokens;
}

/**
 * What a claim may mirror from the posting: the words of the evidence it
 * cites, plus the posting's own words for a requirement the evaluation
 * verified as MET by that same evidence. A partial or offset requirement's
 * wording is never borrowed: that would claim more than the evaluation proved.
 */
function mirrorableText(context: GroundingContext, requirementIds: readonly string[], evidenceIds: readonly string[]): string[] {
  const excerpts = evidenceIds.map((id) => context.evidenceById.get(id)?.sourceExcerpt ?? "");
  const met = requirementIds
    .map((id) => context.requirementsById.get(id))
    .filter((requirement): requirement is GroundedRequirement =>
      !!requirement && requirement.coverage === "met" && requirement.linkedEvidenceIds.some((id) => evidenceIds.includes(id)))
    .flatMap((requirement) => [requirement.text, requirement.sourceSnippet]);
  return [...excerpts, ...met];
}

// ---------------------------------------------------------------------------
// Claim meaning and scope (deterministic): does the cited evidence support
// what the sentence MEANS, not only the words it borrows from the posting?
// ---------------------------------------------------------------------------

/**
 * Concepts a claim can inflate. A claim may assert one only when its cited
 * evidence (or a requirement that evidence proves MET) asserts the same one.
 * Forms are normalized (normalizeForGrounding); Arabic forms may carry a
 * one- or two-letter clitic (و، ب، ل، ف، ك).
 */
const SCOPE_CONCEPTS: Record<string, readonly string[]> = {
  authority: [
    "lead", "led", "leading", "leader", "leadership", "head", "headed", "heading", "spearhead", "spearheaded", "direct", "directed",
    "director", "chair", "chaired", "manage", "managed", "managing", "manager", "management", "oversaw", "oversee", "overseeing",
    "supervise", "supervised", "supervising", "supervisor", "supervision",
    "قاد", "قدت", "قياده", "يقود", "ترأس", "ترأست", "رئيس", "مدير", "اداره", "ادار", "ادرت", "اشرف", "اشرفت", "اشراف", "مشرف",
  ],
  ownership: ["owned", "ownership", "single-handedly", "solely", "sole", "founded", "founder", "co-founded", "اسست", "مؤسس", "بمفردي", "منفردا"],
  seniority: ["senior", "principal", "chief", "expert", "veteran", "seasoned", "اول", "خبير"],
  scale: [
    "company-wide", "organization-wide", "organisation-wide", "nationwide", "national", "international", "global", "large-scale",
    "enterprise", "entire", "every", "وطني", "دولي", "عالمي", "كافه", "جميع", "شامل",
  ],
};

const OUTCOME_CONCEPT: readonly string[] = [
  "improve", "improved", "improving", "improvement", "increase", "increased", "increasing", "reduce", "reduced", "reducing", "reduction",
  "save", "saved", "saving", "boost", "boosted", "grew", "grow", "growth", "optimize", "optimized", "optimise", "optimised", "streamline",
  "streamlined", "accelerate", "accelerated", "achieve", "achieved", "exceed", "exceeded", "maximize", "maximized", "minimize",
  "minimized", "transform", "transformed", "drove", "success", "successful", "successfully", "award", "awarded", "efficiency", "revenue", "profit",
  "حسن", "حسنت", "تحسين", "زياده", "زاد", "زدت", "رفع", "رفعت", "خفض", "خفضت", "تخفيض", "تقليل", "قللت", "وفر", "وفرت", "توفير",
  "عزز", "عززت", "تعزيز", "نجاح", "ناجح", "بنجاح", "كفاءه", "ارباح", "ايرادات",
];

/** Words that carry no claim of their own in a CV / letter sentence (normalized form). */
const CLAIM_FUNCTION_WORDS = new Set([
  "a", "an", "as", "at", "by", "in", "of", "on", "or", "to", "is", "be", "it", "its", "my", "our", "we", "us", "me", "i", "was", "were",
  "been", "being", "which", "who", "whom", "where", "when", "while", "their", "them", "they", "then", "there", "such", "via", "per",
  "about", "over", "after", "before", "during", "through", "across", "under", "between", "local", "new", "well", "help", "helped",
  "would", "could", "can", "may", "welcome", "chance", "opportunity", "apply", "applying", "contribute", "bring", "believe", "including",
  "holds", "hold", "holding", "hands-on", "practical",
  "انا", "كما", "حيث", "التي", "الذي", "ثم", "قد", "كان", "كانت", "لدي", "عند", "خلال", "بعد", "قبل", "حتي", "منذ", "ايضا", "لقد",
]);

/** Honest rewording: words in one group may stand for each other. */
const PARAPHRASE_GROUPS: readonly (readonly string[])[] = [
  ["build", "built", "create", "created", "develop", "developed", "make", "made", "set", "setup", "set-up"],
  ["write", "wrote", "written", "prepare", "prepared", "draft", "drafted", "author", "authored", "compose", "composed", "produce", "produced"],
  ["clean", "cleaned", "cleaning", "cleanse", "cleansed", "tidy"],
  ["track", "tracked", "tracking", "monitor", "monitored", "follow"],
  ["collect", "collected", "collection", "gather", "gathered"],
  ["analyse", "analysed", "analyze", "analyzed", "analysis"],
  ["work", "worked", "serve", "served", "employ", "employed", "role"],
  ["ba", "bachelor", "degree", "bsc", "bachelors"],
  ["run", "ran", "conduct", "conducted", "carry", "carried", "perform", "performed"],
  ["volunteer", "volunteered", "volunteering"],
  ["form", "questionnaire", "tool"],
  ["اعددت", "اعداد", "اعد", "جهزت", "تجهيز", "حضرت", "تحضير"],
  ["عملت", "عمل", "اعمل", "شغلت", "وظيفه"],
  ["تدربت", "تدريب", "متدرب", "متدربه"],
];

/** Light English inflection folding for comparison (cleaning / cleaned -> clean). */
function claimRoot(token: string): string {
  if (/[؀-ۿ]/.test(token)) return token;
  for (const suffix of ["ing", "ed", "ion", "er", "s"]) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 4) return token.slice(0, -suffix.length);
  }
  return token;
}

const hasArabic = (token: string) => /[؀-ۿ]/.test(token);
/** Same word, allowing an Arabic clitic of up to two letters in front. */
const sameWord = (token: string, form: string) =>
  token === form || (hasArabic(form) && token.length > form.length && token.length - form.length <= 2 && token.endsWith(form));

function rawWords(text: string): string[] {
  return (normalizeForGrounding(text).match(TOKEN) || []).map(trimToken).filter(Boolean);
}

export type ClaimMeaningIssue = { code: "inflated_scope" | "unsupported_outcome" | "unsupported_paraphrase"; detail: string };

/**
 * Whether a claim's meaning and scope stay within its sources (the cited
 * excerpts, plus wording of a requirement those excerpts prove MET):
 * - inflated_scope: authority / ownership / seniority / scale the sources lack;
 * - unsupported_outcome: an impact or result the sources do not state;
 * - unsupported_paraphrase: at least two content words, and at least a third
 *   of the claim's content, have no counterpart in the sources (same word,
 *   same root, or the same paraphrase group).
 * Deterministic and conservative: honest rewording passes; meaning that the
 * evidence does not carry is reported.
 */
export function claimMeaningIssues(text: string, sources: readonly string[], allowed: readonly string[] = []): ClaimMeaningIssue[] {
  const claim = rawWords(text);
  const source = rawWords(sources.join(" \n "));
  const issues: ClaimMeaningIssue[] = [];
  const asserts = (words: readonly string[], forms: readonly string[]) => words.find((word) => forms.some((form) => sameWord(word, form)));

  for (const [concept, forms] of Object.entries(SCOPE_CONCEPTS)) {
    const hit = asserts(claim, forms);
    if (hit && !asserts(source, forms)) issues.push({ code: "inflated_scope", detail: `${concept}:${hit}` });
  }
  const outcome = asserts(claim, OUTCOME_CONCEPT);
  if (outcome && !asserts(source, OUTCOME_CONCEPT)) issues.push({ code: "unsupported_outcome", detail: outcome });

  const sourceRoots = new Set([...source.map(claimRoot), ...source.map(stem)]);
  const groupOf = (word: string) => PARAPHRASE_GROUPS.findIndex((group) => group.some((form) => sameWord(word, form) || claimRoot(word) === form));
  const sourceGroups = new Set(source.map(groupOf).filter((index) => index >= 0));
  const allowedRoots = new Set(rawWords(allowed.join(" \n ")).map(claimRoot));
  // Scope and outcome words are judged by their own checks above, never twice.
  const conceptWords = [...Object.values(SCOPE_CONCEPTS).flat(), ...OUTCOME_CONCEPT];
  const content = [...new Set(claim)].filter((word) =>
    word.length >= 3 && !/^\d/.test(word) && !CLAIM_FUNCTION_WORDS.has(word) && !GENERIC_WORDS.has(stem(word)) && !allowedRoots.has(claimRoot(word)) &&
    !conceptWords.some((form) => sameWord(word, form)));
  const unsupported = content.filter((word) => {
    if (sourceRoots.has(claimRoot(word)) || sourceRoots.has(stem(word))) return false;
    if (hasArabic(word) && source.some((form) => sameWord(word, form) || sameWord(form, word))) return false;
    const group = groupOf(word);
    return !(group >= 0 && sourceGroups.has(group));
  });
  if (unsupported.length >= 2 && unsupported.length * 3 >= content.length) {
    issues.push({ code: "unsupported_paraphrase", detail: unsupported.slice(0, 4).join(",") });
  }
  return issues;
}

function letterShare(text: string) {
  const arabic = (text.match(ARABIC_LETTER) || []).length;
  const latin = (text.match(LATIN_LETTER) || []).length;
  return { arabic, latin, total: arabic + latin };
}

/** Arabic output is mostly Arabic script (Latin tool names allowed); English output has (almost) none. */
export function matchesLanguage(text: string, language: MaterialsLanguage): boolean {
  const { arabic, total } = letterShare(text);
  if (!total) return false;
  return language === "ar" ? arabic / total >= 0.5 : arabic / total <= 0.1;
}

// ---------------------------------------------------------------------------
// The deterministic audit gate.
// ---------------------------------------------------------------------------
export const AUDIT_VIOLATION_CODES = [
  "unknown_requirement_id",
  "unknown_evidence_id",
  "evidence_not_linked",
  "unsubstantiated_evidence",
  "missing_requirement_claimed",
  "unverified_requirement_claimed",
  "requirement_not_claimable",
  "requirement_without_evidence",
  "overstated_coverage",
  "coverage_mismatch",
  "ungrounded_term",
  "ungrounded_number",
  "gap_requirement_claimed",
  "gap_acknowledgement_not_gap",
  "interview_not_gap_requirement",
  "interview_focus_mismatch",
  "duplicate_interview_requirement",
  "missing_interview_coverage",
  "missing_cv_bullets",
  "unverified_posting_keyword",
  "inflated_scope",
  "unsupported_outcome",
  "unsupported_paraphrase",
  "language_mismatch",
] as const;
export type AuditViolationCode = (typeof AUDIT_VIOLATION_CODES)[number];

export type AuditViolation = { path: string; code: AuditViolationCode; detail?: string };

export type AuditReport = {
  auditVersion: typeof APPLICATION_MATERIALS_AUDIT_VERSION;
  passed: boolean;
  violationCount: number;
  /** First APPLICATION_MATERIALS_LIMITS.auditViolationsMax violations. */
  violations: AuditViolation[];
  counts: { cvBullets: number; bodyParagraphs: number; interviewItems: number; talkingPoints: number };
  citedRequirementIds: string[];
  citedEvidenceIds: string[];
};

const COVERAGE_STRENGTH: Record<ClaimableCoverage, number> = { met: 3, offset: 2, partial: 1 };

type Segment = {
  path: string;
  text: string;
  /** Where its terms and numbers may come from. */
  vocabulary: string[];
  numbers: string[];
  /** Claim-bearing: may not use distinctive words of unverified / missing requirements. */
  claim: boolean;
  /**
   * CV bullets and letter body paragraphs: the only texts whose posting
   * keywords this sentence may use (see mirrorableText). Absent: not checked.
   */
  keywordSources?: string[];
  /**
   * CV bullets, letter body paragraphs, talking points: what the sentence's
   * meaning and scope must stay within (claimMeaningIssues). Absent: not checked.
   */
  meaningSources?: string[];
};

export function auditApplicationMaterials(
  draft: MaterialsDraft,
  context: GroundingContext,
  settings: { language: MaterialsLanguage; options: MaterialsOptions },
): AuditReport {
  const { language, options } = settings;
  const violations: AuditViolation[] = [];
  const flag = (path: string, code: AuditViolationCode, detail?: string) =>
    violations.push(detail === undefined ? { path, code } : { path, code, detail: detail.slice(0, 60) });
  const citedRequirements = new Set<string>();
  const citedEvidence = new Set<string>();
  const optionVocabulary = [options.companyName ?? "", options.roleTitle ?? ""];
  const excerpt = (id: string) => context.evidenceById.get(id)?.sourceExcerpt ?? "";
  const requirementWords = (requirement: GroundedRequirement | undefined) =>
    requirement ? [requirement.text, requirement.sourceSnippet] : [];
  const yearsOf = (ids: string[]) => ids.flatMap((id) => context.requirementsById.get(id)?.verifiedYears ?? []).map(String);

  const knownRequirement = (id: string, path: string) => {
    citedRequirements.add(id);
    const requirement = context.requirementsById.get(id);
    if (!requirement) flag(path, "unknown_requirement_id", id);
    return requirement;
  };
  const knownEvidence = (id: string, path: string) => {
    citedEvidence.add(id);
    const evidence = context.evidenceById.get(id);
    if (!evidence) flag(path, "unknown_evidence_id", id);
    return evidence;
  };
  /** A requirement a claim builds on must be proven at least in part. */
  const claimable = (requirement: GroundedRequirement, path: string): requirement is GroundedRequirement & { coverage: ClaimableCoverage } => {
    if (requirement.coverage === "missing") flag(path, "missing_requirement_claimed", requirement.id);
    else if (requirement.coverage === "unverified") flag(path, "unverified_requirement_claimed", requirement.id);
    else if (requirement.coverage === "not_applicable") flag(path, "requirement_not_claimable", requirement.id);
    return isClaimableCoverage(requirement.coverage);
  };

  const segments: Segment[] = [];

  // 1. CV bullets: one requirement, one substantiated evidence item linked to it, honest coverage.
  draft.tailoredCvBullets.forEach((bullet, index) => {
    const path = `tailoredCvBullets[${index}]`;
    const requirement = knownRequirement(bullet.requirementId, `${path}.requirementId`);
    const evidence = knownEvidence(bullet.evidenceItemId, `${path}.evidenceItemId`);
    if (requirement && claimable(requirement, `${path}.requirementId`)) {
      if (bullet.coverage !== requirement.coverage) {
        const overstated = COVERAGE_STRENGTH[bullet.coverage] > COVERAGE_STRENGTH[requirement.coverage];
        flag(`${path}.coverage`, overstated ? "overstated_coverage" : "coverage_mismatch", `${bullet.coverage}!=${requirement.coverage}`);
      }
      if (evidence && !requirement.linkedEvidenceIds.includes(evidence.id)) flag(`${path}.evidenceItemId`, "evidence_not_linked", evidence.id);
    }
    if (evidence && !evidence.isSubstantiated) flag(`${path}.evidenceItemId`, "unsubstantiated_evidence", evidence.id);
    segments.push({
      path: `${path}.text`,
      text: bullet.text,
      vocabulary: [excerpt(bullet.evidenceItemId)],
      numbers: yearsOf([bullet.requirementId]),
      claim: true,
      keywordSources: mirrorableText(context, [bullet.requirementId], [bullet.evidenceItemId]),
      meaningSources: mirrorableText(context, [bullet.requirementId], [bullet.evidenceItemId]),
    });
  });
  if (!draft.tailoredCvBullets.length && groundableRequirements(context).length) flag("tailoredCvBullets", "missing_cv_bullets");

  // 2. Cover letter: body paragraphs build only on proven requirements and their linked, substantiated evidence.
  const letter = draft.coverLetter;
  const bodyEvidence: string[] = [];
  letter.body.forEach((paragraph, index) => {
    const path = `coverLetter.body[${index}]`;
    const requirements = paragraph.requirementIds
      .map((id) => knownRequirement(id, `${path}.requirementIds`))
      .filter((requirement): requirement is GroundedRequirement => !!requirement && claimable(requirement, `${path}.requirementIds`));
    const linked = new Set(requirements.flatMap((requirement) => requirement.linkedEvidenceIds));
    for (const id of paragraph.evidenceItemIds) {
      const evidence = knownEvidence(id, `${path}.evidenceItemIds`);
      if (!evidence) continue;
      bodyEvidence.push(id);
      if (!evidence.isSubstantiated) flag(`${path}.evidenceItemIds`, "unsubstantiated_evidence", id);
      if (!linked.has(id)) flag(`${path}.evidenceItemIds`, "evidence_not_linked", id);
    }
    for (const requirement of requirements) {
      if (!requirement.linkedEvidenceIds.some((id) => paragraph.evidenceItemIds.includes(id))) {
        flag(`${path}.requirementIds`, "requirement_without_evidence", requirement.id);
      }
    }
    segments.push({
      path: `${path}.text`,
      text: paragraph.text,
      vocabulary: [...paragraph.evidenceItemIds.map(excerpt), ...optionVocabulary],
      numbers: yearsOf(paragraph.requirementIds),
      claim: true,
      keywordSources: [...mirrorableText(context, paragraph.requirementIds, paragraph.evidenceItemIds), ...optionVocabulary],
      meaningSources: mirrorableText(context, paragraph.requirementIds, paragraph.evidenceItemIds),
    });
  });
  // Opening and closing cite nothing: only what the body already grounded, plus the user's own company / role names.
  for (const key of ["opening", "closing"] as const) {
    segments.push({ path: `coverLetter.${key}`, text: letter[key], vocabulary: [...bodyEvidence.map(excerpt), ...optionVocabulary], numbers: [], claim: true });
  }
  // The only place a gap may be named in the letter: it must reference real gaps and claim nothing.
  if (letter.gapAcknowledgement) {
    const path = "coverLetter.gapAcknowledgement";
    const requirements = letter.gapAcknowledgement.requirementIds
      .map((id) => knownRequirement(id, `${path}.requirementIds`))
      .filter((requirement): requirement is GroundedRequirement => !!requirement);
    for (const requirement of requirements) {
      if (!isInterviewFocus(requirement.coverage)) flag(`${path}.requirementIds`, "gap_acknowledgement_not_gap", requirement.id);
    }
    segments.push({
      path: `${path}.text`,
      text: letter.gapAcknowledgement.text,
      vocabulary: [...requirements.flatMap(requirementWords), ...context.evidence.map((item) => item.sourceExcerpt), ...optionVocabulary],
      numbers: [],
      claim: false,
    });
  }

  // 3. Interview preparation: only gaps, with the evaluation's own coverage, every key gap covered.
  const seen = new Set<string>();
  let talkingPointCount = 0;
  draft.interviewPrep.forEach((item, index) => {
    const path = `interviewPrep[${index}]`;
    const requirement = knownRequirement(item.requirementId, `${path}.requirementId`);
    if (seen.has(item.requirementId)) flag(`${path}.requirementId`, "duplicate_interview_requirement", item.requirementId);
    seen.add(item.requirementId);
    if (requirement) {
      if (!isInterviewFocus(requirement.coverage)) flag(`${path}.requirementId`, "interview_not_gap_requirement", requirement.id);
      else if (item.focus !== requirement.coverage) flag(`${path}.focus`, "interview_focus_mismatch", `${item.focus}!=${requirement.coverage}`);
    }
    const pointEvidence: string[] = [];
    item.talkingPoints.forEach((point, pointIndex) => {
      talkingPointCount += 1;
      const pointPath = `${path}.talkingPoints[${pointIndex}]`;
      for (const id of point.evidenceItemIds) {
        const evidence = knownEvidence(id, `${pointPath}.evidenceItemIds`);
        if (!evidence) continue;
        pointEvidence.push(id);
        if (!evidence.isSubstantiated) flag(`${pointPath}.evidenceItemIds`, "unsubstantiated_evidence", id);
      }
      segments.push({
        path: `${pointPath}.text`,
        text: point.text,
        vocabulary: point.evidenceItemIds.map(excerpt),
        numbers: [],
        claim: true,
        meaningSources: point.evidenceItemIds.map(excerpt),
      });
    });
    const requirementVocabulary = requirementWords(requirement);
    segments.push({
      path: `${path}.question`,
      text: item.question,
      vocabulary: [...requirementVocabulary, ...context.evidence.map((evidence) => evidence.sourceExcerpt), ...optionVocabulary],
      numbers: [],
      claim: false,
    });
    segments.push({
      path: `${path}.honestFraming`,
      text: item.honestFraming,
      vocabulary: [...requirementVocabulary, ...(requirement?.gapNote ? [requirement.gapNote] : []), ...pointEvidence.map(excerpt)],
      numbers: [],
      claim: false,
    });
  });
  for (const id of requiredInterviewRequirementIds(context)) {
    if (!seen.has(id)) flag("interviewPrep", "missing_interview_coverage", id);
  }

  // 4. Every sentence: language, terms, numbers, (claim-bearing) gap words, and
  //    posting keywords the cited evidence does not back.
  const gapTokens = gapClaimTokens(context, options);
  const keywordTokens = postingKeywordTokens(context);
  for (const segment of segments) {
    if (!matchesLanguage(segment.text, language)) flag(segment.path, "language_mismatch");
    const vocabulary = normalizeForGrounding(segment.vocabulary.join(" \n "));
    for (const term of extractClaimTerms(segment.text, language)) {
      if (!containsWord(vocabulary, normalizeForGrounding(term))) flag(segment.path, "ungrounded_term", term);
    }
    const allowedNumbers = new Set([...extractNumbers(segment.vocabulary.join(" \n ")), ...segment.numbers]);
    for (const number of extractNumbers(segment.text)) {
      if (!allowedNumbers.has(number)) flag(segment.path, "ungrounded_number", number);
    }
    if (segment.claim && gapTokens.size) {
      const hit = wordTokens(segment.text).find((token) => gapTokens.has(token));
      if (hit) flag(segment.path, "gap_requirement_claimed", hit);
    }
    if (segment.keywordSources) {
      // A keyword is verified only when the evidence this sentence cites uses it
      // (or it words a requirement that evidence proves MET). Gap words are reported above.
      const backed = new Set(wordTokens(segment.keywordSources.join(" \n ")));
      for (const token of new Set(wordTokens(segment.text))) {
        if (keywordTokens.has(token) && !backed.has(token) && !gapTokens.has(token)) flag(segment.path, "unverified_posting_keyword", token);
      }
    }
    if (segment.meaningSources) {
      // The user's own company / role names are never a claim about the candidate.
      for (const issue of claimMeaningIssues(segment.text, segment.meaningSources, optionVocabulary)) flag(segment.path, issue.code, issue.detail);
    }
  }

  return {
    auditVersion: APPLICATION_MATERIALS_AUDIT_VERSION,
    passed: violations.length === 0,
    violationCount: violations.length,
    violations: violations.slice(0, APPLICATION_MATERIALS_LIMITS.auditViolationsMax),
    counts: {
      cvBullets: draft.tailoredCvBullets.length,
      bodyParagraphs: letter.body.length,
      interviewItems: draft.interviewPrep.length,
      talkingPoints: talkingPointCount,
    },
    citedRequirementIds: [...citedRequirements].sort(),
    citedEvidenceIds: [...citedEvidence].sort(),
  };
}

// ---------------------------------------------------------------------------
// Configuration, provider, repository.
// ---------------------------------------------------------------------------
export type ApplicationMaterialsMode = "off" | "shadow" | "enforced";

export type ApplicationMaterialsConfiguration = {
  mode: ApplicationMaterialsMode;
  providerId: string;
  providerModel: string;
  providerTimeoutMs: number;
  supportOperationTimeoutMs: number;
};

export const DEFAULT_APPLICATION_MATERIALS_CONFIGURATION: ApplicationMaterialsConfiguration = {
  mode: "off",
  providerId: "openai_responses",
  providerModel: "gpt-5-mini",
  providerTimeoutMs: 60_000,
  supportOperationTimeoutMs: 1_500,
};

export const APPLICATION_MATERIALS_MAX_REQUEST_BYTES = 8 * 1024;
export const MATERIALS_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MaterialsUsage = { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null };

/** What the provider sees: the evaluation's own requirements and evidence. No identity data. */
export type MaterialsGenerationRequest = {
  language: MaterialsLanguage;
  providerId: string;
  providerModel: string;
  options: MaterialsOptions;
  requirements: Array<{ id: string; text: string; priority: RequirementPriority; coverage: RequirementCoverage; gapNote: string | null }>;
  evidence: Array<{
    id: string;
    tier: EvidenceTier;
    sourceField: EvidenceSourceField;
    sourceExcerpt: string;
    isSubstantiated: boolean;
    requirementIds: string[];
  }>;
  requiredInterviewRequirementIds: string[];
};

export type MaterialsProviderResponse = { result: unknown; usage?: Partial<MaterialsUsage> | null; providerModel?: string | null };

export type ApplicationMaterialsFailureReason =
  | "invalid_request"
  | "disabled"
  | "configuration_unavailable"
  | "provider_unconfigured"
  | "evaluation_unavailable"
  | "evaluation_not_found"
  | "evaluation_not_completed"
  | "evaluation_unreadable"
  | "no_grounded_evidence"
  | "quota_unavailable"
  | "quota_exceeded"
  | "in_progress"
  | "idempotency_conflict"
  | "provider_timeout"
  | "provider_failure"
  | "malformed_response"
  | "audit_rejected"
  | "persistence_failed";

export class ApplicationMaterialsFailure extends Error {
  constructor(public readonly reason: ApplicationMaterialsFailureReason, public readonly validationErrorCodes: string[] = []) {
    super(reason);
  }
}

export type ApplicationMaterialsProvider = {
  preflight?(configuration: ApplicationMaterialsConfiguration): ApplicationMaterialsFailureReason | null;
  /** Must return the draft (camelCase MaterialsDraft fields); everything is re-validated. */
  generate(request: MaterialsGenerationRequest, signal: AbortSignal): Promise<MaterialsProviderResponse>;
};

export type StoredMaterialsRow = {
  tailoredCvBullets: unknown;
  coverLetter: unknown;
  coverLetterSections: unknown;
  interviewPrep: unknown;
};

export type BeginMaterialsResult =
  | { state: "disabled" }
  | { state: "quota_exceeded" }
  | { state: "in_progress" }
  /** No succeeded evaluation with this id belongs to this user. */
  | { state: "evaluation_not_found" }
  /** The idempotency key was already used for different options. */
  | { state: "idempotency_conflict" }
  | { state: "completed"; materialsId: string; stored: StoredMaterialsRow }
  /** started: charged now. resumed: an interrupted run (lease expired), no new charge. */
  | { state: "started" | "resumed"; materialsId: string; leaseToken: string };

export type MaterialsRunRecord = {
  status: "succeeded" | "failed";
  outcome: "succeeded" | ApplicationMaterialsFailureReason;
  mode: "shadow" | "enforced";
  /** False only when no paid provider call was made: then the charge is given back. */
  providerCalled: boolean;
  validationErrorCodes: string[];
  contractVersion: typeof APPLICATION_MATERIALS_CONTRACT_VERSION;
  /** Only for succeeded runs. Rejected content is never stored. */
  stored: StoredMaterials | null;
  auditPassed: boolean | null;
  auditReport: AuditReport | null;
  usage: MaterialsUsage | null;
  providerModel: string | null;
  latencyMs: number;
};

export type ApplicationMaterialsRepository = {
  readConfiguration(): Promise<ApplicationMaterialsConfiguration>;
  /** The evaluation row with this id AND this user id, or null. */
  loadEvaluation(userId: string, evaluationId: string): Promise<StoredEvaluationRecord | null>;
  /** Atomic: ownership re-check, idempotent lookup / resume / create, and the daily charge (at most once). */
  beginGeneration(input: {
    userId: string;
    evaluationId: string;
    language: MaterialsLanguage;
    idempotencyKey: string;
    requestSha256: string;
  }): Promise<BeginMaterialsResult>;
  /** True only when the database confirmed the write. */
  completeGeneration(materialsId: string, leaseToken: string, record: MaterialsRunRecord): Promise<boolean>;
};

export type ApplicationMaterialsDependencies = {
  repository: ApplicationMaterialsRepository;
  provider: ApplicationMaterialsProvider;
  now?: () => number;
};

export type MaterialsAuditSummary = { passed: boolean; enforced: boolean; violations: AuditViolation[] };

export type ApplicationMaterialsSuccess = {
  ok: true;
  materialsId: string;
  idempotentReplay: boolean;
  mode: "shadow" | "enforced";
  materials: ApplicationMaterials;
  audit: MaterialsAuditSummary;
};

export type ApplicationMaterialsStage = "request" | "pipeline" | "generation" | "audit";

export type ApplicationMaterialsFailureOutcome = {
  ok: false;
  stage: ApplicationMaterialsStage;
  reason: ApplicationMaterialsFailureReason;
  errors?: Array<{ path: string; code: string }>;
  /** Internal codes (telemetry). */
  validationErrorCodes?: string[];
  /** Audit violation codes of a rejected output (no generated text). */
  auditViolationCodes?: AuditViolationCode[];
};

export type ApplicationMaterialsOutcome = ApplicationMaterialsSuccess | ApplicationMaterialsFailureOutcome;

// ---------------------------------------------------------------------------
// HTTP mapping.
// ---------------------------------------------------------------------------
export type MaterialsFailureResponse = { status: number; error: string; retryable: boolean };

const UNAVAILABLE: MaterialsFailureResponse = { status: 503, error: "application_materials_unavailable", retryable: true };

const FAILURE_RESPONSES: Partial<Record<ApplicationMaterialsFailureReason, MaterialsFailureResponse>> = {
  invalid_request: { status: 400, error: "invalid_request", retryable: false },
  evaluation_not_found: { status: 404, error: "evaluation_not_found", retryable: false },
  evaluation_not_completed: { status: 409, error: "evaluation_not_completed", retryable: false },
  no_grounded_evidence: { status: 422, error: "no_grounded_evidence", retryable: false },
  idempotency_conflict: { status: 409, error: "idempotency_key_reused", retryable: false },
  in_progress: { status: 409, error: "application_materials_in_progress", retryable: true },
  quota_exceeded: { status: 429, error: "application_materials_quota_exceeded", retryable: false },
  disabled: { status: 503, error: "application_materials_disabled", retryable: false },
  provider_unconfigured: { ...UNAVAILABLE, retryable: false },
  evaluation_unreadable: { ...UNAVAILABLE, retryable: false },
  provider_timeout: { status: 504, error: "application_materials_timeout", retryable: true },
  // The model produced something the gate refused: nothing is delivered; a new attempt may pass.
  audit_rejected: { status: 502, error: "application_materials_rejected", retryable: true },
};

export function applicationMaterialsFailureResponse(failure: Pick<ApplicationMaterialsFailureOutcome, "reason">): MaterialsFailureResponse {
  return FAILURE_RESPONSES[failure.reason] ?? UNAVAILABLE;
}

// ---------------------------------------------------------------------------
// Request: untrusted, known keys only.
// ---------------------------------------------------------------------------
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const REQUEST_KEYS = new Set(["evaluationId", "language", "idempotencyKey", "companyName", "roleTitle"]);

export type ParsedMaterialsRequest = {
  evaluationId: string;
  language: MaterialsLanguage;
  idempotencyKey: string;
  options: MaterialsOptions;
};

export function parseApplicationMaterialsRequest(body: unknown):
  | { ok: true; value: ParsedMaterialsRequest }
  | { ok: false; errors: Array<{ path: string; code: string }> } {
  if (!isObject(body)) return { ok: false, errors: [{ path: "$", code: "not_an_object" }] };
  const errors: Array<{ path: string; code: string }> = [];
  for (const key of Object.keys(body)) if (!REQUEST_KEYS.has(key)) errors.push({ path: key, code: "unknown_key" });
  if (typeof body.evaluationId !== "string" || !UUID.test(body.evaluationId)) errors.push({ path: "evaluationId", code: "invalid_format" });
  if (body.language !== "ar" && body.language !== "en") errors.push({ path: "language", code: "invalid_enum" });
  if (typeof body.idempotencyKey !== "string" || !MATERIALS_IDEMPOTENCY_KEY_PATTERN.test(body.idempotencyKey)) {
    errors.push({ path: "idempotencyKey", code: "invalid_format" });
  }
  const option = (key: "companyName" | "roleTitle"): string | null => {
    const value = body[key];
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
      errors.push({ path: key, code: "wrong_type" });
      return null;
    }
    // One line of plain text: it is shown verbatim in the greeting.
    if (/[\u0000-\u001F\u007F<>{}]/.test(value)) errors.push({ path: key, code: "invalid_characters" });
    const text = value.normalize("NFC").replace(/\s+/g, " ").trim();
    if (!text) return null;
    if (text.length > APPLICATION_MATERIALS_LIMITS.optionMaxChars) errors.push({ path: key, code: "too_long" });
    return text;
  };
  const options = { companyName: option("companyName"), roleTitle: option("roleTitle") };
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      evaluationId: (body.evaluationId as string).toLowerCase(),
      language: body.language as MaterialsLanguage,
      idempotencyKey: body.idempotencyKey as string,
      options,
    },
  };
}

/** Fingerprint of everything that shapes the output, besides the key itself. */
export function applicationMaterialsRequestSha256(request: ParsedMaterialsRequest): Promise<string> {
  return canonicalSha256({
    v: 1,
    evaluationId: request.evaluationId,
    language: request.language,
    options: request.options,
    contractVersion: APPLICATION_MATERIALS_CONTRACT_VERSION,
    auditVersion: APPLICATION_MATERIALS_AUDIT_VERSION,
  });
}

export function buildGenerationRequest(
  context: GroundingContext,
  request: ParsedMaterialsRequest,
  configuration: ApplicationMaterialsConfiguration,
): MaterialsGenerationRequest {
  return {
    language: request.language,
    providerId: configuration.providerId,
    providerModel: configuration.providerModel,
    options: request.options,
    requirements: context.requirements
      .filter((requirement) => requirement.coverage !== "not_applicable")
      .map(({ id, text, priority, coverage, gapNote }) => ({ id, text, priority, coverage, gapNote })),
    evidence: context.evidence.map(({ id, tier, sourceField, sourceExcerpt, isSubstantiated, requirementIds }) => ({
      id, tier, sourceField, sourceExcerpt, isSubstantiated, requirementIds,
    })),
    requiredInterviewRequirementIds: requiredInterviewRequirementIds(context),
  };
}

// ---------------------------------------------------------------------------
// Orchestration.
// ---------------------------------------------------------------------------
class SupportTimeout extends Error {}

function bounded<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => Error = () => new SupportTimeout("timed out")): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(onTimeout()), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function safeUsage(value: Partial<MaterialsUsage> | null | undefined): MaterialsUsage | null {
  if (!value) return null;
  const count = (item: unknown) => (typeof item === "number" && Number.isInteger(item) && item >= 0 ? item : null);
  const usage = { inputTokens: count(value.inputTokens), outputTokens: count(value.outputTokens), totalTokens: count(value.totalTokens) };
  return usage.inputTokens === null && usage.outputTokens === null && usage.totalTokens === null ? null : usage;
}

const fail = (
  stage: ApplicationMaterialsStage,
  reason: ApplicationMaterialsFailureReason,
  extra: Partial<ApplicationMaterialsFailureOutcome> = {},
): ApplicationMaterialsFailureOutcome => ({ ok: false, stage, reason, ...extra });

const uniqueCodes = (items: Array<{ code: string }>) => [...new Set(items.map((item) => item.code))].sort().slice(0, 20);

export async function runApplicationMaterialsForUser(
  userId: string,
  body: unknown,
  dependencies: ApplicationMaterialsDependencies,
): Promise<ApplicationMaterialsOutcome> {
  const now = dependencies.now || Date.now;
  const started = now();
  if (typeof userId !== "string" || !userId) return fail("pipeline", "invalid_request");
  const request = parseApplicationMaterialsRequest(body);
  if (!request.ok) return fail("request", "invalid_request", { errors: request.errors });
  const { evaluationId, language, idempotencyKey, options } = request.value;
  const { repository, provider } = dependencies;

  let configuration: ApplicationMaterialsConfiguration;
  try {
    configuration = await bounded(repository.readConfiguration(), DEFAULT_APPLICATION_MATERIALS_CONFIGURATION.supportOperationTimeoutMs);
  } catch {
    return fail("pipeline", "configuration_unavailable");
  }
  if (configuration.mode !== "shadow" && configuration.mode !== "enforced") return fail("pipeline", "disabled");
  const mode = configuration.mode;
  const supportTimeout = configuration.supportOperationTimeoutMs;
  const preflight = provider.preflight?.(configuration);
  if (preflight) return fail("pipeline", preflight);

  // The evaluation: by id AND the verified user id. Never trusted beyond its own consistency.
  let record: StoredEvaluationRecord | null;
  try {
    record = await bounded(repository.loadEvaluation(userId, evaluationId), supportTimeout);
  } catch {
    return fail("pipeline", "evaluation_unavailable");
  }
  if (!record || record.id !== evaluationId || record.userId !== userId) return fail("request", "evaluation_not_found");
  if (record.status !== "succeeded") return fail("request", "evaluation_not_completed");
  const grounding = readGroundingContext(record);
  if (!grounding.ok) return fail("pipeline", "evaluation_unreadable", { validationErrorCodes: grounding.codes });
  const context = grounding.value;
  // Nothing proven to build on: refused before any charge.
  if (!groundableRequirements(context).length) return fail("request", "no_grounded_evidence");

  const settings = { language, options };
  const requestSha256 = await applicationMaterialsRequestSha256(request.value);

  let begin: BeginMaterialsResult;
  try {
    begin = await bounded(repository.beginGeneration({ userId, evaluationId, language, idempotencyKey, requestSha256 }), supportTimeout);
  } catch {
    return fail("pipeline", "quota_unavailable");
  }
  if (begin.state === "disabled") return fail("pipeline", "disabled");
  if (begin.state === "quota_exceeded") return fail("pipeline", "quota_exceeded");
  if (begin.state === "in_progress") return fail("pipeline", "in_progress");
  if (begin.state === "evaluation_not_found") return fail("request", "evaluation_not_found");
  if (begin.state === "idempotency_conflict") return fail("request", "idempotency_conflict");

  if (begin.state === "completed") {
    // Idempotent replay: the stored output, re-audited against the same evaluation. No quota, no AI.
    const draft = draftFromStoredMaterials(begin.stored);
    if (!draft) return fail("pipeline", "persistence_failed", { validationErrorCodes: ["stored_materials_unreadable"] });
    const materials = assembleApplicationMaterials(draft, { language, evaluationId, options });
    if (materials.coverLetter.text !== begin.stored.coverLetter) {
      return fail("pipeline", "persistence_failed", { validationErrorCodes: ["stored_materials_inconsistent"] });
    }
    const audit = auditApplicationMaterials(draft, context, settings);
    // Stored under SHADOW but enforcement is on now: the gate still decides.
    if (mode === "enforced" && !audit.passed) {
      return fail("audit", "audit_rejected", { auditViolationCodes: [...new Set(audit.violations.map((item) => item.code))].sort() });
    }
    return {
      ok: true,
      materialsId: begin.materialsId,
      idempotentReplay: true,
      mode,
      materials,
      audit: { passed: audit.passed, enforced: mode === "enforced", violations: audit.violations },
    };
  }

  const { materialsId, leaseToken } = begin;
  let providerCalled = false;
  let usage: MaterialsUsage | null = null;
  let providerModel: string | null = null;

  const complete = async (record: Omit<MaterialsRunRecord, "mode" | "providerCalled" | "contractVersion" | "usage" | "providerModel" | "latencyMs">) => {
    try {
      return await bounded(
        repository.completeGeneration(materialsId, leaseToken, {
          ...record,
          mode,
          providerCalled,
          contractVersion: APPLICATION_MATERIALS_CONTRACT_VERSION,
          usage,
          providerModel,
          latencyMs: Math.max(0, now() - started),
        }),
        supportTimeout,
      );
    } catch {
      return false;
    }
  };
  const stop = async (failure: ApplicationMaterialsFailureOutcome, auditReport: AuditReport | null = null) => {
    await complete({
      status: "failed",
      outcome: failure.reason,
      validationErrorCodes: (failure.validationErrorCodes ?? failure.auditViolationCodes ?? []).slice(0, 20),
      stored: null,
      auditPassed: auditReport ? auditReport.passed : null,
      auditReport,
    });
    return failure;
  };

  // One provider call, bounded and aborted on timeout.
  let response: MaterialsProviderResponse;
  const controller = new AbortController();
  try {
    providerCalled = true;
    response = await bounded(
      provider.generate(buildGenerationRequest(context, request.value, configuration), controller.signal),
      configuration.providerTimeoutMs,
      () => new ApplicationMaterialsFailure("provider_timeout"),
    );
  } catch (error) {
    controller.abort();
    const failure = error instanceof ApplicationMaterialsFailure ? error : new ApplicationMaterialsFailure("provider_failure");
    if (failure.reason === "provider_unconfigured") providerCalled = false;
    return stop(fail("generation", failure.reason, { validationErrorCodes: failure.validationErrorCodes }));
  }
  usage = safeUsage(response.usage);
  providerModel = typeof response.providerModel === "string" && response.providerModel ? response.providerModel : configuration.providerModel;

  const shape = validateMaterialsDraft(response.result);
  if (!shape.ok) return stop(fail("generation", "malformed_response", { validationErrorCodes: uniqueCodes(shape.errors) }));
  const draft = shape.value;

  const audit = auditApplicationMaterials(draft, context, settings);
  if (mode === "enforced" && !audit.passed) {
    // Rejected output is never delivered and never stored; only the audit report is kept.
    return stop(
      fail("audit", "audit_rejected", { auditViolationCodes: [...new Set(audit.violations.map((item) => item.code))].sort() }),
      audit,
    );
  }

  const materials = assembleApplicationMaterials(draft, { language, evaluationId, options });
  const persisted = await complete({
    status: "succeeded",
    outcome: "succeeded",
    validationErrorCodes: [],
    stored: toStoredMaterials(materials),
    auditPassed: audit.passed,
    auditReport: audit,
  });
  if (!persisted) return fail("pipeline", "persistence_failed");

  return {
    ok: true,
    materialsId,
    idempotentReplay: false,
    mode,
    materials,
    audit: { passed: audit.passed, enforced: mode === "enforced", violations: audit.violations },
  };
}
