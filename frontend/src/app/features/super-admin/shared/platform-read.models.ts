export type CapacityStatus = 'within_limit' | 'near_limit' | 'at_limit' | 'exceeded';

export type HealthStatus = 'healthy' | 'degraded' | 'unavailable' | 'unconfigured' | 'unverified';
export type WorkerHealthStatus = HealthStatus | 'disabled' | 'idle' | 'running' | 'stale';

export interface OrganizationDirectoryPage {
  records: {
    _id: string;
    name: string;
    isActive: boolean;
    hasDirectOrganizationMembership?: boolean;
    directOrganizationMembershipStatus?: 'active' | 'invited' | 'disabled' | null;
  }[];
  page: number;
  total: number;
  totalPages: number;
}

export interface OrganizationDetail {
  organization: {
    _id: string;
    name: string;
    slug: string;
    description: string;
    industry: string;
    isSuspended: boolean;
    createdAt: string;
    ownerId?: { _id: string; name?: string } | null;
  };
  teams: OrganizationDirectoryPage;
  admins: OrganizationDirectoryPage;
  recruiters: OrganizationDirectoryPage;
  statistics: { openJobs: number };
}

export interface PlatformActivityPage {
  logs: { _id: string; action: string; method: string; statusCode: number; timestamp: string }[];
  page: number;
  total: number;
  totalPages: number;
}

export interface CapacityMetric {
  used: number;
  limit: number;
  remaining: number;
  overage: number;
  utilizationPct: number | null;
  status: CapacityStatus;
}

export interface OrganizationCapacityRecord {
  _id: string;
  name: string;
  slug: string;
  isSuspended: boolean;
  overallStatus: CapacityStatus;
  teams: CapacityMetric & { active: number; inactive: number };
  recruiters: CapacityMetric & { inactive: number };
}

export interface PlatformCapacityResponse {
  generatedAt: string;
  limits: {
    maxTeamsPerOrganization: number;
    recruiterLimitPerOrg: number;
    aiUsageLimitPerDay: number;
  };
  platform: {
    aiDailyUsage: CapacityMetric & {
      windowStartUtc: string;
      breakdown: {
        githubAnalyses: number;
        resumeAnalyses: number;
        recommendations: number;
      };
    };
    totals: {
      organizations: number;
      withinLimit: number;
      nearLimit: number;
      atLimit: number;
      exceeded: number;
      exceededDimensions: number;
    };
  };
  organizations: OrganizationCapacityRecord[];
  total: number;
  page: number;
  totalPages: number;
}

export interface PlatformSecuritySummary {
  generatedAt: string;
  scopeNote: string;
  window: { from: string; to: string; days: number };
  totals: {
    totalEvents: number;
    successfulEvents: number;
    deniedEvents: number;
    conflictEvents: number;
    clientErrorEvents: number;
    serverErrorEvents: number;
  };
  lifecycleOperations: { action: string; label: string; count: number }[];
  denialsByRoute: { method: string; routePattern: string; statusCode: number; count: number }[];
  actors: {
    actorId: string;
    name: string;
    role: string;
    totalEvents: number;
    deniedEvents: number;
  }[];
  dailySeries: {
    date: string;
    total: number;
    successful: number;
    denied: number;
    failed: number;
  }[];
  recentSecurityEvents: {
    _id: string;
    action: string;
    method: string;
    statusCode: number;
    outcome: 'success' | 'denied' | 'failure';
    timestamp: string;
  }[];
}

export interface PlatformSystemHealth {
  checkedAt: string;
  overallStatus: 'healthy' | 'degraded' | 'unavailable';
  summary: {
    healthy: number;
    degraded: number;
    unavailable: number;
    unconfigured: number;
    unverified: number;
  };
  api: {
    status: HealthStatus;
    uptimeSeconds: number;
    maintenanceMode: boolean;
    settingsCache: {
      loaded: boolean;
      fresh: boolean;
      lastSyncedAt: string | null;
    };
    metrics: {
      sampleStatus: 'sampled' | 'no_samples';
      totalRequests: number;
      failedRequests: number;
      errorRate: number | null;
      avgResponseTime: number | null;
      p95ResponseTime: number | null;
    };
  };
  database: {
    status: HealthStatus;
    readyState: number;
    latencyMs: number | null;
    detail: string;
  };
  cache: {
    status: HealthStatus;
    configured: boolean;
    enabled: boolean;
    latencyMs: number | null;
    detail: string;
  };
  integrations: {
    key: string;
    category: string;
    name: string;
    configured: boolean;
    enabled: boolean;
    status: HealthStatus;
    lastVerifiedAt: string | null;
    detail: string;
  }[];
  workers: {
    key: string;
    name: string;
    running: boolean;
    enabled: boolean;
    intervalMs: number | null;
    status: WorkerHealthStatus;
    detail: string;
    source?: 'shared' | 'local';
    heartbeatAt?: string | null;
    lastSuccessAt?: string | null;
    oldestDueAt?: string | null;
    oldestDueAgeMs?: number | null;
    backlogVerified?: boolean;
  }[];
}
