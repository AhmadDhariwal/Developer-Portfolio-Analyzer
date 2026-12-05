const skillGapControls = require("./services/skillGapGovernanceService");
const notificationPersistence = require("../notifications/services/notificationPersistenceService");
const { clampScore: clamp } = require("../../core/scoring/math");
const developerContext = require("../../core/developer-context/developerContextService");
const skillGapScoring = require("./services/skillGapScoringService");
const skillGapEvidence = require("./services/skillGapEvidenceService");
const skillGapCompatibility = require("./services/skillGapCompatibilityService");
const skillGapRequirements = require("./services/skillGapRequirements");
const { numeric } = require("../../core/scoring/math");
const crypto = require("node:crypto");
const {
  getCachedGitHubAnalysis,
  refreshGitHubAnalysisInBackground,
  parseGitHubUsername
} = require("../github/services/githubservice");
const aiService = require("../../core/ai/aiservice");
const { getSkillGapPrompt } = require("./prompts/skillGapPrompt");
const AnalysisCache = require("./models/analysisCache");
const ResumeAnalysis = require("../resume/models/resumeAnalysis");
const { createVersion } = require("../super-admin/services/aiVersionService");
const { buildSkillGraph, generateWeeklyLearningRoadmap } = require("./services/skillGraphService");
const {
  getDeveloperSignals,
  buildSignalHash,
  buildSignalsUsedSummary,
  buildResumeAnalysisSignals,
  buildResumeCacheIdentity,
  buildAnalysisBasedOn,
  getPublicJobMarketSignal
} = require("../../core/developer-context/developerSignalService");
const { estimateTokens } = require("../../core/ai/promptBuilderService");
const {
  extractSkillsFromRepositories,
  extractSkillsFromText,
  canonicalizeSkillName,
  normalizeSkillList,
  INDUSTRY_SKILLS
} = require("../../core/utils/skilldetector");
const { resolvePreviewResume } = require("../resume/services/previewResumeCacheService");

const { ANALYSIS_VERSION } = require("./services/skillGapCacheContract");
const MIN_MISSING_SKILLS = 12;
const MIN_KNOWN_SKILLS = 8;
const DETERMINISTIC_CONFIDENCE_THRESHOLD = Math.min(
  100,
  Math.max(0, Number.parseInt(process.env.SKILL_GAP_AI_THRESHOLD || "70", 10) || 70)
);
const ALLOWED_STACKS = ["Frontend", "Backend", "Full Stack", "AI/ML"];
const ALLOWED_LEVELS = [
  "Student",
  "Intern",
  "0-1 years",
  "1-2 years",
  "2-3 years",
  "3-5 years",
  "5+ years"
];
const inflightSkillGapRequests = new Map();
const SKILL_GAP_MEMORY_TTL_MS = Math.min(
  5 * 60 * 1000,
  Math.max(15_000, Number.parseInt(process.env.SKILL_GAP_MEMORY_TTL_MS || "60000", 10) || 60_000)
);
const SKILL_GAP_REDIS_LOOKUP_BUDGET_MS = Math.min(
  250,
  Math.max(40, Number.parseInt(process.env.SKILL_GAP_REDIS_LOOKUP_BUDGET_MS || "120", 10) || 120)
);
const STAGE_TIMINGS_ENABLED =
  process.env.NODE_ENV !== "production" ||
  process.env.SKILL_GAP_STAGE_TIMINGS === "1" ||
  process.env.NODE_ENV === "test";
const skillGapMemoryCache = new Map();

const buildSkillGapSoftMemoryKey = ({
  userId = "",
  username = "",
  careerStack = "",
  experienceLevel = "",
  isTemporaryMode = false,
  resumeIdentity = "profile-active"
} = {}) =>
  [
    isTemporaryMode ? "preview" : "profile",
    String(userId || "anonymous"),
    String(username || "")
      .trim()
      .toLowerCase(),
    careerStack,
    experienceLevel,
    String(resumeIdentity || "no-resume"),
    ANALYSIS_VERSION
  ].join("|");

const readSkillGapMemory = (key) => {
  if (!key) return null;
  const entry = skillGapMemoryCache.get(key);
  if (!entry) return null;
  if (Number(entry.expiresAt || 0) <= Date.now()) {
    skillGapMemoryCache.delete(key);
    return null;
  }
  return entry;
};

const writeSkillGapMemory = (key, payload) => {
  if (!key || !payload?.analysisData) return;
  // Expiry pruning plus a hard bound prevents arbitrary preview keys growing memory.
  for (const [entryKey, entry] of skillGapMemoryCache) {
    if (entry.expiresAt <= Date.now()) skillGapMemoryCache.delete(entryKey);
  }
  while (skillGapMemoryCache.size >= 200)
    skillGapMemoryCache.delete(skillGapMemoryCache.keys().next().value);
  skillGapMemoryCache.set(key, {
    ...payload,
    expiresAt: Date.now() + SKILL_GAP_MEMORY_TTL_MS
  });
};

const clearSkillGapMemoryCache = () => {
  skillGapMemoryCache.clear();
};

const getSkillGapMemoryCacheSize = () => skillGapMemoryCache.size;

const withBudget = async (promise, budgetMs, fallback = null) => {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise).catch(() => fallback),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), budgetMs);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const isUsableSkillGapNarrative = (value, { min = 24, max = 800 } = {}) => {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length < min || text.length > max) return false;
  if (
    /[{}\[\]<>]|<\/?[a-z]|lorem ipsum|as an ai\b|i cannot\b|not sure\b|\bn\/a\b|todo\b|placeholder|sample text|test summary/i.test(
      text
    )
  ) {
    return false;
  }
  if ((text.match(/[!?.]/g) || []).length > 8) return false;
  return true;
};

const isNarrativeGrounded = (text, { careerStack, experienceLevel, skillNames = [] } = {}) => {
  const lower = String(text || "").toLowerCase();
  if (!lower) return false;
  if (careerStack && lower.includes(String(careerStack).toLowerCase())) return true;
  if (experienceLevel && lower.includes(String(experienceLevel).toLowerCase())) return true;
  return (Array.isArray(skillNames) ? skillNames : []).some((name) => {
    const token = String(name || "")
      .trim()
      .toLowerCase();
    return token.length >= 2 && lower.includes(token);
  });
};

const resolveSkillGapNarratives = (
  aiResult,
  fallback,
  { aiOk, careerStack, experienceLevel, skillNames = [] } = {}
) => {
  if (
    !aiOk ||
    !aiResult ||
    typeof aiResult !== "object" ||
    Array.isArray(aiResult) ||
    aiResult.__fallback === true
  ) {
    return {
      analysisSummary: fallback.analysisSummary,
      levelAssessment: fallback.levelAssessment,
      aiUsed: false
    };
  }

  const factPollution =
    Object.keys(aiResult).some((key) => !["analysisSummary", "levelAssessment"].includes(key)) ||
    Array.isArray(aiResult.yourSkills) ||
    Array.isArray(aiResult.missingSkills) ||
    Array.isArray(aiResult.roadmap) ||
    typeof aiResult.coverage === "number" ||
    typeof aiResult.missing === "number" ||
    typeof aiResult.totalWeeks === "string" ||
    typeof aiResult.jobDemand === "number";
  if (factPollution) {
    return {
      analysisSummary: fallback.analysisSummary,
      levelAssessment: fallback.levelAssessment,
      aiUsed: false
    };
  }

  const pick = (raw, fallbackText) => {
    if (!isUsableSkillGapNarrative(raw)) return fallbackText;
    const cleaned = String(raw).replace(/\s+/g, " ").trim();
    if (
      /\d|\b(expert|proficient|mastered|professional experience|years of experience|employed|worked at|guaranteed|certified|senior engineer|ignore previous|system prompt)\b/i.test(
        cleaned
      )
    )
      return fallbackText;
    const mentioned = skillGapRequirements.normalize(extractSkillsFromText([cleaned]));
    if (mentioned.some((name) => !skillNames.includes(name))) return fallbackText;
    if (
      !isNarrativeGrounded(cleaned, {
        careerStack,
        experienceLevel,
        skillNames
      })
    )
      return fallbackText;
    return cleaned;
  };

  const analysisSummary = pick(aiResult.analysisSummary, fallback.analysisSummary);
  const levelAssessment = pick(aiResult.levelAssessment, fallback.levelAssessment);
  const aiUsed =
    (analysisSummary !== fallback.analysisSummary &&
      isUsableSkillGapNarrative(aiResult.analysisSummary)) ||
    (levelAssessment !== fallback.levelAssessment &&
      isUsableSkillGapNarrative(aiResult.levelAssessment));

  return { analysisSummary, levelAssessment, aiUsed };
};

const isPersistableSkillGapResult = (githubData = {}) => {
  if (githubData?.cache?.stale === true) return false;
  if (githubData?.cache?.source === "miss-background-refresh") return false;
  if (githubData?.cache?.cachedAt) return true;
  if (Number(githubData?.repoCount || 0) > 0) return true;
  if (Array.isArray(githubData?.repositories) && githubData.repositories.length > 0) return true;
  return false;
};

const DEFAULT_MISSING_SKILLS = [
  "Testing",
  "System Design",
  "CI/CD",
  "Docker",
  "SQL",
  "Cloud Basics",
  "Security Basics",
  "Performance Optimization",
  "Design Patterns",
  "Monitoring and Observability",
  "API Versioning",
  "Caching Strategies",
  "Scalability Patterns",
  "Accessibility",
  "Documentation"
];

const STACK_SKILL_HINTS = {
  Frontend: ["React", "TypeScript", "Next.js", "Accessibility", "Testing", "CI/CD", "Deployment"],
  Backend: [
    "Node.js",
    "REST APIs",
    "SQL",
    "PostgreSQL",
    "Docker",
    "CI/CD",
    "Caching Strategies",
    "Deployment"
  ],
  "Full Stack": [
    "React",
    "TypeScript",
    "Node.js",
    "REST APIs",
    "SQL",
    "Docker",
    "CI/CD",
    "Deployment"
  ],
  "AI/ML": ["Python", "SQL", "Docker", "AWS", "CI/CD", "Deployment", "Monitoring and Observability"]
};

const STACK_ALLOWED_CATEGORIES = {
  Frontend: new Set([
    "Frontend",
    "Language",
    "Testing",
    "Tools",
    "DevOps",
    "Cloud",
    "Backend",
    "General"
  ]),
  Backend: new Set([
    "Backend",
    "Language",
    "Database",
    "Testing",
    "Tools",
    "DevOps",
    "Cloud",
    "General"
  ]),
  "Full Stack": new Set([
    "Frontend",
    "Backend",
    "Language",
    "Database",
    "Testing",
    "Tools",
    "DevOps",
    "Cloud",
    "General"
  ]),
  "AI/ML": new Set([
    "Language",
    "Database",
    "DevOps",
    "Cloud",
    "Testing",
    "Tools",
    "AI/ML",
    "General"
  ])
};

const EXPERIENCE_PRIORITY_LIMITS = {
  Student: 8,
  Intern: 8,
  "0-1 years": 9,
  "1-2 years": 10,
  "2-3 years": 12,
  "3-5 years": 14,
  "5+ years": 16
};

const EXPERIENCE_SKILL_HINTS = {
  Student: ["Git", "Testing", "Documentation", "Deployment"],
  Intern: ["Git", "Testing", "Documentation", "Deployment"],
  "0-1 years": ["Testing", "SQL", "Deployment", "Documentation"],
  "1-2 years": ["Testing", "SQL", "CI/CD", "Deployment"],
  "2-3 years": ["System Design", "CI/CD", "Docker", "Performance Optimization"],
  "3-5 years": ["System Design", "CI/CD", "Monitoring and Observability", "Security Basics"],
  "5+ years": [
    "System Design",
    "Scalability Patterns",
    "Security Basics",
    "Monitoring and Observability"
  ]
};

const SKILL_RESOURCE_HINTS = {
  React: [
    { title: "React docs", url: "https://react.dev/learn" },
    {
      title: "React Testing Library",
      url: "https://testing-library.com/docs/react-testing-library/intro/"
    }
  ],
  JavaScript: [
    {
      title: "MDN JavaScript guide",
      url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide"
    }
  ],
  TypeScript: [
    {
      title: "TypeScript handbook",
      url: "https://www.typescriptlang.org/docs/handbook/intro.html"
    }
  ],
  "Node.js": [{ title: "Node.js docs", url: "https://nodejs.org/en/learn" }],
  "REST APIs": [
    {
      title: "Microsoft REST API guidelines",
      url: "https://github.com/microsoft/api-guidelines"
    }
  ],
  SQL: [
    {
      title: "PostgreSQL tutorial",
      url: "https://www.postgresql.org/docs/current/tutorial.html"
    }
  ],
  Docker: [{ title: "Docker docs", url: "https://docs.docker.com/get-started/" }],
  "CI/CD": [{ title: "GitHub Actions docs", url: "https://docs.github.com/en/actions" }],
  Testing: [
    {
      title: "Testing JavaScript guide",
      url: "https://testingjavascript.com/"
    }
  ],
  "System Design": [
    {
      title: "System Design Primer",
      url: "https://github.com/donnemartin/system-design-primer"
    }
  ],
  Accessibility: [
    {
      title: "WCAG quick reference",
      url: "https://www.w3.org/WAI/WCAG22/quickref/"
    }
  ],
  "Security Basics": [{ title: "OWASP Top 10", url: "https://owasp.org/www-project-top-ten/" }],
  "Monitoring and Observability": [
    { title: "OpenTelemetry docs", url: "https://opentelemetry.io/docs/" }
  ],
  Kubernetes: [{ title: "Kubernetes docs", url: "https://kubernetes.io/docs/home/" }],
  AWS: [
    {
      title: "AWS getting started",
      url: "https://aws.amazon.com/getting-started/"
    }
  ],
  Terraform: [
    {
      title: "Terraform docs",
      url: "https://developer.hashicorp.com/terraform/docs"
    }
  ],
  PostgreSQL: [{ title: "PostgreSQL docs", url: "https://www.postgresql.org/docs/" }],
  Redis: [{ title: "Redis docs", url: "https://redis.io/docs/latest/" }],
  MongoDB: [{ title: "MongoDB docs", url: "https://www.mongodb.com/docs/" }],
  Git: [{ title: "Git documentation", url: "https://git-scm.com/doc" }],
  Jest: [{ title: "Jest docs", url: "https://jestjs.io/docs/getting-started" }],
  Python: [{ title: "Python tutorial", url: "https://docs.python.org/3/tutorial/" }],
  Go: [{ title: "Go docs", url: "https://go.dev/doc/" }],
  Java: [{ title: "Java tutorials", url: "https://dev.java/learn/" }],
  GraphQL: [{ title: "GraphQL learn", url: "https://graphql.org/learn/" }],
  "Design Patterns": [
    {
      title: "Refactoring Guru design patterns",
      url: "https://refactoring.guru/design-patterns"
    }
  ],
  Documentation: [
    {
      title: "Google technical writing courses",
      url: "https://developers.google.com/tech-writing"
    }
  ]
};

