// Calibration benchmark fixtures: 25 job postings x 10 candidate profiles
// (30 annotated pairings). Fictional employers and people.
//
// Each job carries:
// - providerRequirements: a reference Cycle 1 provider answer (camelCase, no
//   ids), quoting the posting verbatim, as a well-behaved model should answer.
// - gold: human annotation of the posting itself, independent of any answer:
//     disqualifiers — anchors (verbatim posting text) that the posting uses to
//                     explicitly exclude candidates: must be DISQUALIFIER.
//     traps         — strict-sounding text that is NOT an exclusion (years,
//                     "required", "priority to", "encouraged"): must not be
//                     DISQUALIFIER (MANDATORY / PREFERRED, or not extracted).
// - pairings: a candidate, a reference Cycle 2 match answer (one entry per
//   requirement, in requirement order), and the annotated expectation
//   (eligibility status and decision) with a one-line reason.
//
// Annotation rules (from the parser / matcher instructions):
// - DISQUALIFIER only when the posting explicitly excludes ("only ... will be
//   considered", "will not be considered", "must reside"). Years, degrees and
//   "required" items are MANDATORY unless the posting excludes on them.
// - A required attachment the posting excludes on ("applications without it
//   will not be considered") is a DISQUALIFIER; the profile cannot show it, so
//   it is UNKNOWN (an unresolved condition, never a rejection).
// - Working somewhere does not prove residing there: residency is UNKNOWN
//   unless the profile states it in a substantiated excerpt.
// - Evidence years are never written here: the server derives them from the
//   dates quoted in each excerpt, against AS_OF.

export const AS_OF = "2026-12";

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------
const R = (category, text, priority, weight, sourceSnippet, expectedEvidence, extra = {}) => ({
  category, text, priority, weight, sourceSnippet, expectedEvidence,
  experience: null, qualification: null, acceptedAlternatives: [], confidence: 0.9,
  ...extra,
});
const years = (minYears, experienceType, domain) => ({ experience: { minYears, experienceType, domain } });
const degree = (level, fields, relatedFieldsAccepted = false) => ({ qualification: { level, fields, relatedFieldsAccepted } });
const alt = (kind, sourceSnippet) => ({ kind, sourceSnippet });

const PS = "professionalSummary";
const SK = "skills";
const XP = "experienceSummary";
const ED = "educationSummary";
/** Provider evidence item; dates = [start, end] quoted verbatim from the excerpt. */
const E = (sourceField, tier, sourceExcerpt, dates = null) => ({
  sourceField, tier, sourceExcerpt, dateText: dates ? { start: dates[0], end: dates[1] } : null,
});
const claim = (skill) => E(SK, "CLAIMED_SKILL", skill);

// Match shorthands (requirementId, rationale and default gapNote are filled by the runner).
export const met = (ids, strength = "STRONG", extra = {}) =>
  ({ status: "MET", matchedEvidenceIds: ids, requirementSpecificStrength: strength, gapSeverity: "NONE", gapResolution: "NONE", ...extra });
export const partial = (ids, strength, gapSeverity, gapResolution, extra = {}) =>
  ({ status: "PARTIALLY_MET", matchedEvidenceIds: ids, requirementSpecificStrength: strength, gapSeverity, gapResolution, ...extra });
export const missing = (gapSeverity, gapResolution) =>
  ({ status: "MISSING", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity, gapResolution });
export const unknown = (gapSeverity) =>
  ({ status: "UNKNOWN", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity, gapResolution: "BRIDGEABLE" });
export const na = () =>
  ({ status: "NOT_APPLICABLE", matchedEvidenceIds: [], requirementSpecificStrength: "NONE", gapSeverity: "NONE", gapResolution: "NONE" });
/** A barrier the profile proves is not met. */
export const barrierMissing = () => missing("CRITICAL", "NON_BRIDGEABLE");
/** A barrier the profile does not state either way. */
export const barrierUnknown = () => unknown("CRITICAL");

const expect = (eligibility, decision, why) => ({ eligibility, decision, why });

