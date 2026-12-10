// Requirement Contract — DRAFT v1, pending joint sign-off (Karim + Nesma).
//
// The shared shape for a job description parsed into structured requirements
// (Build Plan §7, Cycle 1). This module has no Supabase or AI provider code:
// the frontend, the parser Edge Function, and the tests all rely on it.
//
// Fixed rules this contract enforces:
// - Every requirement quotes the job description word for word (sourceSnippet),
//   and so does every accepted alternative the posting states. A snippet that
//   is not in the job description is rejected, so the AI cannot invent
//   requirements or invent leniency.
// - Priority has four separate levels. DISQUALIFIER is its own level (an
//   explicit barrier), not a flavour of MANDATORY.
// - weight (1–10) must sit inside its priority's band, so a NICE_TO_HAVE can
//   never outweigh a MANDATORY requirement.
// - Structured constraints are only allowed where they make sense: years of
//   experience only on experience requirements, qualification conditions only
//   on requirements proven by a credential or certification.
// - The parser does not score candidates. Unknown keys (e.g. "score", "match")
//   are rejected, not ignored.
// - AI output is validated here before it is returned or saved.

export const JOB_REQUIREMENT_CONTRACT_VERSION = "job-requirements.v1";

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

/**
 * DISQUALIFIER: the posting explicitly excludes candidates who do not meet it.
 * MANDATORY: required, but the posting does not exclude on it outright.
 * PREFERRED: the posting explicitly prefers it ("preferred", "يفضل").
 * NICE_TO_HAVE: a plus or a bonus ("is a plus", "an advantage", "ميزة إضافية").
 */
export const REQUIREMENT_PRIORITIES = ["DISQUALIFIER", "MANDATORY", "PREFERRED", "NICE_TO_HAVE"] as const;
export type RequirementPriority = (typeof REQUIREMENT_PRIORITIES)[number];

/** Inclusive weight band per priority. Bands overlap at the edges only, never invert. */
export const REQUIREMENT_WEIGHT_RANGE: Readonly<Record<RequirementPriority, readonly [number, number]>> = {
  DISQUALIFIER: [10, 10],
  MANDATORY: [5, 10],
  PREFERRED: [3, 7],
  NICE_TO_HAVE: [1, 4],
};

// What kind of evidence would prove this requirement. Consumed by the
// Candidate Evidence Model and matching (Cycle 2) and by Cycle 3 scoring.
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

/**
 * PROFESSIONAL: the posting asks for paid / formal work experience.
 * RELEVANT: the posting accepts any relevant experience (projects, internships...).
 * UNSPECIFIED: the posting says "experience" without saying which kind.
 */
export const EXPERIENCE_TYPES = ["PROFESSIONAL", "RELEVANT", "UNSPECIFIED"] as const;
export type ExperienceType = (typeof EXPERIENCE_TYPES)[number];

export type ExperienceConstraint = {
  /** Minimum years the posting states, > 0. */
  minYears: number;
  experienceType: ExperienceType;
  /** The field or domain the years must be in, when the posting names one. */
  domain: string | null;
};

export const QUALIFICATION_LEVELS = [
  "HIGH_SCHOOL",
  "DIPLOMA",
  "BACHELOR",
  "MASTER",
  "DOCTORATE",
  "CERTIFICATION",
  "LICENSE",
] as const;
export type QualificationLevel = (typeof QUALIFICATION_LEVELS)[number];

export type QualificationConstraint = {
  level: QualificationLevel;
  /** Fields of study / certification names the posting lists; may be empty. */
  fields: string[];
  /** True when the posting accepts "a related field". */
  relatedFieldsAccepted: boolean;
};

export const ALTERNATIVE_KINDS = [
  "EQUIVALENT_EXPERIENCE",
  "APPLIED_PROJECTS",
  "PORTFOLIO",
  "EQUIVALENT_QUALIFICATION",
  "IN_PROGRESS_QUALIFICATION",
  "OTHER",
] as const;
export type AlternativeKind = (typeof ALTERNATIVE_KINDS)[number];

/** An alternative the posting itself states, e.g. "or equivalent project experience". */
export type AcceptedAlternative = {
  kind: AlternativeKind;
  /** Verbatim excerpt of the job description that states the alternative. */
  sourceSnippet: string;
};

