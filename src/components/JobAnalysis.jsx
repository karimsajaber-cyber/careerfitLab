import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  CircleX,
  Eraser,
  Eye,
  FileText,
  Gauge,
  Hourglass,
  Layers,
  Lightbulb,
  ListChecks,
  Quote,
  RotateCcw,
  Scale,
  ScanSearch,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
  TriangleAlert,
  UserRound,
} from "lucide-react";
import { getUserSupabase, isSupabaseConfigured } from "../lib/supabase";
import { useUserAuth } from "./UserAuthProvider";
import SiteHeader from "./SiteHeader";
import { SAMPLE_JOB_DESCRIPTION, buildSampleJobAnalysisResponse } from "../data/jobAnalysisSample";

// Mirrors JOB_REQUIREMENT_LIMITS (jobRequirementContract.ts). The server
// re-validates; this only saves a round trip for obvious input mistakes.
const JOB_DESCRIPTION_MIN_CHARS = 80;
const JOB_DESCRIPTION_MAX_CHARS = 20000;
const IDEMPOTENCY_STORAGE_KEY = "careerfit.jobAnalysis.idempotency.v1";
const ICON = { size: 16, strokeWidth: 2, "aria-hidden": true };

// Mirrors APPLICATION_WINDOW_MAX_DAYS in evaluationDecisionContract.ts (the server re-checks it).
const APPLICATION_WINDOW_MAX_DAYS = 365;