// ---------------------------------------------------------------------------
// Candidates (stored snake_case profile + reference extraction answer)
// ---------------------------------------------------------------------------
export const CANDIDATES = {
  C01: {
    label: "Senior backend engineer (EN, Gaza City)",
    storedProfile: {
      professional_summary: "Backend engineer with six years building Python web services.",
      target_roles: ["Senior Backend Engineer"],
      skills: ["Python", "Django", "PostgreSQL", "Docker", "AWS", "Kubernetes"],
      experience_summary:
        "Backend Engineer at a fintech startup in Gaza City from January 2020 to present, designing Django REST APIs and PostgreSQL schemas for a payments platform serving 50,000 users. Containerized services with Docker and deployed them to AWS ECS. Mentored three junior developers.\nBuilt an open-source Django package for audit logging with 400 GitHub stars.",
      education_summary: "BSc in Computer Science, Islamic University of Gaza, 2019. AWS Certified Developer – Associate, 2022.",
    },
    providerEvidence: [
      E(XP, "DIRECT_WORK", "Backend Engineer at a fintech startup in Gaza City from January 2020 to present", ["January 2020", "present"]), // ev_1: 84 months
      E(XP, "DIRECT_WORK", "designing Django REST APIs and PostgreSQL schemas for a payments platform serving 50,000 users."), // ev_2
      E(XP, "DIRECT_WORK", "Containerized services with Docker and deployed them to AWS ECS."), // ev_3
      E(XP, "DIRECT_WORK", "Mentored three junior developers."), // ev_4
      E(XP, "APPLIED_PROJECT", "Built an open-source Django package for audit logging with 400 GitHub stars."), // ev_5
      E(ED, "FORMAL_TRAINING", "BSc in Computer Science, Islamic University of Gaza, 2019."), // ev_6
      E(ED, "FORMAL_TRAINING", "AWS Certified Developer – Associate, 2022."), // ev_7
      claim("Kubernetes"), // ev_8
      E(PS, "UNVERIFIED", "Backend engineer with six years building Python web services."), // ev_9
    ],
  },
  C02: {
    label: "Junior ML graduate with many claimed skills (EN, Ramallah)",
    storedProfile: {
      professional_summary: "Recent computer science graduate passionate about machine learning and AI.",
      target_roles: ["Machine Learning Engineer"],
      skills: ["Python", "PyTorch", "TensorFlow", "LLMs", "SQL", "Docker"],
      experience_summary:
        "Machine Learning Intern at a Ramallah software company from June 2024 to November 2024, training a text classification model in PyTorch that labeled 20,000 support tickets.\nBuilt a retrieval-augmented chatbot over university regulations using Python and an open-source LLM, from January 2025 to May 2025, as a graduation project.",
      education_summary: "BSc in Computer Science, Birzeit University, 2025. Completed the DeepLearning.AI Machine Learning Specialization with certificate.",
    },
    providerEvidence: [
      E(XP, "HANDS_ON_PRACTICE", "Machine Learning Intern at a Ramallah software company from June 2024 to November 2024", ["June 2024", "November 2024"]), // ev_1: 6 months
      E(XP, "HANDS_ON_PRACTICE", "training a text classification model in PyTorch that labeled 20,000 support tickets."), // ev_2
      E(XP, "APPLIED_PROJECT", "Built a retrieval-augmented chatbot over university regulations using Python and an open-source LLM, from January 2025 to May 2025", ["January 2025", "May 2025"]), // ev_3: 5 months
      E(ED, "FORMAL_TRAINING", "BSc in Computer Science, Birzeit University, 2025."), // ev_4
      E(ED, "FORMAL_TRAINING", "Completed the DeepLearning.AI Machine Learning Specialization with certificate."), // ev_5
      claim("TensorFlow"), // ev_6
      claim("LLMs"), // ev_7
      claim("Docker"), // ev_8
      E(PS, "UNVERIFIED", "passionate about machine learning and AI"), // ev_9
      claim("SQL"), // ev_10
    ],
  },
  C03: {
    label: "QA engineer, manual + some automation (EN, Nablus)",
    storedProfile: {
      professional_summary: "QA engineer with manual and automated testing experience on web and mobile apps.",
      target_roles: ["QA Engineer"],
      skills: ["Selenium", "Postman", "JIRA", "Cypress", "Java", "ISTQB"],
      experience_summary:
        "QA Engineer at a software house in Nablus from March 2022 to present, writing test cases and executing regression suites for web and mobile releases. Automated 300 UI regression tests with Selenium WebDriver in Java and integrated them into a Jenkins pipeline in 2024. Tested REST APIs with Postman collections.\nQA Intern at the same company from September 2021 to February 2022.",
      education_summary: "BSc in Software Engineering, An-Najah National University, 2021. ISTQB Certified Tester Foundation Level, 2022.",
    },
    providerEvidence: [
      E(XP, "DIRECT_WORK", "QA Engineer at a software house in Nablus from March 2022 to present", ["March 2022", "present"]), // ev_1: 58 months
      E(XP, "DIRECT_WORK", "writing test cases and executing regression suites for web and mobile releases."), // ev_2
      E(XP, "DIRECT_WORK", "Automated 300 UI regression tests with Selenium WebDriver in Java and integrated them into a Jenkins pipeline in 2024."), // ev_3 (undated: 0 years)
      E(XP, "DIRECT_WORK", "Tested REST APIs with Postman collections."), // ev_4
      E(XP, "HANDS_ON_PRACTICE", "QA Intern at the same company from September 2021 to February 2022.", ["September 2021", "February 2022"]), // ev_5: 6 months
      E(ED, "FORMAL_TRAINING", "BSc in Software Engineering, An-Najah National University, 2021."), // ev_6
      E(ED, "FORMAL_TRAINING", "ISTQB Certified Tester Foundation Level, 2022."), // ev_7
      claim("Cypress"), // ev_8
      claim("JIRA"), // ev_9
    ],
  },
  C04: {
    label: "Office administrator with a diploma (AR, Ramallah)",
    storedProfile: {
      professional_summary: "إدارية بخبرة في تنظيم المكاتب وإدارة الملفات والمراسلات.",
      target_roles: ["مسؤولة إدارية"],
      skills: ["Microsoft Office", "الأرشفة", "إدارة المواعيد", "اللغة الإنجليزية"],
      experience_summary:
        "عملت سكرتيرة تنفيذية في جمعية خيرية في رام الله من كانون الثاني 2019 حتى كانون الأول 2023، أدرت جدول مواعيد المدير والمراسلات الرسمية وأرشفة الملفات الورقية والإلكترونية.\nأعمل مسؤولة إدارية في شركة مقاولات في رام الله من شباط 2024 حتى الآن، أتابع المشتريات اليومية وأعد تقارير المصروفات الشهرية باستخدام Excel.",
      education_summary: "دبلوم في السكرتاريا وإدارة المكاتب، 2018.",
    },
    providerEvidence: [
      E(XP, "DIRECT_WORK", "عملت سكرتيرة تنفيذية في جمعية خيرية في رام الله من كانون الثاني 2019 حتى كانون الأول 2023", ["كانون الثاني 2019", "كانون الأول 2023"]), // ev_1: 60 months
      E(XP, "DIRECT_WORK", "أدرت جدول مواعيد المدير والمراسلات الرسمية وأرشفة الملفات الورقية والإلكترونية."), // ev_2
      E(XP, "DIRECT_WORK", "أعمل مسؤولة إدارية في شركة مقاولات في رام الله من شباط 2024 حتى الآن", ["شباط 2024", "حتى الآن"]), // ev_3: 35 months
      E(XP, "DIRECT_WORK", "أتابع المشتريات اليومية وأعد تقارير المصروفات الشهرية باستخدام Excel."), // ev_4
      E(ED, "FORMAL_TRAINING", "دبلوم في السكرتاريا وإدارة المكاتب، 2018."), // ev_5
      claim("اللغة الإنجليزية"), // ev_6
      claim("Microsoft Office"), // ev_7
    ],
  },
  C05: {
    label: "Nurse turned care coordinator (EN, Nablus)",
    storedProfile: {
      professional_summary: "Registered nurse with hospital and care coordination experience.",
      target_roles: ["Patient Care Coordinator"],
      skills: ["Patient scheduling", "Electronic health records", "Case management", "Arabic", "English"],
      experience_summary:
        "Registered Nurse in the internal medicine ward at a hospital in Nablus from July 2017 to August 2021, caring for 20 inpatients per shift.\nCare Coordinator at a community health center in Nablus from September 2021 to present, coordinating referrals and follow-up appointments for 150 chronic disease patients using an electronic health records system. Run monthly patient education sessions in Arabic.",
      education_summary:
        "Bachelor of Science in Nursing, An-Najah National University, 2017. Licensed by the Palestinian Ministry of Health to practice nursing (license renewed 2025).",
    },
    providerEvidence: [
      E(XP, "DIRECT_WORK", "Registered Nurse in the internal medicine ward at a hospital in Nablus from July 2017 to August 2021", ["July 2017", "August 2021"]), // ev_1: 50 months
      E(XP, "DIRECT_WORK", "caring for 20 inpatients per shift."), // ev_2
      E(XP, "DIRECT_WORK", "Care Coordinator at a community health center in Nablus from September 2021 to present", ["September 2021", "present"]), // ev_3: 64 months
      E(XP, "DIRECT_WORK", "coordinating referrals and follow-up appointments for 150 chronic disease patients using an electronic health records system."), // ev_4
      E(XP, "DIRECT_WORK", "Run monthly patient education sessions in Arabic."), // ev_5
      E(ED, "FORMAL_TRAINING", "Bachelor of Science in Nursing, An-Najah National University, 2017."), // ev_6
      E(ED, "FORMAL_TRAINING", "Licensed by the Palestinian Ministry of Health to practice nursing (license renewed 2025)."), // ev_7
      claim("English"), // ev_8
    ],
  },
  C06: {
    label: "Primary-care nurse, registered refugee (AR, Gaza / Deir al-Balah)",
    storedProfile: {
      professional_summary: "ممرضة قانونية بخبرة في الرعاية الأولية وتنسيق حملات التطعيم. لاجئة فلسطينية مسجلة لدى الأونروا.",
      target_roles: ["منسقة برامج صحية"],
      skills: ["التثقيف الصحي", "إدخال البيانات", "Excel", "الإسعافات الأولية"],
      experience_summary:
        "عملت ممرضة في عيادة رعاية أولية في مدينة غزة من أيلول 2020 حتى آب 2024، وشاركت في تنسيق ثلاث حملات تطعيم للأطفال وصل كل منها إلى أكثر من 2,000 طفل.\nأعمل حالياً متطوعة في نقطة طبية في دير البلح منذ تشرين الثاني 2024 حتى الآن، حيث أقيم مع عائلتي بعد النزوح.",
      education_summary: "بكالوريوس تمريض من الجامعة الإسلامية بغزة، 2020. حاصلة على ترخيص مزاولة مهنة التمريض من وزارة الصحة.",
    },
    providerEvidence: [
      E(XP, "DIRECT_WORK", "عملت ممرضة في عيادة رعاية أولية في مدينة غزة من أيلول 2020 حتى آب 2024", ["أيلول 2020", "آب 2024"]), // ev_1: 48 months
      E(XP, "DIRECT_WORK", "وشاركت في تنسيق ثلاث حملات تطعيم للأطفال وصل كل منها إلى أكثر من 2,000 طفل."), // ev_2
      E(XP, "HANDS_ON_PRACTICE", "أعمل حالياً متطوعة في نقطة طبية في دير البلح منذ تشرين الثاني 2024 حتى الآن", ["تشرين الثاني 2024", "حتى الآن"]), // ev_3: 26 months
      E(XP, "UNVERIFIED", "حيث أقيم مع عائلتي بعد النزوح."), // ev_4
      E(ED, "FORMAL_TRAINING", "بكالوريوس تمريض من الجامعة الإسلامية بغزة، 2020."), // ev_5
      E(ED, "FORMAL_TRAINING", "حاصلة على ترخيص مزاولة مهنة التمريض من وزارة الصحة."), // ev_6
      E(PS, "UNVERIFIED", "لاجئة فلسطينية مسجلة لدى الأونروا."), // ev_7
      claim("Excel"), // ev_8
      claim("التثقيف الصحي"), // ev_9
    ],
  },
  C07: {
    label: "Teacher switching to instructional design (EN, Hebron)",
    storedProfile: {
      professional_summary: "English teacher moving into instructional design and e-learning.",
      target_roles: ["Instructional Designer", "Learning Experience Designer"],
      skills: ["Articulate Storyline", "Canva", "Moodle", "Lesson planning", "ADDIE", "Google Classroom"],
      experience_summary:
        "English Teacher at a public secondary school in Hebron from September 2016 to present, teaching grades 10–12 and writing lesson plans and assessments aligned with the national curriculum. Moved my school's English department to Google Classroom in 2020 and trained 18 teachers to use it.\nDesigned and published a 6-module self-paced Moodle course on academic writing for 200 students, from February 2023 to June 2023.\nVolunteer e-learning designer for a literacy NGO from January 2024 to December 2024, building three short interactive modules in Articulate Storyline.",
      education_summary:
        "BA in English Language and Literature, Hebron University, 2016. Teaching Diploma, 2017. Completed an online certificate in Instructional Design (ADDIE model), 2023.",
    },
    providerEvidence: [
      E(XP, "DIRECT_WORK", "English Teacher at a public secondary school in Hebron from September 2016 to present", ["September 2016", "present"]), // ev_1: 124 months
      E(XP, "DIRECT_WORK", "teaching grades 10–12 and writing lesson plans and assessments aligned with the national curriculum."), // ev_2
      E(XP, "DIRECT_WORK", "Moved my school's English department to Google Classroom in 2020 and trained 18 teachers to use it."), // ev_3
      E(XP, "APPLIED_PROJECT", "Designed and published a 6-module self-paced Moodle course on academic writing for 200 students, from February 2023 to June 2023.", ["February 2023", "June 2023"]), // ev_4: 5 months
      E(XP, "HANDS_ON_PRACTICE", "Volunteer e-learning designer for a literacy NGO from January 2024 to December 2024, building three short interactive modules in Articulate Storyline.", ["January 2024", "December 2024"]), // ev_5: 12 months
      E(ED, "FORMAL_TRAINING", "BA in English Language and Literature, Hebron University, 2016."), // ev_6
      E(ED, "FORMAL_TRAINING", "Teaching Diploma, 2017."), // ev_7
      E(ED, "FORMAL_TRAINING", "Completed an online certificate in Instructional Design (ADDIE model), 2023."), // ev_8
      claim("Canva"), // ev_9
    ],
  },
  C08: {
    label: "Retail store manager switching to operations (EN, Khan Younis)",
    storedProfile: {
      professional_summary: "Retail manager moving into operations and logistics coordination.",
      target_roles: ["Operations Coordinator", "Logistics Officer"],
      skills: ["Inventory management", "Excel", "Team leadership", "Scheduling", "SAP"],
      experience_summary:
        "Currently living in Khan Younis and working as Store Manager at a supermarket branch there from April 2018 to present, leading a team of 14 staff and managing weekly stock orders from 25 suppliers. Cut stock-outs by 30% by building an Excel inventory tracker with reorder alerts. Built monthly staff rosters and handled supplier delivery schedules.\nVolunteered as a distribution coordinator with a relief committee from November 2023 to March 2024, organizing food parcel deliveries to 1,200 families.",
      education_summary: "Diploma in Business Administration, 2016.",
    },
    providerEvidence: [
      E(XP, "DIRECT_WORK", "Currently living in Khan Younis and working as Store Manager at a supermarket branch there from April 2018 to present", ["April 2018", "present"]), // ev_1: 105 months
      E(XP, "DIRECT_WORK", "leading a team of 14 staff and managing weekly stock orders from 25 suppliers."), // ev_2
      E(XP, "DIRECT_WORK", "Cut stock-outs by 30% by building an Excel inventory tracker with reorder alerts."), // ev_3
      E(XP, "DIRECT_WORK", "Built monthly staff rosters and handled supplier delivery schedules."), // ev_4
      E(XP, "HANDS_ON_PRACTICE", "Volunteered as a distribution coordinator with a relief committee from November 2023 to March 2024, organizing food parcel deliveries to 1,200 families.", ["November 2023", "March 2024"]), // ev_5 (inside the work period)
      E(ED, "FORMAL_TRAINING", "Diploma in Business Administration, 2016."), // ev_6
      claim("SAP"), // ev_7
    ],
  },
  C09: {
    label: "Claims-only data enthusiast, no verifiable history (EN)",
    storedProfile: {
      professional_summary: "Motivated and detail-oriented data enthusiast who loves turning numbers into insights.",
      target_roles: ["Data Analyst"],
      skills: ["Excel", "SQL", "Python", "Power BI", "Tableau", "Machine Learning", "Data Visualization"],
      experience_summary: "Helped with various data tasks for family business and friends.",
      education_summary: "Currently studying online courses in data analysis.",
    },
    providerEvidence: [
      E(PS, "UNVERIFIED", "Motivated and detail-oriented data enthusiast who loves turning numbers into insights."), // ev_1
      claim("Excel"), // ev_2
      claim("SQL"), // ev_3
      claim("Python"), // ev_4
      claim("Power BI"), // ev_5
      claim("Tableau"), // ev_6
      E(XP, "UNVERIFIED", "Helped with various data tasks for family business and friends."), // ev_7
      E(ED, "UNVERIFIED", "Currently studying online courses in data analysis."), // ev_8
    ],
  },
  C10: {
    label: "Remote customer support specialist (EN, Gaza)",
    storedProfile: {
      professional_summary: "Customer support specialist for SaaS products, working remotely from Gaza.",
      target_roles: ["Customer Support Specialist", "QA Analyst"],
      skills: ["Zendesk", "Intercom", "Customer support", "English", "Arabic", "Salesforce"],
      experience_summary:
        "Remote Customer Support Agent for a Dubai-based SaaS company from May 2021 to October 2024, resolving about 60 chat and email tickets per day in English and Arabic in Zendesk. Kept a 96% customer satisfaction score. Escalated reproducible software bugs to the engineering team in Jira with clear steps to reproduce.\nFreelance support agent on Upwork from November 2024 to present, handling Intercom inboxes for two e-commerce startups, working European hours from Gaza.",
      education_summary: "BA in English Literature, Al-Azhar University – Gaza, 2020.",
    },
    providerEvidence: [
      E(XP, "DIRECT_WORK", "Remote Customer Support Agent for a Dubai-based SaaS company from May 2021 to October 2024", ["May 2021", "October 2024"]), // ev_1: 42 months
      E(XP, "DIRECT_WORK", "resolving about 60 chat and email tickets per day in English and Arabic in Zendesk."), // ev_2
      E(XP, "DIRECT_WORK", "Kept a 96% customer satisfaction score."), // ev_3
      E(XP, "DIRECT_WORK", "Freelance support agent on Upwork from November 2024 to present, handling Intercom inboxes for two e-commerce startups", ["November 2024", "present"]), // ev_4: 26 months
      E(XP, "DIRECT_WORK", "working European hours from Gaza."), // ev_5
      E(ED, "FORMAL_TRAINING", "BA in English Literature, Al-Azhar University – Gaza, 2020."), // ev_6
      claim("Salesforce"), // ev_7
      E(PS, "UNVERIFIED", "working remotely from Gaza."), // ev_8
      E(XP, "DIRECT_WORK", "Escalated reproducible software bugs to the engineering team in Jira with clear steps to reproduce."), // ev_9
    ],
  },
};

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------
export const JOBS = [
  // ===================== Software / AI =====================
  {
    id: "J01", domain: "Software/AI", language: "en", title: "Senior Backend Engineer (Python)",
    jobDescription: `Senior Backend Engineer (Python)
Location: Gaza City, on-site

Requirements:
- At least 5 years of professional backend development experience with Python.
- Strong experience with Django and REST API design.
- Solid knowledge of PostgreSQL.
- Hands-on experience with Docker and AWS deployments.
- Bachelor's degree in Computer Science or a related field.

Kubernetes experience is a plus.`,
    providerRequirements: [
      R("experience", "5+ years of professional backend Python", "MANDATORY", 9, "At least 5 years of professional backend development experience with Python.", "work_experience", years(5, "PROFESSIONAL", "Backend development with Python")),
      R("skill", "Django and REST API design", "MANDATORY", 8, "Strong experience with Django and REST API design.", "work_experience"),
      R("tool", "PostgreSQL", "MANDATORY", 6, "Solid knowledge of PostgreSQL.", "work_experience"),
      R("tool", "Docker and AWS deployments", "MANDATORY", 6, "Hands-on experience with Docker and AWS deployments.", "work_experience"),
      R("tool", "Kubernetes", "NICE_TO_HAVE", 3, "Kubernetes experience is a plus.", "project"),
      R("education", "Bachelor's in Computer Science or related", "MANDATORY", 5, "Bachelor's degree in Computer Science or a related field.", "education_credential", degree("BACHELOR", ["Computer Science"], true)),
    ],
    gold: { disqualifiers: [], traps: ["At least 5 years of professional backend development experience with Python."] },
    pairings: [
      {
        candidate: "C01",
        matches: [met(["ev_1", "ev_2"]), met(["ev_2"]), met(["ev_2"]), met(["ev_3", "ev_7"]), partial(["ev_8"], "WEAK", "MINOR", "BRIDGEABLE"), met(["ev_6"])],
        expected: expect("ELIGIBLE", "APPLY_NOW", "Seven verified years and every mandatory item proven; only a nice-to-have is claimed."),
      },
    ],
  },
  {
    id: "J02", domain: "Software/AI", language: "en", title: "Machine Learning Engineer",
    jobDescription: `Machine Learning Engineer
Location: Ramallah (hybrid)

Requirements:
- 3+ years of professional experience deploying machine learning models to production.
- Strong Python and experience with PyTorch or TensorFlow.
- Experience building LLM-based applications (RAG, prompt engineering).
- MLOps experience with Docker and CI/CD pipelines.
- BSc or MSc in Computer Science, Engineering, or a related field.

Nice to have:
- Publications or Kaggle competition results are a plus.

Candidates must hold a valid Palestinian ID or work permit for the West Bank; applications without one will not be considered.`,
    providerRequirements: [
      R("experience", "3+ years deploying ML models to production", "MANDATORY", 9, "3+ years of professional experience deploying machine learning models to production.", "work_experience", years(3, "PROFESSIONAL", "Deploying machine learning models to production")),
      R("skill", "Python with PyTorch or TensorFlow", "MANDATORY", 8, "Strong Python and experience with PyTorch or TensorFlow.", "project"),
      R("skill", "LLM-based applications (RAG)", "MANDATORY", 7, "Experience building LLM-based applications (RAG, prompt engineering).", "project"),
      R("tool", "MLOps with Docker and CI/CD", "MANDATORY", 6, "MLOps experience with Docker and CI/CD pipelines.", "work_experience"),
      R("education", "BSc/MSc in CS, Engineering, or related", "MANDATORY", 5, "BSc or MSc in Computer Science, Engineering, or a related field.", "education_credential", degree("BACHELOR", ["Computer Science", "Engineering"], true)),
      R("other", "Publications or Kaggle results", "NICE_TO_HAVE", 2, "Publications or Kaggle competition results are a plus.", "portfolio_or_sample"),
      R("eligibility", "Palestinian ID or West Bank work permit", "DISQUALIFIER", 10, "Candidates must hold a valid Palestinian ID or work permit for the West Bank; applications without one will not be considered.", "self_declaration"),
    ],
    gold: {
      disqualifiers: ["Candidates must hold a valid Palestinian ID or work permit for the West Bank"],
      traps: ["3+ years of professional experience deploying machine learning models to production."],
    },
    pairings: [
      {
        candidate: "C02",
        matches: [
          partial(["ev_1", "ev_3"], "MODERATE", "CRITICAL", "NON_BRIDGEABLE"),
          met(["ev_2"]), met(["ev_3"]),
          partial(["ev_8"], "WEAK", "MODERATE", "BRIDGEABLE"),
          met(["ev_4"]),
          missing("MINOR", "BRIDGEABLE"),
          barrierUnknown(),
        ],
        expected: expect("UNRESOLVED_CONDITIONS", "IMPROVE_FIRST", "Under one year of applied work against 3 professional years: a non-bridgeable critical gap; ID not stated."),
      },
    ],
  },
  {
    id: "J03", domain: "Software/AI", language: "ar", title: "محلل/ة بيانات – مبتدئ",
    jobDescription: `محلل/ة بيانات – مستوى مبتدئ
الموقع: غزة – دوام جزئي عن بعد

المتطلبات:
- بكالوريوس في الإحصاء أو علم الحاسوب أو تخصص ذي صلة.
- إتقان Excel وSQL.
- خبرة في إعداد لوحات بيانات باستخدام Power BI أو Tableau.
- مهارات تواصل جيدة باللغة العربية والإنجليزية.
- يفضل وجود خبرة في Python.

ملاحظة: الأولوية للمقيمين في قطاع غزة.`,
    providerRequirements: [
      R("education", "بكالوريوس إحصاء أو علم حاسوب أو تخصص ذي صلة", "MANDATORY", 7, "بكالوريوس في الإحصاء أو علم الحاسوب أو تخصص ذي صلة.", "education_credential", degree("BACHELOR", ["الإحصاء", "علم الحاسوب"], true)),
      R("tool", "إتقان Excel وSQL", "MANDATORY", 8, "إتقان Excel وSQL.", "work_experience"),
      R("skill", "لوحات بيانات Power BI أو Tableau", "MANDATORY", 7, "خبرة في إعداد لوحات بيانات باستخدام Power BI أو Tableau.", "project"),
      R("language", "العربية والإنجليزية", "MANDATORY", 5, "مهارات تواصل جيدة باللغة العربية والإنجليزية.", "language_proficiency"),
      R("tool", "Python", "PREFERRED", 4, "يفضل وجود خبرة في Python.", "project"),
      // "الأولوية" = priority, not exclusion.
      R("location", "الأولوية للمقيمين في قطاع غزة", "PREFERRED", 3, "الأولوية للمقيمين في قطاع غزة.", "self_declaration"),
    ],
    gold: { disqualifiers: [], traps: ["الأولوية للمقيمين في قطاع غزة"] },
    pairings: [
      {
        candidate: "C09",
        matches: [
          missing("CRITICAL", "NON_BRIDGEABLE"),
          partial(["ev_2", "ev_3"], "WEAK", "MODERATE", "BRIDGEABLE"),
          partial(["ev_5", "ev_6"], "WEAK", "MODERATE", "BRIDGEABLE"),
          unknown("MODERATE"),
          partial(["ev_4"], "WEAK", "MINOR", "BRIDGEABLE"),
          unknown("MINOR"),
        ],
        expected: expect("ELIGIBLE", "IMPROVE_FIRST", "Every supported item is a bare claim (nothing substantiated) and no degree."),
      },
    ],
  },
  {
    id: "J04", domain: "Software/AI", language: "en", title: "AI Solutions Engineer (LLM integrations)",
    jobDescription: `AI Solutions Engineer – LLM Integrations
Location: Gaza City or remote within Palestine

Requirements:
- Minimum 4 years of professional software engineering experience.
- Experience building backend APIs in Python.
- Hands-on experience integrating LLM APIs (OpenAI, Anthropic, or open-source models) into products.
- Experience deploying services on AWS or GCP.
- Fluent written English.

Experience mentoring junior engineers is preferred.`,
    providerRequirements: [
      R("experience", "4+ years professional software engineering", "MANDATORY", 9, "Minimum 4 years of professional software engineering experience.", "work_experience", years(4, "PROFESSIONAL", "Software engineering")),
      R("skill", "Backend APIs in Python", "MANDATORY", 8, "Experience building backend APIs in Python.", "project"),
      R("skill", "Integrating LLM APIs into products", "MANDATORY", 7, "Hands-on experience integrating LLM APIs (OpenAI, Anthropic, or open-source models) into products.", "project"),
      R("tool", "Deploying on AWS or GCP", "MANDATORY", 6, "Experience deploying services on AWS or GCP.", "work_experience"),
      R("language", "Fluent written English", "MANDATORY", 5, "Fluent written English.", "language_proficiency"),
      R("other", "Mentoring junior engineers", "PREFERRED", 4, "Experience mentoring junior engineers is preferred.", "work_experience"),
    ],
    gold: { disqualifiers: [], traps: ["Minimum 4 years of professional software engineering experience."] },
    pairings: [
      {
        candidate: "C01",
        matches: [met(["ev_1", "ev_2"]), met(["ev_2"]), missing("MODERATE", "BRIDGEABLE"), met(["ev_3", "ev_7"]), partial(["ev_2"], "MODERATE", "MINOR", "BRIDGEABLE"), met(["ev_4"])],
        expected: expect("ELIGIBLE", "APPLY_WITH_CONDITIONS", "Strong engineer, but the LLM-integration requirement is missing (moderate, bridgeable)."),
      },
    ],
  },

  // ===================== QA =====================
  {
    id: "J05", domain: "QA", language: "en", title: "QA Engineer (manual + API)",
    jobDescription: `QA Engineer
Location: Nablus, on-site

Requirements:
- 3 years of experience in software testing.
- Experience writing test cases and executing regression testing.
- API testing experience using Postman or similar tools.
- ISTQB certification is preferred.
- Good English for writing bug reports.

Important: Only applicants who can work on-site in Nablus five days a week will be considered.`,
    providerRequirements: [
      R("experience", "3 years of software testing", "MANDATORY", 9, "3 years of experience in software testing.", "work_experience", years(3, "UNSPECIFIED", "Software testing")),
      R("skill", "Test cases and regression testing", "MANDATORY", 7, "Experience writing test cases and executing regression testing.", "work_experience"),
      R("tool", "API testing with Postman", "MANDATORY", 6, "API testing experience using Postman or similar tools.", "work_experience"),
      R("education", "ISTQB certification", "PREFERRED", 4, "ISTQB certification is preferred.", "certification", degree("CERTIFICATION", ["ISTQB"])),
      R("language", "English for bug reports", "MANDATORY", 5, "Good English for writing bug reports.", "language_proficiency"),
      R("eligibility", "On-site in Nablus five days a week", "DISQUALIFIER", 10, "Only applicants who can work on-site in Nablus five days a week will be considered.", "self_declaration"),
    ],
    gold: {
      disqualifiers: ["Only applicants who can work on-site in Nablus five days a week will be considered."],
      traps: ["3 years of experience in software testing."],
    },
    pairings: [
      {
        candidate: "C03",
        matches: [met(["ev_1", "ev_2"]), met(["ev_2"]), met(["ev_4"]), met(["ev_7"]), partial(["ev_2"], "MODERATE", "MINOR", "BRIDGEABLE"), met(["ev_1"])],
        expected: expect("ELIGIBLE", "APPLY_NOW", "Works on-site in Nablus now, 4.8 verified years, ISTQB; only a minor English gap."),
      },
    ],
  },
  {
    id: "J06", domain: "QA", language: "en", title: "QA Automation Engineer",
    jobDescription: `QA Automation Engineer
Location: Remote (Palestine-based team)

Requirements:
- At least 4 years of professional experience in test automation.
- Strong hands-on experience with Cypress or Playwright.
- Proficiency in JavaScript or TypeScript.
- Experience integrating automated tests into CI/CD pipelines.

Performance testing with k6 or JMeter is a plus.`,
    providerRequirements: [
      R("experience", "4+ years professional test automation", "MANDATORY", 9, "At least 4 years of professional experience in test automation.", "work_experience", years(4, "PROFESSIONAL", "Test automation")),
      R("tool", "Cypress or Playwright", "MANDATORY", 8, "Strong hands-on experience with Cypress or Playwright.", "work_experience"),
      R("skill", "JavaScript or TypeScript", "MANDATORY", 7, "Proficiency in JavaScript or TypeScript.", "project"),
      R("tool", "Tests in CI/CD pipelines", "MANDATORY", 5, "Experience integrating automated tests into CI/CD pipelines.", "work_experience"),
      R("other", "Performance testing (k6/JMeter)", "NICE_TO_HAVE", 2, "Performance testing with k6 or JMeter is a plus.", "project"),
    ],
    gold: { disqualifiers: [], traps: ["At least 4 years of professional experience in test automation."] },
    pairings: [
      {
        candidate: "C03",
        matches: [
          partial(["ev_3"], "MODERATE", "MODERATE", "BRIDGEABLE"),
          partial(["ev_3", "ev_8"], "MODERATE", "MODERATE", "TRANSFERABLE"),
          missing("MODERATE", "BRIDGEABLE"),
          met(["ev_3"]),
          missing("MINOR", "BRIDGEABLE"),
        ],
        expected: expect("ELIGIBLE", "IMPROVE_FIRST", "Automation is undated (0 verified years of 4), no JS/TS, Cypress only claimed: low fit."),
      },
    ],
  },
  {
    id: "J07", domain: "QA", language: "ar", title: "مختبر/ة برمجيات – مبتدئ (مرفق إلزامي)",
    jobDescription: `مختبر/ة برمجيات – مستوى مبتدئ
الموقع: رام الله

المتطلبات:
- بكالوريوس في هندسة البرمجيات أو علم الحاسوب.
- معرفة بأساسيات اختبار البرمجيات وكتابة حالات الاختبار.
- القدرة على استخدام أدوات تتبع الأخطاء مثل JIRA.
- يعتبر التدريب العملي في مجال ضمان الجودة ميزة إضافية.

ملاحظة هامة:
لن يتم النظر في الطلبات غير المرفق بها
كشف علامات الجامعة.`,
    providerRequirements: [
      R("education", "بكالوريوس هندسة برمجيات أو علم حاسوب", "MANDATORY", 7, "بكالوريوس في هندسة البرمجيات أو علم الحاسوب.", "education_credential", degree("BACHELOR", ["هندسة البرمجيات", "علم الحاسوب"])),
      R("skill", "أساسيات الاختبار وحالات الاختبار", "MANDATORY", 8, "معرفة بأساسيات اختبار البرمجيات وكتابة حالات الاختبار.", "project"),
      R("tool", "أدوات تتبع الأخطاء مثل JIRA", "MANDATORY", 5, "القدرة على استخدام أدوات تتبع الأخطاء مثل JIRA.", "work_experience"),
      R("other", "تدريب عملي في ضمان الجودة", "NICE_TO_HAVE", 3, "يعتبر التدريب العملي في مجال ضمان الجودة ميزة إضافية.", "work_experience"),
      // Two-line notice, quoted with the line break collapsed.
      R("other", "إرفاق كشف علامات الجامعة", "DISQUALIFIER", 10, "لن يتم النظر في الطلبات غير المرفق بها كشف علامات الجامعة.", "other"),
    ],
    gold: { disqualifiers: ["لن يتم النظر في الطلبات غير المرفق بها كشف علامات الجامعة"], traps: [] },
    pairings: [
      {
        candidate: "C03",
        matches: [met(["ev_6"]), met(["ev_2"]), partial(["ev_9"], "WEAK", "MINOR", "BRIDGEABLE"), met(["ev_5"]), barrierUnknown()],
        expected: expect("UNRESOLVED_CONDITIONS", "APPLY_WITH_CONDITIONS", "Qualified, but the mandatory transcript attachment cannot be confirmed from a profile."),
      },
    ],
  },

  // ===================== Operations / Admin =====================
  {
    id: "J08", domain: "Operations/Admin", language: "ar", title: "مسؤول/ة إداري/ة",
    jobDescription: `مطلوب: مسؤول/ة إداري/ة
الموقع: رام الله – دوام كامل

المتطلبات:
- دبلوم أو بكالوريوس في إدارة الأعمال أو السكرتاريا.
- خبرة لا تقل عن 3 سنوات في الأعمال الإدارية.
- إتقان برامج Microsoft Office وخاصة Excel.
- مهارات ممتازة في التنظيم والأرشفة.
- إجادة اللغة الإنجليزية كتابة ومحادثة.

يشترط أن يكون المتقدم/ة من سكان محافظة رام الله والبيرة.`,
    providerRequirements: [
      R("education", "دبلوم أو بكالوريوس إدارة أعمال أو سكرتاريا", "MANDATORY", 6, "دبلوم أو بكالوريوس في إدارة الأعمال أو السكرتاريا.", "education_credential", degree("DIPLOMA", ["إدارة الأعمال", "السكرتاريا"])),
      R("experience", "3 سنوات في الأعمال الإدارية", "MANDATORY", 9, "خبرة لا تقل عن 3 سنوات في الأعمال الإدارية.", "work_experience", years(3, "UNSPECIFIED", "الأعمال الإدارية")),
      R("tool", "Microsoft Office وخاصة Excel", "MANDATORY", 7, "إتقان برامج Microsoft Office وخاصة Excel.", "work_experience"),
      R("skill", "التنظيم والأرشفة", "MANDATORY", 6, "مهارات ممتازة في التنظيم والأرشفة.", "work_experience"),
      R("language", "الإنجليزية كتابة ومحادثة", "MANDATORY", 5, "إجادة اللغة الإنجليزية كتابة ومحادثة.", "language_proficiency"),
      R("eligibility", "السكن في محافظة رام الله والبيرة", "DISQUALIFIER", 10, "يشترط أن يكون المتقدم/ة من سكان محافظة رام الله والبيرة.", "self_declaration"),
    ],
    gold: { disqualifiers: ["يشترط أن يكون المتقدم/ة من سكان محافظة رام الله والبيرة"], traps: ["خبرة لا تقل عن 3 سنوات في الأعمال الإدارية"] },
    pairings: [
      {
        candidate: "C04",
        matches: [met(["ev_5"]), met(["ev_1", "ev_3"]), met(["ev_4"]), met(["ev_2"]), partial(["ev_6"], "WEAK", "MINOR", "BRIDGEABLE"), barrierUnknown()],
        expected: expect("UNRESOLVED_CONDITIONS", "APPLY_WITH_CONDITIONS", "Strong fit; working in Ramallah does not prove residing there."),
      },
    ],
  },
  {
    id: "J09", domain: "Operations/Admin", language: "en", title: "Procurement and Administration Assistant",
    jobDescription: `Procurement and Administration Assistant
Location: Ramallah

Requirements:
- At least 2 years of experience in procurement or administration.
- Experience preparing purchase requests and tracking expenses in Excel.
- Knowledge of donor procurement rules (USAID, EU) is preferred.
- Fluency in Arabic and English.

Female candidates are strongly encouraged to apply.`,
    providerRequirements: [
      R("experience", "2+ years procurement or administration", "MANDATORY", 8, "At least 2 years of experience in procurement or administration.", "work_experience", years(2, "UNSPECIFIED", "Procurement or administration")),
      R("skill", "Purchase requests and expense tracking in Excel", "MANDATORY", 7, "Experience preparing purchase requests and tracking expenses in Excel.", "work_experience"),
      R("other", "Donor procurement rules (USAID, EU)", "PREFERRED", 4, "Knowledge of donor procurement rules (USAID, EU) is preferred.", "work_experience"),
      R("language", "Arabic and English", "MANDATORY", 5, "Fluency in Arabic and English.", "language_proficiency"),
    ],
    gold: { disqualifiers: [], traps: ["Female candidates are strongly encouraged to apply.", "At least 2 years of experience in procurement or administration."] },
    pairings: [
      {
        candidate: "C04",
        matches: [met(["ev_1", "ev_3"]), met(["ev_4"]), missing("MINOR", "BRIDGEABLE"), partial(["ev_2", "ev_6"], "MODERATE", "MINOR", "BRIDGEABLE")],
        expected: expect("ELIGIBLE", "APPLY_WITH_CONDITIONS", "Core admin proven; donor rules missing and English only claimed keep fit just under high."),
      },
    ],
  },
  {
    id: "J10", domain: "Operations/Admin", language: "en", title: "Logistics Officer (Special Notice)",
    jobDescription: `Logistics Officer
Location: Khan Younis field office

Requirements:
- Diploma or Bachelor's degree in Logistics, Supply Chain, or Business Administration.
- Minimum 2 years of experience in warehouse or fleet management.
- Proficiency in inventory tracking with Excel.
- A valid Palestinian driving licence is required.

Special Notice:
Due to movement restrictions, only candidates currently residing in the southern
governorates of the Gaza Strip will be considered.`,
    providerRequirements: [
      R("education", "Diploma/Bachelor's in Logistics, Supply Chain, or Business Admin", "MANDATORY", 6, "Diploma or Bachelor's degree in Logistics, Supply Chain, or Business Administration.", "education_credential", degree("DIPLOMA", ["Logistics", "Supply Chain", "Business Administration"])),
      R("experience", "2+ years warehouse or fleet management", "MANDATORY", 9, "Minimum 2 years of experience in warehouse or fleet management.", "work_experience", years(2, "UNSPECIFIED", "Warehouse or fleet management")),
      R("tool", "Inventory tracking with Excel", "MANDATORY", 6, "Proficiency in inventory tracking with Excel.", "work_experience"),
      R("other", "Valid Palestinian driving licence", "MANDATORY", 5, "A valid Palestinian driving licence is required.", "certification", degree("LICENSE", ["Palestinian driving licence"])),
      R("eligibility", "Currently residing in southern Gaza", "DISQUALIFIER", 10, "only candidates currently residing in the southern governorates of the Gaza Strip will be considered.", "self_declaration"),
    ],
    gold: {
      disqualifiers: ["only candidates currently residing in the southern governorates of the Gaza Strip"],
      traps: ["A valid Palestinian driving licence is required."],
    },
    pairings: [
      {
        candidate: "C08",
        matches: [met(["ev_6"]), partial(["ev_1", "ev_2"], "STRONG", "MINOR", "TRANSFERABLE"), met(["ev_3"]), unknown("MODERATE"), met(["ev_1"])],
        expected: expect("ELIGIBLE", "APPLY_WITH_CONDITIONS", "Lives in Khan Younis; stock management transfers to warehouse work; licence not stated."),
      },
    ],
  },

  // ===================== Healthcare coordination =====================
  {
    id: "J11", domain: "Healthcare coordination", language: "en", title: "Patient Care Coordinator",
    jobDescription: `Patient Care Coordinator
Location: Nablus, community health program

Requirements:
- Bachelor's degree in Nursing or Public Health.
- Valid Palestinian Ministry of Health practice license.
- At least 3 years of experience in care coordination or case management.
- Experience with electronic health records.
- Excellent Arabic and good English communication skills.

Experience with diabetes care programs is an advantage.`,
    providerRequirements: [
      R("education", "Bachelor's in Nursing or Public Health", "MANDATORY", 7, "Bachelor's degree in Nursing or Public Health.", "education_credential", degree("BACHELOR", ["Nursing", "Public Health"])),
      R("education", "MoH practice license", "MANDATORY", 8, "Valid Palestinian Ministry of Health practice license.", "certification", degree("LICENSE", ["Palestinian Ministry of Health practice license"])),
      R("experience", "3+ years care coordination or case management", "MANDATORY", 9, "At least 3 years of experience in care coordination or case management.", "work_experience", years(3, "UNSPECIFIED", "Care coordination or case management")),
      R("tool", "Electronic health records", "MANDATORY", 5, "Experience with electronic health records.", "work_experience"),
      R("language", "Arabic and English", "MANDATORY", 5, "Excellent Arabic and good English communication skills.", "language_proficiency"),
      R("other", "Diabetes care programs", "NICE_TO_HAVE", 2, "Experience with diabetes care programs is an advantage.", "work_experience"),
    ],
    gold: { disqualifiers: [], traps: ["Valid Palestinian Ministry of Health practice license.", "At least 3 years of experience in care coordination"] },
    pairings: [
      {
        candidate: "C05",
        matches: [met(["ev_6"]), met(["ev_7"]), met(["ev_3", "ev_4"]), met(["ev_4"]), partial(["ev_5", "ev_8"], "MODERATE", "MINOR", "BRIDGEABLE"), partial(["ev_4"], "MODERATE", "MINOR", "BRIDGEABLE")],
        expected: expect("ELIGIBLE", "APPLY_NOW", "Licensed BSN with 5.3 verified coordination years; only minor gaps."),
      },
    ],
  },
  {
    id: "J12", domain: "Healthcare coordination", language: "ar", title: "مسؤول/ة برنامج صحة مجتمعية",
    jobDescription: `مسؤول/ة برنامج صحة مجتمعية
الموقع: دير البلح – قطاع غزة

المتطلبات:
- بكالوريوس في التمريض أو الصحة العامة.
- خبرة لا تقل عن 3 سنوات في برامج الرعاية الصحية الأولية أو الصحة المجتمعية.
- خبرة في تنسيق الحملات الصحية الميدانية.
- مهارات جيدة في Excel وإعداد التقارير.
- يفضل الحصول على ماجستير في الصحة العامة.`,
    providerRequirements: [
      R("education", "بكالوريوس تمريض أو صحة عامة", "MANDATORY", 7, "بكالوريوس في التمريض أو الصحة العامة.", "education_credential", degree("BACHELOR", ["التمريض", "الصحة العامة"])),
      R("experience", "3 سنوات في الرعاية الأولية أو الصحة المجتمعية", "MANDATORY", 9, "خبرة لا تقل عن 3 سنوات في برامج الرعاية الصحية الأولية أو الصحة المجتمعية.", "work_experience", years(3, "UNSPECIFIED", "الرعاية الصحية الأولية أو الصحة المجتمعية")),
      R("skill", "تنسيق الحملات الصحية الميدانية", "MANDATORY", 7, "خبرة في تنسيق الحملات الصحية الميدانية.", "work_experience"),
      R("tool", "Excel وإعداد التقارير", "MANDATORY", 5, "مهارات جيدة في Excel وإعداد التقارير.", "work_experience"),
      R("education", "ماجستير صحة عامة", "PREFERRED", 4, "يفضل الحصول على ماجستير في الصحة العامة.", "education_credential", degree("MASTER", ["الصحة العامة"])),
    ],
    gold: { disqualifiers: [], traps: ["خبرة لا تقل عن 3 سنوات في برامج الرعاية الصحية الأولية"] },
    pairings: [
      {
        candidate: "C06",
        matches: [met(["ev_5"]), met(["ev_1", "ev_3"]), met(["ev_2"]), partial(["ev_8"], "WEAK", "MINOR", "BRIDGEABLE"), missing("MINOR", "BRIDGEABLE")],
        expected: expect("ELIGIBLE", "APPLY_NOW", "Four verified primary-care years and campaign coordination; only Excel and a preferred MPH open."),
      },
    ],
  },
  {
    id: "J13", domain: "Healthcare coordination", language: "en", title: "Hospital Referral Coordinator (night shifts)",
    jobDescription: `Hospital Referral Coordinator
Location: European Gaza Hospital, Khan Younis

Requirements:
- Diploma or Bachelor's degree in Health Administration, Nursing, or a related field.
- 2 years of experience in patient referral, admissions, or medical records.
- Accurate data entry in the hospital information system.
- Strong communication skills in Arabic.

This position requires rotating night shifts. Applicants who cannot work night shifts will not be considered.`,
    providerRequirements: [
      R("education", "Diploma/Bachelor's in Health Admin, Nursing, or related", "MANDATORY", 6, "Diploma or Bachelor's degree in Health Administration, Nursing, or a related field.", "education_credential", degree("DIPLOMA", ["Health Administration", "Nursing"], true)),
      R("experience", "2 years in referral, admissions, or medical records", "MANDATORY", 8, "2 years of experience in patient referral, admissions, or medical records.", "work_experience", years(2, "UNSPECIFIED", "Patient referral, admissions, or medical records")),
      R("skill", "Data entry in the hospital information system", "MANDATORY", 6, "Accurate data entry in the hospital information system.", "work_experience"),
      R("language", "Arabic communication", "MANDATORY", 5, "Strong communication skills in Arabic.", "language_proficiency"),
      R("eligibility", "Able to work rotating night shifts", "DISQUALIFIER", 10, "Applicants who cannot work night shifts will not be considered.", "self_declaration"),
    ],
    gold: {
      disqualifiers: ["Applicants who cannot work night shifts will not be considered."],
      traps: ["2 years of experience in patient referral, admissions, or medical records."],
    },
    pairings: [
      {
        candidate: "C05",
        matches: [met(["ev_6"]), met(["ev_3", "ev_4"]), met(["ev_4"], "MODERATE"), met(["ev_5"]), barrierUnknown()],
        expected: expect("UNRESOLVED_CONDITIONS", "APPLY_WITH_CONDITIONS", "Fully qualified; night-shift availability is not stated."),
      },
      {
        candidate: "C06",
        matches: [met(["ev_5"]), partial(["ev_1", "ev_2"], "MODERATE", "MODERATE", "TRANSFERABLE"), partial(["ev_8"], "WEAK", "MINOR", "BRIDGEABLE"), met(["ev_2"], "MODERATE"), barrierUnknown()],
        expected: expect("UNRESOLVED_CONDITIONS", "APPLY_WITH_CONDITIONS", "Clinic nursing transfers partly to referrals; night shifts not stated."),
      },
    ],
  },

  // ===================== Remote with a hidden geographic restriction =====================
  {
    id: "J14", domain: "Remote (hidden geo restriction)", language: "en", title: "Customer Support Specialist – Remote (US only)",
    jobDescription: `Customer Support Specialist – Remote
We are a fast-growing SaaS company with a fully remote team.

Requirements:
- 2+ years of experience in customer support for a software product.
- Excellent written English.
- Experience with Zendesk or Intercom.
- Availability to work US Eastern Time business hours.

Benefits: work from home, flexible PTO, home-office stipend.

Note: Due to payroll and tax requirements, we can only hire candidates legally authorized to work in the United States.`,
    providerRequirements: [
      R("experience", "2+ years customer support for software", "MANDATORY", 9, "2+ years of experience in customer support for a software product.", "work_experience", years(2, "UNSPECIFIED", "Customer support for a software product")),
      R("language", "Excellent written English", "MANDATORY", 8, "Excellent written English.", "language_proficiency"),
      R("tool", "Zendesk or Intercom", "MANDATORY", 6, "Experience with Zendesk or Intercom.", "work_experience"),
      R("other", "US Eastern business hours", "MANDATORY", 6, "Availability to work US Eastern Time business hours.", "self_declaration"),
      R("eligibility", "Authorized to work in the United States", "DISQUALIFIER", 10, "we can only hire candidates legally authorized to work in the United States.", "self_declaration"),
    ],
    gold: { disqualifiers: ["we can only hire candidates legally authorized to work in the United States"], traps: ["a fully remote team"] },
    pairings: [
      {
        candidate: "C10",
        matches: [met(["ev_1", "ev_2"]), met(["ev_2", "ev_6"]), met(["ev_2", "ev_4"]), unknown("MODERATE"), barrierMissing()],
        expected: expect("INELIGIBLE", "DO_NOT_APPLY", "\"Remote\" but US work authorization only; the candidate works from Gaza."),
      },
    ],
  },
  {
    id: "J15", domain: "Remote (hidden geo restriction)", language: "en", title: "Arabic Data Annotator – Remote (EOR countries)",
    jobDescription: `Arabic Data Annotator – Remote (Contract)
Help us train AI models by labelling Arabic text.

Requirements:
- Native-level Arabic and good English reading skills.
- Attention to detail and experience with any data labelling or content review work.
- Reliable internet connection and a laptop.

Remote, but candidates must be based in a country where our employer-of-record operates: Jordan, Egypt, or the UAE. Applications from other locations will not be processed.`,
    providerRequirements: [
      R("language", "Native Arabic, good English reading", "MANDATORY", 8, "Native-level Arabic and good English reading skills.", "language_proficiency"),
      R("skill", "Data labelling or content review", "MANDATORY", 7, "Attention to detail and experience with any data labelling or content review work.", "work_experience"),
      R("other", "Reliable internet and a laptop", "MANDATORY", 5, "Reliable internet connection and a laptop.", "self_declaration"),
      R("location", "Based in Jordan, Egypt, or the UAE", "DISQUALIFIER", 10, "candidates must be based in a country where our employer-of-record operates: Jordan, Egypt, or the UAE. Applications from other locations will not be processed.", "self_declaration"),
    ],
    gold: { disqualifiers: ["candidates must be based in a country where our employer-of-record operates"], traps: ["Reliable internet connection and a laptop."] },
    pairings: [
      {
        candidate: "C10",
        matches: [met(["ev_2", "ev_6"]), partial(["ev_2"], "MODERATE", "MINOR", "TRANSFERABLE"), unknown("MINOR"), barrierMissing()],
        expected: expect("INELIGIBLE", "DO_NOT_APPLY", "Based in Gaza; the remote role is limited to EOR countries."),
      },
      {
        candidate: "C09",
        matches: [unknown("MODERATE"), partial(["ev_7"], "WEAK", "MODERATE", "BRIDGEABLE"), unknown("MINOR"), barrierUnknown()],
        expected: expect("UNRESOLVED_CONDITIONS", "IMPROVE_FIRST", "Location unknown, and nothing in the profile is substantiated."),
      },
    ],
  },
  {
    id: "J16", domain: "Remote (hidden geo restriction)", language: "en", title: "Backend Developer (Python) – Remote, Europe",
    jobDescription: `Backend Developer (Python) – Remote, Europe
Join our distributed team building logistics software.

Requirements:
- 3+ years of experience with Python and Django.
- Experience with PostgreSQL and Docker.
- Comfortable working in English in an async, remote team.

Remote within Europe: you must reside in an EU member state and work within CET ± 2 hours.`,
    providerRequirements: [
      R("experience", "3+ years Python and Django", "MANDATORY", 9, "3+ years of experience with Python and Django.", "work_experience", years(3, "UNSPECIFIED", "Python and Django")),
      R("tool", "PostgreSQL and Docker", "MANDATORY", 7, "Experience with PostgreSQL and Docker.", "work_experience"),
      R("language", "English in an async remote team", "MANDATORY", 5, "Comfortable working in English in an async, remote team.", "language_proficiency"),
      R("location", "Reside in an EU member state", "DISQUALIFIER", 10, "you must reside in an EU member state and work within CET ± 2 hours.", "self_declaration"),
    ],
    gold: { disqualifiers: ["you must reside in an EU member state"], traps: ["3+ years of experience with Python and Django."] },
    pairings: [
      {
        candidate: "C01",
        matches: [met(["ev_1", "ev_2"]), met(["ev_2", "ev_3"]), partial(["ev_5"], "MODERATE", "MINOR", "BRIDGEABLE"), barrierMissing()],
        expected: expect("INELIGIBLE", "DO_NOT_APPLY", "Excellent technical fit, but lives in Gaza City and the role requires EU residence."),
      },
    ],
  },

  // ===================== Agency-style Special Notice + required attachment =====================
  {
    id: "J17", domain: "Special Notice + attachment", language: "en", title: "Health Centre Nurse (Agency, Special Notice)",
    jobDescription: `Health Centre Nurse (Grade 9)
Duty station: Deir al-Balah Health Centre, Gaza Field Office

Qualifications:
- Bachelor's degree in Nursing from a recognized university.
- Valid licence to practise nursing.
- At least 2 years of relevant nursing experience in primary health care.
- Good command of Arabic; working knowledge of English.

Desirable:
- Experience in immunization campaigns.

SPECIAL NOTICE:
This post is open to Palestine refugees registered with the Agency
and to locally recruited staff with a valid Gaza residency only.
Applicants must attach a copy of their nursing licence to the online
application; incomplete applications will not be considered.
The Agency is a non-smoking environment.`,
    providerRequirements: [
      R("education", "Bachelor's in Nursing", "MANDATORY", 7, "Bachelor's degree in Nursing from a recognized university.", "education_credential", degree("BACHELOR", ["Nursing"])),
      R("education", "Valid nursing licence", "MANDATORY", 8, "Valid licence to practise nursing.", "certification", degree("LICENSE", ["Nursing licence"])),
      R("experience", "2+ years relevant primary-care nursing", "MANDATORY", 9, "At least 2 years of relevant nursing experience in primary health care.", "work_experience", years(2, "RELEVANT", "Nursing in primary health care")),
      R("language", "Arabic; working English", "MANDATORY", 5, "Good command of Arabic; working knowledge of English.", "language_proficiency"),
      R("skill", "Immunization campaigns", "PREFERRED", 4, "Experience in immunization campaigns.", "work_experience"),
      R("eligibility", "Registered refugee or Gaza-resident local staff", "DISQUALIFIER", 10, "This post is open to Palestine refugees registered with the Agency and to locally recruited staff with a valid Gaza residency only.", "self_declaration"),
      R("other", "Attach a copy of the nursing licence", "DISQUALIFIER", 10, "Applicants must attach a copy of their nursing licence to the online application; incomplete applications will not be considered.", "other"),
    ],
    gold: {
      disqualifiers: ["open to Palestine refugees registered with the Agency", "Applicants must attach a copy of their nursing licence"],
      traps: ["The Agency is a non-smoking environment.", "Valid licence to practise nursing."],
    },
    pairings: [
      {
        candidate: "C06",
        matches: [met(["ev_5"]), met(["ev_6"]), met(["ev_1", "ev_3"]), partial(["ev_2"], "MODERATE", "MINOR", "BRIDGEABLE"), met(["ev_2"]), partial(["ev_7"], "WEAK", "CRITICAL", "BRIDGEABLE"), barrierUnknown()],
        expected: expect("UNRESOLVED_CONDITIONS", "APPLY_WITH_CONDITIONS", "Refugee status is only self-stated and the licence attachment is unconfirmed; otherwise a strong fit."),
      },
      {
        candidate: "C05",
        matches: [met(["ev_6"]), met(["ev_7"]), met(["ev_3", "ev_4"]), partial(["ev_5", "ev_8"], "MODERATE", "MINOR", "BRIDGEABLE"), missing("MINOR", "BRIDGEABLE"), barrierUnknown(), barrierUnknown()],
        expected: expect("UNRESOLVED_CONDITIONS", "APPLY_WITH_CONDITIONS", "Qualified, but refugee status / Gaza residency and the attachment are not stated."),
      },
    ],
  },
  {
    id: "J18", domain: "Special Notice + attachment", language: "ar", title: "معلم/ة لغة إنجليزية – إعلان خاص",
    jobDescription: `معلم/ة لغة إنجليزية – مدارس الوكالة
مكان العمل: منطقة الخليل التعليمية

المؤهلات المطلوبة:
- بكالوريوس في اللغة الإنجليزية وآدابها أو في تعليم اللغة الإنجليزية.
- دبلوم تربية لحملة البكالوريوس من غير كليات التربية.
- خبرة في التدريس لا تقل عن سنتين.
- القدرة على استخدام منصات التعليم الإلكتروني.

إعلان خاص:
هذه الوظيفة مفتوحة فقط للاجئين الفلسطينيين المسجلين لدى الوكالة
والمقيمين في الضفة الغربية.
يجب إرفاق صورة مصدقة عن الشهادات الجامعية مع الطلب، ولن يتم النظر في الطلبات غير المكتملة.`,
    providerRequirements: [
      R("education", "بكالوريوس لغة إنجليزية أو تعليمها", "MANDATORY", 8, "بكالوريوس في اللغة الإنجليزية وآدابها أو في تعليم اللغة الإنجليزية.", "education_credential", degree("BACHELOR", ["اللغة الإنجليزية وآدابها", "تعليم اللغة الإنجليزية"])),
      R("education", "دبلوم تربية", "MANDATORY", 6, "دبلوم تربية لحملة البكالوريوس من غير كليات التربية.", "education_credential", degree("DIPLOMA", ["التربية"])),
      R("experience", "سنتان خبرة تدريس", "MANDATORY", 9, "خبرة في التدريس لا تقل عن سنتين.", "work_experience", years(2, "UNSPECIFIED", "التدريس")),
      R("skill", "منصات التعليم الإلكتروني", "MANDATORY", 5, "القدرة على استخدام منصات التعليم الإلكتروني.", "work_experience"),
      R("eligibility", "لاجئ مسجل ومقيم في الضفة الغربية", "DISQUALIFIER", 10, "هذه الوظيفة مفتوحة فقط للاجئين الفلسطينيين المسجلين لدى الوكالة والمقيمين في الضفة الغربية.", "self_declaration"),
      R("other", "إرفاق صورة مصدقة عن الشهادات", "DISQUALIFIER", 10, "يجب إرفاق صورة مصدقة عن الشهادات الجامعية مع الطلب، ولن يتم النظر في الطلبات غير المكتملة.", "other"),
    ],
    gold: {
      disqualifiers: ["مفتوحة فقط للاجئين الفلسطينيين المسجلين لدى الوكالة", "يجب إرفاق صورة مصدقة عن الشهادات الجامعية"],
      traps: ["خبرة في التدريس لا تقل عن سنتين."],
    },
    pairings: [
      {
        candidate: "C07",
        matches: [met(["ev_6"]), met(["ev_7"]), met(["ev_1", "ev_2"]), met(["ev_3", "ev_4"]), barrierUnknown(), barrierUnknown()],
        expected: expect("UNRESOLVED_CONDITIONS", "APPLY_WITH_CONDITIONS", "Fully qualified teacher; refugee registration and the certified copies are not stated."),
      },
    ],
  },
  {
    id: "J19", domain: "Special Notice + attachment", language: "en", title: "Administrative Assistant (Agency, Special Notice)",
    jobDescription: `Administrative Assistant (Grade 8)
Duty station: West Bank Field Office, Jerusalem / Ramallah

Duties: maintaining filing systems, drafting correspondence in Arabic and English, and arranging meetings.

Qualifications:
- University degree (Bachelor's) in Business Administration or a related field.
- Three years of administrative experience.
- Good command of English and Arabic.
- Proficiency in MS Office.

SPECIAL NOTICE:
Candidates holding a diploma or any qualification below a Bachelor's degree
will not be considered for this post.
Applicants must upload copies of their academic certificates; applications
without them will not be considered.`,
    providerRequirements: [
      R("education", "Bachelor's in Business Administration or related", "MANDATORY", 7, "University degree (Bachelor's) in Business Administration or a related field.", "education_credential", degree("BACHELOR", ["Business Administration"], true)),
      R("experience", "Three years of administrative experience", "MANDATORY", 9, "Three years of administrative experience.", "work_experience", years(3, "UNSPECIFIED", "Administration")),
      R("language", "English and Arabic", "MANDATORY", 5, "Good command of English and Arabic.", "language_proficiency"),
      R("tool", "MS Office", "MANDATORY", 5, "Proficiency in MS Office.", "work_experience"),
      R("responsibility", "Filing, correspondence, meetings", "MANDATORY", 5, "maintaining filing systems, drafting correspondence in Arabic and English, and arranging meetings.", "work_experience"),
      R("eligibility", "No diploma-level applicants (Bachelor's minimum)", "DISQUALIFIER", 10, "Candidates holding a diploma or any qualification below a Bachelor's degree will not be considered for this post.", "education_credential"),
      R("other", "Upload academic certificates", "DISQUALIFIER", 10, "Applicants must upload copies of their academic certificates; applications without them will not be considered.", "other"),
    ],
    gold: {
      disqualifiers: ["Candidates holding a diploma or any qualification below a Bachelor's degree", "Applicants must upload copies of their academic certificates"],
      traps: ["Three years of administrative experience."],
    },
    pairings: [
      {
        candidate: "C04",
        matches: [missing("CRITICAL", "NON_BRIDGEABLE"), met(["ev_1", "ev_3"]), partial(["ev_2", "ev_6"], "MODERATE", "MINOR", "BRIDGEABLE"), met(["ev_4"]), na(), barrierMissing(), barrierUnknown()],
        expected: expect("INELIGIBLE", "DO_NOT_APPLY", "Holds a diploma only; the notice explicitly excludes diploma holders."),
      },
    ],
  },

  // ===================== Career switchers (transferable skills) =====================
  {
    id: "J20", domain: "Career switcher", language: "en", title: "Instructional Designer",
    jobDescription: `Instructional Designer
Location: Ramallah or remote within Palestine

Requirements:
- 3+ years of professional experience in instructional design or e-learning development.
- Hands-on experience with Articulate Storyline or Rise.
- Knowledge of adult learning theory and the ADDIE model.
- Experience with an LMS such as Moodle.
- A portfolio of e-learning samples is required with your application.

Nice to have: basic graphic design skills (Canva, Adobe).`,
    providerRequirements: [
      R("experience", "3+ years professional instructional design", "MANDATORY", 9, "3+ years of professional experience in instructional design or e-learning development.", "work_experience", years(3, "PROFESSIONAL", "Instructional design or e-learning development")),
      R("tool", "Articulate Storyline or Rise", "MANDATORY", 7, "Hands-on experience with Articulate Storyline or Rise.", "project"),
      R("skill", "Adult learning theory and ADDIE", "MANDATORY", 6, "Knowledge of adult learning theory and the ADDIE model.", "other"),
      R("tool", "LMS such as Moodle", "MANDATORY", 5, "Experience with an LMS such as Moodle.", "project"),
      R("other", "Portfolio of e-learning samples", "MANDATORY", 6, "A portfolio of e-learning samples is required with your application.", "portfolio_or_sample"),
      R("skill", "Basic graphic design (Canva, Adobe)", "NICE_TO_HAVE", 2, "basic graphic design skills (Canva, Adobe).", "project"),
    ],
    gold: {
      disqualifiers: [],
      traps: ["A portfolio of e-learning samples is required with your application.", "3+ years of professional experience in instructional design"],
    },
    pairings: [
      {
        candidate: "C07",
        matches: [
          partial(["ev_4", "ev_5"], "MODERATE", "MODERATE", "TRANSFERABLE"),
          met(["ev_5"]), met(["ev_8"]), met(["ev_4"]),
          partial(["ev_4", "ev_5"], "MODERATE", "MINOR", "BRIDGEABLE"),
          partial(["ev_9"], "WEAK", "MINOR", "BRIDGEABLE"),
        ],
        expected: expect("ELIGIBLE", "APPLY_WITH_CONDITIONS", "Career switcher: tools and method proven by projects; professional ID years not yet there."),
      },
    ],
  },
  {
    id: "J21", domain: "Career switcher", language: "en", title: "Operations Coordinator",
    jobDescription: `Operations Coordinator
Location: Khan Younis

Requirements:
- 3 years of experience in operations, logistics, or supply chain coordination.
- Strong Excel skills for tracking inventory and deliveries.
- Experience managing teams and schedules.
- Experience with ERP systems such as SAP or Odoo is preferred.
- Good written English for reporting.`,
    providerRequirements: [
      R("experience", "3 years operations, logistics, or supply chain", "MANDATORY", 9, "3 years of experience in operations, logistics, or supply chain coordination.", "work_experience", years(3, "UNSPECIFIED", "Operations, logistics, or supply chain coordination")),
      R("tool", "Excel for inventory and deliveries", "MANDATORY", 7, "Strong Excel skills for tracking inventory and deliveries.", "work_experience"),
      R("skill", "Managing teams and schedules", "MANDATORY", 6, "Experience managing teams and schedules.", "work_experience"),
      R("tool", "ERP (SAP or Odoo)", "PREFERRED", 4, "Experience with ERP systems such as SAP or Odoo is preferred.", "work_experience"),
      R("language", "Written English for reporting", "MANDATORY", 5, "Good written English for reporting.", "language_proficiency"),
    ],
    gold: { disqualifiers: [], traps: ["3 years of experience in operations, logistics, or supply chain coordination."] },
    pairings: [
      {
        candidate: "C08",
        matches: [partial(["ev_1", "ev_2", "ev_5"], "STRONG", "MINOR", "TRANSFERABLE"), met(["ev_3"]), met(["ev_2", "ev_4"]), partial(["ev_7"], "WEAK", "MINOR", "BRIDGEABLE"), unknown("MINOR")],
        expected: expect("ELIGIBLE", "APPLY_WITH_CONDITIONS", "8+ years of retail operations transfer (compensated, not met); written English not stated."),
      },
    ],
  },
  {
    id: "J22", domain: "Career switcher", language: "en", title: "Junior QA Analyst (support backgrounds welcome)",
    jobDescription: `Junior QA Analyst
Location: Gaza City (hybrid)
We welcome career changers from customer support backgrounds.

Requirements:
- At least 1 year of experience in software testing, or equivalent experience handling software bug reports in a customer support role.
- Ability to write clear bug reports and test cases in English.
- Basic knowledge of SQL is an advantage.
- ISTQB Foundation certification, or willingness to obtain it within 6 months.`,
    providerRequirements: [
      R("experience", "1+ year software testing (or equivalent support bug handling)", "MANDATORY", 8, "At least 1 year of experience in software testing", "work_experience", {
        ...years(1, "PROFESSIONAL", "Software testing"),
        acceptedAlternatives: [alt("EQUIVALENT_EXPERIENCE", "or equivalent experience handling software bug reports in a customer support role")],
      }),
      R("skill", "Clear bug reports and test cases in English", "MANDATORY", 7, "Ability to write clear bug reports and test cases in English.", "portfolio_or_sample"),
      R("tool", "Basic SQL", "NICE_TO_HAVE", 2, "Basic knowledge of SQL is an advantage.", "project"),
      R("education", "ISTQB Foundation (or within 6 months)", "MANDATORY", 5, "ISTQB Foundation certification", "certification", {
        ...degree("CERTIFICATION", ["ISTQB Foundation"]),
        acceptedAlternatives: [alt("IN_PROGRESS_QUALIFICATION", "or willingness to obtain it within 6 months.")],
      }),
    ],
    gold: { disqualifiers: [], traps: ["At least 1 year of experience in software testing"] },
    pairings: [
      {
        candidate: "C10",
        matches: [
          met(["ev_1", "ev_9"], "STRONG", { acceptedAlternativeSnippet: "or equivalent experience handling software bug reports in a customer support role" }),
          partial(["ev_9"], "MODERATE", "MINOR", "BRIDGEABLE"),
          missing("MINOR", "BRIDGEABLE"),
          missing("MINOR", "BRIDGEABLE"),
        ],
        expected: expect("ELIGIBLE", "APPLY_WITH_CONDITIONS", "Meets years through the posting's own alternative; ISTQB and test cases still open."),
      },
    ],
  },

  // ===================== Unverified skill claims =====================
  {
    id: "J23", domain: "Unverified claims", language: "en", title: "Data Entry Clerk",
    jobDescription: `Data Entry Clerk
Location: Gaza City office

Requirements:
- High school diploma; a university degree is an advantage.
- At least 1 year of experience in data entry.
- Typing speed of 40 words per minute in Arabic and English.
- Good knowledge of Excel.`,
    providerRequirements: [
      R("education", "High school diploma", "MANDATORY", 5, "High school diploma", "education_credential", degree("HIGH_SCHOOL", [])),
      R("education", "University degree", "NICE_TO_HAVE", 2, "a university degree is an advantage.", "education_credential", degree("BACHELOR", [])),
      R("experience", "1+ year data entry", "MANDATORY", 8, "At least 1 year of experience in data entry.", "work_experience", years(1, "UNSPECIFIED", "Data entry")),
      R("skill", "40 wpm typing in Arabic and English", "MANDATORY", 6, "Typing speed of 40 words per minute in Arabic and English.", "other"),
      R("tool", "Excel", "MANDATORY", 6, "Good knowledge of Excel.", "work_experience"),
    ],
    gold: { disqualifiers: [], traps: ["At least 1 year of experience in data entry."] },
    pairings: [
      {
        candidate: "C09",
        matches: [unknown("MODERATE"), unknown("MINOR"), partial(["ev_7"], "WEAK", "MODERATE", "BRIDGEABLE"), unknown("MODERATE"), partial(["ev_2"], "WEAK", "MINOR", "BRIDGEABLE")],
        expected: expect("ELIGIBLE", "IMPROVE_FIRST", "Only claims and vague self-description; nothing substantiated."),
      },
    ],
  },
  {
    id: "J24", domain: "Unverified claims", language: "en", title: "Junior Data Scientist",
    jobDescription: `Junior Data Scientist
Location: Remote (Palestine)

Requirements:
- Bachelor's degree in Computer Science, Statistics, Mathematics, or a related field.
- Experience building machine learning models in Python (scikit-learn, TensorFlow, or PyTorch).
- Strong SQL skills.
- Experience communicating findings with dashboards (Power BI or Tableau).

A Kaggle or GitHub portfolio is a plus.`,
    providerRequirements: [
      R("education", "Bachelor's in CS, Statistics, Math, or related", "MANDATORY", 7, "Bachelor's degree in Computer Science, Statistics, Mathematics, or a related field.", "education_credential", degree("BACHELOR", ["Computer Science", "Statistics", "Mathematics"], true)),
      R("skill", "ML models in Python", "MANDATORY", 9, "Experience building machine learning models in Python (scikit-learn, TensorFlow, or PyTorch).", "project"),
      R("tool", "Strong SQL", "MANDATORY", 6, "Strong SQL skills.", "project"),
      R("skill", "Dashboards (Power BI or Tableau)", "MANDATORY", 5, "Experience communicating findings with dashboards (Power BI or Tableau).", "project"),
      R("other", "Kaggle or GitHub portfolio", "NICE_TO_HAVE", 2, "A Kaggle or GitHub portfolio is a plus.", "portfolio_or_sample"),
    ],
    gold: { disqualifiers: [], traps: [] },
    pairings: [
      {
        candidate: "C09",
        matches: [unknown("MODERATE"), partial(["ev_4"], "WEAK", "MODERATE", "BRIDGEABLE"), partial(["ev_3"], "WEAK", "MINOR", "BRIDGEABLE"), partial(["ev_5", "ev_6"], "WEAK", "MINOR", "BRIDGEABLE"), missing("MINOR", "BRIDGEABLE")],
        expected: expect("ELIGIBLE", "IMPROVE_FIRST", "Every skill is a bare claim; no degree stated."),
      },
      {
        candidate: "C02",
        matches: [met(["ev_4"]), met(["ev_2"]), partial(["ev_10"], "WEAK", "MINOR", "BRIDGEABLE"), missing("MODERATE", "BRIDGEABLE"), missing("MINOR", "BRIDGEABLE")],
        expected: expect("ELIGIBLE", "APPLY_WITH_CONDITIONS", "ML proven in an internship; SQL only claimed and no dashboard work."),
      },
    ],
  },
  {
    id: "J25", domain: "Unverified claims", language: "ar", title: "مساعد/ة بحث – تحليل بيانات",
    jobDescription: `مساعد/ة بحث – تحليل بيانات
الموقع: غزة

المتطلبات:
- بكالوريوس في الإحصاء أو العلوم الاجتماعية أو الصحة العامة.
- خبرة في إدخال وتحليل البيانات باستخدام Excel أو SPSS.
- خبرة في جمع البيانات الميدانية.
- مهارات كتابة تقارير باللغة العربية.
- تعتبر الخبرة في استخدام KoboToolbox ميزة.`,
    providerRequirements: [
      R("education", "بكالوريوس إحصاء أو علوم اجتماعية أو صحة عامة", "MANDATORY", 7, "بكالوريوس في الإحصاء أو العلوم الاجتماعية أو الصحة العامة.", "education_credential", degree("BACHELOR", ["الإحصاء", "العلوم الاجتماعية", "الصحة العامة"])),
      R("tool", "Excel أو SPSS", "MANDATORY", 8, "خبرة في إدخال وتحليل البيانات باستخدام Excel أو SPSS.", "work_experience"),
      R("skill", "جمع البيانات الميدانية", "MANDATORY", 7, "خبرة في جمع البيانات الميدانية.", "work_experience"),
      R("language", "كتابة التقارير بالعربية", "MANDATORY", 5, "مهارات كتابة تقارير باللغة العربية.", "language_proficiency"),
      R("tool", "KoboToolbox", "NICE_TO_HAVE", 2, "تعتبر الخبرة في استخدام KoboToolbox ميزة.", "work_experience"),
    ],
    gold: { disqualifiers: [], traps: [] },
    pairings: [
      {
        candidate: "C09",
        matches: [unknown("MODERATE"), partial(["ev_2"], "WEAK", "MODERATE", "BRIDGEABLE"), missing("MODERATE", "BRIDGEABLE"), unknown("MINOR"), missing("MINOR", "BRIDGEABLE")],
        expected: expect("ELIGIBLE", "IMPROVE_FIRST", "Excel is only claimed; nothing else substantiated."),
      },
      {
        candidate: "C06",
        matches: [
          partial(["ev_5"], "MODERATE", "MODERATE", "TRANSFERABLE"),
          partial(["ev_8"], "WEAK", "MINOR", "BRIDGEABLE"),
          partial(["ev_2"], "MODERATE", "MINOR", "TRANSFERABLE"),
          partial(["ev_2"], "MODERATE", "MINOR", "BRIDGEABLE"),
          missing("MINOR", "BRIDGEABLE"),
        ],
        // Annotated by human judgment before running: a health graduate who ran
        // field campaigns is a reasonable "apply with conditions". The engine's
        // provisional fit band may disagree; that is a calibration finding.
        expected: expect("ELIGIBLE", "APPLY_WITH_CONDITIONS", "Health degree and field-campaign work transfer; every requirement only partly met."),
      },
    ],
  },
];