export type JobRequirement = {
  /** Server-assigned, stable within one parse: "req_1", "req_2", ... */
  id: string;
  category: RequirementCategory;
  /** Clear, normalized statement of the requirement. */
  text: string;
  priority: RequirementPriority;
  /** Integer 1–10, inside REQUIREMENT_WEIGHT_RANGE[priority]. */
  weight: number;
  /** Verbatim excerpt of the job description this requirement came from. */
  sourceSnippet: string;
  expectedEvidence: ExpectedEvidenceType;
  /** Only on category "experience" with stated years; null otherwise. */
  experience: ExperienceConstraint | null;
  /** Only on requirements proven by education_credential / certification; null otherwise. */
  qualification: QualificationConstraint | null;
  /** Alternatives the posting explicitly accepts. Empty when none are stated. */
  acceptedAlternatives: AcceptedAlternative[];
  /** Extraction confidence in [0, 1], or null when not assessed. */
  confidence: number | null;
};

export const isDisqualifier = (requirement: Pick<JobRequirement, "priority">) => requirement.priority === "DISQUALIFIER";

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
  minYearsMax: 40,
  domainMaxChars: 120,
  qualificationFieldsMax: 10,
  qualificationFieldMaxChars: 120,
  alternativesMax: 5,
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
  | "too_many_items"
  | "duplicate_id"
  | "invalid_id"
  | "wrong_contract_version"
  | "snippet_not_in_source"
  | "weight_out_of_priority_range"
  | "constraint_not_allowed";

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
  "priority",
  "weight",
  "sourceSnippet",
  "expectedEvidence",
  "experience",
  "qualification",
  "acceptedAlternatives",
  "confidence",
] as const;
const RESULT_KEYS = ["contractVersion", "requirements"] as const;
const EXPERIENCE_KEYS = ["minYears", "experienceType", "domain"] as const;
const QUALIFICATION_KEYS = ["level", "fields", "relatedFieldsAccepted"] as const;
const ALTERNATIVE_KEYS = ["kind", "sourceSnippet"] as const;
const ID_PATTERN = /^req_[1-9]\d{0,2}$/;
const CREDENTIAL_EVIDENCE: ReadonlySet<ExpectedEvidenceType> = new Set(["education_credential", "certification"]);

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

function checkSnippet(value: unknown, path: string, jobDescription: string, errors: ContractError[]) {
  if (
    checkText(value, path, JOB_REQUIREMENT_LIMITS.snippetMinChars, JOB_REQUIREMENT_LIMITS.snippetMaxChars, errors) &&
    !isVerbatimSnippet(value, jobDescription)
  ) {
    errors.push({ path, code: "snippet_not_in_source" });
  }
}

function validateExperience(value: unknown, path: string, errors: ContractError[]): ExperienceConstraint | null {
  if (!isObject(value)) {
    errors.push({ path, code: "not_an_object" });
    return null;
  }
  const before = errors.length;
  checkKeys(value, EXPERIENCE_KEYS, path, errors);
  if (typeof value.minYears !== "number" || !Number.isFinite(value.minYears)) {
    errors.push({ path: `${path}.minYears`, code: "wrong_type" });
  } else if (value.minYears <= 0 || value.minYears > JOB_REQUIREMENT_LIMITS.minYearsMax) {
    errors.push({ path: `${path}.minYears`, code: "out_of_range" });
  }
  if (!isOneOf(EXPERIENCE_TYPES, value.experienceType)) errors.push({ path: `${path}.experienceType`, code: "invalid_enum" });
  if (value.domain !== null) checkText(value.domain, `${path}.domain`, 1, JOB_REQUIREMENT_LIMITS.domainMaxChars, errors);
  if (errors.length !== before) return null;
  return {
    minYears: value.minYears as number,
    experienceType: value.experienceType as ExperienceType,
    domain: typeof value.domain === "string" ? value.domain.trim() : null,
  };
}

