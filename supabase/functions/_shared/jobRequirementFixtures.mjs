// Realistic job postings for parser tests (fictional employers). Each fixture
// pairs a posting with a provider answer that quotes it verbatim, so tests can
// mutate one field at a time. Reused by Cycle 2 matching and Cycle 3 evaluation.

const NO_CONSTRAINTS = { experience: null, qualification: null, acceptedAlternatives: [] };

export const ENGLISH_ME_OFFICER = {
  language: "en",
  jobDescription: `Monitoring & Evaluation Officer
Location: Gaza City (on-site, with occasional field visits)
Employer: a humanitarian NGO

Responsibilities:
- Design and maintain the project's M&E framework and indicator tracking tables.
- Prepare monthly progress reports in English for donors.

Requirements:
- Bachelor's degree in Statistics, Social Sciences, or a related field.
- Minimum 3 years of experience in monitoring and evaluation of donor-funded projects.
- Advanced Excel skills; experience with KoboToolbox or ODK.
- Excellent written and spoken English and Arabic.

Preferred:
- Experience with Power BI is an advantage.

Special Notice:
Only candidates who currently reside in the Gaza Strip
will be considered for this position.
Applications submitted after 20 December 2026 will not be accepted.`,
  providerRequirements: [
    { category: "education", text: "Bachelor's in Statistics, Social Sciences, or related", priority: "MANDATORY", weight: 7, sourceSnippet: "Bachelor's degree in Statistics, Social Sciences, or a related field.", expectedEvidence: "education_credential", ...NO_CONSTRAINTS, qualification: { level: "BACHELOR", fields: ["Statistics", "Social Sciences"], relatedFieldsAccepted: true }, confidence: 0.95 },
    { category: "experience", text: "3+ years of M&E on donor-funded projects", priority: "MANDATORY", weight: 9, sourceSnippet: "Minimum 3 years of experience in monitoring and evaluation of donor-funded projects.", expectedEvidence: "work_experience", ...NO_CONSTRAINTS, experience: { minYears: 3, experienceType: "UNSPECIFIED", domain: "Monitoring and evaluation of donor-funded projects" }, confidence: 0.95 },
    { category: "tool", text: "KoboToolbox or ODK", priority: "MANDATORY", weight: 7, sourceSnippet: "experience with KoboToolbox or ODK", expectedEvidence: "work_experience", ...NO_CONSTRAINTS, confidence: 0.85 },
    { category: "language", text: "Fluent English and Arabic", priority: "MANDATORY", weight: 6, sourceSnippet: "Excellent written and spoken English and Arabic.", expectedEvidence: "language_proficiency", ...NO_CONSTRAINTS, confidence: 0.9 },
    // "is an advantage" -> NICE_TO_HAVE, even under a "Preferred:" heading.
    { category: "tool", text: "Power BI", priority: "NICE_TO_HAVE", weight: 2, sourceSnippet: "Experience with Power BI is an advantage.", expectedEvidence: "project", ...NO_CONSTRAINTS, confidence: 0.9 },
    { category: "responsibility", text: "Monthly donor reports in English", priority: "MANDATORY", weight: 5, sourceSnippet: "Prepare monthly progress reports in English for donors.", expectedEvidence: "portfolio_or_sample", ...NO_CONSTRAINTS, confidence: 0.8 },
    // Multi-line Special Notice, quoted with the line break collapsed to a space.
    { category: "eligibility", text: "Must currently reside in the Gaza Strip", priority: "DISQUALIFIER", weight: 10, sourceSnippet: "Only candidates who currently reside in the Gaza Strip will be considered for this position.", expectedEvidence: "self_declaration", ...NO_CONSTRAINTS, confidence: 0.98 },
  ],
};

