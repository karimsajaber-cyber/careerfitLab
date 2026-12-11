import { useEffect, useMemo, useRef, useState } from "react";
import { getUserSupabase, isSupabaseConfigured } from "../lib/supabase";
import { useUserAuth } from "./UserAuthProvider";
import { SAMPLE_JOB_DESCRIPTION, buildSampleJobAnalysisResponse } from "../data/jobAnalysisSample";

// Mirrors JOB_REQUIREMENT_LIMITS (jobRequirementContract.ts). The server
// re-validates; this only saves a round trip for obvious input mistakes.
const JOB_DESCRIPTION_MIN_CHARS = 80;
const JOB_DESCRIPTION_MAX_CHARS = 20000;
const LOADING_STEP_MS = 7000;

const COPY = {
  en: {
    eyebrow: "Job Fit Analysis",
    title: "See how a job fits you before you apply.",
    description: "Paste a job posting. We compare every requirement with the evidence in your Career Profile and give you a clear verdict, four separate dimensions, and a concrete action plan.",
    profileLink: "Career Profile",
    home: "Home",
    composerTitle: "Job description",
    composerHint: "Paste the full posting, including requirements and responsibilities.",
    placeholder: "Paste the job description here…",
    loadSample: "Load sample job",
    clear: "Clear",
    analyze: "Analyze fit",
    analyzing: "Analyzing…",
    signInToAnalyze: "Sign in to analyze",
    previewSample: "Preview sample report",
    chars: (count) => `${count.toLocaleString("en")} / ${JOB_DESCRIPTION_MAX_CHARS.toLocaleString("en")} characters`,
    tooShort: `Paste at least ${JOB_DESCRIPTION_MIN_CHARS} characters so the requirements can be read reliably.`,
    tooLong: `The posting is longer than ${JOB_DESCRIPTION_MAX_CHARS.toLocaleString("en")} characters. Remove company boilerplate and try again.`,
    signedOutNote: "Analysis uses your saved Career Profile, so you need to sign in. You can preview a sample report without signing in.",
    unconfiguredNote: "Live analysis is not configured in this environment. You can still preview a sample report.",
    loadingTitle: "Analyzing this job against your profile",
    loadingSteps: ["Reading the job requirements…", "Matching them with evidence from your profile…", "Weighing eligibility, fit, competitiveness and readiness…"],
    loadingNote: "This usually takes under a minute. You can keep this page open.",
    sampleBanner: "Sample report: illustrative data, not your profile.",
    sampleExit: "Close sample",
    replayNote: "This is your saved result for this posting. It did not use your daily analysis limit.",
    languageNote: "This report's written explanations are in Arabic. Run the analysis again to get them in English.",
    provisional: "Scores use a provisional policy that has not yet been calibrated on real outcomes. Treat them as guidance.",
    verdictLabel: "Verdict",
    whyTitle: "Why this verdict",
    strengthsTitle: "Your strongest evidence",
    noStrengths: "No requirement is backed by substantiated evidence yet.",
    dimensionsTitle: "Four dimensions",
    dimensionsHint: "Each dimension answers a different question. They are never combined into one score.",
    screeningTitle: "Application screening",
    actionsTitle: "Action plan",
    actionsHint: "Most important first. Each step is tied to a specific requirement.",
    noActions: "No action items. Your profile covers what this posting asks for.",
    matrixTitle: "Evidence & gap matrix",
    matrixHint: "Every requirement in the posting, what it asks for, and what in your profile proves it.",
    filterAll: "All",
    filterGaps: "Gaps",
    filterMet: "Met",
    colRequirement: "Requirement",
    colStatus: "Status",
    colEvidence: "Your evidence",
    colAction: "Next step",
    postingSays: "Posting:",
    noEvidence: "No evidence from your profile.",
    noAction: "Nothing to do.",
    offset: "Offset",
    offsetHint: "Not met as written, but compensated by accepted alternatives or transferable evidence.",
    claimOnly: "Claim only",
    yearsLine: (work, applied, min) => `Verified: ${work} work yrs${applied ? ` + ${applied} applied` : ""} / ${min} required`,
    months: (count) => `${count} mo`,
    noMatches: "No requirements in this view.",
    errorTitle: "Analysis didn't complete",
    checkDescription: "Check the job description",
    retry: "Try again",
    completeProfile: "Complete your Career Profile",
    signIn: "Sign in",
    runAgain: "Analyze another job",
  },
  ar: {
    eyebrow: "تحليل ملاءمة الوظيفة",
    title: "اعرف مدى ملاءمة الوظيفة لك قبل أن تتقدّم.",
    description: "الصق إعلان الوظيفة، وسنقارن كل متطلب بالأدلة الموجودة في ملفك المهني، ثم نعطيك حكماً واضحاً، وأربعة أبعاد منفصلة، وخطة عمل محددة.",
    profileLink: "الملف المهني",
    home: "الرئيسية",
    composerTitle: "وصف الوظيفة",
    composerHint: "الصق الإعلان كاملاً، بما في ذلك المتطلبات والمهام.",
    placeholder: "الصق وصف الوظيفة هنا…",
    loadSample: "تحميل وظيفة نموذجية",
    clear: "مسح",
    analyze: "حلّل الملاءمة",
    analyzing: "جارٍ التحليل…",
    signInToAnalyze: "سجّل الدخول للتحليل",
    previewSample: "معاينة تقرير نموذجي",
    chars: (count) => `${count.toLocaleString("ar")} / ${JOB_DESCRIPTION_MAX_CHARS.toLocaleString("ar")} حرف`,
    tooShort: `الصق ${JOB_DESCRIPTION_MIN_CHARS} حرفاً على الأقل حتى نتمكن من قراءة المتطلبات بدقة.`,
    tooLong: `الإعلان أطول من ${JOB_DESCRIPTION_MAX_CHARS.toLocaleString("ar")} حرف. احذف النصوص العامة عن الشركة وحاول مجدداً.`,
    signedOutNote: "يعتمد التحليل على ملفك المهني المحفوظ، لذا تحتاج إلى تسجيل الدخول. يمكنك معاينة تقرير نموذجي دون تسجيل الدخول.",
    unconfiguredNote: "التحليل المباشر غير مُفعّل في هذه البيئة. ما زال بإمكانك معاينة تقرير نموذجي.",
    loadingTitle: "نحلّل هذه الوظيفة مقارنةً بملفك",
    loadingSteps: ["نقرأ متطلبات الوظيفة…", "نطابقها مع الأدلة في ملفك…", "نقيّم الأهلية والملاءمة والتنافسية والجاهزية…"],
    loadingNote: "يستغرق ذلك عادةً أقل من دقيقة. يمكنك إبقاء الصفحة مفتوحة.",
    sampleBanner: "تقرير نموذجي: بيانات توضيحية وليست ملفك.",
    sampleExit: "إغلاق النموذج",
    replayNote: "هذه نتيجتك المحفوظة لهذا الإعلان، ولم تُحتسب من حدّك اليومي للتحليل.",
    languageNote: "الشروحات في هذا التقرير باللغة الإنجليزية. أعد التحليل للحصول عليها بالعربية.",
    provisional: "تعتمد الدرجات على سياسة أولية لم تُعايَر بعد على نتائج فعلية، فاستخدمها كإرشاد.",
    verdictLabel: "الحكم",
    whyTitle: "سبب هذا الحكم",
    strengthsTitle: "أقوى أدلتك",
    noStrengths: "لا يوجد متطلب مدعوم بدليل موثّق بعد.",
    dimensionsTitle: "أربعة أبعاد",
    dimensionsHint: "كل بُعد يجيب عن سؤال مختلف، ولا تُدمج في درجة واحدة.",
    screeningTitle: "فرز الطلبات",
    actionsTitle: "خطة العمل",
    actionsHint: "الأهم أولاً. كل خطوة مرتبطة بمتطلب محدد.",
    noActions: "لا توجد خطوات مطلوبة. ملفك يغطي ما يطلبه الإعلان.",
    matrixTitle: "مصفوفة الأدلة والفجوات",
    matrixHint: "كل متطلب في الإعلان، وما يطلبه، وما يثبته من ملفك.",
    filterAll: "الكل",
    filterGaps: "الفجوات",
    filterMet: "المستوفاة",
    colRequirement: "المتطلب",
    colStatus: "الحالة",
    colEvidence: "أدلتك",
    colAction: "الخطوة التالية",
    postingSays: "الإعلان:",
    noEvidence: "لا يوجد دليل من ملفك.",
    noAction: "لا شيء مطلوب.",
    offset: "معوَّض",
    offsetHint: "غير مستوفى كما هو مكتوب، لكنه معوَّض ببدائل مقبولة أو أدلة قابلة للنقل.",
    claimOnly: "ادعاء فقط",
    yearsLine: (work, applied, min) => `الموثّق: ${work} سنة عمل${applied ? ` + ${applied} تطبيقية` : ""} / ${min} مطلوبة`,
    months: (count) => `${count} شهر`,
    noMatches: "لا توجد متطلبات في هذا العرض.",
    errorTitle: "لم يكتمل التحليل",
    checkDescription: "راجع وصف الوظيفة",
    retry: "حاول مجدداً",
    completeProfile: "أكمل ملفك المهني",
    signIn: "تسجيل الدخول",
    runAgain: "حلّل وظيفة أخرى",
  },
};