const COPY = {
  en: {
    eyebrow: "Job Fit Analysis",
    title: "Know how a job fits you before you apply.",
    description: "Paste a job posting. We compare every requirement with the evidence in your Career Profile and return a clear verdict, four separate dimensions, and a concrete action plan.",
    step: "Step 1",
    composerTitle: "Paste the job posting",
    composerHint: "Include the full requirements and responsibilities for the most accurate analysis.",
    placeholder: "Paste the job description here…",
    loadSample: "Load sample job",
    clear: "Clear",
    analyze: "Analyze fit",
    analyzing: "Analyzing…",
    signInToAnalyze: "Sign in to analyze",
    previewSample: "Preview sample report",
    chars: (count) => `${count.toLocaleString("en")} / ${JOB_DESCRIPTION_MAX_CHARS.toLocaleString("en")}`,
    lengthEmpty: "Waiting for a posting",
    lengthShort: (missing) => `${missing} more characters needed`,
    lengthReady: "Ready to analyze",
    lengthOver: "Too long",
    tooShort: `Paste at least ${JOB_DESCRIPTION_MIN_CHARS} characters so the requirements can be read reliably.`,
    tooLong: `The posting is longer than ${JOB_DESCRIPTION_MAX_CHARS.toLocaleString("en")} characters. Remove company boilerplate and try again.`,
    signedOutNote: "Analysis uses your saved Career Profile, so you need to sign in. You can preview a sample report without signing in.",
    unconfiguredNote: "Live analysis is not configured in this environment. You can still preview a sample report.",
    loadingTitle: "Analyzing this job against your profile",
    loadingSteps: ["Reading the job requirements", "Matching them with evidence from your profile", "Weighing eligibility, fit, competitiveness and readiness"],
    loadingNote: "This usually takes under a minute. You can keep this page open.",
    sampleBanner: "Sample report: illustrative data, not your profile.",
    sampleExit: "Close sample",
    replayNote: "This is your saved result for this posting. It did not use your daily analysis limit.",
    languageNote: "This report's written explanations are in Arabic. Run the analysis again to get them in English.",
    provisional: "Scores use a provisional policy that has not yet been calibrated on real outcomes. Treat them as guidance.",
    verdictLabel: "Executive verdict",
    summaryStats: (total, met, gaps) => `${total} requirements · ${met} met · ${gaps} gaps`,
    whyTitle: "Decision reasons",
    strengthsTitle: "Strongest evidence",
    noStrengths: "No requirement is backed by substantiated evidence yet.",
    dimensionsTitle: "Four-dimension scorecard",
    dimensionsHint: "Each dimension answers a different question. They are never combined into one score.",
    screeningTitle: "Application screening",
    actionsTitle: "Action plan",
    actionsHint: "Most important first. Each step is tied to a specific requirement.",
    noActions: "No action items. Your profile covers what this posting asks for.",
    viewRequirement: "View requirement",
    matrixTitle: "Evidence & gap matrix",
    matrixHint: "Every requirement in the posting, what it asks for, and what in your profile proves it.",
    filterAll: "All",
    filterGaps: "Gaps",
    filterMet: "Met",
    colRequirement: "Requirement",
    colStatus: "Status",
    colEvidence: "Your evidence",
    colAction: "Next step",
    postingSays: "Posting",
    noEvidence: "No evidence from your profile.",
    noAction: "Nothing to do.",
    offset: "Offset",
    offsetHint: "Not met as written, but compensated by accepted alternatives or transferable evidence.",
    gapCauseLabel: "Why it falls short",
    closureLabel: "Can you close it?",
    windowFit: { WITHIN_WINDOW: "Fits your deadline", TIGHT: "Tight for your deadline", EXCEEDS_WINDOW: "Won't close by your deadline", NOT_CLOSEABLE: "Not closeable" },
    deadlineLabel: "Application deadline (optional)",
    deadlineHint: "We compare how long each gap takes to close with the days you have left.",
    deadlinePast: "That deadline has already passed. Pick a future date or clear it.",
    deadlineTooFar: "Pick a deadline within the next 365 days, or clear it.",
    claimOnly: "Claim only",
    yearsLine: (work, applied, min) => `Verified ${work} work yrs${applied ? ` + ${applied} applied` : ""} of ${min} required`,
    months: (count) => `${count} mo`,
    noMatches: "No requirements in this view.",
    errorTitle: "Analysis didn't complete",
    checkDescription: "Check the job description",
    retry: "Try again",
    completeProfile: "Complete your Career Profile",
    signIn: "Sign in",
  },
  ar: {
    eyebrow: "تحليل ملاءمة الوظيفة",
    title: "اعرف مدى ملاءمة الوظيفة لك قبل أن تتقدّم.",
    description: "الصق إعلان الوظيفة، وسنقارن كل متطلب بالأدلة الموجودة في ملفك المهني، ثم نعطيك حكماً واضحاً، وأربعة أبعاد منفصلة، وخطة عمل محددة.",
    step: "الخطوة 1",
    composerTitle: "الصق إعلان الوظيفة",
    composerHint: "أضف المتطلبات والمهام كاملة للحصول على أدق تحليل.",
    placeholder: "الصق وصف الوظيفة هنا…",
    loadSample: "تحميل وظيفة نموذجية",
    clear: "مسح",
    analyze: "حلّل الملاءمة",
    analyzing: "جارٍ التحليل…",
    signInToAnalyze: "سجّل الدخول للتحليل",
    previewSample: "معاينة تقرير نموذجي",
    chars: (count) => `${count.toLocaleString("ar")} / ${JOB_DESCRIPTION_MAX_CHARS.toLocaleString("ar")}`,
    lengthEmpty: "بانتظار الإعلان",
    lengthShort: (missing) => `تحتاج ${missing.toLocaleString("ar")} حرفاً إضافياً`,
    lengthReady: "جاهز للتحليل",
    lengthOver: "طويل جداً",
    tooShort: `الصق ${JOB_DESCRIPTION_MIN_CHARS} حرفاً على الأقل حتى نتمكن من قراءة المتطلبات بدقة.`,
    tooLong: `الإعلان أطول من ${JOB_DESCRIPTION_MAX_CHARS.toLocaleString("ar")} حرف. احذف النصوص العامة عن الشركة وحاول مجدداً.`,
    signedOutNote: "يعتمد التحليل على ملفك المهني المحفوظ، لذا تحتاج إلى تسجيل الدخول. يمكنك معاينة تقرير نموذجي دون تسجيل الدخول.",
    unconfiguredNote: "التحليل المباشر غير مُفعّل في هذه البيئة. ما زال بإمكانك معاينة تقرير نموذجي.",
    loadingTitle: "نحلّل هذه الوظيفة مقارنةً بملفك",
    loadingSteps: ["نقرأ متطلبات الوظيفة", "نطابقها مع الأدلة في ملفك", "نقيّم الأهلية والملاءمة والتنافسية والجاهزية"],
    loadingNote: "يستغرق ذلك عادةً أقل من دقيقة. يمكنك إبقاء الصفحة مفتوحة.",
    sampleBanner: "تقرير نموذجي: بيانات توضيحية وليست ملفك.",
    sampleExit: "إغلاق النموذج",
    replayNote: "هذه نتيجتك المحفوظة لهذا الإعلان، ولم تُحتسب من حدّك اليومي للتحليل.",
    languageNote: "الشروحات في هذا التقرير باللغة الإنجليزية. أعد التحليل للحصول عليها بالعربية.",
    provisional: "تعتمد الدرجات على سياسة أولية لم تُعايَر بعد على نتائج فعلية، فاستخدمها كإرشاد.",
    verdictLabel: "الحكم التنفيذي",
    summaryStats: (total, met, gaps) => `${total.toLocaleString("ar")} متطلبات · ${met.toLocaleString("ar")} مستوفاة · ${gaps.toLocaleString("ar")} فجوات`,
    whyTitle: "أسباب القرار",
    strengthsTitle: "أقوى أدلتك",
    noStrengths: "لا يوجد متطلب مدعوم بدليل موثّق بعد.",
    dimensionsTitle: "بطاقة الأبعاد الأربعة",
    dimensionsHint: "كل بُعد يجيب عن سؤال مختلف، ولا تُدمج في درجة واحدة.",
    screeningTitle: "فرز الطلبات",
    actionsTitle: "خطة العمل",
    actionsHint: "الأهم أولاً. كل خطوة مرتبطة بمتطلب محدد.",
    noActions: "لا توجد خطوات مطلوبة. ملفك يغطي ما يطلبه الإعلان.",
    viewRequirement: "عرض المتطلب",
    matrixTitle: "مصفوفة الأدلة والفجوات",
    matrixHint: "كل متطلب في الإعلان، وما يطلبه، وما يثبته من ملفك.",
    filterAll: "الكل",
    filterGaps: "الفجوات",
    filterMet: "المستوفاة",
    colRequirement: "المتطلب",
    colStatus: "الحالة",
    colEvidence: "أدلتك",
    colAction: "الخطوة التالية",
    postingSays: "الإعلان",
    noEvidence: "لا يوجد دليل من ملفك.",
    noAction: "لا شيء مطلوب.",
    offset: "معوَّض",
    offsetHint: "غير مستوفى كما هو مكتوب، لكنه معوَّض ببدائل مقبولة أو أدلة قابلة للنقل.",
    gapCauseLabel: "سبب النقص",
    closureLabel: "هل يمكنك سدّها؟",
    windowFit: { WITHIN_WINDOW: "ضمن الموعد النهائي", TIGHT: "ضيّق مقارنةً بالموعد", EXCEEDS_WINDOW: "لن تُسدّ قبل الموعد", NOT_CLOSEABLE: "غير قابلة للسدّ" },
    deadlineLabel: "آخر موعد للتقديم (اختياري)",
    deadlineHint: "نقارن الوقت اللازم لسدّ كل فجوة بالأيام المتبقية لك.",
    deadlinePast: "هذا الموعد قد مضى. اختر تاريخاً قادماً أو امسحه.",
    deadlineTooFar: "اختر موعداً خلال 365 يوماً القادمة، أو امسحه.",
    claimOnly: "ادعاء فقط",
    yearsLine: (work, applied, min) => `الموثّق ${work} سنة عمل${applied ? ` + ${applied} تطبيقية` : ""} من ${min} مطلوبة`,
    months: (count) => `${count} شهر`,
    noMatches: "لا توجد متطلبات في هذا العرض.",
    errorTitle: "لم يكتمل التحليل",
    checkDescription: "راجع وصف الوظيفة",
    retry: "حاول مجدداً",
    completeProfile: "أكمل ملفك المهني",
    signIn: "تسجيل الدخول",
  },
};

