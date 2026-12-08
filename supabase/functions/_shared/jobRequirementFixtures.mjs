// Realistic job postings for parser tests (fictional employers). Each fixture
// pairs a posting with a provider answer that quotes it verbatim, so tests can
// mutate one field at a time. Reusable for Cycle 2 matching tests.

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
    { category: "education", text: "Bachelor's in Statistics, Social Sciences, or related", importance: "must_have", sourceSnippet: "Bachelor's degree in Statistics, Social Sciences, or a related field.", expectedEvidence: "education_credential", isDisqualifier: false, confidence: 0.95 },
    { category: "experience", text: "3+ years of M&E on donor-funded projects", importance: "must_have", sourceSnippet: "Minimum 3 years of experience in monitoring and evaluation of donor-funded projects.", expectedEvidence: "work_experience", isDisqualifier: false, confidence: 0.95 },
    { category: "tool", text: "KoboToolbox or ODK", importance: "must_have", sourceSnippet: "experience with KoboToolbox or ODK", expectedEvidence: "work_experience", isDisqualifier: false, confidence: 0.85 },
    { category: "language", text: "Fluent English and Arabic", importance: "must_have", sourceSnippet: "Excellent written and spoken English and Arabic.", expectedEvidence: "language_proficiency", isDisqualifier: false, confidence: 0.9 },
    { category: "tool", text: "Power BI", importance: "nice_to_have", sourceSnippet: "Experience with Power BI is an advantage.", expectedEvidence: "project", isDisqualifier: false, confidence: 0.9 },
    { category: "responsibility", text: "Monthly donor reports in English", importance: "must_have", sourceSnippet: "Prepare monthly progress reports in English for donors.", expectedEvidence: "portfolio_or_sample", isDisqualifier: false, confidence: 0.8 },
    // Multi-line Special Notice, quoted with the line break collapsed to a space.
    { category: "eligibility", text: "Must currently reside in the Gaza Strip", importance: "must_have", sourceSnippet: "Only candidates who currently reside in the Gaza Strip will be considered for this position.", expectedEvidence: "self_declaration", isDisqualifier: true, confidence: 0.98 },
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
    { category: "education", text: "بكالوريوس محاسبة أو مالية", importance: "must_have", sourceSnippet: "بكالوريوس في المحاسبة أو المالية.", expectedEvidence: "education_credential", isDisqualifier: false, confidence: 0.95 },
    { category: "experience", text: "خبرة سنتين على الأقل في المحاسبة", importance: "must_have", sourceSnippet: "خبرة لا تقل عن سنتين في مجال المحاسبة.", expectedEvidence: "work_experience", isDisqualifier: false, confidence: 0.95 },
    { category: "tool", text: "Excel ونظام محاسبي", importance: "must_have", sourceSnippet: "إتقان برنامج Excel ونظام محاسبي واحد على الأقل.", expectedEvidence: "work_experience", isDisqualifier: false, confidence: 0.9 },
    { category: "skill", text: "شهادة CPA", importance: "nice_to_have", sourceSnippet: "يفضل الحصول على شهادة CPA", expectedEvidence: "certification", isDisqualifier: false, confidence: 0.85 },
    { category: "responsibility", text: "قيود يومية وتسويات بنكية", importance: "must_have", sourceSnippet: "إعداد القيود اليومية والتسويات البنكية الشهرية.", expectedEvidence: "work_experience", isDisqualifier: false, confidence: 0.8 },
    // Multi-line "ملاحظة خاصة" spanning two lines.
    { category: "eligibility", text: "السكن في نابلس أو المحافظات المجاورة وهوية فلسطينية", importance: "must_have", sourceSnippet: "يشترط أن يكون المتقدم/ة من سكان محافظة نابلس أو المحافظات المجاورة، وحاصلاً على هوية فلسطينية.", expectedEvidence: "self_declaration", isDisqualifier: true, confidence: 0.97 },
  ],
};

/** Contract camelCase -> provider snake_case, as the OpenAI API would return it. */
export const toProviderSnakeCase = (requirements) =>
  requirements.map(({ sourceSnippet, expectedEvidence, isDisqualifier, ...rest }) => ({
    ...rest,
    source_snippet: sourceSnippet,
    expected_evidence: expectedEvidence,
    is_disqualifier: isDisqualifier,
  }));