const DECISIONS = {
  APPLY_NOW: { tone: "positive", en: ["Apply now", "Your profile meets the core requirements with real evidence. Apply as you are."], ar: ["قدّم الآن", "ملفك يستوفي المتطلبات الأساسية بأدلة حقيقية. قدّم كما أنت."] },
  APPLY_WITH_CONDITIONS: { tone: "caution", en: ["Apply with conditions", "You are a credible candidate. Resolve the listed conditions first, then apply."], ar: ["قدّم بشروط", "أنت مرشح مقنع. عالج الشروط المذكورة أولاً ثم قدّم."] },
  IMPROVE_FIRST: { tone: "warning", en: ["Improve first", "There are gaps that would likely hold you back. Close the key ones before applying."], ar: ["حسّن أولاً", "توجد فجوات قد تعيقك على الأرجح. عالج الأهم منها قبل التقديم."] },
  DO_NOT_APPLY: { tone: "negative", en: ["Do not apply", "The posting sets a hard condition your profile does not meet. Your effort is better spent elsewhere."], ar: ["لا تتقدّم", "يضع الإعلان شرطاً أساسياً لا يستوفيه ملفك. الأفضل توجيه جهدك لفرص أخرى."] },
};

const ELIGIBILITY = {
  ELIGIBLE: { tone: "positive", en: "Eligible", ar: "مؤهَّل" },
  UNRESOLVED_CONDITIONS: { tone: "caution", en: "Conditions to confirm", ar: "شروط بحاجة لتأكيد" },
  INELIGIBLE: { tone: "negative", en: "Not eligible", ar: "غير مؤهَّل" },
};
const FIT_BANDS = { HIGH: { tone: "positive", en: "High", ar: "عالية" }, MODERATE: { tone: "caution", en: "Moderate", ar: "متوسطة" }, LOW: { tone: "negative", en: "Low", ar: "منخفضة" } };
const COMPETITIVENESS_BANDS = { STRONG: { tone: "positive", en: "Strong", ar: "قوية" }, COMPETITIVE: { tone: "positive", en: "Competitive", ar: "منافِسة" }, DEVELOPING: { tone: "caution", en: "Developing", ar: "قيد التطوير" }, WEAK: { tone: "negative", en: "Weak", ar: "ضعيفة" } };
const READINESS = { READY_NOW: { tone: "positive", en: "Ready now", ar: "جاهز الآن" }, NEEDS_TARGETED_PREP: { tone: "caution", en: "Targeted prep", ar: "تحضير محدد" }, SIGNIFICANT_GAPS: { tone: "warning", en: "Significant gaps", ar: "فجوات كبيرة" }, BLOCKED: { tone: "negative", en: "Blocked", ar: "متوقف" } };
const SCREENING = { LIKELY_PASS: { tone: "positive", en: "Likely to pass", ar: "مرجّح الاجتياز" }, AT_RISK: { tone: "caution", en: "At risk", ar: "معرّض للخطر" }, LIKELY_FILTERED: { tone: "negative", en: "Likely filtered out", ar: "مرجّح الاستبعاد" }, UNKNOWN: { tone: "neutral", en: "Not known yet", ar: "غير معروف بعد" } };

