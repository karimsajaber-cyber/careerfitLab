// Candidate profiles paired with the job posting fixtures, plus the provider
// answers a well-behaved model would give. Profiles are stored-shape
// (snake_case), exactly as save-career-profile persists them. Fictional people.
// Together the two scenarios cover all six evidence tiers and all five statuses.
//
// Experience years are never in provider output: the provider quotes date text
// verbatim from an excerpt (dateText) and the server derives every period and
// every year against a fixed asOf month.

/** The asOf month every test evaluates "present" against (fixed: tests never read the clock). */
export const TEST_AS_OF = "2026-12";

/** Provider evidence: no dates unless the excerpt states them. */
export const extracted = (item) => ({ dateText: null, ...item });

/** Fills the v1 grading fields a met / not-applicable match leaves empty. Explicit values win. Never years: the server computes them. */
export const graded = (match) => ({
  requirementSpecificStrength: "NONE",
  gapSeverity: "NONE",
  gapResolution: "NONE",
  acceptedAlternativeSnippet: null,
  ...match,
});

export const ENGLISH_ME_CANDIDATE = {
  storedProfile: {
    full_name: "Test Candidate", // must never reach the provider
    email: "candidate@example.test", // must never reach the provider
    professional_summary: "M&E assistant with two years in humanitarian projects, focused on data collection and reporting.",
    target_roles: ["Monitoring & Evaluation Officer"],
    skills: ["Excel", "KoboToolbox", "Power BI", "Data analysis", "QA"],
    experience_summary: "Worked as M&E Assistant at a local NGO from March 2022 to February 2024, building KoboToolbox survey forms and cleaning data in Excel. Wrote quarterly donor reports in English.\nBuilt a Power BI dashboard tracking 12 project indicators for the NGO's internal use. Volunteered with a youth initiative from June 2023 to November 2023 to run a household survey of 300 families.",
    education_summary: "BA in Sociology, 2022. Completed a 40-hour online course in Power BI with certificate.",
  },
  // Provider output for extraction (no ids, isSubstantiated, or period: the server owns those).
  providerEvidence: [
    // ev_1: Mar 2022 – Feb 2024 = 24 verified months (2 work years).
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Worked as M&E Assistant at a local NGO from March 2022 to February 2024", dateText: { start: "March 2022", end: "February 2024" } }),
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "building KoboToolbox survey forms and cleaning data in Excel" }), // ev_2
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "Wrote quarterly donor reports in English." }), // ev_3
    extracted({ sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: "Built a Power BI dashboard tracking 12 project indicators for the NGO's internal use." }), // ev_4 (undated: 0 years)
    // ev_5: Jun – Nov 2023, inside the work period: overlaps are counted once, so 0 extra applied years.
    extracted({ sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "Volunteered with a youth initiative from June 2023 to November 2023 to run a household survey of 300 families.", dateText: { start: "June 2023", end: "November 2023" } }),
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "BA in Sociology, 2022." }), // ev_6
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "Completed a 40-hour online course in Power BI with certificate." }), // ev_7
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Power BI" }), // ev_8
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "QA" }), // ev_9 (2-char skill)
    extracted({ sourceField: "professionalSummary", tier: "UNVERIFIED", sourceExcerpt: "focused on data collection and reporting" }), // ev_10
  ],
  // Against ENGLISH_ME_OFFICER: req_1 education, req_2 3y M&E, req_3 Kobo/ODK,
  // req_4 English+Arabic, req_5 Power BI (nice), req_6 donor reports duty, req_7 Gaza residency (disqualifier).
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_6"], requirementSpecificStrength: "STRONG", rationale: "BA in Sociology is a social sciences degree.", gapNote: null }),
    graded({ requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1", "ev_5"], requirementSpecificStrength: "MODERATE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", rationale: "Two verified years of M&E work against three required.", gapNote: "About one more year of M&E experience, or present the volunteer survey as additional M&E practice." }),
    graded({ requirementId: "req_3", status: "MET", matchedEvidenceIds: ["ev_2"], requirementSpecificStrength: "STRONG", rationale: "Built KoboToolbox survey forms at work.", gapNote: null }),
    graded({ requirementId: "req_4", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "MODERATE", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "Donor reports in English show written English; Arabic and spoken English are not stated.", gapNote: "State your Arabic and spoken English level in your profile." }),
    graded({ requirementId: "req_5", status: "MET", matchedEvidenceIds: ["ev_4", "ev_7", "ev_8"], requirementSpecificStrength: "STRONG", rationale: "Built a Power BI dashboard and holds a Power BI course certificate.", gapNote: null }),
    graded({ requirementId: "req_6", status: "NOT_APPLICABLE", matchedEvidenceIds: [], rationale: "A duty of the role, not a precondition for applying.", gapNote: null }),
    graded({ requirementId: "req_7", status: "UNKNOWN", matchedEvidenceIds: [], gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", rationale: "The profile does not state where you currently live.", gapNote: "Confirm whether you currently reside in the Gaza Strip; this is an explicit condition." }),
  ],
};

export const ARABIC_ACCOUNTANT_CANDIDATE = {
  storedProfile: {
    professional_summary: "محاسبة بخبرة عملية في إعداد القيود والتقارير المالية.",
    target_roles: ["محاسب/ة مالي/ة"],
    skills: ["Excel", "QuickBooks", "التسويات البنكية"],
    experience_summary: "عملت محاسبة في شركة تجارية في نابلس من حزيران 2025 حتى الآن، أعددت القيود اليومية والتسويات البنكية الشهرية باستخدام QuickBooks.\nتدربت في مكتب تدقيق من آذار 2025 إلى أيار 2025.",
    education_summary: "بكالوريوس محاسبة، 2023.",
  },
  providerEvidence: [
    // ev_1: Jun 2025 – present (asOf 2026-12) = 19 verified months (1.5833 work years).
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "عملت محاسبة في شركة تجارية في نابلس من حزيران 2025 حتى الآن", dateText: { start: "حزيران 2025", end: "حتى الآن" } }),
    extracted({ sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: "أعددت القيود اليومية والتسويات البنكية الشهرية باستخدام QuickBooks." }), // ev_2
    // ev_3: Mar – May 2025 (Levantine month names) = 3 verified months (0.25 applied years).
    extracted({ sourceField: "experienceSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: "تدربت في مكتب تدقيق من آذار 2025 إلى أيار 2025.", dateText: { start: "آذار 2025", end: "أيار 2025" } }),
    extracted({ sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: "بكالوريوس محاسبة، 2023." }), // ev_4
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Excel" }), // ev_5
    extracted({ sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "QuickBooks" }), // ev_6
    extracted({ sourceField: "professionalSummary", tier: "UNVERIFIED", sourceExcerpt: "محاسبة بخبرة عملية في إعداد القيود والتقارير المالية." }), // ev_7
  ],
  // Against ARABIC_ACCOUNTANT: req_1 degree, req_2 2y experience, req_3 Excel + system,
  // req_4 CPA (preferred), req_5 journal entries duty, req_6 residency + ID (disqualifier).
  providerMatches: [
    graded({ requirementId: "req_1", status: "MET", matchedEvidenceIds: ["ev_4"], requirementSpecificStrength: "STRONG", rationale: "بكالوريوس محاسبة مطابق للمطلوب.", gapNote: null }),
    graded({ requirementId: "req_2", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1", "ev_3"], requirementSpecificStrength: "MODERATE", gapSeverity: "MINOR", gapResolution: "COMPENSABLE", rationale: "سنة وسبعة أشهر من العمل وثلاثة أشهر تدريب، والمطلوب سنتان.", gapNote: "ينقص نحو خمسة أشهر خبرة عمل؛ وضّحي مدة التدريب كخبرة عملية." }),
    graded({ requirementId: "req_3", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_2", "ev_5"], requirementSpecificStrength: "MODERATE", gapSeverity: "MINOR", gapResolution: "TRANSFERABLE", rationale: "استخدام QuickBooks مثبت بالعمل، أما Excel فمذكور كمهارة فقط.", gapNote: "أضيفي مثالاً عملياً على استخدام Excel في عملك." }),
    graded({ requirementId: "req_4", status: "MISSING", matchedEvidenceIds: [], gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", rationale: "لا يوجد ذكر لشهادة CPA أو التحضير لها.", gapNote: "إن بدأتِ التحضير لـ CPA فاذكري ذلك؛ وهي ميزة إضافية لا شرط." }),
    graded({ requirementId: "req_5", status: "MET", matchedEvidenceIds: ["ev_2"], requirementSpecificStrength: "STRONG", rationale: "أعدّت القيود اليومية والتسويات البنكية في عملها.", gapNote: null }),
    graded({ requirementId: "req_6", status: "UNKNOWN", matchedEvidenceIds: [], gapSeverity: "CRITICAL", gapResolution: "BRIDGEABLE", rationale: "العمل في نابلس لا يثبت السكن فيها، ولا يوجد ذكر للهوية.", gapNote: "أكّدي مكان سكنك وحيازتك للهوية الفلسطينية؛ هذا شرط صريح." }),
  ],
};
