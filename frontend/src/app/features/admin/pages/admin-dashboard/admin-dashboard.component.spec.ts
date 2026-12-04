import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Chart } from 'chart.js';
import { Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminModule } from '../../admin.module';
import { ThemeService } from '../../../../shared/services/theme.service';
import { AdminHiringService } from '../../services/admin-hiring.service';
import { AdminConsoleService } from '../admin-console/admin-console.service';
import {
  AdminPerformanceService,
  PerformanceData,
} from '../admin-performance/admin-performance.service';
import { AdminDashboardPageComponent } from './admin-dashboard.component';

describe('AdminDashboardPageComponent', () => {
  let component: AdminDashboardPageComponent;
  const getPerformance = vi.fn<AdminPerformanceService['getPerformance']>();

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [AdminModule],
      providers: [{ provide: ChangeDetectorRef, useValue: { markForCheck: () => {} } }],
    });
    getPerformance.mockReset();
    component = TestBed.runInInjectionContext(
      () =>
        new AdminDashboardPageComponent(
          {} as AdminHiringService,
          {} as AdminConsoleService,
          { getPerformance } as unknown as AdminPerformanceService,
          {} as Router,
        ),
    );
  });

  it('provides valid Chart.js scales with and without a secondary axis', () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockReturnValue(null);

    try {
      for (const titles of [undefined, { leftTitle: 'Score', rightTitle: 'Candidates' }]) {
        // Chart.js resolves and validates scales before it acquires a drawing context.
        const chart = new Chart<'bar' | 'line'>(canvas, {
          type: 'bar',
          data: {
            labels: ['Team'],
            datasets: [{ data: [1], ...(titles && { type: 'line', yAxisID: 'y1' }) }],
          },
          options: component['buildChartOptions'](titles),
        });
        try {
          expect(logError).not.toHaveBeenCalledWith('Invalid scale configuration for scale: y1');
          if (titles) {
            expect(chart.options!.scales?.['y1']).toMatchObject({ axis: 'y', position: 'right' });
          } else {
            expect(chart.options!.scales?.['y1']).toBeUndefined();
          }
        } finally {
          chart.destroy();
        }
      }
    } finally {
      logError.mockRestore();
    }
  });

  it('redraws charts with resolved shared colors when the active theme changes', () => {
    const theme = TestBed.inject(ThemeService);
    const render = vi.spyOn(component as any, 'renderCharts').mockImplementation(() => {});
    const root = document.documentElement;
    const originalStyle = root.getAttribute('style');
    const originalPreference = theme.preference();
    try {
      for (const [mode, label] of [
        ['light', '#475569'],
        ['dark', '#cbd5e1'],
      ] as const) {
        theme.setTheme(mode);
        root.style.setProperty('--chart-label', label);
        root.style.setProperty('--chart-tick', label);
        TestBed.tick();
        component.ngAfterViewChecked();
        expect(component['buildChartOptions']()).toMatchObject({
          plugins: { legend: { labels: { color: label } } },
          scales: { x: { ticks: { color: label } }, y: { ticks: { color: label } } },
        });
      }
      expect(render).toHaveBeenCalledTimes(2);
    } finally {
      theme.setTheme(originalPreference);
      if (originalStyle === null) root.removeAttribute('style');
      else root.setAttribute('style', originalStyle);
      render.mockRestore();
    }
  });

  it('keeps the latest filter request and stays loading while an invalid filter is retried', () => {
    const oldResponse = new Subject<PerformanceData>();
    const filterResponse = new Subject<PerformanceData>();
    const fallbackResponse = new Subject<PerformanceData>();
    getPerformance
      .mockReturnValueOnce(oldResponse)
      .mockReturnValueOnce(filterResponse)
      .mockReturnValueOnce(fallbackResponse);
    const emptyResponse = {
      filters: { teams: [], recruiters: [], stacks: [], jobStatuses: [] },
      teamMetrics: [],
      recruiterMetrics: [],
      hiringAnalytics: {
        total: 0,
        open: 0,
        draft: 0,
        closed: 0,
        invitationFunnel: { accepted: 0 },
      },
      recentActivity: [],
    } as unknown as PerformanceData;

    component.loadPerformance();
    component.selectedTeamId = 'removed-team';
    component.onTeamChange();
    expect(oldResponse.observed).toBe(false);
    oldResponse.next(emptyResponse);
    expect(component.performance).toBeNull();

    filterResponse.next(emptyResponse);
    expect(getPerformance).toHaveBeenCalledTimes(3);
    expect(getPerformance.mock.lastCall?.[1]?.teamId).toBeUndefined();
    expect(component.loading).toBe(true);
    fallbackResponse.next(emptyResponse);
    expect(component.loading).toBe(false);
    expect(component.initialized).toBe(true);
    expect(component.performance).toBe(emptyResponse);
    expect(component.hasPerformanceData).toBe(false);

    getPerformance.mockReturnValueOnce(throwError(() => new Error('Analytics unavailable')));
    component.loadPerformance();
    expect(component.analyticsLoadFailed).toBe(true);
    expect(component.refreshing).toBe(false);
    expect(component.error).toBe('Failed to load organization analytics.');
  });

  it('starts with All teams even when the organization has a saved default team', () => {
    const performance = {
      filters: {
        teams: [{ _id: 'team-1', name: 'Platform Team' }],
        recruiters: [],
        stacks: [],
        jobStatuses: [],
      },
      teamMetrics: [],
      recruiterMetrics: [],
      hiringAnalytics: {
        total: 0,
        open: 0,
        draft: 0,
        closed: 0,
        invitationFunnel: { accepted: 0 },
      },
      recentActivity: [],
    } as unknown as PerformanceData;
    const overview = {
      organizationId: 'org-1',
      recruitersCount: 1,
      jobsCount: 0,
      globalDevelopersCount: 0,
      pendingInvitationsCount: 0,
      activeTeamsCount: 1,
      recentActivityCount: 0,
      recentActivity: [],
    };
    const adminService = {
      getOverview: () => of(overview),
      getRecruiters: () => of([]),
      getDevelopers: () => of({ developers: [] }),
    };
    const consoleService = {
      getPreferences: () =>
        of({
          organization: {
            dashboardConfig: {
              preferredDateRangeDays: 14,
              defaultTeamId: 'team-1',
            },
          },
        }),
    };
    getPerformance.mockReturnValue(of(performance));

    const page = TestBed.runInInjectionContext(
      () =>
        new AdminDashboardPageComponent(
          adminService as unknown as AdminHiringService,
          consoleService as unknown as AdminConsoleService,
          { getPerformance } as unknown as AdminPerformanceService,
          {} as Router,
        ),
    );

    page.loadDashboard();

    expect(page.selectedTeamId).toBe('');
    expect(getPerformance).toHaveBeenCalledWith(14, {
      teamId: undefined,
      recruiterId: undefined,
      stack: undefined,
      jobStatus: undefined,
    });
  });

  it('uses the all teams invitation total and falls back only when that value is unavailable', () => {
    component.overview.pendingInvitationsCount = 4;
    component.performance = {
      summary: { pendingInvitations: 2 },
    } as unknown as PerformanceData;

    expect(component.pendingInvitationsDisplay).toBe('2');

    component.performance = {
      summary: { pendingInvitations: undefined },
    } as unknown as PerformanceData;
    expect(component.pendingInvitationsDisplay).toBe('4');

    component.performance = {
      summary: { pendingInvitations: null as unknown as number },
    } as unknown as PerformanceData;
    expect(component.pendingInvitationsDisplay).toBe('4');

    component.performance = {} as PerformanceData;
    expect(component.pendingInvitationsDisplay).toBe('4');

    component.overview.pendingInvitationsCount = Number.NaN;
    expect(component.pendingInvitationsDisplay).toBe('—');
  });

  it('uses a selected team invitation total without falling back to the organization count', () => {
    component.selectedTeamId = 'team-1';
    component.overview.pendingInvitationsCount = 5;
    component.performance = {
      summary: { pendingInvitations: 2 },
    } as unknown as PerformanceData;
    expect(component.pendingInvitationsDisplay).toBe('2');

    component.performance = {
      summary: { pendingInvitations: 0 },
    } as unknown as PerformanceData;
    expect(component.pendingInvitationsDisplay).toBe('0');
  });

  it('shows an unavailable value for a selected team when its invitation total is missing', () => {
    component.selectedTeamId = 'team-1';
    component.overview.pendingInvitationsCount = 5;
    component.performance = {
      summary: { pendingInvitations: undefined },
    } as unknown as PerformanceData;
    expect(component.pendingInvitationsDisplay).toBe('—');

    component.performance = {
      summary: { pendingInvitations: null as unknown as number },
    } as unknown as PerformanceData;
    expect(component.pendingInvitationsDisplay).toBe('—');

    component.performance = {} as PerformanceData;
    expect(component.pendingInvitationsDisplay).toBe('—');
  });

  it('updates the invitation KPI when switching between teams and All teams', () => {
    const filters = {
      teams: [
        { _id: 'team-1', name: 'Platform Team' },
        { _id: 'team-2', name: 'Product Team' },
      ],
      recruiters: [],
      stacks: [],
      jobStatuses: [],
    };
    const teamOne = {
      filters,
      summary: { pendingInvitations: 3 },
    } as unknown as PerformanceData;
    const teamTwo = {
      filters,
      summary: { pendingInvitations: 0 },
    } as unknown as PerformanceData;
    const allTeams = {
      filters,
      summary: { pendingInvitations: 5 },
    } as unknown as PerformanceData;
    component.overview.pendingInvitationsCount = 5;
    getPerformance
      .mockReturnValueOnce(of(teamOne))
      .mockReturnValueOnce(of(teamTwo))
      .mockReturnValueOnce(of(allTeams));

    component.selectedTeamId = 'team-1';
    component.onTeamChange();
    expect(component.pendingInvitationsDisplay).toBe('3');

    component.selectedTeamId = 'team-2';
    component.onTeamChange();
    expect(getPerformance.mock.lastCall?.[1]?.teamId).toBe('team-2');
    expect(component.pendingInvitationsDisplay).toBe('0');

    component.selectedTeamId = '';
    component.onTeamChange();
    expect(getPerformance.mock.lastCall?.[1]?.teamId).toBeUndefined();
    expect(component.pendingInvitationsDisplay).toBe('5');
  });

  it('renders zero pending invitations in the template for a selected team without falling back to the organization total', async () => {
    const baseFilters = {
      teams: [
        { _id: 'team-1', name: 'Platform Team' },
        { _id: 'team-2', name: 'Product Team' },
      ],
      recruiters: [],
      stacks: [],
      jobStatuses: [],
    };
    const perfPayload = (pendingInvitations: number | undefined, totalJobs = 2) => ({
      period: { days: 30, since: '2026-10-27T00:00:00.000Z' },
      filters: baseFilters,
      summary: {
        totalRecruiters: 1,
        activeRecruiters: 1,
        totalTeams: 1,
        pendingInvitations,
        totalJobs,
        openJobs: totalJobs,
        draftJobs: 0,
        closedJobs: 0,
        matchesGenerated: 0,
        aiRankUsage: 0,
        topTeam: 'Platform Team',
        topRecruiter: 'Ava',
        organizationPerformanceScore: 50,
      },
      recruiterMetrics: [],
      teamMetrics: [],
      hiringAnalytics: {
        open: totalJobs,
        draft: 0,
        closed: 0,
        total: totalJobs,
        recentTotal: totalJobs,
        stackDistribution: [],
        monthlyTrend: [],
        invitationFunnel: {
          total: pendingInvitations ?? 0,
          pending: pendingInvitations,
          accepted: 0,
          revoked: 0,
          expired: 0,
        },
        acceptanceRate: 0,
      },
      aiStats: { totalAnalyses: 0, recentAnalyses: 0, analysesByRecruiter: [] },
      recentActivity: [],
    });

    const getPerf = vi
      .fn()
      .mockReturnValueOnce(of(perfPayload(4, 3)))
      .mockReturnValueOnce(of(perfPayload(0, 1)))
      .mockReturnValueOnce(of(perfPayload(undefined, 1)))
      .mockReturnValueOnce(of(perfPayload(4, 3)));

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AdminModule],
      providers: [
        {
          provide: AdminHiringService,
          useValue: {
            getOverview: () =>
              of({
                organizationId: 'org-1',
                recruitersCount: 2,
                jobsCount: 3,
                globalDevelopersCount: 5,
                pendingInvitationsCount: 4,
                activeTeamsCount: 2,
                recentActivityCount: 0,
                recentActivity: [],
              }),
            getRecruiters: () => of({ recruiters: [] }),
            getDevelopers: () => of({ developers: [], pagination: { total: 0 } }),
          },
        },
        {
          provide: AdminConsoleService,
          useValue: {
            getPreferences: () =>
              of({
                organization: {
                  _id: 'org-1',
                  name: 'Nexora Systems',
                  dashboardConfig: { preferredDateRangeDays: 30, defaultTeamId: null },
                },
              }),
          },
        },
        {
          provide: AdminPerformanceService,
          useValue: { getPerformance: getPerf },
        },
        provideRouter([]),
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(AdminDashboardPageComponent);
    fixture.detectChanges();
    const readPending = () => {
      const items = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('.overview-band__item'),
      );
      const target = items.find(
        (el) =>
          el.querySelector('.overview-band__label')?.textContent?.trim() === 'Pending Invitations',
      );
      return target?.querySelector('.overview-band__value')?.textContent?.trim();
    };

    expect(fixture.componentInstance.selectedTeamId).toBe('');
    expect(readPending()).toBe('4');

    fixture.componentInstance.selectedTeamId = 'team-2';
    fixture.componentInstance.onTeamChange();
    fixture.detectChanges();
    expect(readPending()).toBe('0');

    fixture.componentInstance.selectedTeamId = 'team-2';
    fixture.componentInstance.onTeamChange();
    fixture.detectChanges();
    expect(readPending()).toBe('—');

    fixture.componentInstance.resetFilters();
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedTeamId).toBe('');
    expect(readPending()).toBe('4');
  });

  it('destroys rendered charts when analytics fail or the page is destroyed', () => {
    getPerformance.mockReturnValueOnce(throwError(() => new Error('Analytics unavailable')));
    const previousChart = { destroy: vi.fn() } as unknown as Chart;
    component['teamChart'] = previousChart;
    component.loadPerformance();
    component.ngAfterViewChecked();
    expect(previousChart.destroy).toHaveBeenCalledOnce();
    expect(component['teamChart']).toBeNull();

    const activeChart = { destroy: vi.fn() } as unknown as Chart;
    component['funnelChart'] = activeChart;
    component.ngOnDestroy();
    expect(activeChart.destroy).toHaveBeenCalledOnce();
    expect(component['funnelChart']).toBeNull();
  });

  it('renders a single Hiring Funnel chart without duplicating the Hiring Funnel card or raw Org ID banner', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AdminModule],
      providers: [
        {
          provide: AdminHiringService,
          useValue: {
            getOverview: () =>
              of({
                organizationId: 'org-1',
                recruitersCount: 3,
                jobsCount: 4,
                globalDevelopersCount: 12,
                pendingInvitationsCount: 1,
                activeTeamsCount: 2,
                recentActivityCount: 1,
                recentActivity: [],
              }),
            getRecruiters: () => of({ recruiters: [] }),
            getDevelopers: () => of({ developers: [], pagination: { total: 0 } }),
          },
        },
        {
          provide: AdminConsoleService,
          useValue: {
            getPreferences: () =>
              of({
                organization: {
                  _id: 'org-1',
                  name: 'Nexora Systems',
                  slug: 'nexora',
                  ownerId: 'owner-1',
                  description: 'Engineering Org',
                  createdAt: '2026-01-01T00:00:00.000Z',
                  dashboardConfig: { preferredDateRangeDays: 30 },
                },
              }),
          },
        },
        {
          provide: AdminPerformanceService,
          useValue: {
            getPerformance: () =>
              of({
                period: { days: 30, since: '2026-10-27T00:00:00.000Z' },
                filters: {
                  selectedTeamId: '',
                  selectedRecruiterId: '',
                  selectedStack: '',
                  selectedJobStatus: '',
                  teams: [],
                  recruiters: [],
                  stacks: [],
                  jobStatuses: [],
                },
                summary: {
                  totalRecruiters: 3,
                  activeRecruiters: 3,
                  totalTeams: 2,
                  pendingInvitations: 1,
                  totalJobs: 4,
                  recentJobs: 2,
                  openJobs: 2,
                  draftJobs: 1,
                  closedJobs: 1,
                  aiUsageCount: 5,
                  matchesGenerated: 8,
                  topTeam: 'Core',
                  topRecruiter: 'Ava',
                  organizationPerformanceScore: 80,
                },
                recruiterMetrics: [],
                teamMetrics: [],
                hiringAnalytics: {
                  open: 2,
                  draft: 1,
                  closed: 1,
                  total: 4,
                  recentTotal: 2,
                  stackDistribution: [],
                  monthlyTrend: [],
                  invitationFunnel: { total: 3, pending: 1, accepted: 2, revoked: 0, expired: 0 },
                  invitationAcceptanceRate: 67,
                },
                developerAnalytics: {
                  total: 12,
                  publicCount: 10,
                  recentAnalyzed: 4,
                  topStacks: [],
                  topSkills: [],
                  experienceLevels: [],
                  scoreDistribution: [],
                },
                activityBreakdown: [],
                auditHeatmap: [],
                recentActions: [],
              }),
          },
        },
        provideRouter([]),
      ],
    }).compileComponents();

    const pageFixture = TestBed.createComponent(AdminDashboardPageComponent);
    pageFixture.detectChanges();
    const html = pageFixture.nativeElement as HTMLElement;
    const headings = Array.from(html.querySelectorAll('h2, h3')).map((el) =>
      el.textContent?.trim(),
    );
    expect(headings.filter((text) => text === 'Job status and recruiter invitations')).toHaveLength(
      1,
    );
    expect(headings).toContain('Invitations & Stack Demand');
    const overviewLabels = Array.from(html.querySelectorAll('.overview-band__label')).map((el) =>
      el.textContent?.trim(),
    );
    expect(overviewLabels).not.toContain('Org ID');
    expect(overviewLabels).toContain('Scope');
  });

  it('starts performance loading immediately after preferences without waiting on developers and caches derived arrays', () => {
    const developersPending = new Subject<{ developers: any[] }>();
    const developersNext = new Subject<{ developers: any[] }>();
    const overview$ = new Subject<any>();
    const recruiters$ = new Subject<any[]>();
    const preferences$ = new Subject<any>();
    const performance$ = new Subject<PerformanceData>();

    getPerformance.mockReturnValue(performance$.asObservable());
    const getDevelopers = vi
      .fn()
      .mockReturnValueOnce(developersPending.asObservable())
      .mockReturnValueOnce(developersNext.asObservable());

    const page = TestBed.runInInjectionContext(
      () =>
        new AdminDashboardPageComponent(
          {
            getOverview: () => overview$.asObservable(),
            getRecruiters: () => recruiters$.asObservable(),
            getDevelopers,
          } as unknown as AdminHiringService,
          { getPreferences: () => preferences$.asObservable() } as unknown as AdminConsoleService,
          { getPerformance } as unknown as AdminPerformanceService,
          {} as Router,
        ),
    );

    page.loadDashboard();
    expect(getPerformance).not.toHaveBeenCalled();

    preferences$.next({ organization: { dashboardConfig: { preferredDateRangeDays: 7 } } });
    preferences$.complete();

    // Performance must start immediately without waiting for developers or overview/recruiters.
    expect(getPerformance).toHaveBeenCalledOnce();
    expect(getPerformance).toHaveBeenCalledWith(7, {
      teamId: undefined,
      recruiterId: undefined,
      stack: undefined,
      jobStatus: undefined,
    });

    overview$.next({
      organizationId: 'org-1',
      recruitersCount: 1,
      jobsCount: 1,
      globalDevelopersCount: 2,
      pendingInvitationsCount: 0,
      activeTeamsCount: 1,
      recentActivityCount: 0,
      recentActivity: [],
    });
    overview$.complete();
    recruiters$.next([]);
    recruiters$.complete();
    performance$.next({
      summary: { organizationPerformanceScore: 90, pendingInvitations: 1 },
      teamMetrics: [
        { _id: 't1', name: 'A', performanceScore: 80, engagementScore: 80 },
        { _id: 't2', name: 'B', performanceScore: 95, engagementScore: 90 },
      ],
      recruiterMetrics: [{ _id: 'r1', name: 'Ava' }],
      hiringAnalytics: {
        total: 3,
        open: 2,
        draft: 1,
        closed: 0,
        invitationFunnel: { accepted: 1 },
        monthlyTrend: [{ label: 'Jan', count: 2 }],
      },
      recentActivity: [],
    } as unknown as PerformanceData);
    performance$.complete();

    expect(page.loading).toBe(false);
    expect(page.topTeams).toBe(page.topTeams);
    expect(page.lowActivityTeams).toBe(page.lowActivityTeams);
    expect(page.hiringFunnelLegend).toBe(page.hiringFunnelLegend);
    expect(page.topTeams.map((t) => t._id)).toEqual(['t2', 't1']);

    // Late response after a new load cycle must be ignored.
    page.refreshAll();
    developersPending.next({ developers: [{ _id: 'stale-dev', name: 'Stale Dev' }] });
    expect(page.developers).toEqual([]);
  });
});
