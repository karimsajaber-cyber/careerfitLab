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
// Experience years are never written here: they are derived by the server from
// the dates each excerpt states (asOf = TEST_AS_OF, "2026-12"). Undated work
// proves 0 years.

import { extracted, graded } from "./evidenceMatchingFixtures.mjs";

// ---------------------------------------------------------------------------
// Strong matches (APPLY_NOW)
// ---------------------------------------------------------------------------
export const ENGLISH_STRONG_ME_CANDIDATE = {
  storedProfile: {
    professional_summary: "M&E officer with six years in donor-funded humanitarian programmes.",
    target_roles: ["Monitoring & Evaluation Officer"],
    skills: ["Excel", "KoboToolbox", "ODK", "Power BI"],
    experience_summary:
      "Currently living and working in Gaza City as M&E Officer at an international NGO since January 2021, running monitoring and evaluation for ECHO- and USAID-funded projects. Built KoboToolbox and ODK forms for 20 field surveys and wrote monthly donor reports in English. Delivered training sessions for field staff in Arabic.\nBuilt a Power BI dashboard used by the country office to track 40 indicators.",
    education_summary: "BSc in Statistics, 2019.",
  },
  providerEvidence: [
    // ev_1: January 2021 – currently = 72 verified months.
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Currently living and working in Gaza City as M&E Officer at an international NGO since January 2021", dateText: { start: "January 2021", end: "Currently" } }),
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "running monitoring and evaluation for ECHO- and USAID-funded projects." }), // ev_2
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Built KoboToolbox and ODK forms for 20 field surveys and wrote monthly donor reports in English." }), // ev_3
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Delivered training sessions for field staff in Arabic." }), // ev_4
    extracted({ sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "Built a Power BI dashboard used by the country office to track 40 indicators." }), // ev_5
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "BSc in Statistics, 2019." }), // ev_6
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }), // ev_7
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_6"], requirementSpecificStrength: "STRONG", rationale: "BSc in Statistics.", gapNote: null }),
    graded({ requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_1", "ev_2"], requirementSpecificStrength: "STRONG", rationale: "Six verified years of M&E on ECHO- and USAID-funded projects.", gapNote: null }),
    graded({ requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_3", "ev_7"], requirementSpecificStrength: "STRONG", rationale: "Built KoboToolbox and ODK forms at work.", gapNote: null }),
    graded({ requirementId: "req_4", status: "MET", matchedEvidenceIds: ["ev_3", "ev_4"], requirementSpecificStrength: "STRONG", rationale: "Writes donor reports in English and trains staff in Arabic.", gapNote: null }),
    graded({ requirementId: "req_5", status: "MET", matchedEvidenceIds: ["ev_5"], requirementSpecificStrength: "STRONG", rationale: "Built a Power BI dashboard.", gapNote: null }),
    graded({ requirementId: "req_6", status: "NOT_APPLICABLE", matchedEvidenceIds: [], rationale: "A duty of the role, not a precondition for applying.", gapNote: null }),
    graded({ requirementId: "req_7", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "States they currently live in Gaza City.", gapNote: null }),
  ],
};

export const ARABIC_STRONG_ACCOUNTANT_CANDIDATE = {
  storedProfile: {
    professional_summary: "محاسب بخبرة ست سنوات في الشركات التجارية.",
    target_roles: ["محاسب/ة مالي/ة"],
    skills: ["Excel", "QuickBooks"],
    experience_summary:
      "أعمل محاسباً في شركة توزيع في نابلس من كانون الثاني 2021 حتى الآن، حيث أسكن مع عائلتي، وأحمل هوية فلسطينية.\nأعددت القيود اليومية والتسويات البنكية الشهرية والتقارير المالية الربعية باستخدام QuickBooks وExcel.",
    education_summary: "بكالوريوس محاسبة من جامعة النجاح الوطنية، 2020. أعمل حالياً على التحضير لامتحان CPA.",
  },
  providerEvidence: [
    // ev_1: كانون الثاني 2021 – حتى الآن = 72 verified months.
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "أعمل محاسباً في شركة توزيع في نابلس من كانون الثاني 2021 حتى الآن، حيث أسكن مع عائلتي، وأحمل هوية فلسطينية.", dateText: { start: "كانون الثاني 2021", end: "حتى الآن" } }),
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "أعددت القيود اليومية والتسويات البنكية الشهرية والتقارير المالية الربعية باستخدام QuickBooks وExcel." }), // ev_2
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة من جامعة النجاح الوطنية، 2020." }), // ev_3
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "أعمل حالياً على التحضير لامتحان CPA." }), // ev_4
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة.", gapNote: null }),
    graded({ requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "ست سنوات محاسباً.", gapNote: null }),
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
    experience_summary: "عملت محاسباً في مكتب محاسبة من كانون الثاني 2025 إلى كانون الأول 2025، وأعددت القيود اليومية باستخدام Excel.",
    education_summary: "بكالوريوس محاسبة، 2024.",
  },
  providerEvidence: [
    // ev_1: 12 verified months (Levantine month names).
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "عملت محاسباً في مكتب محاسبة من كانون الثاني 2025 إلى كانون الأول 2025", dateText: { start: "كانون الثاني 2025", end: "كانون الأول 2025" } }),
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "وأعددت القيود اليومية باستخدام Excel." }), // ev_2
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة، 2024." }), // ev_3
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }), // ev_4
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة.", gapNote: null }),
    graded({ requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "MODERATE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", rationale: "سنة من العمل محاسباً.", gapNote: SAME_STATUS_GAPS.req_2 }),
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
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة، 2024." }), // ev_1
    extracted({ sourceField: "professionalSummary", tier: "UNVERIFIED", sourceExcerpt: "محاسب لديه خبرة في القيود اليومية والتسويات." }), // ev_2
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }), // ev_3
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "المحاسبة المالية" }), // ev_4
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "القيود اليومية" }), // ev_5
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة.", gapNote: null }),
    // No dated work evidence is cited, so the server derives 0 work and 0 applied years.
    graded({ requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_4"], requirementSpecificStrength: "WEAK", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", rationale: "يذكر خبرة دون مدة أو جهة.", gapNote: SAME_STATUS_GAPS.req_2 }),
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
      "تدربت في مكتب تدقيق في نابلس من شباط 2026 إلى تموز 2026، مدينتي التي أسكن فيها، وأحمل هوية فلسطينية. شاركت في إعداد القيود اليومية والتسويات البنكية باستخدام Excel.\nأنجزت مشروع تخرج لتصميم نظام محاسبي لشركة صغيرة على QuickBooks.",
    education_summary: "بكالوريوس محاسبة، 2025، بتقدير جيد جداً.",
  },
  providerEvidence: [
    // ev_1: شباط – تموز 2026 = 6 verified months (0.5 applied years).
    extracted({ sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "تدربت في مكتب تدقيق في نابلس من شباط 2026 إلى تموز 2026، مدينتي التي أسكن فيها، وأحمل هوية فلسطينية.", dateText: { start: "شباط 2026", end: "تموز 2026" } }),
    extracted({ sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "شاركت في إعداد القيود اليومية والتسويات البنكية باستخدام Excel." }), // ev_2
    extracted({ sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "أنجزت مشروع تخرج لتصميم نظام محاسبي لشركة صغيرة على QuickBooks." }), // ev_3
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة، 2025، بتقدير جيد جداً." }), // ev_4
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }), // ev_5
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_4"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة.", gapNote: null }),
    // Six months of internship against two years: the applied years are too few to offset it.
    graded({ requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "WEAK", gapSeverity: "CRITICAL", gapResolution: "COMPENSABLE", rationale: "لا توجد خبرة عمل؛ التدريب ستة أشهر فقط.", gapNote: "المطلوب سنتان من الخبرة؛ وظيفة محاسب مبتدئ أو تدريب مدفوع طويل يقرّبك من هذا الشرط." }),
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
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Taught mathematics for 4 years at a secondary school, tracking student assessment data in Excel." }), // ev_1
    extracted({ sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "Volunteered for 6 months with a local NGO, entering household survey data in KoboToolbox." }), // ev_2
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "BA in Mathematics Education, 2020." }), // ev_3
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "Completed a 30-hour online course in monitoring and evaluation basics." }), // ev_4
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "KoboToolbox" }), // ev_5
  ],
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "MODERATE", rationale: "A bachelor's in a related field.", gapNote: null }),
    graded({ requirementId: "req_2", status: "MISSING", matchedEvidenceIds: [], gapSeverity: "CRITICAL", gapResolution: "NON_BRIDGEABLE", rationale: "No M&E work experience is described.", gapNote: "Three years of M&E work are required; an M&E assistant or data officer role on a donor-funded project would build toward it." }),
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
      "Based in Ramallah, I completed a frontend internship at a software studio from March 2022 to August 2022, building React components for client dashboards. From January 2025 to the present I built and deployed three production React applications for local NGOs, with source code in my portfolio. Wrote all project documentation and client handover guides in English. Between April 2022 and June 2022 I also built a volunteer React site for a youth club.",
    education_summary: "Professional Front-End Developer Certificate from a 12-month accredited programme, 2024. Studied two years of Computer Science before leaving university.",
  },
  providerEvidence: [
    // ev_1: Mar – Aug 2022 internship = 6 verified months.
    extracted({ sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "Based in Ramallah, I completed a frontend internship at a software studio from March 2022 to August 2022, building React components for client dashboards.", dateText: { start: "March 2022", end: "August 2022" } }),
    // ev_2: January 2025 – the present = 24 verified months.
    extracted({ sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "From January 2025 to the present I built and deployed three production React applications for local NGOs, with source code in my portfolio.", dateText: { start: "January 2025", end: "the present" } }),
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "Professional Front-End Developer Certificate from a 12-month accredited programme, 2024." }), // ev_3
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "Studied two years of Computer Science before leaving university." }), // ev_4
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "TypeScript" }), // ev_5
    extracted({ sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "Wrote all project documentation and client handover guides in English." }), // ev_6
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "JavaScript" }), // ev_7
    // ev_8: Apr – Jun 2022, entirely inside the internship: citing it must add nothing.
    extracted({ sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "Between April 2022 and June 2022 I also built a volunteer React site for a youth club.", dateText: { start: "April 2022", end: "June 2022" } }),
  ],
  providerMatches: [
    // Zero paid years, but 2.5 verified applied years (6 + 24 months) through the
    // alternative the posting itself states: explicit fulfillment, so MET.
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_1", "ev_2"], requirementSpecificStrength: "STRONG", acceptedAlternativeSnippet: "or equivalent applied project experience demonstrated through a portfolio", rationale: "No paid React work, but an internship and two years of shipped React applications in a portfolio, which the posting accepts in place of professional years.", gapNote: null }),
    // A certificate instead of a degree: MET only because the posting accepts it.
    graded({ requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "STRONG", acceptedAlternativeSnippet: "or an equivalent professional certification", rationale: "Holds an accredited professional front-end certificate, which the posting accepts.", gapNote: null }),
    graded({ requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_2", "ev_7"], requirementSpecificStrength: "STRONG", rationale: "Shipped three production React applications.", gapNote: null }),
    graded({ requirementId: "req_4", status: "MET", matchedEvidenceIds: ["ev_6"], requirementSpecificStrength: "MODERATE", rationale: "Wrote project documentation and handover guides in English.", gapNote: null }),
    graded({ requirementId: "req_5", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_5"], requirementSpecificStrength: "WEAK", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "TypeScript is listed as a skill only.", gapNote: "Mention a project where you used TypeScript." }),
    graded({ requirementId: "req_6", status: "MET", matchedEvidenceIds: ["ev_1"], requirementSpecificStrength: "STRONG", rationale: "States they are based in Ramallah.", gapNote: null }),
  ],
};
