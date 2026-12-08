// Requirement Contract — DRAFT v0, pending joint sign-off (Karim + Nesma).
//
// The shared shape for a job description parsed into structured requirements
// (Build Plan §7, Cycle 1). This module has no Supabase or AI provider code:
// the frontend, the parser Edge Function, and the tests all rely on it.
//
// Fixed rules this contract enforces:
// - Every requirement quotes the job description word for word (sourceSnippet).
//   A requirement whose snippet is not in the job description is rejected, so
//   the AI cannot invent requirements.
// - The parser does not score. Unknown keys (e.g. "score", "match") are
//   rejected, not ignored.
// - AI output is validated here before it is returned or saved.

export const JOB_REQUIREMENT_CONTRACT_VERSION = "job-requirements.v0";

export const REQUIREMENT_CATEGORIES = [
  "skill",
  "experience",
  "education",
  "language",
  "tool",
  "location",
  "eligibility",
  "responsibility",
  "other",
] as const;
export type RequirementCategory = (typeof REQUIREMENT_CATEGORIES)[number];

export const REQUIREMENT_IMPORTANCE = ["must_have", "nice_to_have"] as const;
export type RequirementImportance = (typeof REQUIREMENT_IMPORTANCE)[number];

// What kind of evidence would prove this requirement. Consumed later by the
// Candidate Evidence Model and matching (Cycle 2).
export const EXPECTED_EVIDENCE_TYPES = [
  "work_experience",
  "project",
  "education_credential",
  "certification",
  "language_proficiency",
  "portfolio_or_sample",
  "self_declaration", // e.g. location, availability, work authorization
  "other",
] as const;
export type ExpectedEvidenceType = (typeof EXPECTED_EVIDENCE_TYPES)[number];

export type JobRequirement = {
  /** Server-assigned, stable within one parse: "req_1", "req_2", ... */
  id: string;
  category: RequirementCategory;
  /** Clear, normalized statement of the requirement. */
  text: string;
  importance: RequirementImportance;
  /** Verbatim excerpt of the job description this requirement came from. */
  sourceSnippet: string;
  expectedEvidence: ExpectedEvidenceType;
  /** Explicit barrier stated by the posting (nationality, residency, license...). */
  isDisqualifier: boolean;
  /** Extraction confidence in [0, 1], or null when not assessed. */
  confidence: number | null;
};

export type JobRequirementParseResult = {
  contractVersion: typeof JOB_REQUIREMENT_CONTRACT_VERSION;
  requirements: JobRequirement[];
};

export const JOB_REQUIREMENT_LIMITS = {
  jobDescriptionMinChars: 80,
  jobDescriptionMaxChars: 20_000,
  maxRequirements: 60,
  textMaxChars: 300,
  snippetMinChars: 3,
  snippetMaxChars: 500,
} as const;

export type ContractErrorCode =
  | "not_an_object"
  | "unknown_key"
  | "missing_field"
  | "wrong_type"
  | "invalid_enum"
  | "out_of_range"
  | "too_long"
  | "too_short"
  | "too_many_requirements"
  | "duplicate_id"
  | "invalid_id"
  | "wrong_contract_version"
  | "snippet_not_in_source"
  | "disqualifier_not_must_have";

export type ContractError = { path: string; code: ContractErrorCode };

export type ContractValidation<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ContractError[] };

// ---------------------------------------------------------------------------
// Text normalization used ONLY for the verbatim snippet comparison.
// It tolerates differences that are not wording: Unicode composition, line
// breaks and repeated whitespace, and Arabic tatweel (ـ). It does NOT fold
// case, strip diacritics, or translate: a snippet must be the employer's words.
// ---------------------------------------------------------------------------
export function normalizeForSnippetMatch(value: string): string {
  return value
    .normalize("NFC")
    .replace(/ـ/g, "") // Arabic tatweel
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, "") // zero-width + bidi marks
    .replace(/\s+/g, " ")
    .trim();
}

export function isVerbatimSnippet(snippet: string, jobDescription: string): boolean {
  const needle = normalizeForSnippetMatch(snippet);
  if (needle.length < JOB_REQUIREMENT_LIMITS.snippetMinChars) return false;
  return normalizeForSnippetMatch(jobDescription).includes(needle);
}

// ---------------------------------------------------------------------------
// Input validation (the job description itself).
// ---------------------------------------------------------------------------
export function validateJobDescriptionInput(value: unknown): ContractValidation<string> {
  if (typeof value !== "string") return { ok: false, errors: [{ path: "jobDescription", code: "wrong_type" }] };
  const trimmed = value.trim();
  if (trimmed.length < JOB_REQUIREMENT_LIMITS.jobDescriptionMinChars) {
    return { ok: false, errors: [{ path: "jobDescription", code: "too_short" }] };
  }
  if (trimmed.length > JOB_REQUIREMENT_LIMITS.jobDescriptionMaxChars) {
    return { ok: false, errors: [{ path: "jobDescription", code: "too_long" }] };
  }
  return { ok: true, value: trimmed };
}