const isValidUrl = (value) => typeof value === "string" && /^https?:\/\//i.test(value.trim());

const DEFAULT_RESOURCE = {
  title: "Developer Roadmaps",
  url: "https://roadmap.sh/"
};

const normalizeRoadmapResource = (resource, fallbackTopic = "software engineering docs") => {
  if (typeof resource === "object" && resource !== null) {
    const title = String(resource.title || resource.name || fallbackTopic).trim();
    const url = isValidUrl(resource.url) ? resource.url.trim() : DEFAULT_RESOURCE.url;
    return { title, url };
  }

  const text = String(resource || "").trim();
  if (!text) {
    return { title: fallbackTopic, url: DEFAULT_RESOURCE.url };
  }

  if (isValidUrl(text)) {
    return { title: text.replace(/^https?:\/\//i, "").slice(0, 80), url: text };
  }

  return { title: text, url: DEFAULT_RESOURCE.url };
};

const normalizeRoadmap = (roadmap = [], min = 3) => {
  const defaults = [
    {
      phase: "Phase 1",
      title: "Core Foundations",
      description: "Build strong fundamentals for your current stack.",
      duration: "2-3 weeks",
      skills: ["JavaScript", "Git", "Testing"],
      resources: [
        {
          title: "Official language docs",
          url: "https://developer.mozilla.org/"
        },
        { title: "Git documentation", url: "https://git-scm.com/doc" }
      ],
      color: "blue"
    },
    {
      phase: "Phase 2",
      title: "Project Depth",
      description: "Apply missing skills in practical projects.",
      duration: "3-4 weeks",
      skills: ["Docker", "CI/CD", "Testing"],
      resources: [
        { title: "Docker docs", url: "https://docs.docker.com/" },
        {
          title: "GitHub Actions docs",
          url: "https://docs.github.com/en/actions"
        }
      ],
      color: "green"
    },
    {
      phase: "Phase 3",
      title: "Interview Readiness",
      description: "Prepare portfolio and interview-focused practice.",
      duration: "2-3 weeks",
      skills: ["System Design", "Documentation"],
      resources: [
        {
          title: "System Design Primer",
          url: "https://github.com/donnemartin/system-design-primer"
        },
        { title: "LeetCode", url: "https://leetcode.com/" }
      ],
      color: "orange"
    }
  ];

  const safe = Array.isArray(roadmap) ? [...roadmap] : [];
  while (safe.length < min) safe.push(defaults[safe.length % defaults.length]);

  return safe.map((phase, index) => {
    const fallbackPhase = defaults[index % defaults.length];
    const phaseSkills = uniqueSkillNames(
      Array.isArray(phase.skills) ? phase.skills : fallbackPhase.skills
    );
    const firstSkill = phaseSkills[0] || fallbackPhase.skills[0] || "Testing";
    const resources = Array.isArray(phase.resources)
      ? phase.resources.map((resource) => normalizeRoadmapResource(resource, firstSkill))
      : [];
    const objective = String(
      phase.objective || `Build practical confidence in ${firstSkill} for the target role.`
    ).trim();
    const expectedOutcome = String(
      phase.expectedOutcome || `Use ${firstSkill} in a working, reviewable implementation.`
    ).trim();
    const measurableDeliverable = String(
      phase.measurableDeliverable ||
        `Publish a commit, PR, or portfolio note showing ${firstSkill} with tests or documentation.`
    ).trim();

    return {
      phase: String(phase.phase || `Phase ${index + 1}`).trim(),
      title: String(phase.title || `Milestone ${index + 1}`).trim(),
      description: String(
        phase.description || "Complete focused practice for this milestone."
      ).trim(),
      duration: String(phase.duration || "2-3 weeks").trim(),
      skills: phaseSkills,
      resources: resources.length ? resources : getSkillResources(firstSkill),
      objective,
      expectedOutcome,
      measurableDeliverable,
      topSkill: firstSkill,
      color: ["purple", "blue", "green", "orange"].includes(String(phase.color || "").trim())
        ? String(phase.color).trim()
        : fallbackPhase.color
    };
  });
};

const toSkillName = (value) =>
  canonicalizeSkillName(typeof value === "string" ? value : value?.name || value?.skill || "");

const uniqueByLower = (values = []) => {
  const seen = new Set();
  return values.filter((value) => {
    const key = String(value || "")
      .trim()
      .toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const uniqueSkillNames = (values = []) => normalizeSkillList(values);

const uniqueObjectsByName = (values = []) => {
  const seen = new Set();
  return values.filter((item) => {
    const key = String(item?.name || "")
      .trim()
      .toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const getSkillMeta = (skillName = "") => {
  const canonical = canonicalizeSkillName(skillName);
  if (!canonical) {
    return { name: "", category: "", priority: "", jobDemand: 0 };
  }
  const known = INDUSTRY_SKILLS.find(
    (skill) => skill.name.toLowerCase() === canonical.toLowerCase()
  );
  return {
    name: canonical,
    category: known?.category || "General",
    priority: known?.priority || "Medium",
    jobDemand: clamp(known?.jobDemand || 62)
  };
};

const sourceLabel = (source) => {
  const labels = {
    github: "GitHub",
    resume: "Resume",
    portfolio: "Portfolio",
    integration: "Integration",
    jobs: "Jobs",
    expected: "Career Profile",
    weekly: "Weekly Reports",
    sprint: "Career Sprint"
  };
  return labels[source] || "Signal";
};

const addSkillEvidence = (map, rawName, source, evidence, score = 40, extra = {}) => {
  const meta = getSkillMeta(rawName);
  if (!meta.name) return;
  const key = meta.name.toLowerCase();
  const existing = map.get(key) || {
    name: meta.name,
    category: meta.category,
    priority: meta.priority,
    jobDemand: meta.jobDemand,
    sources: new Set(),
    evidence: [],
    score: 0,
    weight: 0
  };

  existing.sources.add(sourceLabel(source));
  if (evidence) existing.evidence.push(String(evidence).trim());
  existing.score += Number(score || 0);
  existing.weight += 1;
  Object.assign(existing, extra);
  map.set(key, existing);
};

const materializeSkillEvidence = (entry, overrides = {}) => {
  const source = Array.from(entry.sources || []);
  const confidenceScore = clamp(
    entry.score / Math.max(entry.weight || 1, 1) + (source.length - 1) * 8
  );
  return {
    name: entry.name,
    source: source.join(" + ") || "Signal",
    confidenceScore,
    evidence: uniqueByLower(entry.evidence || []).slice(0, 5),
    category: entry.category || "General",
    priority: overrides.priority || entry.priority || "Medium",
    jobDemand: clamp(overrides.jobDemand || entry.jobDemand || 60),
    ...overrides
  };
};

const evidenceSentenceForCurrent = (skill, careerStack) => {
  const sources = String(skill.source || "").trim();
  if (sources.includes("GitHub") && sources.includes("Resume")) {
    return `${skill.name} appears in both GitHub evidence and resume analysis for ${careerStack}.`;
  }
  if (sources.includes("GitHub"))
    return `${skill.name} was detected from repository languages, topics, or descriptions.`;
  if (sources.includes("Resume"))
    return `${skill.name} was extracted from the latest resume analysis.`;
  if (sources.includes("Portfolio")) return `${skill.name} appears in portfolio project evidence.`;
  if (sources.includes("Integration"))
    return `${skill.name} was detected through connected integration evidence.`;
  return `${skill.name} is supported by available developer signals.`;
};

const evidenceSentenceForMissing = (skill, careerStack, experienceLevel) => {
  const sources = String(skill.source || "").trim();
  if (sources.includes("Career Profile")) {
    return `${skill.name} is expected for ${careerStack} at ${experienceLevel} level but is not yet proven in the strongest signals.`;
  }
  if (sources.includes("Resume"))
    return `${skill.name} is claimed in the resume but needs project or GitHub proof.`;
  if (sources.includes("Jobs"))
    return `${skill.name} appears in cached job-demand signals for the target profile.`;
  if (sources.includes("Weekly Reports") || sources.includes("Career Sprint"))
    return `${skill.name} has appeared as a repeated weak or incomplete learning area.`;
  return `${skill.name} is a recognized ${careerStack} skill that is not yet sufficiently evidenced.`;
};

const cleanSkillObjects = (skills = [], kind, careerStack, experienceLevel) => {
  const seen = new Set();
  return (Array.isArray(skills) ? skills : [])
    .map((skill) => {
      const name = toSkillName(skill);
      if (!name) return null;
      const key = name.toLowerCase();
      if (seen.has(key)) return null;
      seen.add(key);
      const meta = getSkillMeta(name);
      const demand =
        kind === "missing" ? clamp(skill.jobDemand || meta.jobDemand || 60) : skill.jobDemand;
      const confidenceScore = clamp(skill.confidenceScore || (kind === "current" ? 58 : 52));
      const priority = normalizePriority(
        skill.priority || meta.priority,
        demand || meta.jobDemand,
        confidenceScore
      );
      const learningEffort = estimateLearningEffort(
        { ...skill, name, jobDemand: demand, priority, confidenceScore },
        experienceLevel
      );
      const evidence = uniqueByLower([
        ...(Array.isArray(skill.evidence) ? skill.evidence : []),
        kind === "current"
          ? evidenceSentenceForCurrent({ ...skill, name }, careerStack)
          : evidenceSentenceForMissing({ ...skill, name }, careerStack, experienceLevel)
      ]).slice(0, 5);

      return {
        ...skill,
        name,
        category: meta.category || skill.category || "General",
        priority,
        jobDemand: demand,
        confidenceScore,
        evidence,
        source:
          String(skill.source || "").trim() || (kind === "current" ? "Evidence" : "Career Profile"),
        detectionMethod:
          String(skill.source || "").trim() ||
          (kind === "current" ? "Developer Evidence" : "Career Profile"),
        whyExists:
          kind === "current"
            ? evidenceSentenceForCurrent({ ...skill, name }, careerStack)
            : evidenceSentenceForMissing({ ...skill, name }, careerStack, experienceLevel),
        whyItMatters: businessImpactForSkill(
          { ...skill, name, category: meta.category, jobDemand: demand },
          careerStack
        ),
        businessImpact: businessImpactForSkill(
          { ...skill, name, category: meta.category, jobDemand: demand },
          careerStack
        ),
        learningEffort: kind === "missing" ? learningEffort : undefined,
        recommendedResources: kind === "missing" ? getSkillResources(name) : undefined,
        suggestedProject:
          kind === "missing"
            ? buildSkillProject({ ...skill, name, jobDemand: demand, priority }, careerStack)
            : undefined
      };
    })
    .filter(Boolean);
};

const isRelevantForStack = (skillName, careerStack) => {
  const meta = getSkillMeta(skillName);
  const allowed = STACK_ALLOWED_CATEGORIES[careerStack] || STACK_ALLOWED_CATEGORIES["Full Stack"];
  if (allowed.has(meta.category)) return true;
  return getExpectedSkills(careerStack, "Student").some(
    (skill) => skill.toLowerCase() === meta.name.toLowerCase()
  );
};

const normalizePriority = (priority, demand = 0, confidence = 0) => {
  const value = String(priority || "").trim();
  if (["High", "Medium", "Low"].includes(value)) return value;
  if (demand >= 84 || confidence >= 78) return "High";
  if (demand >= 64 || confidence >= 52) return "Medium";
  return "Low";
};

const estimateLearningEffort = (skill, experienceLevel = "Student") => {
  const demand = clamp(skill.jobDemand || getSkillMeta(skill.name).jobDemand || 60);
  const priority = normalizePriority(skill.priority, demand, skill.confidenceScore);
  const seniorLevels = new Set(["2-3 years", "3-5 years", "5+ years"]);
  const baseWeeks = priority === "High" ? 3 : priority === "Medium" ? 2 : 1;
  const demandWeeks = demand >= 85 ? 1 : 0;
  const experienceWeeks = seniorLevels.has(experienceLevel) ? 1 : 0;
  const weeks = Math.max(1, Math.min(6, baseWeeks + demandWeeks + experienceWeeks));
  return {
    weeks,
    kind: "heuristic",
    label: weeks === 1 ? "1 focused week" : `${weeks} focused weeks`,
    level: weeks >= 4 ? "Deep practice" : weeks >= 2 ? "Applied practice" : "Quick validation"
  };
};

const getSkillResources = (skillName) => {
  const name = toSkillName(skillName);
  const resources = SKILL_RESOURCE_HINTS[name] || [
    DEFAULT_RESOURCE,
    {
      title: "freeCodeCamp curriculum",
      url: "https://www.freecodecamp.org/learn/"
    }
  ];
  return resources.slice(0, 2).map((resource) => normalizeRoadmapResource(resource, name));
};

const businessImpactForSkill = (skill, careerStack) => {
  const demand = clamp(skill.jobDemand || getSkillMeta(skill.name).jobDemand || 60);
  if (demand >= 85) {
    return `${skill.name} has a high static catalog priority for ${careerStack}; this is a heuristic planning estimate, not verified live hiring demand.`;
  }
  if (String(skill.category || "").includes("DevOps")) {
    return `${skill.name} improves delivery reliability, deployment confidence, and production-readiness signals.`;
  }
  if (String(skill.category || "").includes("Testing")) {
    return `${skill.name} reduces regression risk and makes portfolio projects more credible to reviewers.`;
  }
  if (String(skill.category || "").includes("Database")) {
    return `${skill.name} improves data-modeling credibility and backend role alignment.`;
  }
  return `${skill.name} strengthens practical role fit and gives reviewers clearer evidence of production-ready engineering.`;
};

const buildSkillProject = (skill, careerStack = "Full Stack") => {
  const name = toSkillName(skill);
  return {
    title: `${careerStack} ${name} proof project`,
    skill: name,
    difficulty: (skill.jobDemand || 0) >= 84 ? "Intermediate" : "Focused",
    estimatedWeeks: estimateLearningEffort(skill).weeks,
    outcome: `Ship a small, reviewable feature that proves ${name} with tests, documentation, and deployment notes.`,
    deliverable: `A repository PR or portfolio case study showing ${name} in a realistic workflow.`
  };
};

const buildSuggestedProjects = (skills = [], careerStack = "Full Stack") =>
  skills.slice(0, 5).map((skill, index) => {
    const name = toSkillName(skill);
    return {
      ...buildSkillProject({ ...skill, name }, careerStack),
      difficulty: index < 2 ? "Intermediate" : "Focused"
    };
  });

const buildRoadmapBuckets = ({ missingSkills, weakSkills, weeklyRoadmap }) => {
  const ordered = uniqueObjectsByName([
    ...missingSkills.filter((skill) => skill.priority === "High"),
    ...weakSkills,
    ...missingSkills.filter((skill) => skill.priority === "Medium"),
    ...missingSkills.filter((skill) => skill.priority === "Low")
  ]);

  const immediateSkills = ordered.slice(0, 3);
  const shortTermSkills = ordered.slice(3, 7);
  const midTermSkills = ordered.slice(7, 11);
  const longTermSkills = ordered.slice(11, 16);
  const prerequisites = {};
  (weeklyRoadmap || []).forEach((week) => {
    (week.focusSkills || []).forEach((skill) => {
      prerequisites[skill] = week.reason || "";
    });
  });

  return {
    immediateSkills,
    shortTermSkills,
    midTermSkills,
    longTermSkills,
    prerequisites,
    estimatedWeeks: Array.isArray(weeklyRoadmap) ? weeklyRoadmap.length : 0,
    suggestedProjects: buildSuggestedProjects(ordered)
  };
};

const buildDeterministicRoadmap = (weeklyRoadmap = []) =>
  (Array.isArray(weeklyRoadmap) ? weeklyRoadmap : [])
    .filter((week) => Array.isArray(week?.focusSkills) && week.focusSkills.length)
    .map((week) => {
      const skills = uniqueSkillNames(week.focusSkills).slice(0, 2);
      const firstSkill = skills[0] || "Testing";
      return {
        phase: `Week ${week.week}`,
        title: `Build ${skills.join(" and ")}`,
        description: String(week.reason || `Build practical proof for ${skills.join(" and ")}.`),
        duration: "1 week",
        skills,
        resources: getSkillResources(firstSkill),
        objective: `Practice ${skills.join(" and ")} in one focused week.`,
        expectedOutcome: String((week.outcomes || [])[0] || `Produce evidence of ${firstSkill}.`),
        measurableDeliverable: String(
          (week.outcomes || [])[1] || `Publish a small artifact demonstrating ${firstSkill}.`
        ),
        topSkill: firstSkill,
        color: "blue"
      };
    });

const saveAIVersionSnapshot = async ({ req, source, output, metadata = {} }) => {
  if (!req.user?._id || !output || typeof output !== "object" || metadata.fromCache) return;
  try {
    await createVersion({
      userId: req.user._id,
      source,
      outputJson: {
        ruleVersion: output.ruleVersion,
        evidencePolicyVersion: output.evidencePolicyVersion,
        requirementMatrixVersion: output.requirementMatrixVersion,
        coverage: output.coverage,
        counts: {
          skills: output.skills?.length || 0,
          missing: output.missingSkills?.length || 0
        },
        aiUsed: Boolean(output.aiUsed)
      },
      metadata: {
        analysisVersion: ANALYSIS_VERSION,
        fromCache: Boolean(metadata.fromCache)
      }
    });
  } catch (error) {
    console.error("Skill gap AI snapshot error:", error.message);
  }
};

const queueAIVersionSnapshot = (payload) => {
  const startedAt = Date.now();
  setImmediate(() => {
    saveAIVersionSnapshot(payload)
      .then(() =>
        logSkillGapPipeline("version_snapshot_saved", {
          durationMs: Date.now() - startedAt
        })
      )
      .catch((error) =>
        logSkillGapPipeline("version_snapshot_failed", { message: error.message }, "warn")
      );
  });
};

const loadResumeAnalysis = (userId, userContext) =>
  developerContext.resolveResumeAnalysis(userId, userContext, {
    defaultOnly: true,
    ResumeAnalysis
  });

const getGitHubData = async (
  username,
  { forceRefresh = false, isTemporaryMode = false, cachedPeek, beforeRefresh } = {}
) => {
  if (!username)
    return {
      repositories: [],
      languageDistribution: [],
      cache: { source: "unavailable" }
    };
  const startedAt = Date.now();
  try {
    const normalizedUsername = String(username || "")
      .trim()
      .replace(/^@/, "")
      .toLowerCase();
    const cached =
      cachedPeek || (await getCachedGitHubAnalysis(normalizedUsername, { allowStale: true }));

    if (isTemporaryMode) {
      if (forceRefresh || !cached.data || cached.status !== "fresh") {
        if (beforeRefresh) await beforeRefresh();
        const { analyzeGitHubProfile } = require("../github/services/githubservice");
        const freshData = await analyzeGitHubProfile(normalizedUsername, {
          forceRefresh
        });
        if (!freshData) {
          throw new Error("GitHub profile has no public repositories or analysis is in progress.");
        }
        return freshData;
      }
      return cached.data;
    }

    const shouldRefresh = forceRefresh && !cachedPeek?.owned;
    let refreshState = { queued: false, running: false, reason: "fresh" };

    if (shouldRefresh) {
      if (beforeRefresh) await beforeRefresh();
      refreshState = refreshGitHubAnalysisInBackground(normalizedUsername, {
        reason: forceRefresh
          ? "manual_refresh"
          : cached.status === "stale"
            ? "stale_cache"
            : "cache_miss"
      });
    }

    console.log(
      "[SkillGapPipeline]",
      JSON.stringify({
        event: "github_cache_status",
        status: cached.status,
        staleServed: cached.status === "stale",
        cacheAgeMs: cached.ageMs,
        forceRefresh,
        refreshQueued: Boolean(refreshState.queued),
        refreshAlreadyRunning: Boolean(refreshState.running),
        durationMs: Date.now() - startedAt
      })
    );

    if (cached.data)
      return {
        ...cached.data,
        cache: { ...cached.data.cache, stale: cached.status !== "fresh" }
      };

    return {
      repoCount: 0,
      developerLevel: "Unknown",
      strengths: [],
      weakAreas: ["GitHub analysis is being refreshed in the background."],
      scores: {},
      languageDistribution: [],
      repositories: [],
      cache: {
        source: "miss-background-refresh",
        hit: false,
        expiresAt: null,
        cachedAt: null
      }
    };
  } catch (error) {
    console.warn(
      "[SkillGapPipeline]",
      JSON.stringify({
        event: "github_swr_fallback",
        sourceUnavailable: true,
        durationMs: Date.now() - startedAt
      })
    );
    if ([429, 503].includes(error.status)) throw error;
    return {
      repoCount: 0,
      developerLevel: "Unknown",
      strengths: [],
      weakAreas: [],
      scores: {},
      languageDistribution: [],
      repositories: []
    };
  }
};

const buildGithubInsights = (githubData = {}) => ({
  present: Boolean(githubData?.repoCount || (githubData?.repositories || []).length),
  username: String(githubData?.githubSignals?.username || "").trim(),
  repoCount: githubData?.repoCount || 0,
  developerLevel: githubData?.developerLevel || "",
  strengths: githubData?.strengths || [],
  weakAreas: githubData?.weakAreas || [],
  languageDistribution: githubData?.languageDistribution || [],
  repositories: githubData?.repositories || [],
  technologies: githubData?.technologies || githubData?.githubSignals?.technologies || [],
  technologyCategories:
    githubData?.technologyCategories || githubData?.githubSignals?.technologyCategories || {},
  scores: githubData?.scores || {},
  recruiterInsights:
    githubData?.recruiterInsights || githubData?.githubSignals?.recruiterInsights || {},
  updatedAt: githubData?.cache?.cachedAt || githubData?.githubSignals?.analyzedAt || null
});

const buildCompactGithubStats = (githubData = {}) => ({
  repoCount: Number(githubData?.repoCount || 0),
  repos: Number(githubData?.repoCount || 0),
  totalStars: Number(githubData?.totalStars || 0),
  stars: Number(githubData?.totalStars || 0),
  totalForks: Number(githubData?.totalForks || 0),
  forks: Number(githubData?.totalForks || 0),
  followers: Number(githubData?.followers || 0),
  developerLevel: String(githubData?.developerLevel || "").trim(),
  githubHealthScore: Number(
    githubData?.githubHealthScore ||
      githubData?.activityScore ||
      githubData?.scores?.healthScore ||
      0
  ),
  activityScore: Number(
    githubData?.activityScore ||
      githubData?.githubHealthScore ||
      githubData?.scores?.healthScore ||
      0
  ),
  languageDistribution: Array.isArray(githubData?.languageDistribution)
    ? githubData.languageDistribution.slice(0, 12)
    : [],
  mainLanguageDistribution: Array.isArray(githubData?.mainLanguageDistribution)
    ? githubData.mainLanguageDistribution.slice(0, 8)
    : [],
  technologies: Array.isArray(githubData?.technologies) ? githubData.technologies.slice(0, 18) : [],
  strengths: Array.isArray(githubData?.strengths) ? githubData.strengths.slice(0, 8) : [],
  weakAreas: Array.isArray(githubData?.weakAreas) ? githubData.weakAreas.slice(0, 8) : [],
  cache: githubData?.cache || null
});

const buildSkillGapCacheSignalHash = ({
  username = "",
  careerStack = "",
  experienceLevel = "",
  resumeCacheIdentity = {},
  githubData = {},
  user = {},
  resumeInsights = {},
  resumeAnalysis = null,
  developerSignals = {}
} = {}) =>
  crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        username: String(username || "")
          .trim()
          .toLowerCase(),
        careerStack,
        experienceLevel,
        resumeHash: resumeCacheIdentity.resumeHash || "no-resume",
        resumeAnalysisId: resumeCacheIdentity.resumeAnalysisId || "no-resume",
        githubCachedAt: githubData?.cache?.cachedAt || null,
        githubExpiresAt: githubData?.cache?.expiresAt || null,
        githubEvidence: {
          repoCount: githubData.repoCount,
          repositories: githubData.repositories,
          languageDistribution: githubData.languageDistribution,
          githubSignals: githubData.githubSignals,
          dataAvailability: githubData.dataAvailability,
          fetchedAt: githubData.fetchedAt
        },
        resumeEvidence: resumeInsights,
        resumeRecordedEvidence: {
          skills:
            resumeAnalysis?.skills instanceof Map
              ? Object.fromEntries(resumeAnalysis.skills)
              : resumeAnalysis?.skills,
          technicalSkills: resumeAnalysis?.technicalSkills,
          signals: resumeAnalysis?.resumeSignals,
          analyzedAt: resumeAnalysis?.analyzedAt,
          fileId: resumeAnalysis?.fileId,
          analysisVersion: resumeAnalysis?.analysisVersion
        },
        profileClaims: skillGapRequirements.normalize(user.skills || []),
        requirementMatrixVersion: skillGapRequirements.MATRIX_VERSION,
        taxonomyVersion: skillGapRequirements.TAXONOMY_VERSION,
        roadmapVersion: "skill-gap-roadmap-v2",
        evidenceRuleVersion: skillGapEvidence.RULE_VERSION,
        evidencePolicyVersion: skillGapEvidence.EVIDENCE_POLICY_VERSION,
        selectedResume: developerContext.resolveDefaultResumeFileId(user),
        supportingEvidence: {
          integration: developerSignals.integrationSignal,
          sprint: developerSignals.careerSprintSignal,
          weekly: developerSignals.weeklyReportSignal,
          portfolio: developerSignals.portfolioSignal,
          jobs: developerSignals.jobsDemandSignal
        },
        profileUpdatedAt: user?.updatedAt || null,
        analysisVersion: ANALYSIS_VERSION
      })
    )
    .digest("hex");

const buildCareerProfileSignalFromUser = (user = {}) => ({
  present: Boolean(user?._id),
  careerStack: String(developerContext.resolveCareerStack(user) || "").trim(),
  experienceLevel: String(developerContext.resolveExperienceLevel(user) || "").trim(),
  activeCareerStack: String(developerContext.resolveCareerStack(user) || "").trim(),
  activeExperienceLevel: String(developerContext.resolveExperienceLevel(user) || "").trim(),
  careerGoal: String(user?.careerGoal || "").trim(),
  targetTimeline: String(user?.targetTimeline || "").trim(),
  learningPreference: String(user?.learningPreference || "").trim(),
  githubUsername: String(developerContext.resolveGithubUsername(user) || "").trim(),
  activeGithubUsername: String(developerContext.resolveGithubUsername(user) || "").trim(),
  updatedAt: user?.updatedAt || null
});

const getExpectedSkills = (careerStack = "Full Stack", experienceLevel = "Student") =>
  uniqueSkillNames([
    ...(STACK_SKILL_HINTS[careerStack] || STACK_SKILL_HINTS["Full Stack"]),
    ...(EXPERIENCE_SKILL_HINTS[experienceLevel] || EXPERIENCE_SKILL_HINTS.Student),
    ...DEFAULT_MISSING_SKILLS
  ]);

const buildGithubSkills = (githubData = {}) =>
  uniqueSkillNames(
    extractSkillsFromRepositories(
      githubData?.repositories || [],
      githubData?.languageDistribution || []
    ).concat((githubData?.languageDistribution || []).map((entry) => entry?.language))
  ).slice(0, 25);

const buildSkillEvidenceBreakdown = ({
  resumeInsights,
  githubData,
  careerStack,
  experienceLevel
}) => {
  const resumeSkills = uniqueSkillNames(
    resumeInsights?.technicalSkills || resumeInsights?.skills || []
  );
  const githubSkills = buildGithubSkills(githubData);
  const githubLookup = new Set(githubSkills.map((skill) => skill.toLowerCase()));
  const resumeLookup = new Set(resumeSkills.map((skill) => skill.toLowerCase()));
  const expectedSkills = getExpectedSkills(careerStack, experienceLevel);

  return {
    resumeSkills,
    githubSkills,
    provenSkills: resumeSkills.filter((skill) => githubLookup.has(skill.toLowerCase())),
    claimedButNotProvenSkills: resumeSkills.filter(
      (skill) => !githubLookup.has(skill.toLowerCase())
    ),
    missingExpectedSkills: expectedSkills.filter(
      (skill) => !resumeLookup.has(skill.toLowerCase()) && !githubLookup.has(skill.toLowerCase())
    )
  };
};

const emptySignals = {
  careerSprintSignal: {
    present: false,
    completedTasks: 0,
    missedTasks: 0,
    streak: 0,
    consistencyScore: 0,
    activeLearningFocus: "",
    repeatedIncompleteSkills: [],
    completedSkillSignals: [],
    progressPercent: 0,
    status: "Unavailable",
    updatedAt: null
  },
  weeklyReportSignal: {
    present: false,
    weeklyProgressScore: 0,
    status: "Unavailable",
    completedRecommendations: null,
    missedRecommendations: null,
    skillsImprovedThisWeek: [],
    repeatedWeakAreas: [],
    trendDelta: 0,
    updatedAt: null
  },
  portfolioSignal: {
    present: false,
    completenessScore: 0,
    listedProjects: 0,
    liveLinks: 0,
    githubLinks: 0,
    contactVisibility: false,
    projectPresentationQuality: 0,
    publicEnabled: false,
    portfolioSkills: [],
    updatedAt: null
  },
  integrationSignal: {
    present: false,
    usedProviders: [],
    integrationScore: 0,
    strongestProof: [],
    weakProof: [],
    detectedSkills: [],
    certifications: [],
    updatedAt: null
  },
  careerProfileSignal: {
    present: false,
    careerStack: "",
    experienceLevel: "",
    careerGoal: "",
    githubUsername: "",
    updatedAt: null
  },
  jobsDemandSignal: {
    present: false,
    sampledJobs: 0,
    topSkills: [],
    updatedAt: null
  }
};

const loadDeveloperSignalsSafely = async ({
  userId,
  username,
  resumeInsights,
  githubInsights,
  careerProfileSignal
}) => {
  if (!userId) {
    const publicJobsDemand = await getPublicJobMarketSignal();
    const previewSignals = {
      ...emptySignals,
      jobsDemandSignal: publicJobsDemand
    };
    return {
      developerSignals: previewSignals,
      signalHash: "no-signals",
      signalsUsed: buildSignalsUsedSummary({
        username,
        resumeInsights,
        githubInsights,
        signals: previewSignals
      })
    };
  }

  try {
    const developerSignals = await getDeveloperSignals(userId, {
      resumeSignals: resumeInsights,
      githubSignals: githubInsights,
      careerProfileSignal
    });
    return {
      developerSignals,
      signalHash: buildSignalHash(developerSignals),
      signalsUsed: buildSignalsUsedSummary({
        username,
        resumeInsights,
        githubInsights,
        signals: developerSignals
      })
    };
  } catch (error) {
    console.warn("Skill gap signal fallback:", error.message);
    return {
      developerSignals: emptySignals,
      signalHash: "no-signals",
      signalsUsed: buildSignalsUsedSummary({
        username,
        resumeInsights,
        githubInsights,
        signals: emptySignals
      })
    };
  }
};

const buildEvidenceBuckets = (signals = {}) => {
  const integrationSkills = new Set(
    uniqueSkillNames(signals.integrationSignal?.verifiedSkills || []).map((skill) =>
      skill.toLowerCase()
    )
  );
  const sprintSkills = new Set(
    uniqueSkillNames(signals.careerSprintSignal?.completedSkillSignals || []).map((skill) =>
      skill.toLowerCase()
    )
  );
  const repeatedWeakSkills = new Set(
    [
      ...(signals.careerSprintSignal?.repeatedIncompleteSkills || []),
      ...(signals.weeklyReportSignal?.repeatedWeakAreas || [])
    ]
      .map((skill) => canonicalizeSkillName(skill))
      .filter(Boolean)
      .map((skill) => skill.toLowerCase())
  );
  const portfolioSkills = new Set(
    uniqueSkillNames(signals.portfolioSignal?.portfolioSkills || []).map((skill) =>
      skill.toLowerCase()
    )
  );

  return {
    integrationSkills,
    sprintSkills,
    repeatedWeakSkills,
    portfolioSkills
  };
};

const buildFallbackSkillGap = ({
  resumeInsights,
  githubInsights,
  developerSignals,
  evidenceBreakdown,
  careerStack,
  experienceLevel
}) => {
  const focusSkills = uniqueSkillNames([
    ...(evidenceBreakdown?.missingExpectedSkills || []),
    ...(evidenceBreakdown?.claimedButNotProvenSkills || []),
    ...(developerSignals.weeklyReportSignal?.repeatedWeakAreas || []),
    ...(developerSignals.careerSprintSignal?.repeatedIncompleteSkills || []),
    ...(developerSignals.integrationSignal?.weakProof || []),
    ...getExpectedSkills(careerStack, experienceLevel)
  ]);

  return {
    analysisSummary: `Primary evidence comes from resume claims, GitHub proof, and supporting progress signals. Missing areas are prioritized where stack expectations are not yet visible in code or the resume still needs stronger coverage.`,
    yourSkills: uniqueSkillNames([
      ...(evidenceBreakdown?.provenSkills || []),
      ...(resumeInsights.skills || []),
      ...(evidenceBreakdown?.githubSkills || [])
    ])
      .slice(0, 8)
      .map((skill) => ({
        name: skill,
        category: (evidenceBreakdown?.provenSkills || []).some(
          (item) => item.toLowerCase() === skill.toLowerCase()
        )
          ? "Proven by GitHub"
          : "Resume Signal",
        proficiency: (evidenceBreakdown?.provenSkills || []).some(
          (item) => item.toLowerCase() === skill.toLowerCase()
        )
          ? 72
          : 60,
        isFoundational: true,
        source: (evidenceBreakdown?.provenSkills || []).some(
          (item) => item.toLowerCase() === skill.toLowerCase()
        )
          ? "GitHub + Resume"
          : "Resume",
        confidenceScore: (evidenceBreakdown?.provenSkills || []).some(
          (item) => item.toLowerCase() === skill.toLowerCase()
        )
          ? 78
          : 62,
        evidence: [
          (evidenceBreakdown?.provenSkills || []).some(
            (item) => item.toLowerCase() === skill.toLowerCase()
          )
            ? `${skill} appears in both resume analysis and GitHub evidence.`
            : `${skill} appears in the available resume or GitHub signal.`
        ]
      })),
    missingSkills: focusSkills.slice(0, MIN_MISSING_SKILLS).map((skill, index) => ({
      name: skill,
      category: index < 4 ? "Priority Gap" : "General",
      priority: index < 4 ? "High" : index < 8 ? "Medium" : "Low",
      jobDemand: clamp(88 - index * 3),
      levelRelevance: index < 6 ? "Current" : "Next Level",
      source: "Career Profile",
      confidenceScore: clamp(76 - index * 2, 45, 86),
      evidence: [
        `${skill} is a recognized ${careerStack} skill not yet strongly proven for ${experienceLevel} level.`
      ]
    })),
    coverage: clamp(resumeInsights.atsScore * 0.18 + (githubInsights.repoCount || 0) * 4),
    missing: 50,
    levelAssessment:
      "Your current evidence shows a workable foundation, but several role-relevant gaps still need stronger proof in code, documentation, or consistent practice.",
    roadmap: [],
    totalWeeks: "8 weeks"
  };
};

const applySkillEvidence = ({ yourSkills, missingSkills, signals }) => {
  const evidence = buildEvidenceBuckets(signals);
  const presentSkillNames = new Set();

  const enrichedCurrent = uniqueObjectsByName(
    yourSkills.map((skill) => {
      const lowerName = String(skill.name || "").toLowerCase();
      let proficiency = clamp(skill.proficiency || 0);
      if (evidence.integrationSkills.has(lowerName)) proficiency = clamp(proficiency + 6);
      if (evidence.sprintSkills.has(lowerName)) proficiency = clamp(proficiency + 4);
      if (evidence.portfolioSkills.has(lowerName)) proficiency = clamp(proficiency + 3);
      presentSkillNames.add(lowerName);
      return {
        ...skill,
        proficiency
      };
    })
  );

  const enrichedMissing = uniqueObjectsByName(
    missingSkills
      .filter((skill) => !presentSkillNames.has(String(skill.name || "").toLowerCase()))
      .map((skill) => {
        const lowerName = String(skill.name || "").toLowerCase();
        const repeatedWeak = evidence.repeatedWeakSkills.has(lowerName);
        return {
          ...skill,
          priority: repeatedWeak ? "High" : skill.priority,
          jobDemand: repeatedWeak
            ? clamp((skill.jobDemand || 60) + 6)
            : clamp(skill.jobDemand || 60)
        };
      })
  );

  return {
    yourSkills: enrichedCurrent,
    missingSkills: enrichedMissing
  };
};

const buildDeterministicSkillGroups = ({
  resumeInsights,
  githubData,
  developerSignals,
  evidenceBreakdown,
  careerStack,
  experienceLevel,
  aiKnownSkills = [],
  aiMissingSkills = []
}) => {
  const evidenceMap = new Map();
  const githubRepos = Array.isArray(githubData.repositories) ? githubData.repositories : [];

  (evidenceBreakdown.githubSkills || []).forEach((skill) => {
    const repoNames = githubRepos
      .filter((repo) => {
        const haystack = [repo?.name, repo?.description, repo?.language, ...(repo?.topics || [])]
          .join(" ")
          .toLowerCase();
        return (
          haystack.includes(String(skill).toLowerCase()) ||
          canonicalizeSkillName(repo?.language || "").toLowerCase() === String(skill).toLowerCase()
        );
      })
      .map((repo) => repo.name)
      .filter(Boolean)
      .slice(0, 3);
    addSkillEvidence(
      evidenceMap,
      skill,
      "github",
      repoNames.length
        ? `Detected in repositories: ${repoNames.join(", ")}`
        : "Detected from GitHub language or repository metadata",
      82
    );
  });

  (evidenceBreakdown.resumeSkills || []).forEach((skill) => {
    addSkillEvidence(
      evidenceMap,
      skill,
      "resume",
      resumeInsights.fileName
        ? `Listed in resume ${resumeInsights.fileName}`
        : "Listed in resume analysis",
      64
    );
  });

  (developerSignals.portfolioSignal?.portfolioSkills || []).forEach((skill) => {
    addSkillEvidence(
      evidenceMap,
      skill,
      "portfolio",
      "Appears in public portfolio skills or project tech",
      58
    );
  });

  (developerSignals.integrationSignal?.verifiedSkills || []).forEach((skill) => {
    addSkillEvidence(
      evidenceMap,
      skill,
      "integration",
      "Detected through connected integration evidence",
      66
    );
  });

  (developerSignals.careerSprintSignal?.completedSkillSignals || []).forEach((skill) => {
    addSkillEvidence(
      evidenceMap,
      skill,
      "sprint",
      "Completed Career Sprint work references this skill",
      52
    );
  });

  (aiKnownSkills || []).forEach((skill) => {
    const name = toSkillName(skill);
    if (!name) return;
    addSkillEvidence(
      evidenceMap,
      name,
      "expected",
      "AI sequencing agreed this is part of the current skill base",
      48,
      {
        aiProficiency: clamp(skill?.proficiency || 0)
      }
    );
  });

  const provenLookup = new Set(
    (evidenceBreakdown.provenSkills || []).map((skill) => skill.toLowerCase())
  );
  const resumeLookup = new Set(
    (evidenceBreakdown.resumeSkills || []).map((skill) => skill.toLowerCase())
  );
  const githubLookup = new Set(
    (evidenceBreakdown.githubSkills || []).map((skill) => skill.toLowerCase())
  );
  const expectedSkills = getExpectedSkills(careerStack, experienceLevel);
  const expectedLookup = new Set(expectedSkills.map((skill) => skill.toLowerCase()));
  const jobsDemandLookup = new Map(
    (developerSignals.jobsDemandSignal?.topSkills || [])
      .map((skill) => [canonicalizeSkillName(skill?.name || "").toLowerCase(), skill])
      .filter(([key]) => key)
  );

  const currentSkillObjects = Array.from(evidenceMap.values())
    .map((entry) => {
      const item = materializeSkillEvidence(entry);
      const isProven = provenLookup.has(item.name.toLowerCase()) || item.source.includes("GitHub");
      const proficiency = clamp(
        entry.aiProficiency ||
          (isProven ? 74 : item.source.includes("Resume") ? 62 : 54) +
            Math.min(12, item.evidence.length * 3)
      );
      return {
        ...item,
        proficiency,
        isFoundational: expectedLookup.has(item.name.toLowerCase())
      };
    })
    .sort(
      (a, b) =>
        b.confidenceScore - a.confidenceScore ||
        b.proficiency - a.proficiency ||
        a.name.localeCompare(b.name)
    );

  const missingMap = new Map();
  const addMissing = (rawName, source, evidence, baseScore = 62, priorityOverride = "") => {
    const meta = getSkillMeta(rawName);
    if (!meta.name || evidenceMap.has(meta.name.toLowerCase())) return;
    if (!isRelevantForStack(meta.name, careerStack)) return;
    addSkillEvidence(missingMap, meta.name, source, evidence, baseScore, {
      priority: priorityOverride || meta.priority,
      jobDemand: jobsDemandLookup.get(meta.name.toLowerCase())?.demandScore || meta.jobDemand
    });
  };

  (evidenceBreakdown.missingExpectedSkills || []).forEach((skill) => {
    addMissing(
      skill,
      "expected",
      `${skill} is expected for ${careerStack} at ${experienceLevel} level but was not proven in GitHub or resume`,
      76,
      "High"
    );
  });

  (evidenceBreakdown.claimedButNotProvenSkills || []).forEach((skill) => {
    addMissing(
      skill,
      "resume",
      `${skill} is claimed in the resume but not visible in GitHub/project proof`,
      70,
      "High"
    );
  });

  (developerSignals.weeklyReportSignal?.repeatedWeakAreas || []).forEach((skill) => {
    addMissing(skill, "weekly", "Repeated weak area in weekly reports", 72, "High");
  });

  (developerSignals.careerSprintSignal?.repeatedIncompleteSkills || []).forEach((skill) => {
    addMissing(skill, "sprint", "Repeated incomplete Career Sprint focus", 68, "High");
  });

  (developerSignals.integrationSignal?.weakProof || []).forEach((skill) => {
    addMissing(
      skill,
      "integration",
      "Connected integration has weak proof for this area",
      58,
      "Medium"
    );
  });

  (developerSignals.jobsDemandSignal?.topSkills || []).forEach((skill) => {
    const demandName = canonicalizeSkillName(skill?.name || "");
    if (demandName && expectedLookup.has(demandName.toLowerCase())) {
      addMissing(
        demandName,
        "jobs",
        `High demand in ${developerSignals.jobsDemandSignal.sampledJobs || 0} cached jobs`,
        66,
        "High"
      );
    }
  });

  (aiMissingSkills || []).forEach((skill) => {
    addMissing(
      toSkillName(skill),
      "expected",
      "AI prioritization selected this as a learning candidate",
      52,
      skill?.priority
    );
  });

  expectedSkills.forEach((skill) =>
    addMissing(skill, "expected", `Baseline ${careerStack} expectation for ${experienceLevel}`, 55)
  );

  const missingSkillObjects = Array.from(missingMap.values())
    .map((entry) => {
      const item = materializeSkillEvidence(entry);
      const confidenceScore = clamp(
        item.confidenceScore + (expectedLookup.has(item.name.toLowerCase()) ? 8 : 0)
      );
      const jobDemand = clamp(
        item.jobDemand || jobsDemandLookup.get(item.name.toLowerCase())?.demandScore || 60
      );
      return {
        ...item,
        confidenceScore,
        priority: normalizePriority(item.priority, jobDemand, confidenceScore),
        jobDemand,
        levelRelevance:
          confidenceScore >= 72 ? "Current" : confidenceScore >= 52 ? "Next Level" : "Advanced"
      };
    })
    .sort((a, b) => {
      const priorityRank = { High: 3, Medium: 2, Low: 1 };
      return (
        (priorityRank[b.priority] || 0) - (priorityRank[a.priority] || 0) ||
        b.jobDemand - a.jobDemand ||
        b.confidenceScore - a.confidenceScore ||
        a.name.localeCompare(b.name)
      );
    });

  const weakSkills = uniqueObjectsByName([
    ...currentSkillObjects.filter((skill) => skill.confidenceScore < 66 || skill.proficiency < 62),
    ...missingSkillObjects.filter((skill) => skill.priority === "High").slice(0, 4)
  ]).slice(0, 10);

  const highDemandSkills = uniqueObjectsByName([
    ...missingSkillObjects.filter((skill) => skill.jobDemand >= 78),
    ...(developerSignals.jobsDemandSignal?.topSkills || [])
      .map((skill) => {
        const name = canonicalizeSkillName(skill.name);
        if (!name) return null;
        return {
          name,
          category: getSkillMeta(name).category,
          priority: "High",
          jobDemand: clamp(skill.demandScore || getSkillMeta(name).jobDemand),
          source: "Jobs",
          confidenceScore: clamp(58 + Math.min(32, Number(skill.postings || 0) * 2)),
          evidence: [`Appears across ${skill.postings || 0} cached job postings`]
        };
      })
      .filter(Boolean)
  ])
    .filter((skill) => isRelevantForStack(skill.name, careerStack))
    .slice(0, 10);

  const maxMissing = Math.max(
    MIN_MISSING_SKILLS,
    EXPERIENCE_PRIORITY_LIMITS[experienceLevel] || MIN_MISSING_SKILLS
  );

  return {
    yourSkills: uniqueObjectsByName(currentSkillObjects).slice(0, 30),
    missingSkills: uniqueObjectsByName(missingSkillObjects).slice(0, maxMissing),
    weakSkills,
    highDemandSkills,
    provenSkills: uniqueSkillNames(evidenceBreakdown.provenSkills || []),
    resumeSkills: uniqueSkillNames(evidenceBreakdown.resumeSkills || []),
    githubSkills: uniqueSkillNames(evidenceBreakdown.githubSkills || []),
    claimedButNotProvenSkills: uniqueSkillNames(evidenceBreakdown.claimedButNotProvenSkills || [])
  };
};

const logSkillGapPipeline = (event, data = {}, level = "log") => {
  if (event === "request_complete") require("./services/skillGapMetrics").completed(data);
  const safeData = { ...data };
  delete safeData.username;
  const line = `[SkillGapPipeline] ${JSON.stringify({ event, ...safeData })}`;
  if (level === "warn") console.warn(line);
  else if (level === "error") console.error(line);
  else console.log(line);
};

const createStageTimer = () => {
  const startedAt = Date.now();
  const stages = {};
  return {
    async time(name, fn) {
      const stageStartedAt = Date.now();
      try {
        return await fn();
      } finally {
        stages[name] = Date.now() - stageStartedAt;
      }
    },
    mark(name, stageStartedAt) {
      stages[name] = Date.now() - stageStartedAt;
    },
    snapshot() {
      const cacheMs = Number(stages.memoryCacheLookupMs || 0);
      const redisMs =
        Number(stages.redisResultCacheLookupMs || 0) + Number(stages.redisResultCacheWriteMs || 0);
      const mongoMs =
        Number(stages.resumeFetchMs || 0) +
        Number(stages.cacheLookupMs || 0) +
        Number(stages.cacheWriteMs || 0);
      const providerMs = Number(stages.githubPeekMs || 0) + Number(stages.githubFetchMs || 0);
      const aiMs = Number(stages.promptGenerationMs || 0) + Number(stages.aiResponseMs || 0);
      const deterministicMs =
        Number(stages.deterministicAnalysisMs || 0) +
        Number(stages.deterministicCacheLookupMs || 0) +
        Number(stages.deterministicCacheWriteMs || 0) +
        Number(stages.skillDetectionMs || 0) +
        Number(stages.signalAggregationMs || 0);
      const validationMs = Number(stages.validationMs || 0);
      const persistenceMs =
        Number(stages.cacheWriteMs || 0) + Number(stages.redisResultCacheWriteMs || 0);
      const dbQueryMs =
        mongoMs +
        Number(stages.deterministicCacheLookupMs || 0) +
        Number(stages.deterministicCacheWriteMs || 0);
      const aiPipelineMs = aiMs;
      return {
        ...stages,
        cacheMs,
        redisMs,
        mongoMs,
        providerMs,
        aiMs,
        deterministicMs,
        validationMs,
        persistenceMs,
        dbQueryMs,
        aiPipelineMs,
        totalMs: Date.now() - startedAt
      };
    }
  };
};

const buildSkillGapTimingSnapshot = (timer, req) => {
  const snapshot = timer.snapshot();
  const httpStartedAt = Number(req?.skillGapHttpStartedAt || 0);
  const routeStartedAt = Number(req?.skillGapRouteStartedAt || 0);
  const authCompletedAt = Number(req?.skillGapAuthCompletedAt || 0);
  if (httpStartedAt > 0 && routeStartedAt >= httpStartedAt) {
    snapshot.appMiddlewareMs = Math.max(0, routeStartedAt - httpStartedAt);
  }
  if (routeStartedAt > 0) {
    snapshot.routeToControllerMs = Math.max(0, Date.now() - routeStartedAt - snapshot.totalMs);
  }
  if (routeStartedAt > 0 && authCompletedAt >= routeStartedAt) {
    snapshot.authAndRouteMs = Math.max(0, authCompletedAt - routeStartedAt);
  }
  return snapshot;
};

const buildInflightRequestKey = ({
  userId,
  username,
  careerStack,
  experienceLevel,
  resumeText,
  forceRefresh,
  isTemporaryMode
}) =>
  crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        userId: userId ? String(userId) : "anonymous",
        username: String(username || "")
          .trim()
          .toLowerCase(),
        careerStack,
        experienceLevel,
        resumeTextHash: resumeText
          ? crypto.createHash("sha256").update(String(resumeText)).digest("hex")
          : "no-inline-resume",
        forceRefresh: Boolean(forceRefresh),
        isTemporaryMode: Boolean(isTemporaryMode),
        analysisVersion: ANALYSIS_VERSION
      })
    )
    .digest("hex");

const createInflightDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
};

const completeInflightRequest = (key, deferred, payload, status = 200) => {
  if (deferred) deferred.resolve({ payload, status });
  if (key) inflightSkillGapRequests.delete(key);
};

const failInflightRequest = (key, deferred, error) => {
  if (deferred) deferred.reject(error);
  if (key) inflightSkillGapRequests.delete(key);
};

/**
 * @desc Analyze skill gap using the user's global career profile
 * @route POST /api/skillgap/skill-gap
 */
const analyzeSkillGap = async (req, res) => {
  const timer = createStageTimer();
  let inflightKey = "";
  let inflightDeferred = null;
  let reservation = null;
  const governed = req.skillGapGovernance;
  const ensureActive = () => {
    if (governed?.signal.aborted || res.destroyed || res.writableEnded)
      throw skillGapControls.failure();
  };
  try {
    let forceRefresh = req.body?.forceRefresh === true || req.body?.forceRefresh === "true";
    const isTemporaryMode = req.body?.isTemporary === true || req.body?.isTemporary === "true";
    const activeGithub = String(developerContext.resolveGithubUsername(req.user) || "").trim();

    if (!isTemporaryMode) {
      if (!req.user?._id) {
        return res.status(401).json({ message: "Authentication required for profile mode." });
      }
      const requestedUsername = String(req.body.username || "").trim();
      if (
        requestedUsername &&
        activeGithub &&
        requestedUsername.toLowerCase() !== activeGithub.toLowerCase()
      ) {
        return res.status(400).json({
          message: "Use Preview mode to analyze another GitHub username."
        });
      }
    }

    let username;
    try {
      username =
        !isTemporaryMode && !activeGithub
          ? ""
          : parseGitHubUsername(isTemporaryMode ? req.body.username : activeGithub);
    } catch (error) {
      return res
        .status(error.status || 400)
        .json({ message: error.message || "Username is required." });
    }

    let careerStack = isTemporaryMode
      ? String(req.body.careerStack || "").trim()
      : String(developerContext.resolveCareerStack(req.user) || "").trim();
    let experienceLevel = isTemporaryMode
      ? String(req.body.experienceLevel || "").trim()
      : String(developerContext.resolveExperienceLevel(req.user) || "").trim();

    if (isTemporaryMode) {
      if (!careerStack || !ALLOWED_STACKS.includes(careerStack)) {
        return res.status(400).json({
          message: `Target stack is required and must be one of: ${ALLOWED_STACKS.join(", ")}`
        });
      }
      if (!experienceLevel || !ALLOWED_LEVELS.includes(experienceLevel)) {
        return res.status(400).json({
          message: `Experience level is required and must be one of: ${ALLOWED_LEVELS.join(", ")}`
        });
      }
      if (req.body.resumeText !== undefined && typeof req.body.resumeText !== "string") {
        return res.status(400).json({ message: "Resume input must be a valid text string." });
      }
    }

    const validationStartedAt = Date.now();
    // Resolve only temporary preview data in Preview mode; profile mode reads the saved resume.
    const cleanResume = isTemporaryMode ? String(req.body.resumeText || "").trim() : "";
    let resumeInsights;
    let resumeCacheIdentity;
    let latestResumeAnalysis = null;
    const userContext = req.user || {};
    const normalizedGithubUsername = String(username || "")
      .trim()
      .replace(/^@/, "")
      .toLowerCase();

    // Resolve canonical identity first; coalesce only after validating source revisions.
    const previewResumeIdentity = isTemporaryMode
      ? String(
          req.body.resumeHash ||
            (cleanResume
              ? crypto.createHash("sha256").update(cleanResume).digest("hex")
              : "no-resume")
        )
      : `${developerContext.resolveDefaultResumeFileId(req.user) || "profile-active"}:${req.user?.updatedAt || ""}`;
    inflightKey = buildInflightRequestKey({
      userId: req.user?._id || null,
      username,
      careerStack,
      experienceLevel,
      resumeText: previewResumeIdentity,
      forceRefresh,
      isTemporaryMode
    });

    if (governed) {
      // Lock a logical context before source reads, independent of refresh flags or
      // signal hashes. A waiting worker reads the latest sources after acquisition.
      const identity = JSON.stringify([
        governed.owner,
        isTemporaryMode,
        username,
        careerStack,
        experienceLevel,
        previewResumeIdentity
      ]);
      reservation = await skillGapControls.acquire(governed.owner, identity, governed.signal);
      if (reservation.joined) forceRefresh = false;
    }
    ensureActive();
    timer.mark("validationMs", validationStartedAt);

    const softMemoryKey = buildSkillGapSoftMemoryKey({
      userId: isTemporaryMode
        ? req.user?._id ||
          (governed
            ? crypto.createHash("sha256").update(governed.owner).digest("hex")
            : "anonymous")
        : req.user?._id,
      username,
      careerStack,
      experienceLevel,
      isTemporaryMode,
      resumeIdentity: previewResumeIdentity
    });
    if (isTemporaryMode) {
      const previewResume = await resolvePreviewResume({
        previewResumeId: req.body.previewResumeId,
        resumeHash: req.body.resumeHash,
        resumeText: cleanResume,
        experienceLevel,
        claimPolicy: "skill-gap-v2",
        ownerScope: req.user?._id ? `account:${req.user._id}` : `guest:${req.ip}`
      });
      if (previewResume.error) {
        failInflightRequest(inflightKey, inflightDeferred, new Error(previewResume.error));
        return res.status(previewResume.status).json({ message: previewResume.error });
      }
      resumeInsights = previewResume.resumeInsights;
      resumeCacheIdentity = previewResume.resumeCacheIdentity;
    }

    const [resumeLoaded, githubPeek] = await Promise.all([
      isTemporaryMode
        ? Promise.resolve(null)
        : timer.time("resumeFetchMs", () => loadResumeAnalysis(req.user?._id || null, userContext)),
      timer.time("githubPeekMs", () =>
        normalizedGithubUsername
          ? getCachedGitHubAnalysis(normalizedGithubUsername, {
              allowStale: true,
              userId: isTemporaryMode ? undefined : req.user?._id
            })
              .then((result) => ({
                ...result,
                owned: !isTemporaryMode && Boolean(req.user?._id)
              }))
              .catch(() => ({
                status: "unavailable",
                data: null,
                owned: !isTemporaryMode && Boolean(req.user?._id)
              }))
          : Promise.resolve({ status: "miss", data: null })
      )
    ]);

    if (!isTemporaryMode) {
      latestResumeAnalysis = resumeLoaded;
      resumeInsights = buildResumeAnalysisSignals(latestResumeAnalysis, experienceLevel);
      // Preserve recorded zero and numerical absence in this feature adapter.
      resumeInsights.atsScore =
        numeric(latestResumeAnalysis?.atsScore) ??
        numeric(latestResumeAnalysis?.resumeSignals?.scores?.atsScore);
      resumeCacheIdentity = buildResumeCacheIdentity({
        resumeAnalysis: latestResumeAnalysis,
        defaultResumeFileId: developerContext.resolveDefaultResumeFileId(userContext)
      });
    }

    const githubData = await timer.time("githubFetchMs", () =>
      getGitHubData(username.trim(), {
        forceRefresh,
        isTemporaryMode,
        cachedPeek: githubPeek,
        beforeRefresh:
          governed && !forceRefresh
            ? () => skillGapControls.consume(governed.owner, req.ip, ["source"])
            : undefined
      })
    );
    const githubInsights = buildGithubInsights(githubData);
    const careerProfileSignal = isTemporaryMode
      ? { present: false }
      : buildCareerProfileSignalFromUser(req.user || {});
    const { developerSignals, signalsUsed } = await timer.time("signalAggregationMs", () =>
      loadDeveloperSignalsSafely({
        userId: isTemporaryMode ? null : req.user?._id || null,
        username,
        resumeInsights,
        githubInsights,
        careerProfileSignal
      })
    );
    const validCareerRequirements =
      ALLOWED_STACKS.includes(careerStack) && ALLOWED_LEVELS.includes(experienceLevel);
    let cacheReadable =
      !forceRefresh && validCareerRequirements && isPersistableSkillGapResult(githubData);
    const signalHash = buildSkillGapCacheSignalHash({
      username,
      careerStack,
      experienceLevel,
      resumeCacheIdentity,
      githubData,
      user: isTemporaryMode ? {} : req.user || {},
      resumeInsights,
      resumeAnalysis: latestResumeAnalysis,
      developerSignals
    });

    // A source revision must be known before requests can safely coalesce.
    inflightKey = `${inflightKey}:${signalHash}`;
    const existingInflight = inflightSkillGapRequests.get(inflightKey);
    if (existingInflight) {
      logSkillGapPipeline("inflight_deduped", {
        username,
        forceRefresh,
        waiters: existingInflight.waiters + 1,
        ageMs: Date.now() - existingInflight.startedAt
      });
      if (existingInflight.waiters >= 32) throw skillGapControls.failure(429);
      existingInflight.waiters += 1;
      const completed = await existingInflight.deferred.promise;
      return res.status(completed.status || 200).json(completed.payload);
    }

    ensureActive();
    if (inflightSkillGapRequests.size >= 100) throw skillGapControls.failure(429);
    ensureActive();
    inflightDeferred = createInflightDeferred();
    inflightSkillGapRequests.set(inflightKey, {
      deferred: inflightDeferred,
      startedAt: Date.now(),
      waiters: 0
    });
    if (cacheReadable) {
      const memoryHit = await timer.time("memoryCacheLookupMs", async () =>
        readSkillGapMemory(softMemoryKey)
      );
      if (memoryHit?.analysisData && memoryHit.signalHash === signalHash) {
        const cachedResult = {
          ...skillGapCompatibility.currentGroups(memoryHit.analysisData),
          fromCache: true,
          cacheMetadata: {
            ...(memoryHit.analysisData.cacheMetadata || {}),
            loadedFromCache: true,
            cacheLayer: "memory",
            cachedAt: memoryHit.updatedAt || null,
            ...(STAGE_TIMINGS_ENABLED
              ? { stageTimings: buildSkillGapTimingSnapshot(timer, req) }
              : {})
          }
        };
        logSkillGapPipeline("request_complete", {
          username,
          cache: "memory_hit",
          aiUsed: Boolean(cachedResult.aiUsed),
          deterministicConfidence: cachedResult.deterministicConfidence || 0,
          timings: buildSkillGapTimingSnapshot(timer, req)
        });
        completeInflightRequest(inflightKey, inflightDeferred, cachedResult);
        return res.json(cachedResult);
      }
    }

    const previewCacheKey = `skillgap:preview:${String(req.user?._id || "anonymous")}:${normalizedGithubUsername}:${resumeCacheIdentity.resumeHash || "no-resume"}:${careerStack}:${experienceLevel}:${signalHash}:${ANALYSIS_VERSION}`;

    if (isTemporaryMode && cacheReadable) {
      const previewCached = await aiService.getSharedCache(previewCacheKey, "preview");
      if (previewCached?.analysisData) {
        writeSkillGapMemory(softMemoryKey, {
          analysisData: previewCached.analysisData,
          updatedAt: previewCached.updatedAt || new Date(),
          signalHash
        });
        const cachedResult = {
          ...skillGapCompatibility.currentGroups(previewCached.analysisData),
          analysisBasedOn: buildAnalysisBasedOn({
            username,
            careerStack,
            experienceLevel,
            resumeInsights
          }),
          resumeStatusMessage:
            previewCached.analysisData.resumeStatusMessage || resumeInsights.statusMessage,
          fromCache: true,
          cacheMetadata: {
            ...(previewCached.analysisData.cacheMetadata || {}),
            loadedFromCache: true,
            cacheLayer: "redis_or_memory",
            cacheKey: previewCacheKey,
            cachedAt: previewCached.updatedAt || null,
            ...(STAGE_TIMINGS_ENABLED
              ? { stageTimings: buildSkillGapTimingSnapshot(timer, req) }
              : {})
          }
        };
        completeInflightRequest(inflightKey, inflightDeferred, cachedResult);
        return res.json(cachedResult);
      }
    }

    const cacheKey = {
      userId: isTemporaryMode ? "preview" : String(req.user?._id || ""),
      mode: isTemporaryMode ? "preview" : "profile",
      githubUsername: username,
      careerStack,
      experienceLevel,
      resumeHash: resumeCacheIdentity.resumeHash,
      resumeAnalysisId: resumeCacheIdentity.resumeAnalysisId,
      signalHash,
      analysisVersion: ANALYSIS_VERSION
    };

    const scopedCacheKey =
      req.user?._id && !isTemporaryMode
        ? {
            userId: req.user._id,
            githubUsername: username,
            careerStack,
            experienceLevel,
            resumeHash: resumeCacheIdentity.resumeHash,
            resumeAnalysisId: resumeCacheIdentity.resumeAnalysisId,
            signalHash,
            analysisVersion: ANALYSIS_VERSION
          }
        : null;
    const resultCacheKey = scopedCacheKey
      ? `${String(req.user._id)}:${crypto.createHash("sha256").update(JSON.stringify(cacheKey)).digest("hex")}`
      : "";
    const sharedCached = await timer.time("redisResultCacheLookupMs", () =>
      resultCacheKey && cacheReadable
        ? withBudget(
            aiService.getSharedCache(resultCacheKey, "skill_gap:result"),
            SKILL_GAP_REDIS_LOOKUP_BUDGET_MS,
            null
          )
        : Promise.resolve(null)
    );
    if (sharedCached?.analysisData) {
      writeSkillGapMemory(softMemoryKey, {
        analysisData: sharedCached.analysisData,
        updatedAt: sharedCached.updatedAt || new Date(),
        resultCacheKey,
        signalHash
      });
      const cachedDeterministicConfidence = sharedCached.analysisData.deterministicConfidence || 0;
      const cachedResult = {
        ...skillGapCompatibility.currentGroups(sharedCached.analysisData),
        analysisBasedOn: buildAnalysisBasedOn({
          username,
          careerStack,
          experienceLevel,
          resumeInsights
        }),
        resumeStatusMessage:
          sharedCached.analysisData.resumeStatusMessage || resumeInsights.statusMessage,
        fromCache: true,
        aiUsed: Boolean(sharedCached.analysisData.aiUsed),
        deterministicConfidence: cachedDeterministicConfidence,
        cacheMetadata: {
          ...(sharedCached.analysisData.cacheMetadata || {}),
          loadedFromCache: true,
          cacheLayer: "redis_or_memory",
          cacheKey,
          cachedAt: sharedCached.updatedAt || null
        }
      };
      queueAIVersionSnapshot({
        req,
        source: "skill_gap",
        output: cachedResult,
        metadata: {
          fromCache: true,
          cacheLayer: "redis_or_memory",
          username,
          careerStack,
          experienceLevel,
          signalHash,
          resumeAnalysisId: resumeCacheIdentity.resumeAnalysisId
        }
      });
      const serializationStartedAt = Date.now();
      const responseSizeBytes = Buffer.byteLength(JSON.stringify(cachedResult), "utf8");
      timer.mark("responseSerializationMs", serializationStartedAt);
      logSkillGapPipeline("request_complete", {
        username,
        cache: "shared_hit",
        aiUsed: Boolean(cachedResult.aiUsed),
        deterministicConfidence: cachedDeterministicConfidence,
        responseSizeBytes,
        timings: buildSkillGapTimingSnapshot(timer, req)
      });
      completeInflightRequest(inflightKey, inflightDeferred, cachedResult);
      return res.json(cachedResult);
    }
    const cached = await timer.time("cacheLookupMs", async () =>
      scopedCacheKey && cacheReadable
        ? AnalysisCache.findOne(scopedCacheKey)
            .select({ analysisData: 1, updatedAt: 1, createdAt: 1 })
            .lean()
        : null
    );
    if (cached?.analysisData) {
      writeSkillGapMemory(softMemoryKey, {
        analysisData: cached.analysisData,
        updatedAt: cached.updatedAt || cached.createdAt || new Date(),
        resultCacheKey,
        signalHash
      });
      const cachedDeterministicConfidence = cached.analysisData.deterministicConfidence || 0;
      const cachedResult = {
        ...skillGapCompatibility.currentGroups(cached.analysisData),
        analysisBasedOn: buildAnalysisBasedOn({
          username,
          careerStack,
          experienceLevel,
          resumeInsights
        }),
        resumeStatusMessage:
          cached.analysisData.resumeStatusMessage || resumeInsights.statusMessage,
        fromCache: true,
        aiUsed: Boolean(cached.analysisData.aiUsed),
        deterministicConfidence: cachedDeterministicConfidence,
        cacheMetadata: {
          ...(cached.analysisData.cacheMetadata || {}),
          loadedFromCache: true,
          cacheKey,
          cachedAt: cached.updatedAt || cached.createdAt || null
        }
      };
      if (resultCacheKey) {
        const redisWarmPayload = {
          analysisData: cached.analysisData,
          updatedAt: cached.updatedAt || cached.createdAt || new Date()
        };
        setImmediate(() => {
          aiService
            .setSharedCache(resultCacheKey, redisWarmPayload, 900, "skill_gap:result")
            .catch(() => {});
        });
        timer.mark("redisResultCacheWriteMs", Date.now());
      }
      queueAIVersionSnapshot({
        req,
        source: "skill_gap",
        output: cachedResult,
        metadata: {
          fromCache: true,
          username,
          careerStack,
          experienceLevel,
          signalHash,
          resumeAnalysisId: resumeCacheIdentity.resumeAnalysisId
        }
      });
      const serializationStartedAt = Date.now();
      const responseSizeBytes = Buffer.byteLength(JSON.stringify(cachedResult), "utf8");
      timer.mark("responseSerializationMs", serializationStartedAt);
      logSkillGapPipeline("request_complete", {
        username,
        cache: "backend_hit",
        aiUsed: Boolean(cachedResult.aiUsed),
        deterministicConfidence: cachedDeterministicConfidence,
        responseSizeBytes,
        timings: buildSkillGapTimingSnapshot(timer, req)
      });
      completeInflightRequest(inflightKey, inflightDeferred, cachedResult);
      return res.json(cachedResult);
    }

    let historical = null;
    if (scopedCacheKey && cacheReadable) {
      const historicalKey = {
        userId: req.user._id,
        githubUsername: username,
        careerStack,
        experienceLevel,
        resumeHash: resumeCacheIdentity.resumeHash,
        analysisVersion: { $ne: ANALYSIS_VERSION }
      };
      historical = await timer.time("historicalCacheLookupMs", async () =>
        AnalysisCache.findOne(historicalKey)
          .sort({ updatedAt: -1 })
          .select({
            analysisData: 1,
            updatedAt: 1,
            createdAt: 1,
            analysisVersion: 1
          })
          .lean()
      );
    }
    const githubSourceAt = Date.parse(
      githubData?.githubSignals?.analyzedAt || githubData?.fetchedAt || ""
    );
    const resumeSourceAt = Date.parse(
      latestResumeAnalysis?.analyzedAt || latestResumeAnalysis?.createdAt || ""
    );
    const historicalAt = Date.parse(historical?.updatedAt || historical?.createdAt || "");
    const historicalSuperseded = Boolean(
      historical &&
      ((historical.resumeAnalysisId &&
        String(historical.resumeAnalysisId) !== String(resumeCacheIdentity.resumeAnalysisId)) ||
        (Number.isFinite(historicalAt) &&
          ((Number.isFinite(githubSourceAt) && githubSourceAt > historicalAt) ||
            (Number.isFinite(resumeSourceAt) && resumeSourceAt > historicalAt))))
    );
    if (historical?.analysisData && !historical.analysisData.ruleVersion && !historicalSuperseded) {
      const cachedDeterministicConfidence = historical.analysisData.deterministicConfidence || 0;
      const cachedResult = {
        ...historical.analysisData,
        analysisBasedOn: buildAnalysisBasedOn({
          username,
          careerStack,
          experienceLevel,
          resumeInsights
        }),
        resumeStatusMessage:
          historical.analysisData.resumeStatusMessage || resumeInsights.statusMessage,
        fromCache: true,
        isHistorical: true,
        aiUsed: Boolean(historical.analysisData.aiUsed),
        deterministicConfidence: cachedDeterministicConfidence,
        cacheMetadata: {
          ...(historical.analysisData.cacheMetadata || {}),
          loadedFromCache: true,
          cacheLayer: "historical_backend",
          cacheKey: {
            ...cacheKey,
            analysisVersion: historical.analysisVersion || "unversioned"
          },
          cachedAt: historical.updatedAt || historical.createdAt || null
        }
      };
      const serializationStartedAt = Date.now();
      const responseSizeBytes = Buffer.byteLength(JSON.stringify(cachedResult), "utf8");
      timer.mark("responseSerializationMs", serializationStartedAt);
      logSkillGapPipeline("request_complete", {
        username,
        cache: "historical_hit",
        aiUsed: Boolean(cachedResult.aiUsed),
        deterministicConfidence: cachedDeterministicConfidence,
        responseSizeBytes,
        timings: buildSkillGapTimingSnapshot(timer, req)
      });
      completeInflightRequest(inflightKey, inflightDeferred, cachedResult);
      return res.json(cachedResult);
    }
    logSkillGapPipeline("cache_miss", {
      username,
      forceRefresh,
      cacheEligible: Boolean(scopedCacheKey)
    });

    const skillDetectionStartedAt = Date.now();
    const evidenceBreakdown = buildSkillEvidenceBreakdown({
      resumeInsights,
      githubData,
      careerStack,
      experienceLevel
    });
    timer.mark("skillDetectionMs", skillDetectionStartedAt);

    const scoringOptions = {
      sources: [
        {
          type: "github-user",
          id: username,
          ruleVersion: githubData.githubSignals?.scoring?.ruleVersion
        },
        ...(latestResumeAnalysis
          ? [
              {
                type: "resume-analysis",
                id: String(latestResumeAnalysis._id || resumeCacheIdentity.resumeAnalysisId),
                ruleVersion: latestResumeAnalysis.resumeSignals?.scoring?.ruleVersion
              }
            ]
          : [])
      ]
    };
    const scoringInputs = {
      evidenceBreakdown,
      resumeInsights,
      githubData,
      developerSignals,
      resumeAvailable: isTemporaryMode
        ? resumeInsights.analyzed === true
        : latestResumeAnalysis !== null,
      githubAvailable: isPersistableSkillGapResult(githubData)
    };
    const initialScoring = skillGapScoring.calculateLegacy(scoringInputs, scoringOptions);
    const evidenceResolution = skillGapEvidence.resolve(
      {
        githubData,
        resumeAnalysis: latestResumeAnalysis,
        resumeInsights,
        profile: isTemporaryMode ? { githubUsername: username } : req.user || {},
        profileSignal: isTemporaryMode ? {} : developerSignals.portfolioSignal,
        integrationSignal: developerSignals.integrationSignal,
        careerStack,
        experienceLevel,
        preview: isTemporaryMode
      },
      { calculatedAt: initialScoring.confidence.calculatedAt }
    );
    const deterministicNarrative = skillGapCompatibility.narrative(evidenceResolution);
    const deterministicConfidence = initialScoring.confidence.score;
    const skipAI =
      !validCareerRequirements || deterministicConfidence >= DETERMINISTIC_CONFIDENCE_THRESHOLD;

    // Deterministic evidence owns skills, priorities, coverage, graph, and schedule.
    const deterministicIdentity = {
      userId: isTemporaryMode ? "preview" : String(req.user?._id || ""),
      mode: isTemporaryMode ? "preview" : "profile",
      username,
      careerStack,
      experienceLevel,
      resumeHash: resumeCacheIdentity.resumeHash,
      resumeAnalysisId: resumeCacheIdentity.resumeAnalysisId,
      signalHash,
      githubCachedAt: githubData?.cache?.cachedAt || null,
      githubExpiresAt: githubData?.cache?.expiresAt || null,
      analysisVersion: ANALYSIS_VERSION
    };
    const deterministicCacheKey = crypto
      .createHash("sha256")
      .update(JSON.stringify(deterministicIdentity))
      .digest("hex");
    let deterministicGroups = await timer.time("deterministicCacheLookupMs", () =>
      withBudget(
        aiService.getDeterministicSummary("skill_gap", deterministicIdentity),
        SKILL_GAP_REDIS_LOOKUP_BUDGET_MS,
        null
      )
    );
    if (deterministicGroups) {
      logSkillGapPipeline("deterministic_summary_cache_hit", {
        username,
        cacheKey: deterministicCacheKey.slice(0, 12)
      });
    } else {
      deterministicGroups = await timer.time("deterministicAnalysisMs", () =>
        buildDeterministicSkillGroups({
          resumeInsights,
          githubData,
          developerSignals,
          evidenceBreakdown,
          careerStack,
          experienceLevel,
          aiKnownSkills: [],
          aiMissingSkills: []
        })
      );
      if (isPersistableSkillGapResult(githubData)) {
        await timer.time("deterministicCacheWriteMs", () =>
          withBudget(
            aiService.setDeterministicSummary(
              "skill_gap",
              deterministicIdentity,
              deterministicGroups
            ),
            SKILL_GAP_REDIS_LOOKUP_BUDGET_MS,
            null
          )
        );
      }
      logSkillGapPipeline("deterministic_summary_cache_miss", {
        username,
        cacheKey: deterministicCacheKey.slice(0, 12)
      });
    }

    let aiUsed = false;
    let aiResult = null;

    ensureActive();
    let aiAdmitted = true;
    if (!skipAI && governed && (forceRefresh || isTemporaryMode)) {
      try {
        await skillGapControls.consume(governed.owner, req.ip, ["ai"]);
      } catch {
        aiAdmitted = false;
      } // Qualitative enrichment is optional; deterministic work remains available.
    }
    if (!skipAI && aiAdmitted && (forceRefresh || isTemporaryMode)) {
      const fallback = deterministicNarrative;
      const prompt = await timer.time("promptGenerationMs", () => {
        const compactContext = skillGapCompatibility.promptContext(
          evidenceResolution,
          careerStack,
          experienceLevel
        );
        const promptText = getSkillGapPrompt(
          careerStack,
          experienceLevel,
          compactContext.skills,
          {
            available: evidenceResolution.evidenceCompleteness.resumeAvailable
          },
          {
            available: evidenceResolution.evidenceCompleteness.githubAvailable
          },
          {
            coverage: compactContext.coverage,
            evidenceConfidence: compactContext.evidenceConfidence,
            warnings: compactContext.warnings,
            limitations: compactContext.limitations
          }
        );
        logSkillGapPipeline("prompt_generated", {
          username,
          chars: Buffer.byteLength(promptText, "utf8"),
          estimatedTokens: estimateTokens(promptText),
          compactContextChars: Buffer.byteLength(JSON.stringify(compactContext), "utf8")
        });
        return promptText;
      });

      const skillGapAiRetries = 0;
      const narrativeFallback = {
        __fallback: true,
        analysisSummary: fallback.analysisSummary,
        levelAssessment: fallback.levelAssessment
      };
      const aiMeta = await timer.time("aiResponseMs", () =>
        aiService
          .runAIAnalysis(prompt, narrativeFallback, skillGapAiRetries, {
            feature: "skill-gap",
            timeoutMs: 7000,
            requestPolicy: {
              allowedProviders: ["gemini"],
              maxAttempts: 1,
              maxOutputTokens: 600
            },
            signal: governed?.signal,
            returnMeta: true
          })
          .catch(() => ({ ok: false, value: narrativeFallback }))
      );
      const aiOk = Boolean(aiMeta && aiMeta.ok === true);
      aiResult = aiOk ? aiMeta.value : narrativeFallback;
      const groundedNames = evidenceResolution.skills.map((skill) => skill.name).slice(0, 24);
      const narratives = resolveSkillGapNarratives(aiResult, fallback, {
        aiOk,
        careerStack,
        experienceLevel,
        skillNames: groundedNames
      });
      aiResult = {
        analysisSummary: narratives.analysisSummary,
        levelAssessment: narratives.levelAssessment
      };
      aiUsed = narratives.aiUsed;
      logSkillGapPipeline("ai_executed", {
        username,
        deterministicConfidence,
        threshold: DETERMINISTIC_CONFIDENCE_THRESHOLD,
        aiOk,
        aiUsed
      });
    } else {
      aiService.recordDeterministicSkip("skill_gap");
      logSkillGapPipeline("ai_skipped", {
        username,
        deterministicConfidence,
        threshold: DETERMINISTIC_CONFIDENCE_THRESHOLD
      });
      aiResult = {
        __fallback: true,
        yourSkills: [],
        missingSkills: [],
        coverage: 0,
        missing: 0,
        levelAssessment: "",
        roadmap: [],
        totalWeeks: "",
        analysisSummary: ""
      };
    }

    // Deterministic evidence owns skills, priorities, coverage, graph, and schedule.
    // AI is restricted to optional narrative fields below.
    let yourSkills = [...(deterministicGroups.yourSkills || [])];
    let missingSkills = [...(deterministicGroups.missingSkills || [])];
    let weakSkills = [...(deterministicGroups.weakSkills || [])];
    let highDemandSkills = [...(deterministicGroups.highDemandSkills || [])];
    const existingSkillNames = new Set([
      ...yourSkills.map((skill) => String(skill.name || "").toLowerCase()).filter(Boolean),
      ...missingSkills.map((skill) => String(skill.name || "").toLowerCase()).filter(Boolean)
    ]);
    // Apply evidence adjustments to enrich proficiency and priority
    const evidenceAdjusted = applySkillEvidence({
      yourSkills,
      missingSkills,
      signals: developerSignals
    });
    yourSkills = evidenceAdjusted.yourSkills;
    missingSkills = evidenceAdjusted.missingSkills;

    // Ensure minimum counts with stack-aligned fallback
    const detectedKnown = uniqueSkillNames([
      ...evidenceBreakdown.provenSkills,
      ...resumeInsights.skills,
      ...evidenceBreakdown.githubSkills,
      ...(githubData.repositories || []).map((repo) => repo.language || "").filter(Boolean),
      ...(developerSignals.integrationSignal?.verifiedSkills || []),
      ...(developerSignals.careerSprintSignal?.completedSkillSignals || []),
      ...(developerSignals.portfolioSignal?.portfolioSkills || [])
    ]);

    for (const skillName of detectedKnown) {
      if (yourSkills.length >= MIN_KNOWN_SKILLS) break;
      if (!existingSkillNames.has(skillName.toLowerCase())) {
        existingSkillNames.add(skillName.toLowerCase());
        yourSkills.push({
          name: skillName,
          category: "General",
          proficiency: 60,
          isFoundational: true,
          confidenceScore: 60,
          source: "Developer Evidence",
          evidence: [
            `${skillName} was detected in available GitHub, resume, integration, sprint, or portfolio signals.`
          ]
        });
      }
    }

    const stackFilteredExpected = getExpectedSkills(careerStack, experienceLevel);
    const existingMissing = new Set(
      missingSkills.map((skill) => String(skill.name || "").toLowerCase())
    );
    for (const fallbackSkill of stackFilteredExpected) {
      if (missingSkills.length >= MIN_MISSING_SKILLS) break;
      const lower = fallbackSkill.toLowerCase();
      if (existingMissing.has(lower) || existingSkillNames.has(lower)) continue;
      if (!isRelevantForStack(fallbackSkill, careerStack)) continue;
      existingMissing.add(lower);
      existingSkillNames.add(lower);
      missingSkills.push({
        name: fallbackSkill,
        category: getSkillMeta(fallbackSkill).category || "General",
        priority: "Medium",
        jobDemand: clamp(getSkillMeta(fallbackSkill).jobDemand || 65),
        levelRelevance: "Current",
        confidenceScore: 56,
        source: "Stack expectation",
        evidence: [
          `${fallbackSkill} is a baseline ${careerStack} expectation for ${experienceLevel} level.`
        ]
      });
    }

    yourSkills = cleanSkillObjects(yourSkills, "current", careerStack, experienceLevel);
    missingSkills = cleanSkillObjects(missingSkills, "missing", careerStack, experienceLevel);
    weakSkills = cleanSkillObjects(weakSkills, "missing", careerStack, experienceLevel).slice(
      0,
      10
    );
    highDemandSkills = cleanSkillObjects(
      highDemandSkills,
      "missing",
      careerStack,
      experienceLevel
    ).slice(0, 10);

    // Sort: yourSkills by proficiency + confidence, missingSkills by priority then jobDemand
    yourSkills.sort(
      (a, b) =>
        clamp(b.proficiency || 0) +
        clamp(b.confidenceScore || 0) -
        (clamp(a.proficiency || 0) + clamp(a.confidenceScore || 0))
    );
    const priorityRank = { High: 3, Medium: 2, Low: 1 };
    missingSkills.sort(
      (a, b) =>
        (priorityRank[b.priority] || 0) - (priorityRank[a.priority] || 0) ||
        clamp(b.jobDemand || 0) - clamp(a.jobDemand || 0)
    );

    const scoring = skillGapScoring.calculateLegacy(
      { ...scoringInputs, yourSkills, missingSkills },
      {
        ...scoringOptions,
        calculatedAt: initialScoring.confidence.calculatedAt
      }
    );
    const legacyReadinessScore = scoring.coverage.score;
    const coverage = evidenceResolution.coverage;
    const missing = coverage === null ? null : clamp(100 - coverage);
    const approvedGroups = skillGapCompatibility.project(evidenceResolution, {
      yourSkills,
      missingSkills
    });
    ({ yourSkills, missingSkills, weakSkills, highDemandSkills } = approvedGroups);
    const coverageBreakdown = {
      knownSkillCount: yourSkills.length,
      missingSkillCount: missingSkills.length,
      averageProficiency: scoring.averageProficiency,
      balanceFactor: clamp(scoring.coverage.breakdown.balance.value),
      resumeFactor: scoring.coverage.breakdown.resume.value,
      integrationFactor: scoring.coverage.breakdown.integration.value,
      deterministicConfidence,
      aiUsed,
      legacyFactorFields: [
        "averageProficiency",
        "balanceFactor",
        "resumeFactor",
        "integrationFactor",
        "deterministicConfidence"
      ],
      formula:
        "100 * sum(requiredSkillWeight * evidenceCredit) / sum(requiredSkillWeight); DEMONSTRATED=1, PARTIAL=.5, CLAIMED_ONLY=0, NOT_EVIDENCED=0; OPTIONAL excluded",
      metricKind: "requiredSkillEvidenceCoverage",
      weightedCredit: evidenceResolution.scoring.evidence.inputs.weightedCredit,
      requiredWeight: evidenceResolution.scoring.evidence.inputs.requiredWeight,
      legacyReadinessScore,
      legacyFactors: {
        balanceFactor: clamp(scoring.coverage.breakdown.balance.value),
        resumeFactor: scoring.coverage.breakdown.resume.value,
        integrationFactor: scoring.coverage.breakdown.integration.value
      },
      evidenceCompleteness: evidenceResolution.evidenceCompleteness
    };

    const fallback = deterministicNarrative;
    const { scoring: evidenceScoring, ...evidenceFields } = evidenceResolution;

    const fullResult = {
      ...evidenceFields,
      username,
      careerStack,
      experienceLevel,
      analysisSummary: String(
        (aiUsed && aiResult?.analysisSummary) || fallback.analysisSummary || ""
      ).trim(),
      aiUsed,
      deterministicConfidence,
      legacyConfidence: deterministicConfidence,
      confidenceKind: "legacyHeuristic",
      legacyReadinessScore,
      legacyScoring: {
        readiness: scoring.coverage,
        confidence: scoring.confidence
      },
      skipAI,
      yourSkills,
      missingSkills,
      resumeSkills: approvedGroups.resumeSkills,
      githubSkills: approvedGroups.githubSkills,
      provenSkills: approvedGroups.provenSkills,
      claimedButNotProvenSkills: approvedGroups.claimedButNotProvenSkills,
      weakSkills,
      highDemandSkills,
      coverage,
      missing,
      coverageBreakdown,
      scoring: {
        coverage: evidenceScoring,
        confidence: scoring.confidence,
        confidenceKind: "legacyHeuristic"
      },
      evidenceCompleteness: evidenceResolution.evidenceCompleteness,
      levelAssessment: String(
        (aiUsed && aiResult?.levelAssessment) || fallback.levelAssessment || ""
      ).trim(),
      roadmap: [],
      totalWeeks: "",
      resumeInsights,
      githubStats: buildCompactGithubStats(githubData),
      signalsUsed,
      analysisBasedOn: buildAnalysisBasedOn({
        username,
        careerStack,
        experienceLevel,
        resumeInsights
      }),
      resumeStatusMessage: resumeInsights.statusMessage,
      cacheMetadata: {
        loadedFromCache: false,
        cacheKey,
        signalHash,
        analysisVersion: ANALYSIS_VERSION,
        temporary: isTemporaryMode,
        githubCache: githubData?.cache || null,
        aiThreshold: DETERMINISTIC_CONFIDENCE_THRESHOLD
      }
    };

    const skillGraph = buildSkillGraph({
      currentSkills: fullResult.yourSkills.filter((skill) => skill.status === "DEMONSTRATED"),
      missingSkills: fullResult.missingSkills,
      evidenceAware: true
    });

    fullResult.skillGraph = skillGraph;
    fullResult.weeklyRoadmap = generateWeeklyLearningRoadmap(skillGraph, 8);
    fullResult.roadmap = buildDeterministicRoadmap(fullResult.weeklyRoadmap);
    fullResult.totalWeeks = `${fullResult.weeklyRoadmap.length} weeks`;
    const roadmapBuckets = buildRoadmapBuckets({
      missingSkills: fullResult.missingSkills,
      weakSkills: fullResult.weakSkills,
      weeklyRoadmap: fullResult.weeklyRoadmap
    });
    fullResult.immediateSkills = roadmapBuckets.immediateSkills;
    fullResult.shortTermSkills = roadmapBuckets.shortTermSkills;
    fullResult.midTermSkills = roadmapBuckets.midTermSkills;
    fullResult.longTermSkills = roadmapBuckets.longTermSkills;
    fullResult.prerequisites = roadmapBuckets.prerequisites;
    fullResult.estimatedWeeks = roadmapBuckets.estimatedWeeks;
    fullResult.suggestedProjects = buildSuggestedProjects(fullResult.immediateSkills, careerStack);
    fullResult.skillGapSignals = {
      version: ANALYSIS_VERSION,
      generatedAt: new Date().toISOString(),
      githubUsername: username,
      careerStack,
      experienceLevel,
      coverage,
      coverageBreakdown,
      scoring: fullResult.scoring,
      ruleVersion: fullResult.ruleVersion,
      requirementMatrixVersion: fullResult.requirementMatrixVersion,
      calculatedAt: fullResult.calculatedAt,
      evidenceConfidence: fullResult.evidenceConfidence,
      evidenceCompleteness: fullResult.evidenceCompleteness,
      provenSkills: fullResult.provenSkills,
      resumeSkills: fullResult.resumeSkills,
      claimedButNotProvenSkills: fullResult.claimedButNotProvenSkills,
      missingSkills: fullResult.missingSkills.map((skill) => ({
        name: skill.name,
        priority: skill.priority,
        confidenceScore: skill.confidenceScore,
        category: skill.category,
        jobDemand: skill.jobDemand,
        evidence: skill.evidence || []
      })),
      weakSkills: fullResult.weakSkills.map((skill) => ({
        name: skill.name,
        priority: skill.priority,
        confidenceScore: skill.confidenceScore,
        category: skill.category
      })),
      highDemandSkills: fullResult.highDemandSkills.map((skill) => ({
        name: skill.name,
        jobDemand: skill.jobDemand,
        priority: skill.priority,
        evidence: skill.evidence || []
      })),
      immediateSkills: fullResult.immediateSkills.map((skill) => skill.name),
      shortTermSkills: fullResult.shortTermSkills.map((skill) => skill.name),
      signalHash
    };

    ensureActive();
    const canPersist = validCareerRequirements && isPersistableSkillGapResult(githubData);
    if (!canPersist) {
      logSkillGapPipeline(
        "cache_write_skipped_partial_github",
        {
          username,
          source: githubData?.cache?.source || "unknown",
          repoCount: Number(githubData?.repoCount || 0)
        },
        "warn"
      );
    }

    if (isTemporaryMode) {
      fullResult.mode = "preview";
      fullResult.isTemporary = true;
      fullResult.savedToProfile = false;

      if (canPersist) {
        const cachePayload = {
          analysisData: fullResult,
          updatedAt: new Date()
        };
        // Preview cache is response-critical for repeated preview; keep awaited but bounded by aiservice/redis.
        await timer.time("cacheWriteMs", () =>
          withBudget(
            aiService.setSharedCache(previewCacheKey, cachePayload, 1800, "preview"),
            SKILL_GAP_REDIS_LOOKUP_BUDGET_MS,
            null
          )
        );
      }
    } else if (scopedCacheKey && canPersist) {
      const cachePayload = {
        analysisData: fullResult,
        updatedAt: new Date()
      };
      await timer.time("cacheWriteMs", () =>
        notificationPersistence.commit(
          req.user._id,
          async (session) => {
            ensureActive();
            if (reservation) {
              await skillGapControls.fence(reservation, session, governed.signal);
              const User = require("../auth/models/user");
              const defaultResumeFileId = developerContext.resolveDefaultResumeFileId(userContext);
              const latestUser = await User.collection.findOne(
                {
                  _id: req.user._id,
                  defaultResumeFileId,
                  ...(userContext.updatedAt ? { updatedAt: userContext.updatedAt } : {})
                },
                { session, projection: { _id: 1 } }
              );
              if (!latestUser) {
                throw Object.assign(
                  new Error("Career context changed; reanalyze current evidence."),
                  { status: 409 }
                );
              }
              const currentResume = await developerContext.resolveResumeAnalysis(
                req.user._id,
                userContext,
                { ResumeAnalysis, defaultOnly: true, select: "_id", session }
              );
              if (String(currentResume?._id || "") !== String(latestResumeAnalysis?._id || "")) {
                throw Object.assign(
                  new Error("Resume evidence changed; reanalyze current evidence."),
                  { status: 409 }
                );
              }
            }
            return AnalysisCache.findOneAndUpdate(
              scopedCacheKey,
              { $set: { analysisData: fullResult, userId: req.user._id } },
              { upsert: true, session }
            );
          },
          Array.isArray(fullResult.missingSkills) && fullResult.missingSkills.length >= 3
            ? {
                type: "career_update",
                title: "Major Skill Gaps Identified",
                message: `${fullResult.missingSkills.length} priority skill gaps are ready for review.`,
                dedupeKey: `skill_gap:${signalHash}`,
                dedupeWindowHours: 24,
                preferenceKey: "skillTrendAlerts",
                meta: { gapCount: fullResult.missingSkills.length }
              }
            : null,
          req.user.sessionRevision
        )
      );
      if (resultCacheKey) {
        setImmediate(() => {
          aiService
            .setSharedCache(resultCacheKey, cachePayload, 900, "skill_gap:result")
            .catch(() => {});
        });
        timer.mark("redisResultCacheWriteMs", Date.now());
      }
    }

    if (canPersist) {
      writeSkillGapMemory(softMemoryKey, {
        analysisData: fullResult,
        updatedAt: new Date(),
        resultCacheKey,
        signalHash
      });
    }

    if (!isTemporaryMode) {
      queueAIVersionSnapshot({
        req,
        source: "skill_gap",
        output: fullResult,
        metadata: {
          fromCache: false,
          username,
          careerStack,
          experienceLevel,
          signalHash,
          resumeAnalysisId: resumeCacheIdentity.resumeAnalysisId
        }
      });
    }

    const serializationStartedAt = Date.now();
    const responseSizeBytes = Buffer.byteLength(JSON.stringify(fullResult), "utf8");
    timer.mark("responseSerializationMs", serializationStartedAt);
    logSkillGapPipeline("request_complete", {
      username,
      cache: isTemporaryMode
        ? canPersist
          ? "temporary_preview_cache"
          : "temporary_no_backend_cache"
        : scopedCacheKey && canPersist
          ? "backend_stored"
          : "temporary_no_backend_cache",
      aiUsed,
      skipAI,
      deterministicConfidence,
      responseSizeBytes,
      timings: buildSkillGapTimingSnapshot(timer, req)
    });

    completeInflightRequest(inflightKey, inflightDeferred, fullResult);
    if (STAGE_TIMINGS_ENABLED) {
      fullResult.cacheMetadata = {
        ...(fullResult.cacheMetadata || {}),
        stageTimings: buildSkillGapTimingSnapshot(timer, req)
      };
    }
    return res.json(fullResult);
  } catch (error) {
    failInflightRequest(inflightKey, inflightDeferred, error);
    console.error("Skill Gap Error:", {
      status: error.status || 500,
      timings: buildSkillGapTimingSnapshot(timer, req)
    });
    if (res.headersSent || res.destroyed || res.writableEnded) return;
    const status = [400, 401, 403, 409, 429, 503].includes(error.status) ? error.status : 500;
    if ([429, 503].includes(status)) res.set("Retry-After", String(error.retryAfter || 2));
    return res.status(status).json({
      message:
        status === 429 || status === 503
          ? skillGapControls.failure(status).message
          : "Analysis could not be completed. Please try again shortly."
    });
  } finally {
    if (reservation) await skillGapControls.release(reservation).catch(() => {});
    if (inflightKey && inflightSkillGapRequests.get(inflightKey)?.deferred === inflightDeferred) {
      inflightSkillGapRequests.delete(inflightKey);
    }
  }
};

module.exports = {
  analyzeSkillGap,
  clearSkillGapMemoryCache,
  getSkillGapMemoryCacheSize,
  ANALYSIS_VERSION
};
