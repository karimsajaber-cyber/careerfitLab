// Illustrative evaluate-job-fit response used by the "Preview Sample Report"
// mode. It follows the live response contract exactly (evaluation-decision.v1,
// job-requirements.v1, candidate-evidence.v1, requirement-match.v1) so the UI
// renders sample and live results through the same code path. The data is
// fictional and is never sent to, or stored by, the backend.

export const SAMPLE_JOB_DESCRIPTION = `Junior Data Analyst — Retail Insights Team (Amman, hybrid)

About the role
We are looking for a Junior Data Analyst to turn sales and customer data into clear weekly insights for our store and marketing managers.

Requirements
- Must be able to work on-site in Amman at least three days a week.
- Bachelor's degree in a quantitative field (statistics, engineering, economics, computer science or similar).
- At least 1 year of experience in data analysis; internships or substantial applied projects will be considered.
- Strong SQL skills: joins, aggregations and window functions.
- Advanced Excel or Google Sheets (pivot tables, lookups, charts).
- Professional working proficiency in English for reporting.

Preferred
- Experience building dashboards in Power BI or Tableau.

Nice to have
- Python for data analysis (pandas).

Responsibilities
- Build and maintain weekly sales performance reports.
- Investigate changes in customer behavior and explain them to non-technical stakeholders.`;

const pick = (language, en, ar) => (language === "ar" ? ar : en);

