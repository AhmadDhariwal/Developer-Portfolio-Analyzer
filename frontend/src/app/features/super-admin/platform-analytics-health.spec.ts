import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { SaAnalyticsComponent } from './analytics/sa-analytics.component';
import { SaPlatformActivityComponent } from './activity/sa-platform-activity.component';
import { SuperAdminDashboardComponent } from './dashboard/super-admin-dashboard.component';
import { SaSystemHealthComponent } from './health/sa-system-health.component';
import { SaOrganizationDetailComponent } from './organizations/sa-organization-detail.component';
import {
  PlatformCapacityResponse,
  PlatformSecuritySummary,
  PlatformSystemHealth,
} from './shared/platform-read.models';
import { SuperAdminService } from './shared/super-admin.service';

const capacitySample: PlatformCapacityResponse = {
  generatedAt: '2026-03-01T12:00:00.000Z',
  limits: {
    maxTeamsPerOrganization: 5,
    recruiterLimitPerOrg: 5,
    aiUsageLimitPerDay: 100,
  },
  platform: {
    aiDailyUsage: {
      used: 12,
      limit: 100,
      remaining: 88,
      overage: 0,
      utilizationPct: 12,
      status: 'within_limit',
      windowStartUtc: '2026-03-01T00:00:00.000Z',
      breakdown: { githubAnalyses: 6, resumeAnalyses: 4, recommendations: 2 },
    },
    totals: {
      organizations: 1,
      withinLimit: 0,
      nearLimit: 0,
      atLimit: 0,
      exceeded: 1,
      exceededDimensions: 1,
    },
  },
  organizations: [
    {
      _id: 'org-1',
      name: 'Alpha Systems',
      slug: 'alpha-systems',
      isSuspended: false,
      overallStatus: 'exceeded',
      teams: {
        used: 6,
        limit: 5,
        remaining: 0,
        overage: 1,
        utilizationPct: 120,
        status: 'exceeded',
        active: 6,
        inactive: 0,
      },
      recruiters: {
        used: 2,
        limit: 5,
        remaining: 3,
        overage: 0,
        utilizationPct: 40,
        status: 'within_limit',
        inactive: 0,
      },
    },
  ],
  total: 1,
  page: 1,
  totalPages: 1,
};

const healthSample: PlatformSystemHealth = {
  checkedAt: new Date().toISOString(),
  overallStatus: 'degraded',
  summary: { healthy: 2, degraded: 1, unavailable: 1, unconfigured: 2, unverified: 1 },
  api: {
    status: 'healthy',
    uptimeSeconds: 3665,
    maintenanceMode: false,
    settingsCache: { loaded: true, fresh: true, lastSyncedAt: '2026-03-01T12:00:00.000Z' },
    metrics: {
      sampleStatus: 'no_samples',
      totalRequests: 0,
      failedRequests: 0,
      errorRate: null,
      avgResponseTime: null,
      p95ResponseTime: null,
    },
  },
  database: { status: 'healthy', readyState: 1, latencyMs: 4, detail: 'MongoDB ping succeeded.' },
  cache: {
    status: 'unconfigured',
    configured: false,
    enabled: false,
    latencyMs: null,
    detail: 'REDIS_URL is not configured.',
  },
  integrations: [
    {
      key: 'ai:openai',
      category: 'ai',
      name: 'OpenAI',
      configured: true,
      enabled: true,
      status: 'degraded',
      lastVerifiedAt: null,
      detail: 'Provider in cooldown.',
    },
  ],
  workers: [
    {
      key: 'emailRetryQueue',
      name: 'Email Retry Queue Worker',
      running: false,
      enabled: true,
      intervalMs: 30000,
      status: 'stale',
      detail: 'Scheduler heartbeat expired.',
      source: 'shared',
      heartbeatAt: '2026-03-01T12:00:00.000Z',
      lastSuccessAt: '2026-03-01T11:00:00.000Z',
      oldestDueAgeMs: 120000,
      backlogVerified: true,
    },
  ],
};