function validateQualification(value: unknown, path: string, errors: ContractError[]): QualificationConstraint | null {
  if (!isObject(value)) {
    errors.push({ path, code: "not_an_object" });
    return null;
  }
  const before = errors.length;
  checkKeys(value, QUALIFICATION_KEYS, path, errors);
  if (!isOneOf(QUALIFICATION_LEVELS, value.level)) errors.push({ path: `${path}.level`, code: "invalid_enum" });
  if (!Array.isArray(value.fields)) {
    errors.push({ path: `${path}.fields`, code: "wrong_type" });
  } else if (value.fields.length > JOB_REQUIREMENT_LIMITS.qualificationFieldsMax) {
    errors.push({ path: `${path}.fields`, code: "too_many_items" });
  } else {
    value.fields.forEach((field, index) =>
      checkText(field, `${path}.fields[${index}]`, 1, JOB_REQUIREMENT_LIMITS.qualificationFieldMaxChars, errors)
    );
  }
  if (typeof value.relatedFieldsAccepted !== "boolean") errors.push({ path: `${path}.relatedFieldsAccepted`, code: "wrong_type" });
  if (errors.length !== before) return null;
  return {
    level: value.level as QualificationLevel,
    fields: (value.fields as string[]).map((field) => field.trim()),
    relatedFieldsAccepted: value.relatedFieldsAccepted as boolean,
  };
}

function validateAlternatives(value: unknown, path: string, jobDescription: string, errors: ContractError[]): AcceptedAlternative[] | null {
  if (!Array.isArray(value)) {
    errors.push({ path, code: "wrong_type" });
    return null;
  }
  if (value.length > JOB_REQUIREMENT_LIMITS.alternativesMax) {
    errors.push({ path, code: "too_many_items" });
    return null;
  }
  const before = errors.length;
  value.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isObject(item)) {
      errors.push({ path: itemPath, code: "not_an_object" });
      return;
    }
    checkKeys(item, ALTERNATIVE_KEYS, itemPath, errors);
    if (!isOneOf(ALTERNATIVE_KINDS, item.kind)) errors.push({ path: `${itemPath}.kind`, code: "invalid_enum" });
    checkSnippet(item.sourceSnippet, `${itemPath}.sourceSnippet`, jobDescription, errors);
  });
  if (errors.length !== before) return null;
  return value.map((item) => ({ kind: item.kind as AlternativeKind, sourceSnippet: (item.sourceSnippet as string).trim() }));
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

  const categoryOk = isOneOf(REQUIREMENT_CATEGORIES, value.category);
  if (!categoryOk) errors.push({ path: `${path}.category`, code: "invalid_enum" });
  const priorityOk = isOneOf(REQUIREMENT_PRIORITIES, value.priority);
  if (!priorityOk) errors.push({ path: `${path}.priority`, code: "invalid_enum" });
  const evidenceOk = isOneOf(EXPECTED_EVIDENCE_TYPES, value.expectedEvidence);
  if (!evidenceOk) errors.push({ path: `${path}.expectedEvidence`, code: "invalid_enum" });

  if (typeof value.weight !== "number" || !Number.isInteger(value.weight)) {
    errors.push({ path: `${path}.weight`, code: "wrong_type" });
  } else if (value.weight < 1 || value.weight > 10) {
    errors.push({ path: `${path}.weight`, code: "out_of_range" });
  } else if (priorityOk) {
    const [min, max] = REQUIREMENT_WEIGHT_RANGE[value.priority as RequirementPriority];
    if (value.weight < min || value.weight > max) errors.push({ path: `${path}.weight`, code: "weight_out_of_priority_range" });
  }

  checkText(value.text, `${path}.text`, 1, JOB_REQUIREMENT_LIMITS.textMaxChars, errors);
  checkSnippet(value.sourceSnippet, `${path}.sourceSnippet`, jobDescription, errors);

  let experience: ExperienceConstraint | null = null;
  if (value.experience !== null && "experience" in value) {
    experience = validateExperience(value.experience, `${path}.experience`, errors);
    if (categoryOk && value.category !== "experience") errors.push({ path: `${path}.experience`, code: "constraint_not_allowed" });
  }
  let qualification: QualificationConstraint | null = null;
  if (value.qualification !== null && "qualification" in value) {
    qualification = validateQualification(value.qualification, `${path}.qualification`, errors);
    if (evidenceOk && !CREDENTIAL_EVIDENCE.has(value.expectedEvidence as ExpectedEvidenceType)) {
      errors.push({ path: `${path}.qualification`, code: "constraint_not_allowed" });
    }
  }
  const acceptedAlternatives = "acceptedAlternatives" in value
    ? validateAlternatives(value.acceptedAlternatives, `${path}.acceptedAlternatives`, jobDescription, errors)
    : null;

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
    priority: value.priority as RequirementPriority,
    weight: value.weight as number,
    sourceSnippet: (value.sourceSnippet as string).trim(),
    expectedEvidence: value.expectedEvidence as ExpectedEvidenceType,
    experience,
    qualification,
    acceptedAlternatives: acceptedAlternatives ?? [],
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