export const ARABIC_ACCOUNTANT = {
  language: "ar",
  jobDescription: `مطلوب: محاسب/ة مالي/ة
الموقع: نابلس – دوام كامل

المهام:
- إعداد القيود اليومية والتسويات البنكية الشهرية.
- إعداد التقارير المالية الربعية للإدارة.

المؤهلات المطلوبة:
- بكالوريوس في المحاسبة أو المالية.
- خبرة لا تقل عن سنتين في مجال المحاسبة.
- إتقان برنامج Excel ونظام محاسبي واحد على الأقل.
- يفضل الحصول على شهادة CPA أو العمل على الحصول عليها.

ملاحظة خاصة:
يشترط أن يكون المتقدم/ة من سكان محافظة نابلس
أو المحافظات المجاورة، وحاصلاً على هوية فلسطينية.`,
  providerRequirements: [
    { category: "education", text: "بكالوريوس محاسبة أو مالية", priority: "MANDATORY", weight: 8, sourceSnippet: "بكالوريوس في المحاسبة أو المالية.", expectedEvidence: "education_credential", ...NO_CONSTRAINTS, qualification: { level: "BACHELOR", fields: ["المحاسبة", "المالية"], relatedFieldsAccepted: false }, confidence: 0.95 },
    { category: "experience", text: "خبرة سنتين على الأقل في المحاسبة", priority: "MANDATORY", weight: 8, sourceSnippet: "خبرة لا تقل عن سنتين في مجال المحاسبة.", expectedEvidence: "work_experience", ...NO_CONSTRAINTS, experience: { minYears: 2, experienceType: "UNSPECIFIED", domain: "المحاسبة" }, confidence: 0.95 },
    { category: "tool", text: "Excel ونظام محاسبي", priority: "MANDATORY", weight: 7, sourceSnippet: "إتقان برنامج Excel ونظام محاسبي واحد على الأقل.", expectedEvidence: "work_experience", ...NO_CONSTRAINTS, confidence: 0.9 },
    // "يفضل" -> PREFERRED; "or working toward it" is an alternative the posting states.
    { category: "education", text: "شهادة CPA", priority: "PREFERRED", weight: 4, sourceSnippet: "يفضل الحصول على شهادة CPA", expectedEvidence: "certification", ...NO_CONSTRAINTS, qualification: { level: "CERTIFICATION", fields: ["CPA"], relatedFieldsAccepted: false }, acceptedAlternatives: [{ kind: "IN_PROGRESS_QUALIFICATION", sourceSnippet: "أو العمل على الحصول عليها" }], confidence: 0.85 },
    { category: "responsibility", text: "قيود يومية وتسويات بنكية", priority: "MANDATORY", weight: 5, sourceSnippet: "إعداد القيود اليومية والتسويات البنكية الشهرية.", expectedEvidence: "work_experience", ...NO_CONSTRAINTS, confidence: 0.8 },
    // Multi-line "ملاحظة خاصة" spanning two lines.
    { category: "eligibility", text: "السكن في نابلس أو المحافظات المجاورة وهوية فلسطينية", priority: "DISQUALIFIER", weight: 10, sourceSnippet: "يشترط أن يكون المتقدم/ة من سكان محافظة نابلس أو المحافظات المجاورة، وحاصلاً على هوية فلسطينية.", expectedEvidence: "self_declaration", ...NO_CONSTRAINTS, confidence: 0.97 },
  ],
};

/** A posting that states alternatives: professional years OR applied projects; degree OR certification. */
export const ENGLISH_FRONTEND_DEVELOPER = {
  language: "en",
  jobDescription: `Junior Frontend Developer
Location: Remote, Palestine-based team

Requirements:
- At least 2 years of professional experience building web applications with React, or equivalent applied project experience demonstrated through a portfolio.
- Bachelor's degree in Computer Science or a related field, or an equivalent professional certification.
- Solid JavaScript and CSS skills.
- Good written English.

Nice to have:
- Familiarity with TypeScript is a plus.

Only applicants residing in Palestine will be considered.`,
  providerRequirements: [
    { category: "experience", text: "2+ years of professional React experience", priority: "MANDATORY", weight: 9, sourceSnippet: "At least 2 years of professional experience building web applications with React", expectedEvidence: "work_experience", ...NO_CONSTRAINTS, experience: { minYears: 2, experienceType: "PROFESSIONAL", domain: "Web applications with React" }, acceptedAlternatives: [{ kind: "APPLIED_PROJECTS", sourceSnippet: "or equivalent applied project experience demonstrated through a portfolio" }], confidence: 0.95 },
    { category: "education", text: "Bachelor's in Computer Science or related", priority: "MANDATORY", weight: 6, sourceSnippet: "Bachelor's degree in Computer Science or a related field", expectedEvidence: "education_credential", ...NO_CONSTRAINTS, qualification: { level: "BACHELOR", fields: ["Computer Science"], relatedFieldsAccepted: true }, acceptedAlternatives: [{ kind: "EQUIVALENT_QUALIFICATION", sourceSnippet: "or an equivalent professional certification" }], confidence: 0.9 },
    { category: "skill", text: "Solid JavaScript and CSS", priority: "MANDATORY", weight: 8, sourceSnippet: "Solid JavaScript and CSS skills.", expectedEvidence: "project", ...NO_CONSTRAINTS, confidence: 0.9 },
    { category: "language", text: "Good written English", priority: "MANDATORY", weight: 5, sourceSnippet: "Good written English.", expectedEvidence: "language_proficiency", ...NO_CONSTRAINTS, confidence: 0.85 },
    { category: "tool", text: "TypeScript", priority: "NICE_TO_HAVE", weight: 2, sourceSnippet: "Familiarity with TypeScript is a plus.", expectedEvidence: "project", ...NO_CONSTRAINTS, confidence: 0.9 },
    { category: "eligibility", text: "Must reside in Palestine", priority: "DISQUALIFIER", weight: 10, sourceSnippet: "Only applicants residing in Palestine will be considered.", expectedEvidence: "self_declaration", ...NO_CONSTRAINTS, confidence: 0.97 },
  ],
};

/** Contract camelCase -> provider snake_case, as the OpenAI API would return it. */
export const toProviderSnakeCase = (requirements) =>
  requirements.map(({ sourceSnippet, expectedEvidence, experience, qualification, acceptedAlternatives, ...rest }) => ({
    ...rest,
    source_snippet: sourceSnippet,
    expected_evidence: expectedEvidence,
    experience: experience && { min_years: experience.minYears, experience_type: experience.experienceType, domain: experience.domain },
    qualification: qualification && { level: qualification.level, fields: qualification.fields, related_fields_accepted: qualification.relatedFieldsAccepted },
    accepted_alternatives: acceptedAlternatives.map(({ kind, sourceSnippet: snippet }) => ({ kind, source_snippet: snippet })),
  }));
