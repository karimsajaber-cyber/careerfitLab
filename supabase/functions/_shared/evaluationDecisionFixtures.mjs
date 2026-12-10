// Cycle 3 candidates, paired with the Cycle 1 job postings in
// jobRequirementFixtures.mjs:
// - ENGLISH_ME_OFFICER: req_1..req_7, req_2 = 3 years (UNSPECIFIED), req_5 = Power BI (NICE_TO_HAVE),
//   req_7 = Gaza residency (DISQUALIFIER).
// - ARABIC_ACCOUNTANT: req_1..req_6, req_2 = 2 years (UNSPECIFIED), req_4 = CPA (PREFERRED, "or working
//   toward it" alternative), req_6 = Nablus residency + ID (DISQUALIFIER).
// - ENGLISH_FRONTEND_DEVELOPER: req_1..req_6, req_1 = 2 professional years OR applied projects,
//   req_2 = CS degree OR equivalent certification, req_5 = TypeScript (NICE_TO_HAVE), req_6 = residency.
// Same shape as evidenceMatchingFixtures.mjs: a stored (snake_case) profile,
// provider evidence (no ids), and provider matches. Every excerpt is verbatim
// from its profile field. Fictional people.

import { graded } from "./evidenceMatchingFixtures.mjs";

// ---------------------------------------------------------------------------
// Strong matches (APPLY_NOW)
// ---------------------------------------------------------------------------
export const ENGLISH_STRONG_ME_CANDIDATE = {
  storedProfile: {
    professional_summary: "M&E officer with five years in donor-funded humanitarian programmes.",
    target_roles: ["Monitoring & Evaluation Officer"],
    skills: ["Excel", "KoboToolbox", "ODK", "Power BI"],
    experience_summary:
      "Currently living and working in Gaza City as M&E Officer at an international NGO for 5 years, running monitoring and evaluation for ECHO- and USAID-funded projects. Built KoboToolbox and ODK forms for 20 field surveys and wrote monthly donor reports in English. Delivered training sessions for field staff in Arabic.\nBuilt a Power BI dashboard used by the country office to track 40 indicators.",
    education_summary: "BSc in Statistics, 2019.",
  },
  providerEvidence: [
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Currently living and working in Gaza City as M&E Officer at an international NGO for 5 years" }, // ev_1
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "running monitoring and evaluation for ECHO- and USAID-funded projects." }, // ev_2
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Built KoboToolbox and ODK forms for 20 field surveys and wrote monthly donor reports in English." }, // ev_3
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Delivered training sessions for field staff in Arabic." }, // ev_4
    { sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "Built a Power BI dashboard used by the country office to track 40 indicators." }, // ev_5
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "BSc in Statistics, 2019." }, // ev_6
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }, // ev_7
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_6"], requirementSpecificStrength: "STRONG", rationale: "BSc in Statistics.", gapNote: null }),
    graded({ requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_1", "ev_2"], requirementSpecificStrength: "STRONG", actualWorkYears: 5, equivalentAppliedYears: 0, rationale: "Five years of M&E on ECHO- and USAID-funded projects.", gapNote: null }),
    graded({ requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_3", "ev_7"], requirementSpecificStrength: "STRONG", rationale: "Built KoboToolbox and ODK forms at work.", gapNote: null }),
    graded({ requirementId: "req_4", status: "MET", matchedEvidenceIds: ["ev_3", "ev_4"], requirementSpecificStrength: "STRONG", rationale: "Writes donor reports in English and trains staff in Arabic.", gapNote: null }),
    graded({ requirementId: "req_5", status: "MET", matchedEvidenceIds: ["ev_5"], requirementSpecificStrength: "STRONG", rationale: "Built a Power BI dashboard.", gapNote: null }),
    graded({ requirementId: "req_6", status: "NOT_APPLICABLE", matchedEvidenceIds: [], rationale: "A duty of the role, not a precondition for applying.", gapNote: null }),
    graded({ requirementId: "req_7", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "States they currently live in Gaza City.", gapNote: null }),
  ],
};

export const ARABIC_STRONG_ACCOUNTANT_CANDIDATE = {
  storedProfile: {
    professional_summary: "محاسب بخبرة أربع سنوات في الشركات التجارية.",
    target_roles: ["محاسب/ة مالي/ة"],
    skills: ["Excel", "QuickBooks"],
    experience_summary:
      "أعمل منذ أربع سنوات محاسباً في شركة توزيع في نابلس، حيث أسكن مع عائلتي، وأحمل هوية فلسطينية.\nأعددت القيود اليومية والتسويات البنكية الشهرية والتقارير المالية الربعية باستخدام QuickBooks وExcel.",
    education_summary: "بكالوريوس محاسبة من جامعة النجاح الوطنية، 2020. أعمل حالياً على التحضير لامتحان CPA.",
  },
  providerEvidence: [
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "أعمل منذ أربع سنوات محاسباً في شركة توزيع في نابلس، حيث أسكن مع عائلتي، وأحمل هوية فلسطينية." }, // ev_1
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "أعددت القيود اليومية والتسويات البنكية الشهرية والتقارير المالية الربعية باستخدام QuickBooks وExcel." }, // ev_2
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة من جامعة النجاح الوطنية، 2020." }, // ev_3
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "أعمل حالياً على التحضير لامتحان CPA." }, // ev_4
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة.", gapNote: null }),
    graded({ requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", actualWorkYears: 4, equivalentAppliedYears: 0, rationale: "أربع سنوات محاسباً.", gapNote: null }),
    graded({ requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_2"], requirementSpecificStrength: "STRONG", rationale: "يستخدم QuickBooks وExcel في عمله.", gapNote: null }),
    // MET through the alternative the posting itself states ("or working toward it").
    graded({ requirementId: "req_4", status: "MET", matchedEvidenceIds: ["ev_4"], requirementSpecificStrength: "MODERATE", acceptedAlternativeSnippet: "أو العمل على الحصول عليها", rationale: "يعمل على التحضير لامتحان CPA، والإعلان يقبل ذلك.", gapNote: null }),
    graded({ requirementId: "req_5", status: "MET", matchedEvidenceIds: ["ev_2"], requirementSpecificStrength: "STRONG", rationale: "يعدّ القيود اليومية والتسويات البنكية.", gapNote: null }),
    graded({ requirementId: "req_6", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "يذكر أنه يسكن في نابلس ويحمل هوية فلسطينية.", gapNote: null }),
  ],
};

// ---------------------------------------------------------------------------
// Same statuses, different proof (Arabic accountant posting). One candidate
// cites work, the other only skills and self-description.
// ---------------------------------------------------------------------------
const SAME_STATUS_GAPS = {
  req_2: "ينقص نحو سنة من الخبرة المطلوبة (سنتان).",
  req_3: "المطلوب إتقان Excel ونظام محاسبي واحد على الأقل؛ لا يوجد ذكر لنظام محاسبي.",
  req_4: "شهادة CPA ميزة إضافية لا شرط؛ يمكن ذكر البدء بالتحضير لها.",
  req_5: "لا يوجد ذكر للتسويات البنكية الشهرية.",
  req_6: "أكّد مكان سكنك وحيازتك للهوية الفلسطينية؛ هذا شرط صريح.",
};

export const ARABIC_PROVEN_JUNIOR_CANDIDATE = {
  storedProfile: {
    professional_summary: "محاسب مبتدئ.",
    target_roles: ["محاسب/ة مالي/ة"],
    skills: ["Excel"],
    experience_summary: "عملت سنة محاسباً في مكتب محاسبة، وأعددت القيود اليومية باستخدام Excel.",
    education_summary: "بكالوريوس محاسبة، 2024.",
  },
  providerEvidence: [
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "عملت سنة محاسباً في مكتب محاسبة" }, // ev_1
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "وأعددت القيود اليومية باستخدام Excel." }, // ev_2
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة، 2024." }, // ev_3
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }, // ev_4
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة.", gapNote: null }),
    graded({ requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "MODERATE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", actualWorkYears: 1, equivalentAppliedYears: 0, rationale: "سنة من العمل محاسباً.", gapNote: SAME_STATUS_GAPS.req_2 }),
    graded({ requirementId: "req_3", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_4"], requirementSpecificStrength: "MODERATE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", rationale: "يستخدم Excel في العمل.", gapNote: SAME_STATUS_GAPS.req_3 }),
    graded({ requirementId: "req_4", status: "MISSING", matchedEvidenceIds: [], gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "لا ذكر لـ CPA.", gapNote: SAME_STATUS_GAPS.req_4 }),
    graded({ requirementId: "req_5", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2"], requirementSpecificStrength: "MODERATE", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "أعدّ القيود اليومية في العمل.", gapNote: SAME_STATUS_GAPS.req_5 }),
    graded({ requirementId: "req_6", status: "UNKNOWN", matchedEvidenceIds: [], gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", rationale: "لا يذكر مكان السكن.", gapNote: SAME_STATUS_GAPS.req_6 }),
  ],
};

export const ARABIC_CLAIMED_ONLY_CANDIDATE = {
  storedProfile: {
    professional_summary: "محاسب لديه خبرة في القيود اليومية والتسويات.",
    target_roles: ["محاسب/ة مالي/ة"],
    skills: ["Excel", "المحاسبة المالية", "القيود اليومية"],
    experience_summary: "",
    education_summary: "بكالوريوس محاسبة، 2024.",
  },
  providerEvidence: [
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة، 2024." }, // ev_1
    { sourceField: "professionalSummary", tier: "UNVERIFIED", sourceExcerpt: "محاسب لديه خبرة في القيود اليومية والتسويات." }, // ev_2
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }, // ev_3
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "المحاسبة المالية" }, // ev_4
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "القيود اليومية" }, // ev_5
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة.", gapNote: null }),
    // No work evidence is cited, so no work or applied years can be credited.
    graded({ requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_4"], requirementSpecificStrength: "WEAK", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", actualWorkYears: 0, equivalentAppliedYears: 0, rationale: "يذكر خبرة دون مدة أو جهة.", gapNote: SAME_STATUS_GAPS.req_2 }),
    graded({ requirementId: "req_3", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "WEAK", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", rationale: "Excel مذكور كمهارة فقط.", gapNote: SAME_STATUS_GAPS.req_3 }),
    graded({ requirementId: "req_4", status: "MISSING", matchedEvidenceIds: [], gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "لا ذكر لـ CPA.", gapNote: SAME_STATUS_GAPS.req_4 }),
    graded({ requirementId: "req_5", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_5"], requirementSpecificStrength: "WEAK", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "القيود مذكورة كمهارة دون استخدام موصوف.", gapNote: SAME_STATUS_GAPS.req_5 }),
    graded({ requirementId: "req_6", status: "UNKNOWN", matchedEvidenceIds: [], gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", rationale: "لا يذكر مكان السكن.", gapNote: SAME_STATUS_GAPS.req_6 }),
  ],
};

// ---------------------------------------------------------------------------
// Gaps that are not offset (IMPROVE_FIRST)
// ---------------------------------------------------------------------------
/** Fresh graduate: internship + graduation project, no work experience against 2 years. Eligible. */
export const ARABIC_FRESH_GRADUATE_CANDIDATE = {
  storedProfile: {
    professional_summary: "خريجة محاسبة حديثة.",
    target_roles: ["محاسب/ة مالي/ة"],
    skills: ["Excel", "QuickBooks"],
    experience_summary:
      "تدربت ستة أشهر في مكتب تدقيق في نابلس، مدينتي التي أسكن فيها، وأحمل هوية فلسطينية. شاركت في إعداد القيود اليومية والتسويات البنكية باستخدام Excel.\nأنجزت مشروع تخرج لتصميم نظام محاسبي لشركة صغيرة على QuickBooks.",
    education_summary: "بكالوريوس محاسبة، 2025، بتقدير جيد جداً.",
  },
  providerEvidence: [
    { sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "تدربت ستة أشهر في مكتب تدقيق في نابلس، مدينتي التي أسكن فيها، وأحمل هوية فلسطينية." }, // ev_1
    { sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "شاركت في إعداد القيود اليومية والتسويات البنكية باستخدام Excel." }, // ev_2
    { sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "أنجزت مشروع تخرج لتصميم نظام محاسبي لشركة صغيرة على QuickBooks." }, // ev_3
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة، 2025، بتقدير جيد جداً." }, // ev_4
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }, // ev_5
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_4"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة.", gapNote: null }),
    // Six months of internship against two years: the applied years are too few to offset it.
    graded({ requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "WEAK", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE", actualWorkYears: 0, equivalentAppliedYears: 0.5, rationale: "لا توجد خبرة عمل؛ التدريب ستة أشهر فقط.", gapNote: "المطلوب سنتان من الخبرة؛ وظيفة محاسب مبتدئ أو تدريب مدفوع طويل يقرّبك من هذا الشرط." }),
    graded({ requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_2", "ev_3"], requirementSpecificStrength: "MODERATE", rationale: "استخدمت Excel في التدريب وصممت نظاماً على QuickBooks.", gapNote: null }),
    graded({ requirementId: "req_4", status: "MISSING", matchedEvidenceIds: [], gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "لا ذكر لـ CPA.", gapNote: "CPA ميزة إضافية؛ اذكري البدء بالتحضير لها إن بدأتِ." }),
    graded({ requirementId: "req_5", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2"], requirementSpecificStrength: "MODERATE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", rationale: "شاركت في القيود والتسويات خلال التدريب.", gapNote: "وضّحي حجم مسؤوليتك المباشرة عن القيود والتسويات خلال التدريب." }),
    graded({ requirementId: "req_6", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "تذكر أنها تسكن في نابلس وتحمل هوية فلسطينية.", gapNote: null }),
  ],
};

/** Career switcher: teacher moving into M&E. Residency not stated. */
export const ENGLISH_CAREER_SWITCHER_CANDIDATE = {
  storedProfile: {
    professional_summary: "Secondary school teacher moving into monitoring and evaluation.",
    target_roles: ["Monitoring & Evaluation Officer"],
    skills: ["Excel", "KoboToolbox"],
    experience_summary:
      "Taught mathematics for 4 years at a secondary school, tracking student assessment data in Excel. Volunteered for 6 months with a local NGO, entering household survey data in KoboToolbox.",
    education_summary: "BA in Mathematics Education, 2020. Completed a 30-hour online course in monitoring and evaluation basics.",
  },
  providerEvidence: [
    { sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Taught mathematics for 4 years at a secondary school, tracking student assessment data in Excel." }, // ev_1
    { sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "Volunteered for 6 months with a local NGO, entering household survey data in KoboToolbox." }, // ev_2
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "BA in Mathematics Education, 2020." }, // ev_3
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "Completed a 30-hour online course in monitoring and evaluation basics." }, // ev_4
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "KoboToolbox" }, // ev_5
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "MODERATE", rationale: "A bachelor's in a related field.", gapNote: null }),
    graded({ requirementId: "req_2", status: "MISSING", matchedEvidenceIds: [], gapSeverity: "CRITICAL", gapResolution: "NON_BRIDGEABLE", actualWorkYears: 0, equivalentAppliedYears: 0, rationale: "No M&E work experience is described.", gapNote: "Three years of M&E work are required; an M&E assistant or data officer role on a donor-funded project would build toward it." }),
    graded({ requirementId: "req_3", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_5"], requirementSpecificStrength: "MODERATE", gapSeverity: "MODERATE", gapResolution: "TRANSFERABLE", rationale: "Entered survey data in KoboToolbox as a volunteer.", gapNote: "Show that you have built or managed KoboToolbox or ODK forms, not only entered data." }),
    graded({ requirementId: "req_4", status: "UNKNOWN", matchedEvidenceIds: [], gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", rationale: "Language levels are not stated.", gapNote: "State your written and spoken English and Arabic levels." }),
    graded({ requirementId: "req_5", status: "MISSING", matchedEvidenceIds: [], gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "Power BI is not mentioned.", gapNote: "Power BI is an advantage, not a requirement; a small dashboard project would show it." }),
    graded({ requirementId: "req_6", status: "NOT_APPLICABLE", matchedEvidenceIds: [], rationale: "A duty of the role, not a precondition for applying.", gapNote: null }),
    graded({ requirementId: "req_7", status: "UNKNOWN", matchedEvidenceIds: [], gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", rationale: "The profile does not state where you live.", gapNote: "Confirm whether you currently reside in the Gaza Strip; this is an explicit condition." }),
  ],
};

// ---------------------------------------------------------------------------
// Applied projects instead of formal years (ENGLISH_FRONTEND_DEVELOPER)
// ---------------------------------------------------------------------------
/** No paid years, but an internship and two years of shipped projects; a certificate instead of a degree. */
export const ENGLISH_PROJECT_BUILDER_CANDIDATE = {
  storedProfile: {
    professional_summary: "Self-taught frontend developer who ships React applications.",
    target_roles: ["Frontend Developer"],
    skills: ["React", "JavaScript", "CSS", "TypeScript"],
    experience_summary:
      "Based in Ramallah, I completed a 6-month frontend internship at a software studio, building React components for client dashboards. Over the last two years I built and deployed three production React applications for local NGOs, with source code in my portfolio. Wrote all project documentation and client handover guides in English.",
    education_summary: "Professional Front-End Developer Certificate from a 12-month accredited programme, 2024. Studied two years of Computer Science before leaving university.",
  },
  providerEvidence: [
    { sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "Based in Ramallah, I completed a 6-month frontend internship at a software studio, building React components for client dashboards." }, // ev_1
    { sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "Over the last two years I built and deployed three production React applications for local NGOs, with source code in my portfolio." }, // ev_2
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "Professional Front-End Developer Certificate from a 12-month accredited programme, 2024." }, // ev_3
    { sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "Studied two years of Computer Science before leaving university." }, // ev_4
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "TypeScript" }, // ev_5
    { sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "Wrote all project documentation and client handover guides in English." }, // ev_6
    { sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "JavaScript" }, // ev_7
  ],
  providerMatches: [
    // Zero paid years: a CRITICAL shortfall on paper, offset by the alternative the posting states.
    graded({ requirementId: "req_1", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1", "ev_2"], requirementSpecificStrength: "STRONG", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE", actualWorkYears: 0, equivalentAppliedYears: 2.5, acceptedAlternativeSnippet: "or equivalent applied project experience demonstrated through a portfolio", rationale: "No paid React work, but an internship and two years of shipped React applications in a portfolio.", gapNote: "Lead with the three production applications and the portfolio link; the posting accepts applied project experience in place of professional years." }),
    // A certificate instead of a degree: MET only because the posting accepts it.
    graded({ requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "STRONG", acceptedAlternativeSnippet: "or an equivalent professional certification", rationale: "Holds an accredited professional front-end certificate, which the posting accepts.", gapNote: null }),
    graded({ requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_2", "ev_7"], requirementSpecificStrength: "STRONG", rationale: "Shipped three production React applications.", gapNote: null }),
    graded({ requirementId: "req_4", status: "MET", matchedEvidenceIds: ["ev_6"], requirementSpecificStrength: "MODERATE", rationale: "Wrote project documentation and handover guides in English.", gapNote: null }),
    graded({ requirementId: "req_5", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_5"], requirementSpecificStrength: "WEAK", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "TypeScript is listed as a skill only.", gapNote: "Mention a project where you used TypeScript." }),
    graded({ requirementId: "req_6", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "States they are based in Ramallah.", gapNote: null }),
  ],
};