const PRIORITIES = {
  DISQUALIFIER: { tier: "must", en: "Must-have · hard condition", ar: "إلزامي · شرط أساسي" },
  MANDATORY: { tier: "must", en: "Must-have", ar: "إلزامي" },
  PREFERRED: { tier: "preferred", en: "Preferred", ar: "مفضّل" },
  NICE_TO_HAVE: { tier: "nice", en: "Nice to have", ar: "ميزة إضافية" },
};
const PRIORITY_ORDER = { DISQUALIFIER: 0, MANDATORY: 1, PREFERRED: 2, NICE_TO_HAVE: 3 };

const MATCH_STATUSES = {
  MET: { key: "met", en: "Met", ar: "مستوفى" },
  PARTIALLY_MET: { key: "partial", en: "Partial", ar: "جزئي" },
  MISSING: { key: "missing", en: "Missing", ar: "مفقود" },
  UNKNOWN: { key: "unknown", en: "Unknown", ar: "غير معروف" },
  NOT_APPLICABLE: { key: "na", en: "Not applicable", ar: "لا ينطبق" },
};

const ACTION_KINDS = {
  RESOLVE_CONDITION: { en: "Confirm condition", ar: "تأكيد شرط" },
  CLARIFY: { en: "Clarify", ar: "توضيح" },
  CLOSE_GAP: { en: "Close gap", ar: "سدّ فجوة" },
  PROVE_CLAIM: { en: "Prove claim", ar: "إثبات ادعاء" },
  FRAME_COMPENSATION: { en: "Frame strength", ar: "إبراز البديل" },
};

const SOURCE_FIELDS = {
  professionalSummary: { en: "Professional summary", ar: "الملخص المهني" },
  skills: { en: "Skills", ar: "المهارات" },
  experienceSummary: { en: "Experience", ar: "الخبرة" },
  educationSummary: { en: "Education", ar: "التعليم" },
};

const EVIDENCE_TIERS = {
  DIRECT_WORK: { en: "Work", ar: "عمل" },
  APPLIED_PROJECT: { en: "Project", ar: "مشروع" },
  FORMAL_TRAINING: { en: "Formal training", ar: "تعليم رسمي" },
  HANDS_ON_PRACTICE: { en: "Hands-on practice", ar: "ممارسة عملية" },
  CLAIMED_SKILL: { en: "Listed skill", ar: "مهارة مذكورة" },
  UNVERIFIED: { en: "Unverified", ar: "غير موثّق" },
};

const label = (table, key, language, fallback = key) => table[key]?.[language] ?? fallback ?? "";
const toneOf = (table, key) => table[key]?.tone ?? "neutral";
const asArray = (value) => (Array.isArray(value) ? value : []);
const percent = (ratio) => (typeof ratio === "number" && Number.isFinite(ratio) ? Math.round(Math.max(0, Math.min(1, ratio)) * 100) : null);
const roundYears = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

function createIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Maps the edge function's error contract (evaluationPipelineHandler.ts /
// jobEvaluationFailureResponse) to user-facing copy. Internal codes never
// reach the user verbatim.
const FAILURES = {
  en: {
    unauthorized: ["Your session has expired", "Sign in again to run the analysis.", "signin"],
    job_analysis_access_denied: ["Job analysis isn't available on your account yet", "It opens once your CareerFit Lab application is accepted and your Career Profile is set up.", "profile"],
    career_profile_incomplete: ["Your Career Profile needs more detail", "Add your summary, skills, experience or education to your Career Profile so there is evidence to compare against.", "profile"],
    no_requirements: ["We couldn't find requirements in this text", "Paste the full posting, including its requirements or qualifications section.", null],
    no_assessable_requirements: ["Nothing in this posting could be assessed", "The posting's requirements couldn't be compared with a profile. Try a posting with clearer requirements.", null],
    job_evaluation_quota_exceeded: ["You've reached today's analysis limit", "Your limit resets tomorrow. Saved results for postings you already analyzed still open without using the limit.", null],
    job_evaluation_attempts_exhausted: ["This analysis hit its retry limit", "Try again tomorrow, or analyze a different posting.", null],
    job_evaluation_in_progress: ["This analysis is still running", "Wait a few seconds, then try again to load the result.", "retry"],
    job_evaluation_timeout: ["The analysis took too long", "This is usually temporary. Try again in a moment.", "retry"],
    job_evaluation_disabled: ["Job analysis is switched off right now", "It hasn't been enabled yet. Preview a sample report in the meantime.", null],
    job_evaluation_unavailable: ["The analysis service is temporarily unavailable", "Try again in a few minutes.", "retry"],
    not_deployed: ["The analysis service can't be reached", "It may not be deployed in this environment yet, or you may be offline. Preview a sample report in the meantime.", "retry"],
    unexpected_response: ["We received an unexpected response", "Try again. If it keeps happening, contact the CareerFit Lab team.", "retry"],
    unconfigured: ["Live analysis isn't configured here", "Supabase isn't configured in this environment. Preview a sample report instead.", null],
  },
  ar: {
    unauthorized: ["انتهت جلستك", "سجّل الدخول مجدداً لتشغيل التحليل.", "signin"],
    job_analysis_access_denied: ["تحليل الوظائف غير متاح لحسابك بعد", "يُفتح بعد قبول طلبك في CareerFit Lab وإعداد ملفك المهني.", "profile"],
    career_profile_incomplete: ["ملفك المهني يحتاج مزيداً من التفاصيل", "أضف ملخصك ومهاراتك وخبرتك أو تعليمك إلى ملفك المهني حتى تتوفر أدلة للمقارنة.", "profile"],
    no_requirements: ["لم نجد متطلبات في هذا النص", "الصق الإعلان كاملاً، بما في ذلك قسم المتطلبات أو المؤهلات.", null],
    no_assessable_requirements: ["لا يوجد في الإعلان ما يمكن تقييمه", "تعذّرت مقارنة متطلبات الإعلان بملف مهني. جرّب إعلاناً بمتطلبات أوضح.", null],
    job_evaluation_quota_exceeded: ["وصلت إلى حدّ التحليل اليومي", "يتجدد الحد غداً. النتائج المحفوظة للإعلانات التي حللتها سابقاً تُفتح دون استهلاك الحد.", null],
    job_evaluation_attempts_exhausted: ["وصل هذا التحليل إلى حدّ المحاولات", "حاول غداً، أو حلّل إعلاناً مختلفاً.", null],
    job_evaluation_in_progress: ["ما زال هذا التحليل قيد التشغيل", "انتظر بضع ثوانٍ ثم حاول مجدداً لتحميل النتيجة.", "retry"],
    job_evaluation_timeout: ["استغرق التحليل وقتاً طويلاً", "يحدث ذلك عادةً بشكل مؤقت. حاول مجدداً بعد قليل.", "retry"],
    job_evaluation_disabled: ["تحليل الوظائف متوقف حالياً", "لم يُفعَّل بعد. يمكنك معاينة تقرير نموذجي في الأثناء.", null],
    job_evaluation_unavailable: ["خدمة التحليل غير متاحة مؤقتاً", "حاول مجدداً بعد بضع دقائق.", "retry"],
    not_deployed: ["تعذّر الوصول إلى خدمة التحليل", "قد لا تكون منشورة في هذه البيئة بعد، أو قد تكون غير متصل. يمكنك معاينة تقرير نموذجي في الأثناء.", "retry"],
    unexpected_response: ["وصلنا رد غير متوقع", "حاول مجدداً. إذا تكرر ذلك، تواصل مع فريق CareerFit Lab.", "retry"],
    unconfigured: ["التحليل المباشر غير مُعدّ هنا", "Supabase غير مُعدّ في هذه البيئة. عاين تقريراً نموذجياً بدلاً من ذلك.", null],
  },
};

