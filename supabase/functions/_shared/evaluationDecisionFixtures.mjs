// Cycle 3 candidates, paired with the Cycle 1 job postings in
// jobRequirementFixtures.mjs (ENGLISH_ME_OFFICER: req_1..req_7, req_7 = Gaza
// residency barrier; ARABIC_ACCOUNTANT: req_1..req_6, req_6 = Nablus residency
// + ID barrier). Same shape as evidenceMatchingFixtures.mjs: a stored
// (snake_case) profile, provider evidence (no ids), and provider matches.
// Every excerpt is verbatim from its profile field. Fictional people.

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
    { requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_6"], rationale: "BSc in Statistics.", gapNote: null },
    { requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_1", "ev_2"], rationale: "Five years of M&E on ECHO- and USAID-funded projects.", gapNote: null },
    { requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_3", "ev_7"], rationale: "Built KoboToolbox and ODK forms at work.", gapNote: null },
    { requirementId: "req_4", status: "MET", matchedEvidenceIds: ["ev_3", "ev_4"], rationale: "Writes donor reports in English and trains staff in Arabic.", gapNote: null },
    { requirementId: "req_5", status: "MET", matchedEvidenceIds: ["ev_5"], rationale: "Built a Power BI dashboard.", gapNote: null },
    { requirementId: "req_6", status: "NOT_APPLICABLE", matchedEvidenceIds: [], rationale: "A duty of the role, not a precondition for applying.", gapNote: null },
    { requirementId: "req_7", status: "MET", matchedEvidenceIds: ["ev_1"], rationale: "States they currently live in Gaza City.", gapNote: null },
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
    { requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], rationale: "بكالوريوس محاسبة.", gapNote: null },
    { requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_1"], rationale: "أربع سنوات محاسباً.", gapNote: null },
    { requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_2"], rationale: "يستخدم QuickBooks وExcel في عمله.", gapNote: null },
    { requirementId: "req_4", status: "MET", matchedEvidenceIds: ["ev_4"], rationale: "يعمل على التحضير لامتحان CPA.", gapNote: null },
    { requirementId: "req_5", status: "MET", matchedEvidenceIds: ["ev_2"], rationale: "يعدّ القيود اليومية والتسويات البنكية.", gapNote: null },
    { requirementId: "req_6", status: "MET", matchedEvidenceIds: ["ev_1"], rationale: "يذكر أنه يسكن في نابلس ويحمل هوية فلسطينية.", gapNote: null },
  ],
};

// ---------------------------------------------------------------------------
// Same coverage, different proof (Arabic accountant posting). Identical match
// statuses; one candidate cites work, the other only skills and self-description.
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
    { requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], rationale: "بكالوريوس محاسبة.", gapNote: null },
    { requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1"], rationale: "سنة من العمل محاسباً.", gapNote: SAME_STATUS_GAPS.req_2 },
    { requirementId: "req_3", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_4"], rationale: "يستخدم Excel في العمل.", gapNote: SAME_STATUS_GAPS.req_3 },
    { requirementId: "req_4", status: "MISSING", matchedEvidenceIds: [], rationale: "لا ذكر لـ CPA.", gapNote: SAME_STATUS_GAPS.req_4 },
    { requirementId: "req_5", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2"], rationale: "أعدّ القيود اليومية في العمل.", gapNote: SAME_STATUS_GAPS.req_5 },
    { requirementId: "req_6", status: "UNKNOWN", matchedEvidenceIds: [], rationale: "لا يذكر مكان السكن.", gapNote: SAME_STATUS_GAPS.req_6 },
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
    { requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_1"], rationale: "بكالوريوس محاسبة.", gapNote: null },
    { requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_4"], rationale: "يذكر خبرة دون مدة أو جهة.", gapNote: SAME_STATUS_GAPS.req_2 },
    { requirementId: "req_3", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_3"], rationale: "Excel مذكور كمهارة فقط.", gapNote: SAME_STATUS_GAPS.req_3 },
    { requirementId: "req_4", status: "MISSING", matchedEvidenceIds: [], rationale: "لا ذكر لـ CPA.", gapNote: SAME_STATUS_GAPS.req_4 },
    { requirementId: "req_5", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_5"], rationale: "القيود مذكورة كمهارة دون استخدام موصوف.", gapNote: SAME_STATUS_GAPS.req_5 },
    { requirementId: "req_6", status: "UNKNOWN", matchedEvidenceIds: [], rationale: "لا يذكر مكان السكن.", gapNote: SAME_STATUS_GAPS.req_6 },
  ],
};

// ---------------------------------------------------------------------------
// Compensable gaps (IMPROVE_FIRST)
// ---------------------------------------------------------------------------
/** Fresh graduate: training + graduation project, short of the 2-year requirement. Eligible. */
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
    { requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_4"], rationale: "بكالوريوس محاسبة.", gapNote: null },
    { requirementId: "req_2", status: "MISSING", matchedEvidenceIds: [], rationale: "لا توجد خبرة عمل؛ التدريب ستة أشهر فقط.", gapNote: "المطلوب سنتان من الخبرة؛ وظيفة محاسب مبتدئ أو تدريب مدفوع طويل يقرّبك من هذا الشرط." },
    { requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_2", "ev_3"], rationale: "استخدمت Excel في التدريب وصممت نظاماً على QuickBooks.", gapNote: null },
    { requirementId: "req_4", status: "MISSING", matchedEvidenceIds: [], rationale: "لا ذكر لـ CPA.", gapNote: "CPA ميزة إضافية؛ اذكري البدء بالتحضير لها إن بدأتِ." },
    { requirementId: "req_5", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2"], rationale: "شاركت في القيود والتسويات خلال التدريب.", gapNote: "وضّحي حجم مسؤوليتك المباشرة عن القيود والتسويات خلال التدريب." },
    { requirementId: "req_6", status: "MET", matchedEvidenceIds: ["ev_1"], rationale: "تذكر أنها تسكن في نابلس وتحمل هوية فلسطينية.", gapNote: null },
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
    { requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_3"], rationale: "A bachelor's in a related field.", gapNote: null },
    { requirementId: "req_2", status: "MISSING", matchedEvidenceIds: [], rationale: "No M&E work experience is described.", gapNote: "Three years of M&E work are required; an M&E assistant or data officer role on a donor-funded project would build toward it." },
    { requirementId: "req_3", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_5"], rationale: "Entered survey data in KoboToolbox as a volunteer.", gapNote: "Show that you have built or managed KoboToolbox or ODK forms, not only entered data." },
    { requirementId: "req_4", status: "UNKNOWN", matchedEvidenceIds: [], rationale: "Language levels are not stated.", gapNote: "State your written and spoken English and Arabic levels." },
    { requirementId: "req_5", status: "MISSING", matchedEvidenceIds: [], rationale: "Power BI is not mentioned.", gapNote: "Power BI is an advantage, not a requirement; a small dashboard project would show it." },
    { requirementId: "req_6", status: "NOT_APPLICABLE", matchedEvidenceIds: [], rationale: "A duty of the role, not a precondition for applying.", gapNote: null },
    { requirementId: "req_7", status: "UNKNOWN", matchedEvidenceIds: [], rationale: "The profile does not state where you live.", gapNote: "Confirm whether you currently reside in the Gaza Strip; this is an explicit condition." },
  ],
};