export function buildSampleJobAnalysisResponse(language = "en") {
  const t = (en, ar) => pick(language, en, ar);

  const requirements = [
    { id: "req_1", category: "location", text: t("Able to work on-site in Amman at least three days a week", "القدرة على العمل حضورياً في عمّان ثلاثة أيام أسبوعياً على الأقل"), priority: "DISQUALIFIER", weight: 10, sourceSnippet: "Must be able to work on-site in Amman at least three days a week.", expectedEvidence: "self_declaration", experience: null, qualification: null, acceptedAlternatives: [], confidence: 0.95 },
    { id: "req_2", category: "education", text: t("Bachelor's degree in a quantitative field", "بكالوريوس في تخصص كمّي"), priority: "MANDATORY", weight: 7, sourceSnippet: "Bachelor's degree in a quantitative field (statistics, engineering, economics, computer science or similar).", expectedEvidence: "education_credential", experience: null, qualification: { level: "BACHELOR", fields: ["statistics", "engineering", "economics", "computer science"], relatedFieldsAccepted: true }, acceptedAlternatives: [], confidence: 0.92 },
    { id: "req_3", category: "experience", text: t("At least 1 year of data analysis experience", "سنة خبرة على الأقل في تحليل البيانات"), priority: "MANDATORY", weight: 8, sourceSnippet: "At least 1 year of experience in data analysis; internships or substantial applied projects will be considered.", expectedEvidence: "work_experience", experience: { minYears: 1, experienceType: "RELEVANT", domain: "data analysis" }, qualification: null, acceptedAlternatives: [{ kind: "APPLIED_PROJECTS", sourceSnippet: "internships or substantial applied projects will be considered" }], confidence: 0.9 },
    { id: "req_4", category: "skill", text: t("Strong SQL (joins, aggregations, window functions)", "مهارة قوية في SQL (الربط، التجميع، دوال النوافذ)"), priority: "MANDATORY", weight: 9, sourceSnippet: "Strong SQL skills: joins, aggregations and window functions.", expectedEvidence: "work_experience", experience: null, qualification: null, acceptedAlternatives: [], confidence: 0.94 },
    { id: "req_5", category: "tool", text: t("Advanced Excel or Google Sheets", "إتقان متقدم لـ Excel أو Google Sheets"), priority: "MANDATORY", weight: 6, sourceSnippet: "Advanced Excel or Google Sheets (pivot tables, lookups, charts).", expectedEvidence: "work_experience", experience: null, qualification: null, acceptedAlternatives: [], confidence: 0.9 },
    { id: "req_6", category: "language", text: t("Professional working proficiency in English", "إتقان مهني للغة الإنجليزية"), priority: "MANDATORY", weight: 5, sourceSnippet: "Professional working proficiency in English for reporting.", expectedEvidence: "language_proficiency", experience: null, qualification: null, acceptedAlternatives: [], confidence: 0.88 },
    { id: "req_7", category: "tool", text: t("Dashboards in Power BI or Tableau", "بناء لوحات بيانات باستخدام Power BI أو Tableau"), priority: "PREFERRED", weight: 4, sourceSnippet: "Experience building dashboards in Power BI or Tableau.", expectedEvidence: "project", experience: null, qualification: null, acceptedAlternatives: [], confidence: 0.91 },
    { id: "req_8", category: "skill", text: t("Python for data analysis (pandas)", "استخدام Python لتحليل البيانات (pandas)"), priority: "NICE_TO_HAVE", weight: 2, sourceSnippet: "Python for data analysis (pandas).", expectedEvidence: "project", experience: null, qualification: null, acceptedAlternatives: [], confidence: 0.86 },
  ];

  const evidence = [
    { id: "ev_1", sourceField: "experienceSummary", tier: "DIRECT_WORK", sourceExcerpt: t("Data Analysis Intern, Nama Retail, June 2024 – January 2025: built weekly SQL sales reports for 12 branches.", "متدرّبة تحليل بيانات في شركة نماء للتجزئة، حزيران 2024 – كانون الثاني 2025: إعداد تقارير مبيعات أسبوعية بـ SQL لـ 12 فرعاً."), isSubstantiated: true, dateText: { start: t("June 2024", "حزيران 2024"), end: t("January 2025", "كانون الثاني 2025") }, period: { start: "2024-06", end: "2025-01", months: 8 } },
    { id: "ev_2", sourceField: "experienceSummary", tier: "APPLIED_PROJECT", sourceExcerpt: t("Graduation project, February – June 2024: customer churn analysis on 50,000 records using SQL window functions and Excel pivot models.", "مشروع التخرج، شباط – حزيران 2024: تحليل تسرّب العملاء على 50,000 سجل باستخدام دوال النوافذ في SQL ونماذج Pivot في Excel."), isSubstantiated: true, dateText: { start: t("February 2024", "شباط 2024"), end: t("June 2024", "حزيران 2024") }, period: { start: "2024-02", end: "2024-06", months: 5 } },
    { id: "ev_3", sourceField: "educationSummary", tier: "FORMAL_TRAINING", sourceExcerpt: t("B.Sc. in Industrial Engineering (2024), including coursework in statistics and operations research.", "بكالوريوس هندسة صناعية (2024)، يشمل مساقات في الإحصاء وبحوث العمليات."), isSubstantiated: true, dateText: null, period: null },
    { id: "ev_4", sourceField: "professionalSummary", tier: "HANDS_ON_PRACTICE", sourceExcerpt: t("Presented weekly findings in English to non-technical branch managers.", "عرض النتائج الأسبوعية بالإنجليزية لمدراء فروع غير تقنيين."), isSubstantiated: true, dateText: null, period: null },
    { id: "ev_5", sourceField: "skills", tier: "CLAIMED_SKILL", sourceExcerpt: "Python (pandas)", isSubstantiated: false, dateText: null, period: null },
  ];

  const matches = [
    { requirementId: "req_1", status: "UNKNOWN", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null, rationale: t("Your profile does not say where you are based or whether you can work on-site in Amman.", "لا يذكر ملفك مكان إقامتك أو قدرتك على العمل حضورياً في عمّان."), gapNote: t("State your location and on-site availability in your profile and application.", "اذكر مكان إقامتك واستعدادك للعمل الحضوري في ملفك وطلبك.") },
    { requirementId: "req_2", status: "MET", matchedEvidenceIds: ["ev_3"], requirementSpecificStrength: "STRONG", gapSeverity: "NONE", gapResolution: "NONE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null, rationale: t("An Industrial Engineering degree with statistics coursework is a quantitative degree.", "شهادة الهندسة الصناعية مع مساقات الإحصاء تُعدّ تخصصاً كمّياً."), gapNote: null },
    { requirementId: "req_3", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_1", "ev_2"], requirementSpecificStrength: "MODERATE", gapSeverity: "MODERATE", gapResolution: "COMPENSABLE", actualWorkYears: 0.67, equivalentAppliedYears: 0.42, acceptedAlternativeSnippet: "internships or substantial applied projects will be considered", rationale: t("8 months of internship work plus a 5-month applied project; the posting accepts internships and projects.", "8 أشهر تدريب عملي إضافة إلى مشروع تطبيقي لمدة 5 أشهر؛ والإعلان يقبل التدريب والمشاريع."), gapNote: t("Frame the internship and graduation project together as about 13 months of applied analysis work.", "قدّم التدريب ومشروع التخرج معاً كنحو 13 شهراً من العمل التحليلي التطبيقي.") },
    { requirementId: "req_4", status: "MET", matchedEvidenceIds: ["ev_1", "ev_2"], requirementSpecificStrength: "STRONG", gapSeverity: "NONE", gapResolution: "NONE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null, rationale: t("Weekly SQL reporting at work and window functions in the churn project.", "تقارير SQL أسبوعية في العمل واستخدام دوال النوافذ في مشروع تحليل التسرّب."), gapNote: null },
    { requirementId: "req_5", status: "MET", matchedEvidenceIds: ["ev_2"], requirementSpecificStrength: "MODERATE", gapSeverity: "NONE", gapResolution: "NONE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null, rationale: t("Excel pivot models were used on a 50,000-record dataset.", "استُخدمت نماذج Pivot في Excel على بيانات من 50,000 سجل."), gapNote: null },
    { requirementId: "req_6", status: "MET", matchedEvidenceIds: ["ev_4"], requirementSpecificStrength: "MODERATE", gapSeverity: "NONE", gapResolution: "NONE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null, rationale: t("You regularly presented findings in English to managers.", "قدّمت النتائج بالإنجليزية للمدراء بشكل منتظم."), gapNote: null },
    { requirementId: "req_7", status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null, rationale: t("No dashboard tool appears in your profile.", "لا تظهر أي أداة لوحات بيانات في ملفك."), gapNote: t("Rebuild one of your weekly sales reports as a Power BI dashboard and link it in your CV.", "أعد بناء أحد تقارير المبيعات الأسبوعية كلوحة Power BI وأضف رابطها إلى سيرتك الذاتية.") },
    { requirementId: "req_8", status: "PARTIALLY_MET", matchedEvidenceIds: ["ev_5"], requirementSpecificStrength: "WEAK", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", actualWorkYears: null, equivalentAppliedYears: null, acceptedAlternativeSnippet: null, rationale: t("Python (pandas) is listed as a skill but not shown in any work or project.", "Python (pandas) مذكورة كمهارة لكنها لا تظهر في أي عمل أو مشروع."), gapNote: t("Add one concrete pandas example, such as the data-cleaning step of your churn project.", "أضف مثالاً عملياً واحداً على pandas، مثل خطوة تنظيف البيانات في مشروع التسرّب.") },
  ];

  const evaluation = {
    contractVersion: "evaluation-decision.v1",
    language,
    policy: { version: "evaluation-policy.v1-draft", calibrationStatus: "PROVISIONAL" },
    experienceAsOf: "2025-02",
    eligibility: {
      status: "UNRESOLVED_CONDITIONS",
      blockingRequirementIds: [],
      unresolvedRequirementIds: ["req_1"],
      explanation: t("One hard condition (on-site work in Amman) is not confirmed in your profile.", "شرط أساسي واحد (العمل الحضوري في عمّان) غير مؤكد في ملفك."),
    },
    fit: { score: 78, band: "HIGH", assessedWeight: 41, mandatoryCoverage: 0.9, preferredCoverage: 0, niceToHaveCoverage: 0.5 },
    competitiveness: {
      score: 64,
      band: "COMPETITIVE",
      substantiatedRatio: 0.83,
      transferabilityNotes: [
        { requirementId: "req_3", evidenceIds: ["ev_2"], strongestTier: "APPLIED_PROJECT", basis: "APPLIED_PROJECT", text: t("The graduation project is applied analysis work the posting explicitly accepts.", "مشروع التخرج عمل تحليلي تطبيقي يقبله الإعلان صراحةً.") },
      ],
      compensations: [
        { requirementId: "req_3", basis: "POSTING_ALTERNATIVE", evidenceIds: ["ev_1", "ev_2"], acceptedAlternativeSnippet: "internships or substantial applied projects will be considered", effectiveYears: 1.09, text: t("The posting accepts internships and applied projects toward the experience requirement.", "يقبل الإعلان التدريب والمشاريع التطبيقية ضمن شرط الخبرة.") },
      ],
    },
    readiness: { status: "NEEDS_TARGETED_PREP", gapLoad: 0.12, criticalGapIds: [], nonBridgeableGapIds: [], compensatedGapIds: ["req_3"], compensatedMandatoryGapIds: ["req_3"] },
    screeningAssessment: {
      status: "UNKNOWN",
      applicationFormKnown: false,
      unknownReasons: ["FORM_UNAVAILABLE", "CONDITION_UNVERIFIED"],
      knockoutChecks: [{ requirementId: "req_3", outcome: "AT_RISK", confirmedByForm: false }],
      riskRequirementIds: ["req_3"],
      unresolvedRequirementIds: ["req_1"],
      eligibilityConditionIds: ["req_1"],
      explanation: t("The application form was not provided, and the on-site condition is not stated in your profile.", "لم يُرفق نموذج التقديم، وشرط العمل الحضوري غير مذكور في ملفك."),
    },
    gapAnalysis: [
      { requirementId: "req_1", priority: "DISQUALIFIER", weight: 10, status: "UNKNOWN", gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", requirementSpecificStrength: "NONE", postingSnippet: requirements[0].sourceSnippet, gapNote: matches[0].gapNote, linkedEvidenceIds: [], minYears: null, experienceType: null, actualWorkYears: null, equivalentAppliedYears: null, fulfilledYears: null, compensated: false },
      { requirementId: "req_3", priority: "MANDATORY", weight: 8, status: "PARTIALLY_MET", gapSeverity: "MODERATE", gapResolution: "COMPENSABLE", requirementSpecificStrength: "MODERATE", postingSnippet: requirements[2].sourceSnippet, gapNote: matches[2].gapNote, linkedEvidenceIds: ["ev_1", "ev_2"], minYears: 1, experienceType: "RELEVANT", actualWorkYears: 0.67, equivalentAppliedYears: 0.42, fulfilledYears: 0.67, compensated: true },
      { requirementId: "req_7", priority: "PREFERRED", weight: 4, status: "MISSING", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", requirementSpecificStrength: "NONE", postingSnippet: requirements[6].sourceSnippet, gapNote: matches[6].gapNote, linkedEvidenceIds: [], minYears: null, experienceType: null, actualWorkYears: null, equivalentAppliedYears: null, fulfilledYears: null, compensated: false },
      { requirementId: "req_8", priority: "NICE_TO_HAVE", weight: 2, status: "PARTIALLY_MET", gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", requirementSpecificStrength: "WEAK", postingSnippet: requirements[7].sourceSnippet, gapNote: matches[7].gapNote, linkedEvidenceIds: ["ev_5"], minYears: null, experienceType: null, actualWorkYears: null, equivalentAppliedYears: null, fulfilledYears: null, compensated: false },
    ],
    decision: {
      decision: "APPLY_WITH_CONDITIONS",
      headline: t("Apply, after you confirm the on-site condition and frame your experience clearly.", "قدّم، بعد تأكيد شرط العمل الحضوري وتقديم خبرتك بوضوح."),
      reasons: [
        { code: "CORE_REQUIREMENTS_PROVEN", requirementIds: ["req_2", "req_4", "req_5", "req_6"], evidenceIds: ["ev_1", "ev_2", "ev_3", "ev_4"], text: t("Your degree, SQL, spreadsheet and English requirements are backed by real work and study.", "متطلبات الشهادة وSQL وجداول البيانات والإنجليزية مدعومة بعمل ودراسة فعليين.") },
        { code: "CONDITION_UNRESOLVED", requirementIds: ["req_1"], evidenceIds: [], text: t("The on-site requirement is a hard condition your profile does not yet confirm.", "شرط العمل الحضوري شرط أساسي لا يؤكده ملفك بعد.") },
        { code: "GAP_COMPENSATED", requirementIds: ["req_3"], evidenceIds: ["ev_1", "ev_2"], text: t("You are short of a full year of work, but the posting accepts internships and projects.", "خبرتك أقل من سنة عمل كاملة، لكن الإعلان يقبل التدريب والمشاريع.") },
      ],
      strengths: [
        { requirementId: "req_4", evidenceIds: ["ev_1", "ev_2"], text: t("SQL is proven in both paid work and a substantial project.", "مهارة SQL مثبتة في عمل مدفوع ومشروع كبير.") },
        { requirementId: "req_2", evidenceIds: ["ev_3"], text: t("Your degree matches the quantitative background requested.", "شهادتك تطابق الخلفية الكمّية المطلوبة.") },
      ],
      actionItems: [
        { requirementId: "req_1", status: "UNKNOWN", kind: "RESOLVE_CONDITION", priority: "DISQUALIFIER", weight: 10, gapSeverity: "MODERATE", gapResolution: "BRIDGEABLE", compensated: false, gapNote: matches[0].gapNote, linkedEvidenceIds: [], text: t("Confirm you can work on-site in Amman three days a week before applying.", "تأكّد من قدرتك على العمل حضورياً في عمّان ثلاثة أيام أسبوعياً قبل التقديم.") },
        { requirementId: "req_3", status: "PARTIALLY_MET", kind: "FRAME_COMPENSATION", priority: "MANDATORY", weight: 8, gapSeverity: "MODERATE", gapResolution: "COMPENSABLE", compensated: true, gapNote: matches[2].gapNote, linkedEvidenceIds: ["ev_1", "ev_2"], text: t("In your CV, group the internship and graduation project under one applied-experience heading with dates.", "في سيرتك الذاتية، اجمع التدريب ومشروع التخرج تحت عنوان خبرة تطبيقية واحد مع التواريخ.") },
        { requirementId: "req_7", status: "MISSING", kind: "CLOSE_GAP", priority: "PREFERRED", weight: 4, gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", compensated: false, gapNote: matches[6].gapNote, linkedEvidenceIds: [], text: t("Build one small Power BI dashboard from your existing sales report.", "ابنِ لوحة Power BI صغيرة من تقرير المبيعات الحالي.") },
        { requirementId: "req_8", status: "PARTIALLY_MET", kind: "PROVE_CLAIM", priority: "NICE_TO_HAVE", weight: 2, gapSeverity: "MINOR", gapResolution: "BRIDGEABLE", compensated: false, gapNote: matches[7].gapNote, linkedEvidenceIds: ["ev_5"], text: t("Show where you used pandas, not just that you know it.", "وضّح أين استخدمت pandas، لا مجرد أنك تعرفها.") },
      ],
    },
    linkedEvidence: [
      { evidenceId: "ev_1", tier: "DIRECT_WORK", sourceField: "experienceSummary", sourceExcerpt: evidence[0].sourceExcerpt, isSubstantiated: true, period: evidence[0].period, requirementIds: ["req_3", "req_4"] },
      { evidenceId: "ev_2", tier: "APPLIED_PROJECT", sourceField: "experienceSummary", sourceExcerpt: evidence[1].sourceExcerpt, isSubstantiated: true, period: evidence[1].period, requirementIds: ["req_3", "req_4", "req_5"] },
      { evidenceId: "ev_3", tier: "FORMAL_TRAINING", sourceField: "educationSummary", sourceExcerpt: evidence[2].sourceExcerpt, isSubstantiated: true, period: null, requirementIds: ["req_2"] },
      { evidenceId: "ev_4", tier: "HANDS_ON_PRACTICE", sourceField: "professionalSummary", sourceExcerpt: evidence[3].sourceExcerpt, isSubstantiated: true, period: null, requirementIds: ["req_6"] },
      { evidenceId: "ev_5", tier: "CLAIMED_SKILL", sourceField: "skills", sourceExcerpt: evidence[4].sourceExcerpt, isSubstantiated: false, period: null, requirementIds: ["req_8"] },
    ],
  };

  return {
    ok: true,
    evaluationId: "sample-report",
    idempotentReplay: false,
    evaluation,
    requirementParseResult: { contractVersion: "job-requirements.v1", requirements },
    requirementParseResultSignature: null,
    candidateEvidence: {
      evidence: { contractVersion: "candidate-evidence.v1", asOf: "2025-02", evidence },
      matches: { contractVersion: "requirement-match.v1", matches },
    },
    candidateEvidenceSignature: null,
    sources: { requirements: "server_parsed", evidence: "server_matched" },
  };
}