// ---------------------------------------------------------------------------
// Output validation (what the parser/AI returns). Collects every error rather
// than stopping at the first, so failures are diagnosable in tests and logs.
// ---------------------------------------------------------------------------
const REQUIREMENT_KEYS = [
  "id",
  "category",
  "text",
  "importance",
  "sourceSnippet",
  "expectedEvidence",
  "isDisqualifier",
  "confidence",
] as const;
const RESULT_KEYS = ["contractVersion", "requirements"] as const;
const ID_PATTERN = /^req_[1-9]\d{0,2}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);

function checkKeys(value: Record<string, unknown>, allowed: readonly string[], path: string, errors: ContractError[]) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push({ path: `${path}.${key}`, code: "unknown_key" });
  }
  for (const key of allowed) {
    if (!(key in value)) errors.push({ path: `${path}.${key}`, code: "missing_field" });
  }
}

function checkText(value: unknown, path: string, min: number, max: number, errors: ContractError[]): value is string {
  if (typeof value !== "string") {
    errors.push({ path, code: "wrong_type" });
    return false;
  }
  const length = value.trim().length;
  if (length < min) errors.push({ path, code: "too_short" });
  else if (length > max) errors.push({ path, code: "too_long" });
  return length >= min && length <= max;
}

function validateRequirement(
  value: unknown,
  path: string,
  jobDescription: string,
  errors: ContractError[],
): JobRequirement | null {
  if (!isObject(value)) {
    errors.push({ path, code: "not_an_object" });
    return null;
  }
  const before = errors.length;
  checkKeys(value, REQUIREMENT_KEYS, path, errors);

  if (typeof value.id !== "string") errors.push({ path: `${path}.id`, code: "wrong_type" });
  else if (!ID_PATTERN.test(value.id)) errors.push({ path: `${path}.id`, code: "invalid_id" });

  if (!isOneOf(REQUIREMENT_CATEGORIES, value.category)) errors.push({ path: `${path}.category`, code: "invalid_enum" });
  if (!isOneOf(REQUIREMENT_IMPORTANCE, value.importance)) errors.push({ path: `${path}.importance`, code: "invalid_enum" });
  if (!isOneOf(EXPECTED_EVIDENCE_TYPES, value.expectedEvidence)) {
    errors.push({ path: `${path}.expectedEvidence`, code: "invalid_enum" });
  }

  checkText(value.text, `${path}.text`, 1, JOB_REQUIREMENT_LIMITS.textMaxChars, errors);
  if (
    checkText(
      value.sourceSnippet,
      `${path}.sourceSnippet`,
      JOB_REQUIREMENT_LIMITS.snippetMinChars,
      JOB_REQUIREMENT_LIMITS.snippetMaxChars,
      errors,
    ) &&
    !isVerbatimSnippet(value.sourceSnippet, jobDescription)
  ) {
    errors.push({ path: `${path}.sourceSnippet`, code: "snippet_not_in_source" });
  }

  if (typeof value.isDisqualifier !== "boolean") {
    errors.push({ path: `${path}.isDisqualifier`, code: "wrong_type" });
  } else if (value.isDisqualifier && value.importance !== "must_have") {
    errors.push({ path: `${path}.isDisqualifier`, code: "disqualifier_not_must_have" });
  }

  if (value.confidence !== null) {
    if (typeof value.confidence !== "number" || !Number.isFinite(value.confidence)) {
      errors.push({ path: `${path}.confidence`, code: "wrong_type" });
    } else if (value.confidence < 0 || value.confidence > 1) {
      errors.push({ path: `${path}.confidence`, code: "out_of_range" });
    }
  }

  if (errors.length !== before) return null;
  return {
    id: value.id as string,
    category: value.category as RequirementCategory,
    text: (value.text as string).trim(),
    importance: value.importance as RequirementImportance,
    sourceSnippet: (value.sourceSnippet as string).trim(),
    expectedEvidence: value.expectedEvidence as ExpectedEvidenceType,
    isDisqualifier: value.isDisqualifier as boolean,
    confidence: value.confidence as number | null,
  };
}

export function validateJobRequirementParseResult(
  value: unknown,
  jobDescription: string,
): ContractValidation<JobRequirementParseResult> {
  const errors: ContractError[] = [];
  if (!isObject(value)) return { ok: false, errors: [{ path: "$", code: "not_an_object" }] };
  checkKeys(value, RESULT_KEYS, "$", errors);

  if (value.contractVersion !== JOB_REQUIREMENT_CONTRACT_VERSION) {
    errors.push({ path: "$.contractVersion", code: "wrong_contract_version" });
  }

  const requirements: JobRequirement[] = [];
  if (!Array.isArray(value.requirements)) {
    errors.push({ path: "$.requirements", code: "wrong_type" });
  } else if (value.requirements.length > JOB_REQUIREMENT_LIMITS.maxRequirements) {
    errors.push({ path: "$.requirements", code: "too_many_requirements" });
  } else {
    const seenIds = new Set<string>();
    value.requirements.forEach((item, index) => {
      const path = `$.requirements[${index}]`;
      const requirement = validateRequirement(item, path, jobDescription, errors);
      if (!requirement) return;
      if (seenIds.has(requirement.id)) {
        errors.push({ path: `${path}.id`, code: "duplicate_id" });
        return;
      }
      seenIds.add(requirement.id);
      requirements.push(requirement);
    });
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { contractVersion: JOB_REQUIREMENT_CONTRACT_VERSION, requirements } };
}