const RETRYABLE_ERRORS = new Set(["job_evaluation_in_progress", "job_evaluation_timeout", "job_evaluation_unavailable", "not_deployed", "unexpected_response"]);

async function readFunctionFailure(error, data) {
  if (data && data.ok === false && typeof data.error === "string") return { code: data.error, fieldErrors: asArray(data.fieldErrors) };
  if (!error) return { code: "unexpected_response", fieldErrors: [] };
  const response = error.context;
  if (response && typeof response.status === "number") {
    let body = null;
    try {
      body = await (typeof response.clone === "function" ? response.clone() : response).json();
    } catch {
      body = null;
    }
    if (body && typeof body.error === "string") return { code: body.error, fieldErrors: asArray(body.fieldErrors) };
    if (response.status === 404) return { code: "not_deployed", fieldErrors: [] };
    if (response.status === 401) return { code: "unauthorized", fieldErrors: [] };
    return { code: response.status >= 500 ? "job_evaluation_unavailable" : "unexpected_response", fieldErrors: [] };
  }
  // FunctionsFetchError: the request never reached a function (offline, CORS on a missing function, DNS).
  return { code: "not_deployed", fieldErrors: [] };
}

function describeFailure(failure, language, copy) {
  const descriptionError = failure.fieldErrors.find((entry) => entry?.path === "jobDescription");
  if (failure.code === "invalid_request" && descriptionError) {
    return { code: "invalid_request", title: copy.checkDescription, text: descriptionError.code === "too_long" ? copy.tooLong : copy.tooShort, action: null };
  }
  const entry = FAILURES[language][failure.code] ?? FAILURES[language].unexpected_response;
  return { code: failure.code, title: entry[0], text: entry[1], action: entry[2] };
}

// Joins the response's parallel arrays into one row per posting requirement.
export function buildReport(response) {
  const evaluation = response?.evaluation;
  if (!evaluation || typeof evaluation !== "object" || !evaluation.decision) return null;
  const requirements = asArray(response.requirementParseResult?.requirements);
  const matches = new Map(asArray(response.candidateEvidence?.matches?.matches).map((match) => [match.requirementId, match]));
  const gaps = new Map(asArray(evaluation.gapAnalysis).map((entry) => [entry.requirementId, entry]));
  const evidence = new Map(asArray(response.candidateEvidence?.evidence?.evidence).map((item) => [item.id, { evidenceId: item.id, ...item }]));
  for (const item of asArray(evaluation.linkedEvidence)) evidence.set(item.evidenceId, { ...evidence.get(item.evidenceId), ...item });
  const actionsByRequirement = new Map();
  for (const item of asArray(evaluation.decision.actionItems)) {
    actionsByRequirement.set(item.requirementId, [...(actionsByRequirement.get(item.requirementId) ?? []), item]);
  }
  const requirementsById = new Map(requirements.map((requirement) => [requirement.id, requirement]));

  const rows = requirements.map((requirement) => {
    const match = matches.get(requirement.id) ?? null;
    const gap = gaps.get(requirement.id) ?? null;
    const evidenceIds = asArray(match?.matchedEvidenceIds ?? gap?.linkedEvidenceIds);
    return {
      requirement,
      match,
      gap,
      status: match?.status ?? gap?.status ?? "UNKNOWN",
      evidence: evidenceIds.map((id) => evidence.get(id)).filter(Boolean),
      actions: actionsByRequirement.get(requirement.id) ?? [],
    };
  });

  const actionItems = [...asArray(evaluation.decision.actionItems)].sort(
    (a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9) || (b.weight ?? 0) - (a.weight ?? 0),
  );

  return { evaluation, rows, requirementsById, actionItems };
}