const DECISIONS = {
  APPLY_NOW: { tone: "positive", icon: CircleCheck, en: ["Apply now", "Your profile meets the core requirements with real evidence. Apply as you are."], ar: ["قدّم الآن", "ملفك يستوفي المتطلبات الأساسية بأدلة حقيقية. قدّم كما أنت."] },
  APPLY_WITH_CONDITIONS: { tone: "caution", icon: CircleAlert, en: ["Apply with conditions", "You are a credible candidate. Resolve the listed conditions first, then apply."], ar: ["قدّم بشروط", "أنت مرشح مقنع. عالج الشروط المذكورة أولاً ثم قدّم."] },
  IMPROVE_FIRST: { tone: "warning", icon: TrendingUp, en: ["Improve first", "There are gaps that would likely hold you back. Close the key ones before applying."], ar: ["حسّن أولاً", "توجد فجوات قد تعيقك على الأرجح. عالج الأهم منها قبل التقديم."] },
  DO_NOT_APPLY: { tone: "negative", icon: CircleX, en: ["Do not apply", "The posting sets a hard condition your profile does not meet. Your effort is better spent elsewhere."], ar: ["لا تتقدّم", "يضع الإعلان شرطاً أساسياً لا يستوفيه ملفك. الأفضل توجيه جهدك لفرص أخرى."] },
};

const REASON_ICONS = {
  CORE_REQUIREMENTS_PROVEN: [CircleCheck, "positive"],
  GAP_COMPENSATED: [Scale, "info"],
  TARGETED_GAPS: [Target, "caution"],
  CONDITION_UNRESOLVED: [CircleAlert, "caution"],
  SCREENING_RISK: [TriangleAlert, "caution"],
  SCREENING_UNRESOLVED: [CircleHelp, "caution"],
  WEAK_EVIDENCE: [TriangleAlert, "caution"],
  LOW_FIT: [TriangleAlert, "warning"],
  HIGH_GAP_LOAD: [TriangleAlert, "warning"],
  CRITICAL_GAP: [CircleX, "negative"],
  NON_BRIDGEABLE_GAP: [CircleX, "negative"],
  NOT_CLOSEABLE_IN_WINDOW: [Hourglass, "warning"],
  BARRIER_NOT_MET: [CircleX, "negative"],
};

const ELIGIBILITY = {
  ELIGIBLE: { tone: "positive", icon: ShieldCheck, en: "Eligible", ar: "مؤهَّل" },
  UNRESOLVED_CONDITIONS: { tone: "caution", icon: ShieldAlert, en: "Conditional", ar: "مشروط" },
  INELIGIBLE: { tone: "negative", icon: ShieldAlert, en: "Not eligible", ar: "غير مؤهَّل" },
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
  MET: { key: "met", icon: CircleCheck, en: "Met", ar: "مستوفى" },
  PARTIALLY_MET: { key: "partial", icon: CircleAlert, en: "Partial", ar: "جزئي" },
  MISSING: { key: "missing", icon: CircleX, en: "Missing", ar: "مفقود" },
  UNKNOWN: { key: "unknown", icon: CircleHelp, en: "Unknown", ar: "غير معروف" },
  NOT_APPLICABLE: { key: "na", icon: CircleMinus, en: "Not applicable", ar: "لا ينطبق" },
};

const ACTION_KINDS = {
  RESOLVE_CONDITION: { icon: ShieldAlert, en: "Confirm condition", ar: "تأكيد شرط" },
  CLARIFY: { icon: CircleHelp, en: "Clarify", ar: "توضيح" },
  CLOSE_GAP: { icon: Target, en: "Close gap", ar: "سدّ فجوة" },
  PROVE_CLAIM: { icon: ShieldCheck, en: "Prove claim", ar: "إثبات ادعاء" },
  FRAME_COMPENSATION: { icon: Scale, en: "Frame strength", ar: "إبراز البديل" },
};

const SOURCE_FIELDS = {
  professionalSummary: { en: "Professional summary", ar: "الملخص المهني" },
  skills: { en: "Skills", ar: "المهارات" },
  languages: { en: "Languages", ar: "اللغات" },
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
const score = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value))) : null);
const roundYears = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null);
const isGapStatus = (status) => status === "PARTIALLY_MET" || status === "MISSING" || status === "UNKNOWN";
const rowAnchor = (requirementId) => `job-req-${String(requirementId).replace(/[^A-Za-z0-9_-]/g, "")}`;

function createIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Whole days from today (the user's local calendar) to a YYYY-MM-DD deadline:
// 0 = closes today, negative = already passed, null = no deadline set. The
// server only ever receives this number, never a date it would need a clock for.
export function daysUntilDeadline(deadline, today = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(deadline ?? "");
  if (!match) return null;
  const target = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - start) / 86_400_000);
}

// The (posting, language) -> idempotencyKey binding lives in sessionStorage so a
// page refresh followed by the same submit replays the stored run instead of
// spending quota again. Only one binding is kept, scoped to the signed-in user,
// and the posting is stored as a SHA-256 digest, never as text.
async function fingerprintOf(userId, text, requestLanguage, windowDays = null) {
  const source = `${userId}\u0000${requestLanguage}\u0000${windowDays ?? ""}\u0000${text}`;
  if (typeof crypto === "undefined" || !crypto.subtle) return source;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readStoredIdempotency() {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(IDEMPOTENCY_STORAGE_KEY) ?? "null");
    return stored && typeof stored.fingerprint === "string" && typeof stored.key === "string" ? stored : null;
  } catch {
    return null;
  }
}

function writeStoredIdempotency(binding) {
  try {
    if (binding) window.sessionStorage.setItem(IDEMPOTENCY_STORAGE_KEY, JSON.stringify(binding));
    else window.sessionStorage.removeItem(IDEMPOTENCY_STORAGE_KEY);
  } catch {
    // Storage unavailable (private mode, quota): the in-memory binding still dedupes this page load.
  }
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

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------
function Pill({ tone = "neutral", icon: Icon, children, title }) {
  return (
    <span className={`pill pill--${tone}`} title={title}>
      {Icon && <Icon size={14} strokeWidth={2.25} aria-hidden="true" />}
      {children}
    </span>
  );
}

function TierBadge({ priority, language }) {
  const meta = PRIORITIES[priority];
  return <span className={`tier-badge tier-badge--${meta?.tier ?? "nice"}`}>{meta?.[language] ?? priority}</span>;
}

function ScoreRing({ value, tone, labelText }) {
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - (value ?? 0) / 100);
  return (
    <div className={`score-ring score-ring--${tone}`} role="img" aria-label={`${labelText}: ${value}/100`}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="score-ring__track" cx="50" cy="50" r={radius} />
        <circle
          className="score-ring__value"
          cx="50"
          cy="50"
          r={radius}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{ "--ring-circumference": circumference, "--ring-offset": offset }}
          transform="rotate(-90 50 50)"
        />
      </svg>
      <div className="score-ring__label" aria-hidden="true">
        <p><strong>{value}</strong><span>/100</span></p>
      </div>
    </div>
  );
}