describe('Super Admin P1.7D analytics, capacity, security and system health', () => {
  it('renders null baseline trends without fabricating +100% and binds operational capacity', () => {
    const getAnalytics = vi.fn().mockReturnValue(
      of({
        generatedAt: '2026-03-01T12:00:00.000Z',
        summary: {
          platformOverview: {
            totalOrganizations: 3,
            activeOrganizations: 2,
            suspendedOrganizations: 1,
            totalAdmins: 2,
            activeAdmins: 1,
            inactiveAdmins: 1,
            totalRecruiters: 4,
            activeRecruiters: 3,
            inactiveRecruiters: 1,
            totalDevelopers: 5,
            activeDevelopers: 5,
            inactiveDevelopers: 0,
            activeUsers: 9,
            inactiveUsers: 2,
            platformGrowthPct: null,
          },
          aiUsage: {
            scope: 'all_time',
            githubAnalyses: 10,
            resumeAnalyses: 4,
            recommendationsGenerated: 2,
            githubTrendPct: null,
            resumeTrendPct: 0,
            recommendationTrendPct: 50,
          },
          observedAiUsage: {
            status: 'available',
            scope: 'organization',
            window: { from: '2026-03-01T00:00:00Z', to: '2026-03-01T12:00:00Z' },
            executions: 2,
            attempts: 3,
            succeeded: 1,
            failed: 1,
            ambiguous: 1,
            retries: 1,
            fallbacks: 0,
            recovered: 1,
            pending: 0,
            unresolved: 1,
            inputTokens: 14,
            outputTokens: null,
            attemptsWithUsage: 0,
            costUsdNanos: null,
            pricedAttempts: 0,
            unknownCostAttempts: 3,
            providers: [{ provider: 'openai', attempts: 3 }],
          },
          recruiterPerformance: {
            activeRecruiters: 3,
            inactiveRecruiters: 1,
            candidatesAnalyzed: 7,
            matchesGenerated: 2,
            totalJobs: 0,
            openJobs: 0,
            closedJobs: 0,
            hiringSuccessPct: null,
            trendPct: null,
          },
          organizationPerformance: {
            topOrganizations: [],
            activeTeams: 4,
            inactiveTeams: 1,
            teamActivity: 5,
          },
          developerInsights: {
            topStacks: [],
            mostActiveDevelopers: [],
            developerCount: 5,
            profileCompletionPct: 80,
          },
          systemHealth: {
            sampleStatus: 'no_samples',
            serverUptimeHours: 1,
            failedRequests: 0,
            totalRequests: 0,
          },
        },
        charts: {},
      }),
    );
    const getCapacity = vi.fn().mockReturnValue(of(capacitySample));

    TestBed.configureTestingModule({
      imports: [SaAnalyticsComponent],
      providers: [
        provideRouter([]),
        {
          provide: SuperAdminService,
          useValue: {
            getOrganizations: () => of({ organizations: [] }),
            getAnalytics,
            getCapacity,
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(SaAnalyticsComponent);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('No baseline');
    expect(text).toContain('No jobs');
    expect(text).toContain('No samples');
    expect(text).toContain('Job closure rate');
    expect(text).not.toContain('Hiring success');
    expect(text).toContain('Operational Capacity');
    expect(text).toContain('Est. Daily AI Records (UTC)');
    expect(text).toContain('Document-count estimate vs configured target');
    expect(text).toContain('Observed AI provider usage');
    expect(text).toContain('Estimated AI activity by saved artifact');
    expect(text).toContain('Selected organization');
    expect(text).toContain('Unknown output');
    expect(text).toContain('of 3 attempts priced');
    expect(text).toContain('1 retries, 0 fallbacks, 1 recovered attempts');
    expect(text).toContain('3 with unknown cost');
    expect(text).toContain('Alpha Systems');
    expect(text).toContain('Exceeded');
  });

  it('displays Dashboard active organizations accurately without faking 100% system health', () => {
    TestBed.configureTestingModule({
      imports: [SuperAdminDashboardComponent],
      providers: [
        provideRouter([]),
        {
          provide: SuperAdminService,
          useValue: {
            getDashboardBundle: () =>
              of({
                dashboard: {
                  metrics: { totalOrgs: 5, activeOrgs: 3, suspendedOrgs: 2, platformGrowth: null },
                },
                analytics: {
                  summary: {
                    systemHealth: { sampleStatus: 'no_samples', avgResponseTimeMs: null },
                  },
                  comparisons: { platformOverview: { current: 2, previous: 0, deltaPct: null } },
                },
                health: healthSample,
              }),
          },
        },
      ],
    });

    const component = TestBed.createComponent(SuperAdminDashboardComponent).componentInstance;
    component.ngOnInit();
    expect(component.performanceCards.find((c) => c.label === 'Active organizations')?.value).toBe(
      3,
    );
    expect(component.metricCards.find((c) => c.label === 'System Health')?.value).toBe('Degraded');
    expect(component.comparisonCards.find((c) => c.label === 'Organizations')?.deltaText).toBe(
      'No prior baseline',
    );
  });

  it('shows operational capacity on Organization Detail page', () => {
    TestBed.configureTestingModule({
      imports: [SaOrganizationDetailComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'org-1' })) } },
        {
          provide: SuperAdminService,
          useValue: {
            getOrganizationDetail: () =>
              of({
                organization: {
                  _id: 'org-1',
                  name: 'Alpha Systems',
                  slug: 'alpha-systems',
                  description: '',
                  industry: '',
                  isSuspended: false,
                  createdAt: '2026-01-01',
                },
                teams: { records: [], page: 1, total: 6, totalPages: 1 },
                admins: { records: [], page: 1, total: 1, totalPages: 1 },
                recruiters: { records: [], page: 1, total: 2, totalPages: 1 },
                statistics: { openJobs: 1 },
              }),
            getCapacity: () => of(capacitySample),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(SaOrganizationDetailComponent);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Operational Capacity');
    expect(text).toContain('6 / 5');
    expect(text).toContain('+1 over limit');
    expect(text).toContain('·');
    expect(text).not.toMatch(/Â·|â€¦/);
  });

  it('renders platform security summary on Activity Logs page', () => {
    const security: PlatformSecuritySummary = {
      generatedAt: '2026-03-01T12:00:00.000Z',
      scopeNote: 'Platform audit events only.',
      window: { from: '2026-02-01', to: '2026-03-01', days: 29 },
      totals: {
        totalEvents: 5,
        successfulEvents: 3,
        deniedEvents: 2,
        conflictEvents: 0,
        clientErrorEvents: 0,
        serverErrorEvents: 0,
      },
      lifecycleOperations: [
        { action: 'PLATFORM_ORGANIZATION_SUSPENDED', label: 'Suspend organization', count: 3 },
      ],
      denialsByRoute: [
        { method: 'GET', routePattern: '/api/super-admin/users/:id', statusCode: 403, count: 2 },
      ],
      actors: [],
      dailySeries: [],
      recentSecurityEvents: [],
    };

    TestBed.configureTestingModule({
      imports: [SaPlatformActivityComponent],
      providers: [
        provideRouter([]),
        {
          provide: SuperAdminService,
          useValue: {
            getPlatformActivity: () => of({ logs: [], page: 1, total: 0, totalPages: 1 }),
            getSecuritySummary: () => of(security),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(SaPlatformActivityComponent);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Security & Privileged Activity Summary');
    expect(text).toContain('/api/super-admin/users/:id');
    expect(text).toContain('Suspend organization');
    expect(text).toContain('·');
    expect(text).not.toMatch(/Â·|â€¦/);
  });

  it('handles System Health status rendering, stale detection and retry on failure', () => {
    const getSystemHealth = vi
      .fn()
      .mockReturnValueOnce(throwError(() => new Error('down')))
      .mockReturnValueOnce(of({ ...healthSample, checkedAt: '2024-01-01T00:00:00.000Z' }));

    TestBed.configureTestingModule({
      imports: [SaSystemHealthComponent],
      providers: [{ provide: SuperAdminService, useValue: { getSystemHealth } }],
    });

    const fixture = TestBed.createComponent(SaSystemHealthComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.error()).toContain('Could not load platform system health');

    fixture.componentInstance.refresh();
    fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBe('');
    expect(fixture.componentInstance.isStale).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('MongoDB Primary Store');
    expect(fixture.nativeElement.textContent).toContain('Email Retry Queue Worker');
    const worker = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('tr')).find(
      (row) =>
        row.innerText?.includes('Email Retry Queue Worker') ||
        row.textContent?.includes('Email Retry Queue Worker'),
    );
    expect(worker?.textContent).toContain('Stale');
    expect(worker?.textContent).toContain('2m');
    expect(fixture.nativeElement.textContent).toContain('Last Success');
  });
});