function StatusBadge({ tone = "neutral", children, title }) {
  return <span className={`status-badge status-badge--${tone}`} title={title}>{children}</span>;
}

function Meter({ value, tone, labelText }) {
  if (value === null) return null;
  return (
    <div className={`job-meter job-meter--${tone}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label={labelText}>
      <span style={{ inlineSize: `${value}%` }} />
    </div>
  );
}

function DimensionCard({ name, question, badge, tone, score, children }) {
  return (
    <article className={`job-dimension job-dimension--${tone}`}>
      <header className="job-dimension__header">
        <div>
          <h3>{name}</h3>
          <p>{question}</p>
        </div>
        <StatusBadge tone={tone}>{badge}</StatusBadge>
      </header>
      {score !== undefined && score !== null && (
        <div className="job-dimension__score">
          <strong>{score}</strong><span>/100</span>
        </div>
      )}
      {children}
    </article>
  );
}

function DimensionsGrid({ evaluation, language, copy }) {
  const ar = language === "ar";
  const { eligibility = {}, fit = {}, competitiveness = {}, readiness = {} } = evaluation;
  const fitTone = toneOf(FIT_BANDS, fit.band);
  const competitivenessTone = toneOf(COMPETITIVENESS_BANDS, competitiveness.band);
  const coverage = [
    [ar ? "الإلزامية" : "Must-have", fit.mandatoryCoverage],
    [ar ? "المفضّلة" : "Preferred", fit.preferredCoverage],
    [ar ? "الإضافية" : "Nice to have", fit.niceToHaveCoverage],
  ].filter(([, value]) => percent(value) !== null);
  const substantiated = percent(competitiveness.substantiatedRatio);
  const gapLoad = percent(readiness.gapLoad);
  const count = (list) => asArray(list).length;

  return (
    <div className="job-dimensions">
      <DimensionCard
        name={ar ? "الأهلية" : "Eligibility"}
        question={ar ? "هل تستوفي الشروط الأساسية الحاسمة؟" : "Do you meet the posting's hard conditions?"}
        badge={label(ELIGIBILITY, eligibility.status, language)}
        tone={toneOf(ELIGIBILITY, eligibility.status)}
      >
        {eligibility.explanation && <p className="job-dimension__text">{eligibility.explanation}</p>}
        <dl className="job-dimension__facts">
          <div><dt>{ar ? "شروط غير مستوفاة" : "Unmet conditions"}</dt><dd>{count(eligibility.blockingRequirementIds)}</dd></div>
          <div><dt>{ar ? "بحاجة لتأكيد" : "To confirm"}</dt><dd>{count(eligibility.unresolvedRequirementIds)}</dd></div>
        </dl>
      </DimensionCard>

      <DimensionCard
        name={ar ? "الملاءمة" : "Fit"}
        question={ar ? "إلى أي مدى يغطي ملفك المتطلبات؟" : "How much of the role does your profile cover?"}
        badge={label(FIT_BANDS, fit.band, language)}
        tone={fitTone}
        score={Number.isFinite(fit.score) ? fit.score : null}
      >
        <Meter value={Number.isFinite(fit.score) ? fit.score : null} tone={fitTone} labelText={ar ? "درجة الملاءمة" : "Fit score"} />
        {coverage.length > 0 && (
          <ul className="job-coverage">
            {coverage.map(([name, value]) => (
              <li key={name}><span>{name}</span><b>{percent(value)}%</b></li>
            ))}
          </ul>
        )}
      </DimensionCard>

      <DimensionCard
        name={ar ? "التنافسية" : "Competitiveness"}
        question={ar ? "ما مدى قوة الإثبات لما تغطيه؟" : "How convincingly is that coverage proven?"}
        badge={label(COMPETITIVENESS_BANDS, competitiveness.band, language)}
        tone={competitivenessTone}
        score={Number.isFinite(competitiveness.score) ? competitiveness.score : null}
      >
        <Meter value={Number.isFinite(competitiveness.score) ? competitiveness.score : null} tone={competitivenessTone} labelText={ar ? "درجة التنافسية" : "Competitiveness score"} />
        <dl className="job-dimension__facts">
          {substantiated !== null && <div><dt>{ar ? "مدعوم بأدلة موثّقة" : "Backed by real evidence"}</dt><dd>{substantiated}%</dd></div>}
          <div><dt>{ar ? "فجوات معوَّضة" : "Offset gaps"}</dt><dd>{count(competitiveness.compensations)}</dd></div>
        </dl>
      </DimensionCard>

      <DimensionCard
        name={ar ? "الجاهزية" : "Readiness"}
        question={ar ? "هل تمنعك الفجوات المتبقية من التقديم الآن؟" : "Do the remaining gaps stop you applying now?"}
        badge={label(READINESS, readiness.status, language)}
        tone={toneOf(READINESS, readiness.status)}
      >
        {gapLoad !== null && (
          <>
            <Meter value={gapLoad} tone={gapLoad >= 35 ? "warning" : gapLoad > 0 ? "caution" : "positive"} labelText={ar ? "حجم الفجوات" : "Gap load"} />
            <p className="job-dimension__caption">{ar ? `حجم الفجوات غير المعوَّضة: ${gapLoad}%` : `Uncompensated gap load: ${gapLoad}%`}</p>
          </>
        )}
        <dl className="job-dimension__facts">
          <div><dt>{ar ? "فجوات حرجة" : "Critical gaps"}</dt><dd>{count(readiness.criticalGapIds)}</dd></div>
          <div><dt>{ar ? "يصعب سدّها" : "Hard to bridge"}</dt><dd>{count(readiness.nonBridgeableGapIds)}</dd></div>
        </dl>
      </DimensionCard>
      <p className="job-dimensions__hint">{copy.dimensionsHint}</p>
    </div>
  );
}

function EvidenceQuote({ item, language, copy }) {
  const period = item.period;
  return (
    <figure className={`job-evidence${item.isSubstantiated === false ? " job-evidence--claim" : ""}`}>
      <blockquote>{item.sourceExcerpt}</blockquote>
      <figcaption>
        <span>{label(SOURCE_FIELDS, item.sourceField, language)}</span>
        <span>{label(EVIDENCE_TIERS, item.tier, language)}</span>
        {period?.start && <span dir="ltr">{period.start} → {period.end}{period.months ? ` · ${copy.months(period.months)}` : ""}</span>}
        {item.isSubstantiated === false && <StatusBadge tone="neutral">{copy.claimOnly}</StatusBadge>}
      </figcaption>
    </figure>
  );
}

function GapMatrix({ rows, language, copy }) {
  const [filter, setFilter] = useState("all");
  const isGap = (row) => ["PARTIALLY_MET", "MISSING", "UNKNOWN"].includes(row.status);
  const counts = { all: rows.length, gaps: rows.filter(isGap).length, met: rows.filter((row) => row.status === "MET").length };
  const visible = rows.filter((row) => (filter === "gaps" ? isGap(row) : filter === "met" ? row.status === "MET" : true));

  return (
    <section className="job-panel job-matrix" aria-labelledby="job-matrix-title">
      <div className="job-panel__heading job-matrix__heading">
        <div>
          <h2 id="job-matrix-title">{copy.matrixTitle}</h2>
          <p>{copy.matrixHint}</p>
        </div>
        <div className="job-filter" role="group" aria-label={copy.matrixTitle}>
          {[["all", copy.filterAll], ["gaps", copy.filterGaps], ["met", copy.filterMet]].map(([key, name]) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {name} <span>{counts[key]}</span>
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="job-empty">{copy.noMatches}</p>
      ) : (
        <table className="job-matrix__table">
          <thead>
            <tr>
              <th scope="col">{copy.colRequirement}</th>
              <th scope="col">{copy.colStatus}</th>
              <th scope="col">{copy.colEvidence}</th>
              <th scope="col">{copy.colAction}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(({ requirement, match, gap, status, evidence, actions }) => {
              const priority = PRIORITIES[requirement.priority];
              const statusMeta = MATCH_STATUSES[status] ?? MATCH_STATUSES.UNKNOWN;
              const minYears = gap?.minYears ?? requirement.experience?.minYears ?? null;
              const workYears = roundYears(gap?.actualWorkYears ?? match?.actualWorkYears);
              const appliedYears = roundYears(gap?.equivalentAppliedYears ?? match?.equivalentAppliedYears);
              const nextSteps = actions.length > 0 ? actions.map((action) => action.text).filter(Boolean) : match?.gapNote ? [match.gapNote] : [];
              return (
                <tr key={requirement.id} className={`job-matrix__row job-matrix__row--${statusMeta.key}`}>
                  <td data-label={copy.colRequirement}>
                    <span className={`tier-badge tier-badge--${priority?.tier ?? "nice"}`}>{priority?.[language] ?? requirement.priority}</span>
                    <strong className="job-matrix__requirement">{requirement.text}</strong>
                    {requirement.sourceSnippet && (
                      <p className="job-matrix__snippet"><span>{copy.postingSays}</span> <q dir="auto">{requirement.sourceSnippet}</q></p>
                    )}
                  </td>
                  <td data-label={copy.colStatus}>
                    <div className="job-matrix__status">
                      <span className={`match-badge match-badge--${statusMeta.key}`}>{statusMeta[language]}</span>
                      {gap?.compensated && <StatusBadge tone="info" title={copy.offsetHint}>{copy.offset}</StatusBadge>}
                    </div>
                    {minYears !== null && workYears !== null && (
                      <p className="job-matrix__years">{copy.yearsLine(workYears, appliedYears, minYears)}</p>
                    )}
                    {match?.rationale && <p className="job-matrix__rationale">{match.rationale}</p>}
                  </td>
                  <td data-label={copy.colEvidence}>
                    {evidence.length > 0 ? (
                      <div className="job-matrix__evidence">{evidence.map((item) => <EvidenceQuote key={item.evidenceId} item={item} language={language} copy={copy} />)}</div>
                    ) : (
                      <p className="job-matrix__none">{copy.noEvidence}</p>
                    )}
                  </td>
                  <td data-label={copy.colAction}>
                    {nextSteps.length > 0 ? (
                      <ul className="job-matrix__actions">{nextSteps.map((text) => <li key={text}>{text}</li>)}</ul>
                    ) : (
                      <p className="job-matrix__none">{copy.noAction}</p>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function Report({ report, source, response, language, onExitSample }) {
  const ar = language === "ar";
  const copy = COPY[ar ? "ar" : "en"];
  const { evaluation, rows, requirementsById, actionItems } = report;
  const decision = evaluation.decision;
  const decisionMeta = DECISIONS[decision.decision];
  const tone = decisionMeta?.tone ?? "neutral";
  const [decisionLabel, decisionSummary] = decisionMeta?.[language] ?? [decision.decision, ""];
  const screening = evaluation.screeningAssessment;
  const requirementText = (id) => requirementsById.get(id)?.text ?? id;

  return (
    <div className="job-report">
      {source === "sample" && (
        <div className="job-notice job-notice--sample" role="note">
          <span>{copy.sampleBanner}</span>
          <button type="button" className="job-link-button" onClick={onExitSample}>{copy.sampleExit}</button>
        </div>
      )}
      {source === "live" && response?.idempotentReplay && <p className="job-notice" role="note">{copy.replayNote}</p>}
      {source === "live" && evaluation.language && evaluation.language !== language && <p className="job-notice" role="note">{copy.languageNote}</p>}

      <section className={`job-verdict job-verdict--${tone}`} aria-labelledby="job-verdict-title">
        <div className="job-verdict__main">
          <span className="job-verdict__label">{copy.verdictLabel}</span>
          <h2 id="job-verdict-title"><span className={`verdict-badge verdict-badge--${tone}`}>{decisionLabel}</span></h2>
          {decision.headline && <p className="job-verdict__headline">{decision.headline}</p>}
          {decisionSummary && <p className="job-verdict__summary">{decisionSummary}</p>}
        </div>
        <div className="job-verdict__columns">
          <div>
            <h3>{copy.whyTitle}</h3>
            <ul className="job-reasons">
              {asArray(decision.reasons).map((reason, index) => <li key={`${reason.code}-${index}`}>{reason.text}</li>)}
            </ul>
          </div>
          <div>
            <h3>{copy.strengthsTitle}</h3>
            {asArray(decision.strengths).length > 0 ? (
              <ul className="job-strengths">
                {asArray(decision.strengths).map((strength) => (
                  <li key={strength.requirementId}><b>{requirementText(strength.requirementId)}</b><span>{strength.text}</span></li>
                ))}
              </ul>
            ) : (
              <p className="job-empty">{copy.noStrengths}</p>
            )}
          </div>
        </div>
      </section>

      <section className="job-panel" aria-labelledby="job-dimensions-title">
        <div className="job-panel__heading">
          <h2 id="job-dimensions-title">{copy.dimensionsTitle}</h2>
        </div>
        <DimensionsGrid evaluation={evaluation} language={language} copy={copy} />
        {screening?.status && (
          <div className="job-screening">
            <div className="job-screening__title">
              <h3>{copy.screeningTitle}</h3>
              <StatusBadge tone={toneOf(SCREENING, screening.status)}>{label(SCREENING, screening.status, language)}</StatusBadge>
            </div>
            {screening.explanation && <p>{screening.explanation}</p>}
          </div>
        )}
        {evaluation.policy?.calibrationStatus === "PROVISIONAL" && <p className="job-provisional">{copy.provisional}</p>}
      </section>

      <section className="job-panel" aria-labelledby="job-actions-title">
        <div className="job-panel__heading">
          <h2 id="job-actions-title">{copy.actionsTitle}</h2>
          <p>{copy.actionsHint}</p>
        </div>
        {actionItems.length > 0 ? (
          <ol className="job-actions">
            {actionItems.map((item, index) => (
              <li key={`${item.requirementId}-${item.kind}-${index}`}>
                <span className="job-actions__step" aria-hidden="true">{index + 1}</span>
                <div>
                  <div className="job-actions__meta">
                    <span className="job-actions__kind">{label(ACTION_KINDS, item.kind, language)}</span>
                    <span className={`tier-badge tier-badge--${PRIORITIES[item.priority]?.tier ?? "nice"}`}>{PRIORITIES[item.priority]?.[language] ?? item.priority}</span>
                  </div>
                  <p className="job-actions__text">{item.text}</p>
                  <p className="job-actions__requirement">{ar ? "المتطلب: " : "Requirement: "}{requirementText(item.requirementId)}</p>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="job-empty">{copy.noActions}</p>
        )}
      </section>

      <GapMatrix rows={rows} language={language} copy={copy} />
    </div>
  );
}

export default function JobAnalysis({ language = "ar", onLanguageChange }) {
  const isArabic = language === "ar";
  const copy = COPY[isArabic ? "ar" : "en"];
  const { user, isAuthReady, requestAuthentication } = useUserAuth();
  const [jobDescription, setJobDescription] = useState("");
  const [phase, setPhase] = useState("idle");
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);
  const [inputError, setInputError] = useState("");
  const [loadingStep, setLoadingStep] = useState(0);
  const requestSequence = useRef(0);
  const idempotency = useRef({ fingerprint: null, key: null });
  const reportRef = useRef(null);
  const textareaId = "job-analysis-description";

  useEffect(() => () => { requestSequence.current += 1; }, []);

  useEffect(() => {
    if (phase !== "loading") return undefined;
    setLoadingStep(0);
    const timer = window.setInterval(() => setLoadingStep((step) => Math.min(step + 1, copy.loadingSteps.length - 1)), LOADING_STEP_MS);
    return () => window.clearInterval(timer);
  }, [phase, copy.loadingSteps.length]);

  useEffect(() => {
    if (phase === "done") reportRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [phase, result]);

  // The sample is rebuilt in the active language; live results keep the server's language.
  const response = useMemo(() => (result?.source === "sample" ? buildSampleJobAnalysisResponse(isArabic ? "ar" : "en") : result?.response), [result, isArabic]);
  const report = useMemo(() => (response ? buildReport(response) : null), [response]);

  const trimmedLength = jobDescription.trim().length;
  const isLoading = phase === "loading";
  const canRunLive = isSupabaseConfigured && Boolean(user);

  // One key per (posting, language): a retry or double submit replays the
  // stored run instead of spending quota. Editing the posting starts a new run.
  const idempotencyKeyFor = (text, lang) => {
    const fingerprint = `${lang}\u0000${text}`;
    if (idempotency.current.fingerprint !== fingerprint) idempotency.current = { fingerprint, key: createIdempotencyKey() };
    return idempotency.current.key;
  };

  const fail = (code, fieldErrors = []) => {
    if (!RETRYABLE_ERRORS.has(code)) idempotency.current = { fingerprint: null, key: null };
    setFailure({ code, fieldErrors });
    setPhase("error");
  };

  const runAnalysis = async () => {
    if (isLoading) return;
    if (!isSupabaseConfigured) {
      fail("unconfigured");
      return;
    }
    if (!user) {
      requestAuthentication(language, "career-profile");
      return;
    }
    const text = jobDescription.trim();
    if (text.length < JOB_DESCRIPTION_MIN_CHARS) {
      setInputError(copy.tooShort);
      return;
    }
    if (text.length > JOB_DESCRIPTION_MAX_CHARS) {
      setInputError(copy.tooLong);
      return;
    }

    const requestId = ++requestSequence.current;
    const lang = isArabic ? "ar" : "en";
    setInputError("");
    setFailure(null);
    setResult(null);
    setPhase("loading");

    try {
      const userSupabase = getUserSupabase();
      if (!userSupabase) throw new Error("User authentication is unavailable");
      const { data: sessionData, error: sessionError } = await userSupabase.auth.getSession();
      if (requestId !== requestSequence.current) return;
      if (sessionError || !sessionData.session) {
        fail("unauthorized");
        return;
      }
      const { data, error } = await userSupabase.functions.invoke("evaluate-job-fit", {
        headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
        body: { language: lang, jobDescription: text, idempotencyKey: idempotencyKeyFor(text, lang) },
      });
      if (requestId !== requestSequence.current) return;
      if (error || !data?.ok) {
        const parsed = await readFunctionFailure(error, data);
        if (requestId !== requestSequence.current) return;
        fail(parsed.code, parsed.fieldErrors);
        return;
      }
      if (!buildReport(data)) {
        fail("unexpected_response");
        return;
      }
      setResult({ source: "live", response: data });
      setPhase("done");
    } catch {
      if (requestId === requestSequence.current) fail("not_deployed");
    }
  };

  const previewSample = () => {
    requestSequence.current += 1;
    setFailure(null);
    setInputError("");
    setResult({ source: "sample" });
    setPhase("done");
  };

  const exitSample = () => {
    setResult(null);
    setPhase("idle");
  };

  const loadSampleJob = () => {
    setJobDescription(SAMPLE_JOB_DESCRIPTION);
    setInputError("");
  };

  const described = failure ? describeFailure(failure, isArabic ? "ar" : "en", copy) : null;

  return (
    <div className="job-analysis-page" dir={isArabic ? "rtl" : "ltr"} lang={isArabic ? "ar" : "en"}>
      <header className="site-header">
        <a className="brand" href="/"><b>CL</b><span>CareerFit Lab</span></a>
        <div className="site-header__actions">
          <a className="site-header__profile-link" href="/career-profile">{copy.profileLink}</a>
          <button type="button" className="lang" onClick={() => onLanguageChange?.(isArabic ? "en" : "ar")}>{isArabic ? "EN" : "العربية"}</button>
        </div>
      </header>

      <main className="job-analysis">
        <section className="job-analysis__intro">
          <span className="eyebrow">{copy.eyebrow}</span>
          <h1>{copy.title}</h1>
          <p>{copy.description}</p>
        </section>

        <section className="job-composer" aria-labelledby="job-composer-title">
          <div className="job-composer__heading">
            <div>
              <h2 id="job-composer-title"><label htmlFor={textareaId}>{copy.composerTitle}</label></h2>
              <p>{copy.composerHint}</p>
            </div>
            <div className="job-composer__tools">
              <button type="button" className="job-link-button" onClick={loadSampleJob} disabled={isLoading}>{copy.loadSample}</button>
              {jobDescription && <button type="button" className="job-link-button job-link-button--muted" onClick={() => { setJobDescription(""); setInputError(""); }} disabled={isLoading}>{copy.clear}</button>}
            </div>
          </div>
          <textarea
            id={textareaId}
            dir="auto"
            value={jobDescription}
            onChange={(event) => { setJobDescription(event.target.value); if (inputError) setInputError(""); }}
            placeholder={copy.placeholder}
            maxLength={JOB_DESCRIPTION_MAX_CHARS + 2000}
            disabled={isLoading}
            aria-invalid={Boolean(inputError)}
            aria-describedby={`${textareaId}-meta`}
          />
          <div className="job-composer__meta" id={`${textareaId}-meta`}>
            {inputError ? <span className="job-composer__error" role="alert">{inputError}</span> : <span />}
            <span className={trimmedLength > JOB_DESCRIPTION_MAX_CHARS ? "job-composer__count job-composer__count--over" : "job-composer__count"}>{copy.chars(trimmedLength)}</span>
          </div>
          {isAuthReady && !isSupabaseConfigured && <p className="job-composer__note">{copy.unconfiguredNote}</p>}
          {isAuthReady && isSupabaseConfigured && !user && <p className="job-composer__note">{copy.signedOutNote}</p>}
          <div className="job-composer__actions">
            <button type="button" className="button primary" onClick={runAnalysis} disabled={isLoading || !isAuthReady || (canRunLive && trimmedLength === 0)}>
              {isLoading ? copy.analyzing : canRunLive || !isSupabaseConfigured ? copy.analyze : copy.signInToAnalyze}
            </button>
            <button type="button" className="button secondary" onClick={previewSample} disabled={isLoading}>{copy.previewSample}</button>
          </div>
        </section>

        <div ref={reportRef} className="job-analysis__output">
          {isLoading && (
            <section className="job-loading" role="status">
              <div className="job-loading__header">
                <span className="job-spinner" aria-hidden="true" />
                <h2>{copy.loadingTitle}</h2>
              </div>
              <ol className="job-loading__steps">
                {copy.loadingSteps.map((step, index) => (
                  <li key={step} className={index < loadingStep ? "is-done" : index === loadingStep ? "is-active" : ""}>{step}</li>
                ))}
              </ol>
              <p>{copy.loadingNote}</p>
              <div className="job-skeleton" aria-hidden="true"><i /><i /><i /><i /></div>
            </section>
          )}

          {phase === "error" && described && (
            <section className="job-error" role="alert">
              <span className="eyebrow">{copy.errorTitle}</span>
              <h2>{described.title}</h2>
              <p>{described.text}</p>
              <div className="job-error__actions">
                {described.action === "retry" && <button type="button" className="button primary" onClick={runAnalysis}>{copy.retry}</button>}
                {described.action === "profile" && <a className="button primary" href="/career-profile">{copy.completeProfile}</a>}
                {described.action === "signin" && <button type="button" className="button primary" onClick={() => requestAuthentication(language, "career-profile")}>{copy.signIn}</button>}
                <button type="button" className="button secondary" onClick={previewSample}>{copy.previewSample}</button>
              </div>
            </section>
          )}

          {phase === "done" && report && (
            <Report report={report} source={result.source} response={response} language={isArabic ? "ar" : "en"} onExitSample={exitSample} />
          )}
        </div>
      </main>
    </div>
  );
}