function MetricBar({ name, value, tone = "brand" }) {
  if (value === null) return null;
  return (
    <div className="metric-bar">
      <div className="metric-bar__label"><span>{name}</span><b>{value}%</b></div>
      <div className={`metric-bar__track metric-bar__track--${tone}`} aria-hidden="true"><span style={{ inlineSize: `${Math.max(value, 2)}%` }} /></div>
    </div>
  );
}

function StatTile({ value, name, tone = "neutral" }) {
  return (
    <div className={`stat-tile stat-tile--${tone}`}>
      <strong>{value}</strong>
      <span>{name}</span>
    </div>
  );
}

function DimensionCard({ icon: Icon, name, question, badge, tone, children }) {
  return (
    <article className={`dimension-card dimension-card--${tone}`}>
      <header className="dimension-card__header">
        <span className="dimension-card__icon" aria-hidden="true"><Icon size={18} strokeWidth={2} /></span>
        <div className="dimension-card__title">
          <h3>{name}</h3>
          <p>{question}</p>
        </div>
      </header>
      <Pill tone={tone}>{badge}</Pill>
      {children}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Report sections
// ---------------------------------------------------------------------------
function DimensionsGrid({ evaluation, rows, language }) {
  const ar = language === "ar";
  const { eligibility = {}, fit = {}, competitiveness = {}, readiness = {} } = evaluation;
  const eligibilityMeta = ELIGIBILITY[eligibility.status];
  const fitScore = score(fit.score);
  const competitivenessScore = score(competitiveness.score);
  const fitTone = toneOf(FIT_BANDS, fit.band);
  const competitivenessTone = toneOf(COMPETITIVENESS_BANDS, competitiveness.band);
  const gapLoad = percent(readiness.gapLoad);
  const gapTone = gapLoad === null ? "neutral" : gapLoad >= 35 ? "negative" : gapLoad >= 15 ? "caution" : "positive";
  const gapBand = gapLoad === null ? "" : gapLoad >= 35 ? (ar ? "مرتفع" : "High") : gapLoad >= 15 ? (ar ? "متوسط" : "Moderate") : (ar ? "منخفض" : "Low");
  const count = (list) => asArray(list).length;
  const hardConditions = rows.filter((row) => row.requirement.priority === "DISQUALIFIER").length;

  return (
    <div className="dimension-grid">
      <DimensionCard
        icon={eligibilityMeta?.icon ?? ShieldCheck}
        name={ar ? "الأهلية" : "Eligibility"}
        question={ar ? "هل تستوفي الشروط الأساسية الحاسمة؟" : "Do you meet the posting's hard conditions?"}
        badge={label(ELIGIBILITY, eligibility.status, language)}
        tone={toneOf(ELIGIBILITY, eligibility.status)}
      >
        <div className="stat-tiles">
          <StatTile value={hardConditions} name={ar ? "شروط حاسمة" : "Hard conditions"} />
          <StatTile value={count(eligibility.unresolvedRequirementIds)} name={ar ? "بحاجة لتأكيد" : "To confirm"} tone={count(eligibility.unresolvedRequirementIds) ? "caution" : "neutral"} />
          <StatTile value={count(eligibility.blockingRequirementIds)} name={ar ? "غير مستوفاة" : "Not met"} tone={count(eligibility.blockingRequirementIds) ? "negative" : "neutral"} />
        </div>
        {eligibility.explanation && <p className="dimension-card__text">{eligibility.explanation}</p>}
      </DimensionCard>

      <DimensionCard
        icon={Target}
        name={ar ? "الملاءمة" : "Fit"}
        question={ar ? "إلى أي مدى يغطي ملفك المتطلبات؟" : "How much of the role does your profile cover?"}
        badge={label(FIT_BANDS, fit.band, language)}
        tone={fitTone}
      >
        {fitScore !== null && <ScoreRing value={fitScore} tone={fitTone} labelText={ar ? "درجة الملاءمة" : "Fit score"} />}
        <div className="metric-bars">
          <MetricBar name={ar ? "تغطية الإلزامية" : "Must-have coverage"} value={percent(fit.mandatoryCoverage)} />
          <MetricBar name={ar ? "تغطية المفضّلة" : "Preferred coverage"} value={percent(fit.preferredCoverage)} />
          <MetricBar name={ar ? "تغطية الإضافية" : "Nice-to-have coverage"} value={percent(fit.niceToHaveCoverage)} />
        </div>
      </DimensionCard>

      <DimensionCard
        icon={TrendingUp}
        name={ar ? "التنافسية" : "Competitiveness"}
        question={ar ? "ما مدى قوة الإثبات لما تغطيه؟" : "How convincingly is that coverage proven?"}
        badge={label(COMPETITIVENESS_BANDS, competitiveness.band, language)}
        tone={competitivenessTone}
      >
        {competitivenessScore !== null && <ScoreRing value={competitivenessScore} tone={competitivenessTone} labelText={ar ? "درجة التنافسية" : "Competitiveness score"} />}
        <div className="metric-bars">
          <MetricBar name={ar ? "مدعوم بأدلة موثّقة" : "Backed by real evidence"} value={percent(competitiveness.substantiatedRatio)} />
        </div>
        <div className="dimension-card__facts">
          <span><Scale size={14} aria-hidden="true" /> {ar ? "فجوات معوَّضة" : "Offset gaps"}</span>
          <b>{count(competitiveness.compensations)}</b>
        </div>
      </DimensionCard>

      <DimensionCard
        icon={Gauge}
        name={ar ? "الجاهزية" : "Readiness"}
        question={ar ? "هل تمنعك الفجوات المتبقية من التقديم الآن؟" : "Do the remaining gaps stop you applying now?"}
        badge={label(READINESS, readiness.status, language)}
        tone={toneOf(READINESS, readiness.status)}
      >
        {gapLoad !== null && (
          <div className="impact-meter">
            <div className="impact-meter__label">
              <span>{ar ? "أثر الفجوات" : "Gap impact"}</span>
              <b className={`impact-meter__value impact-meter__value--${gapTone}`}>{gapBand} · {gapLoad}%</b>
            </div>
            <div className="impact-meter__track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={gapLoad} aria-label={ar ? "أثر الفجوات" : "Gap impact"}>
              <i className="impact-meter__zone impact-meter__zone--low" />
              <i className="impact-meter__zone impact-meter__zone--mid" />
              <i className="impact-meter__zone impact-meter__zone--high" />
              <span className={`impact-meter__marker impact-meter__marker--${gapTone}`} style={{ insetInlineStart: `${Math.min(gapLoad, 100)}%` }} />
            </div>
          </div>
        )}
        <div className="stat-tiles stat-tiles--two">
          <StatTile value={count(readiness.criticalGapIds)} name={ar ? "فجوات حرجة" : "Critical gaps"} tone={count(readiness.criticalGapIds) ? "negative" : "neutral"} />
          <StatTile value={count(readiness.nonBridgeableGapIds)} name={ar ? "يصعب سدّها" : "Hard to close"} tone={count(readiness.nonBridgeableGapIds) ? "negative" : "neutral"} />
        </div>
      </DimensionCard>
    </div>
  );
}

function VerdictHero({ evaluation, rows, requirementText, language, copy }) {
  const decision = evaluation.decision;
  const meta = DECISIONS[decision.decision];
  const tone = meta?.tone ?? "neutral";
  const DecisionIcon = meta?.icon ?? CircleHelp;
  const [decisionLabel, decisionSummary] = meta?.[language] ?? [decision.decision, ""];
  const met = rows.filter((row) => row.status === "MET").length;
  const gaps = rows.filter((row) => isGapStatus(row.status)).length;
  const strengths = asArray(decision.strengths);

  return (
    <section className={`verdict-card verdict-card--${tone}`} aria-labelledby="verdict-title">
      <div className="verdict-card__top">
        <div className="verdict-card__main">
          <span className="verdict-card__eyebrow">{copy.verdictLabel}</span>
          <h2 id="verdict-title" className={`verdict-badge verdict-badge--${tone}`}>
            <DecisionIcon size={22} strokeWidth={2.25} aria-hidden="true" />
            {decisionLabel}
          </h2>
          {decision.headline && <p className="verdict-card__headline">{decision.headline}</p>}
          {decisionSummary && <p className="verdict-card__summary">{decisionSummary}</p>}
        </div>
        {rows.length > 0 && (
          <div className="verdict-card__stats" aria-label={copy.summaryStats(rows.length, met, gaps)}>
            <div><strong>{rows.length}</strong><span>{language === "ar" ? "متطلبات" : "Requirements"}</span></div>
            <div className="is-positive"><strong>{met}</strong><span>{copy.filterMet}</span></div>
            <div className="is-caution"><strong>{gaps}</strong><span>{copy.filterGaps}</span></div>
          </div>
        )}
      </div>

      <div className="verdict-card__columns">
        <div className="verdict-card__column">
          <h3><ListChecks {...ICON} /> {copy.whyTitle}</h3>
          <ul className="icon-list">
            {asArray(decision.reasons).map((reason, index) => {
              const [Icon, reasonTone] = REASON_ICONS[reason.code] ?? [CircleHelp, "neutral"];
              return (
                <li key={`${reason.code}-${index}`}>
                  <span className={`icon-list__icon icon-list__icon--${reasonTone}`}><Icon size={15} strokeWidth={2.25} aria-hidden="true" /></span>
                  <span>{reason.text}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="verdict-card__column">
          <h3><Sparkles {...ICON} /> {copy.strengthsTitle}</h3>
          {strengths.length > 0 ? (
            <ul className="icon-list">
              {strengths.map((strength) => (
                <li key={strength.requirementId}>
                  <span className="icon-list__icon icon-list__icon--positive"><ShieldCheck size={15} strokeWidth={2.25} aria-hidden="true" /></span>
                  <span><b>{requirementText(strength.requirementId)}</b>{strength.text}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty-note">{copy.noStrengths}</p>
          )}
        </div>
      </div>
    </section>
  );
}

/** Server-derived cause of an experience gap (evidence-based), shown above the AI's gap note. */
function GapCause({ cause, copy }) {
  if (!cause?.text) return null;
  return (
    <p className="gap-cause" dir="auto">
      <CircleAlert className="gap-cause__icon" size={14} strokeWidth={2.25} aria-hidden="true" />
      <span><b>{copy.gapCauseLabel}</b>{cause.text}</span>
    </p>
  );
}

/** Server-derived closure: defensibility, what closes the gap, and time-to-close vs. the deadline. */
function GapClosure({ closure, copy }) {
  if (!closure?.text) return null;
  const fit = closure.windowFit && closure.windowFit !== "NO_WINDOW" ? closure.windowFit : null;
  return (
    <p className={`gap-closure${fit ? ` gap-closure--${fit.toLowerCase().replace(/_/g, "-")}` : ""}`} dir="auto">
      <Hourglass className="gap-closure__icon" size={14} strokeWidth={2.25} aria-hidden="true" />
      <span>
        <b>{copy.closureLabel}{fit && <span className="gap-closure__fit">{copy.windowFit[fit]}</span>}</b>
        {closure.text}
      </span>
    </p>
  );
}

function ActionPlan({ actionItems, requirementText, language, copy, onViewRequirement }) {
  return (
    <section className="panel" aria-labelledby="actions-title">
      <div className="panel__heading">
        <span className="panel__icon" aria-hidden="true"><Lightbulb size={18} /></span>
        <div>
          <h2 id="actions-title">{copy.actionsTitle}</h2>
          <p>{copy.actionsHint}</p>
        </div>
      </div>
      {actionItems.length > 0 ? (
        <ol className="action-list">
          {actionItems.map((item, index) => {
            const kind = ACTION_KINDS[item.kind];
            const KindIcon = kind?.icon ?? Target;
            return (
              <li key={`${item.requirementId}-${item.kind}-${index}`} className="action-card">
                <span className="action-card__number" aria-hidden="true">{index + 1}</span>
                <div className="action-card__body">
                  <div className="action-card__meta">
                    <span className="action-card__kind"><KindIcon size={14} strokeWidth={2.25} aria-hidden="true" />{kind?.[language] ?? item.kind}</span>
                    <TierBadge priority={item.priority} language={language} />
                  </div>
                  <GapCause cause={item.gapCause} copy={copy} />
                  <GapClosure closure={item.closure} copy={copy} />
                  <p className="action-card__text">{item.text}</p>
                  <a className="action-card__link" href={`#${rowAnchor(item.requirementId)}`} onClick={(event) => onViewRequirement(event, item.requirementId)}>
                    <span>{requirementText(item.requirementId)}</span>
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </a>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="empty-note">{copy.noActions}</p>
      )}
    </section>
  );
}

function EvidenceQuote({ item, language, copy }) {
  const period = item.period;
  return (
    <figure className={`evidence-quote${item.isSubstantiated === false ? " evidence-quote--claim" : ""}`}>
      <Quote className="evidence-quote__mark" size={14} aria-hidden="true" />
      <blockquote dir="auto">{item.sourceExcerpt}</blockquote>
      <figcaption>
        <span>{label(SOURCE_FIELDS, item.sourceField, language)}</span>
        <span>{label(EVIDENCE_TIERS, item.tier, language)}</span>
        {period?.start && <span dir="ltr">{period.start} → {period.end}{period.months ? ` · ${copy.months(period.months)}` : ""}</span>}
        {item.isSubstantiated === false && <Pill tone="neutral">{copy.claimOnly}</Pill>}
      </figcaption>
    </figure>
  );
}

function GapMatrix({ rows, language, copy, filter, onFilterChange, highlightedId }) {
  const counts = { all: rows.length, gaps: rows.filter((row) => isGapStatus(row.status)).length, met: rows.filter((row) => row.status === "MET").length };
  const visible = rows.filter((row) => (filter === "gaps" ? isGapStatus(row.status) : filter === "met" ? row.status === "MET" : true));

  return (
    <section className="panel matrix" aria-labelledby="matrix-title">
      <div className="matrix__heading">
        <div className="panel__heading">
          <span className="panel__icon" aria-hidden="true"><Layers size={18} /></span>
          <div>
            <h2 id="matrix-title">{copy.matrixTitle}</h2>
            <p>{copy.matrixHint}</p>
          </div>
        </div>
        <div className="segmented" role="group" aria-label={copy.matrixTitle}>
          {[["all", copy.filterAll], ["gaps", copy.filterGaps], ["met", copy.filterMet]].map(([key, name]) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => onFilterChange(key)}>
              {name}<span>{counts[key]}</span>
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="empty-note">{copy.noMatches}</p>
      ) : (
        <table className="matrix__table">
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
              const statusMeta = MATCH_STATUSES[status] ?? MATCH_STATUSES.UNKNOWN;
              const minYears = gap?.minYears ?? requirement.experience?.minYears ?? null;
              const workYears = roundYears(gap?.actualWorkYears ?? match?.actualWorkYears);
              const appliedYears = roundYears(gap?.equivalentAppliedYears ?? match?.equivalentAppliedYears);
              const nextSteps = actions.length > 0 ? actions.map((action) => action.text).filter(Boolean) : match?.gapNote ? [match.gapNote] : [];
              const gapCause = gap?.gapCause ?? actions.find((action) => action.gapCause)?.gapCause ?? null;
              const closure = gap?.closure ?? actions.find((action) => action.closure)?.closure ?? null;
              return (
                <tr
                  key={requirement.id}
                  id={rowAnchor(requirement.id)}
                  className={`matrix__row matrix__row--${statusMeta.key}${highlightedId === requirement.id ? " is-highlighted" : ""}`}
                >
                  <td data-label={copy.colRequirement}>
                    <TierBadge priority={requirement.priority} language={language} />
                    <strong className="matrix__requirement">{requirement.text}</strong>
                    {requirement.sourceSnippet && (
                      <p className="matrix__snippet"><span>{copy.postingSays}</span><q dir="auto">{requirement.sourceSnippet}</q></p>
                    )}
                  </td>
                  <td data-label={copy.colStatus}>
                    <div className="matrix__status">
                      <span className={`status-pill status-pill--${statusMeta.key}`}>
                        <statusMeta.icon size={14} strokeWidth={2.25} aria-hidden="true" />
                        {statusMeta[language]}
                      </span>
                      {gap?.compensated && <Pill tone="info" icon={Scale} title={copy.offsetHint}>{copy.offset}</Pill>}
                    </div>
                    {minYears !== null && workYears !== null && <p className="matrix__years">{copy.yearsLine(workYears, appliedYears, minYears)}</p>}
                    {match?.rationale && <p className="matrix__rationale">{match.rationale}</p>}
                  </td>
                  <td data-label={copy.colEvidence}>
                    {evidence.length > 0 ? (
                      <div className="matrix__evidence">{evidence.map((item) => <EvidenceQuote key={item.evidenceId} item={item} language={language} copy={copy} />)}</div>
                    ) : (
                      <p className="matrix__none">{copy.noEvidence}</p>
                    )}
                  </td>
                  <td data-label={copy.colAction}>
                    <GapCause cause={gapCause} copy={copy} />
                    <GapClosure closure={closure} copy={copy} />
                    {nextSteps.length > 0 ? (
                      <div className="next-step">
                        {nextSteps.map((text) => (
                          <p key={text}><ArrowRight className="next-step__icon" size={14} strokeWidth={2.25} aria-hidden="true" />{text}</p>
                        ))}
                      </div>
                    ) : (
                      <p className="matrix__none">{copy.noAction}</p>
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
  const [filter, setFilter] = useState("all");
  const [highlightedId, setHighlightedId] = useState(null);
  const screening = evaluation.screeningAssessment;
  const requirementText = (id) => requirementsById.get(id)?.text ?? id;

  useEffect(() => {
    if (!highlightedId) return undefined;
    const timer = window.setTimeout(() => setHighlightedId(null), 2200);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  const viewRequirement = (event, requirementId) => {
    event.preventDefault();
    setFilter("all");
    setHighlightedId(requirementId);
    window.requestAnimationFrame(() => document.getElementById(rowAnchor(requirementId))?.scrollIntoView({ behavior: "smooth", block: "center" }));
  };

  return (
    <div className="report">
      {source === "sample" && (
        <div className="notice notice--sample" role="note">
          <span><Sparkles size={16} aria-hidden="true" />{copy.sampleBanner}</span>
          <button type="button" className="ghost-button ghost-button--small" onClick={onExitSample}>{copy.sampleExit}</button>
        </div>
      )}
      {source === "live" && response?.idempotentReplay && <p className="notice" role="note"><RotateCcw size={16} aria-hidden="true" />{copy.replayNote}</p>}
      {source === "live" && evaluation.language && evaluation.language !== language && <p className="notice" role="note"><CircleHelp size={16} aria-hidden="true" />{copy.languageNote}</p>}

      <VerdictHero evaluation={evaluation} rows={rows} requirementText={requirementText} language={language} copy={copy} />

      <section className="panel" aria-labelledby="dimensions-title">
        <div className="panel__heading">
          <span className="panel__icon" aria-hidden="true"><Gauge size={18} /></span>
          <div>
            <h2 id="dimensions-title">{copy.dimensionsTitle}</h2>
            <p>{copy.dimensionsHint}</p>
          </div>
        </div>
        <DimensionsGrid evaluation={evaluation} rows={rows} language={language} />
        {screening?.status && (
          <div className="screening-strip">
            <div className="screening-strip__title">
              <h3>{copy.screeningTitle}</h3>
              <Pill tone={toneOf(SCREENING, screening.status)}>{label(SCREENING, screening.status, language)}</Pill>
            </div>
            {screening.explanation && <p>{screening.explanation}</p>}
          </div>
        )}
        {evaluation.policy?.calibrationStatus === "PROVISIONAL" && <p className="fine-print">{copy.provisional}</p>}
      </section>

      <ActionPlan actionItems={actionItems} requirementText={requirementText} language={language} copy={copy} onViewRequirement={viewRequirement} />

      <GapMatrix rows={rows} language={language} copy={copy} filter={filter} onFilterChange={setFilter} highlightedId={highlightedId} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function JobAnalysis({ language = "ar", onLanguageChange }) {
  const isArabic = language === "ar";
  const lang = isArabic ? "ar" : "en";
  const copy = COPY[lang];
  const { user, isAuthReady, requestAuthentication } = useUserAuth();
  const [jobDescription, setJobDescription] = useState("");
  const [deadline, setDeadline] = useState("");
  const [phase, setPhase] = useState("idle");
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);
  const [inputError, setInputError] = useState("");
  const requestSequence = useRef(0);
  const idempotency = useRef(null);
  const reportRef = useRef(null);
  const textareaId = "job-analysis-description";

  useEffect(() => () => { requestSequence.current += 1; }, []);

  // Deep link for demos and reviews: /job-analysis?preview=sample
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("preview") === "sample") {
      setResult({ source: "sample" });
      setPhase("done");
    }
  }, []);

  useEffect(() => {
    if (phase === "done" || phase === "error") reportRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [phase, result]);

  // The sample is rebuilt in the active language; live results keep the server's language.
  const response = useMemo(() => (result?.source === "sample" ? buildSampleJobAnalysisResponse(lang) : result?.response), [result, lang]);
  const report = useMemo(() => (response ? buildReport(response) : null), [response]);

  const trimmedLength = jobDescription.trim().length;
  const isLoading = phase === "loading";
  const canRunLive = isSupabaseConfigured && Boolean(user);
  const lengthState = trimmedLength === 0 ? "empty" : trimmedLength < JOB_DESCRIPTION_MIN_CHARS ? "short" : trimmedLength > JOB_DESCRIPTION_MAX_CHARS ? "over" : "ready";
  const lengthText = { empty: copy.lengthEmpty, short: copy.lengthShort(JOB_DESCRIPTION_MIN_CHARS - trimmedLength), ready: copy.lengthReady, over: copy.lengthOver }[lengthState];

  // One key per (user, posting, language): a retry, double submit or page
  // refresh replays the stored run instead of spending quota. Editing or
  // clearing the posting starts a new run.
  const idempotencyKeyFor = async (userId, text, requestLanguage, windowDays) => {
    const fingerprint = await fingerprintOf(userId, text, requestLanguage, windowDays);
    const current = idempotency.current ?? readStoredIdempotency();
    if (current?.fingerprint === fingerprint) {
      idempotency.current = current;
      return current.key;
    }
    idempotency.current = { fingerprint, key: createIdempotencyKey() };
    writeStoredIdempotency(idempotency.current);
    return idempotency.current.key;
  };

  const forgetIdempotencyKey = () => {
    idempotency.current = null;
    writeStoredIdempotency(null);
  };

  const fail = (code, fieldErrors = []) => {
    if (!RETRYABLE_ERRORS.has(code)) forgetIdempotencyKey();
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
    const windowDays = daysUntilDeadline(deadline);
    if (windowDays !== null && windowDays < 0) {
      setInputError(copy.deadlinePast);
      return;
    }
    if (windowDays !== null && windowDays > APPLICATION_WINDOW_MAX_DAYS) {
      setInputError(copy.deadlineTooFar);
      return;
    }

    const requestId = ++requestSequence.current;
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
      const idempotencyKey = await idempotencyKeyFor(sessionData.session.user.id, text, lang, windowDays);
      if (requestId !== requestSequence.current) return;
      const { data, error } = await userSupabase.functions.invoke("evaluate-job-fit", {
        headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
        body: { language: lang, jobDescription: text, idempotencyKey, ...(windowDays !== null ? { applicationWindowDays: windowDays } : {}) },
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

  const described = failure ? describeFailure(failure, lang, copy) : null;

  return (
    <div className="app-canvas job-analysis-page" dir={isArabic ? "rtl" : "ltr"} lang={lang}>
      <SiteHeader language={lang} active="job-analysis" onLanguageChange={onLanguageChange} />

      <main className="job-analysis">
        <section className="page-intro">
          <span className="eyebrow"><ScanSearch size={14} aria-hidden="true" />{copy.eyebrow}</span>
          <h1>{copy.title}</h1>
          <p>{copy.description}</p>
        </section>

        <section className="composer" aria-labelledby="composer-title">
          <div className="composer__heading">
            <span className="step-badge">{copy.step}</span>
            <div className="composer__title">
              <h2 id="composer-title"><label htmlFor={textareaId}>{copy.composerTitle}</label></h2>
              <p>{copy.composerHint}</p>
            </div>
            {jobDescription && (
              <button type="button" className="text-button" onClick={() => { setJobDescription(""); setInputError(""); forgetIdempotencyKey(); }} disabled={isLoading}>
                <Eraser size={14} aria-hidden="true" />{copy.clear}
              </button>
            )}
          </div>

          <textarea
            id={textareaId}
            dir="auto"
            value={jobDescription}
            onChange={(event) => { setJobDescription(event.target.value); if (inputError) setInputError(""); if (!event.target.value.trim()) forgetIdempotencyKey(); }}
            placeholder={copy.placeholder}
            maxLength={JOB_DESCRIPTION_MAX_CHARS + 2000}
            disabled={isLoading}
            aria-invalid={Boolean(inputError)}
            aria-describedby={`${textareaId}-meta`}
          />

          <div className={`length-meter length-meter--${lengthState}`} id={`${textareaId}-meta`}>
            <div className="length-meter__track" aria-hidden="true">
              <span style={{ inlineSize: `${trimmedLength === 0 ? 0 : Math.max(2, Math.min(100, (trimmedLength / JOB_DESCRIPTION_MAX_CHARS) * 100))}%` }} />
              <i style={{ insetInlineStart: `${(JOB_DESCRIPTION_MIN_CHARS / JOB_DESCRIPTION_MAX_CHARS) * 100}%` }} />
            </div>
            <div className="length-meter__text">
              <span className="length-meter__state">{lengthState === "ready" && <CircleCheck size={14} aria-hidden="true" />}{lengthText}</span>
              <span className="length-meter__count">{copy.chars(trimmedLength)}</span>
            </div>
          </div>
          <div className="deadline-field">
            <label htmlFor={`${textareaId}-deadline`}><CalendarClock size={15} aria-hidden="true" />{copy.deadlineLabel}</label>
            <input
              id={`${textareaId}-deadline`}
              type="date"
              value={deadline}
              onChange={(event) => { setDeadline(event.target.value); if (inputError) setInputError(""); }}
              disabled={isLoading}
              aria-describedby={`${textareaId}-deadline-hint`}
            />
            <p id={`${textareaId}-deadline-hint`}>{copy.deadlineHint}</p>
          </div>
          {inputError && <p className="field-error" role="alert"><CircleAlert size={15} aria-hidden="true" />{inputError}</p>}

          {isAuthReady && !isSupabaseConfigured && <p className="notice notice--inline"><CircleHelp size={16} aria-hidden="true" />{copy.unconfiguredNote}</p>}
          {isAuthReady && isSupabaseConfigured && !user && <p className="notice notice--inline"><UserRound size={16} aria-hidden="true" />{copy.signedOutNote}</p>}

          <div className="composer__actions">
            <button type="button" className="cta-button" onClick={runAnalysis} disabled={isLoading || !isAuthReady || (canRunLive && trimmedLength === 0)}>
              {isLoading ? <span className="spinner spinner--light" aria-hidden="true" /> : <ScanSearch size={17} aria-hidden="true" />}
              {isLoading ? copy.analyzing : canRunLive || !isSupabaseConfigured ? copy.analyze : copy.signInToAnalyze}
            </button>
            <button type="button" className="ghost-button" onClick={loadSampleJob} disabled={isLoading}>
              <FileText size={16} aria-hidden="true" />{copy.loadSample}
            </button>
            <button type="button" className="ghost-button" onClick={previewSample} disabled={isLoading}>
              <Eye size={16} aria-hidden="true" />{copy.previewSample}
            </button>
          </div>
        </section>

        <div ref={reportRef} className="job-analysis__output">
          {isLoading && (
            <section className="state-card" role="status">
              <div className="state-card__header">
                <span className="spinner" aria-hidden="true" />
                <h2>{copy.loadingTitle}</h2>
              </div>
              {/* evaluate-job-fit is a single request with no progress events, so
                  every stage stays in progress until the response arrives; the
                  finished report then replaces this card. No stage is ever
                  marked done on a client-side timer. */}
              <ol className="progress-steps">
                {copy.loadingSteps.map((step) => (
                  <li key={step} className="is-active">
                    <span className="progress-steps__dot" aria-hidden="true" />
                    {step}
                  </li>
                ))}
              </ol>
              <p className="state-card__note">{copy.loadingNote}</p>
              <div className="skeleton" aria-hidden="true"><i /><i /><i /><i /></div>
            </section>
          )}

          {phase === "error" && described && (
            <section className="state-card state-card--error" role="alert">
              <span className="state-card__icon" aria-hidden="true"><TriangleAlert size={20} /></span>
              <div className="state-card__body">
                <span className="state-card__eyebrow">{copy.errorTitle}</span>
                <h2>{described.title}</h2>
                <p>{described.text}</p>
                <div className="composer__actions">
                  {described.action === "retry" && <button type="button" className="cta-button" onClick={runAnalysis}><RotateCcw size={16} aria-hidden="true" />{copy.retry}</button>}
                  {described.action === "profile" && <a className="cta-button" href="/career-profile"><UserRound size={16} aria-hidden="true" />{copy.completeProfile}</a>}
                  {described.action === "signin" && <button type="button" className="cta-button" onClick={() => requestAuthentication(language, "career-profile")}>{copy.signIn}</button>}
                  <button type="button" className="ghost-button" onClick={previewSample}><Eye size={16} aria-hidden="true" />{copy.previewSample}</button>
                </div>
              </div>
            </section>
          )}

          {phase === "done" && report && <Report report={report} source={result.source} response={response} language={lang} onExitSample={exitSample} />}
        </div>
      </main>
    </div>
  );
}
