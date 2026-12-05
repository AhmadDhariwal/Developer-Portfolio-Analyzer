import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewChild,
  effect,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { Chart } from 'chart.js';
import { registerAppCharts } from '../../../shared/utils/chart-registration';
import { ThemeService } from '../../../shared/services/theme.service';
import { WorkspaceRoutePreloaderService } from '../../../core/services/workspace-route-preloader.service';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import { SuperAdminService } from '../shared/super-admin.service';
import {
  DashboardActivityItem,
  DashboardComparisonCard,
  DashboardMetricCard,
  DashboardPerformanceCard,
  DashboardTone,
} from './components/dashboard.types';
import { SaDashboardActivityGridComponent } from './components/sa-dashboard-activity-grid.component';
import { SaDashboardComparisonsComponent } from './components/sa-dashboard-comparisons.component';
import { SaDashboardKpiGridComponent } from './components/sa-dashboard-kpi-grid.component';

registerAppCharts();

type Tone = DashboardTone;
type MetricCard = DashboardMetricCard;
type PerformanceCard = DashboardPerformanceCard;
type ComparisonCard = DashboardComparisonCard;
type ActivityItem = DashboardActivityItem;

@Component({
  selector: 'app-super-admin-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    SaPageHeaderComponent,
    SaDashboardKpiGridComponent,
    SaDashboardActivityGridComponent,
    SaDashboardComparisonsComponent,
  ],
  templateUrl: './super-admin-dashboard.component.html',
  styleUrls: ['./super-admin-dashboard.component.scss'],
})
export class SuperAdminDashboardComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('userGrowthChart') userGrowthRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('roleDistChart') roleDistRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('stackDistChart') stackDistRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('analysisChart') analysisRef!: ElementRef<HTMLCanvasElement>;

  private readonly theme = inject(ThemeService);
  private readonly routePreloader = inject(WorkspaceRoutePreloaderService, { optional: true });
  private cancelRoutePreload?: () => void;
  analyticsUnavailable = false;
  healthUnavailable = false;
  loading = true;
  error = '';

  metrics: any = {};
  systemHealth: any = null;
  latestOrgs: any[] = [];
  topDevelopers: any[] = [];
  activeAdmins: any[] = [];
  recentActivity = {
    organizations: [] as ActivityItem[],
    recruiterInvites: [] as ActivityItem[],
    developerRegistrations: [] as ActivityItem[],
    aiAnalyses: [] as ActivityItem[],
  };

  summary: any = {};
  comparisons: any = {};
  charts: any = {};

  private loadRequest?: Subscription;
  private chartInstances: Chart[] = [];
  private dataReady = false;
  private viewReady = false;
  private cachedMetricCards: MetricCard[] = [];
  private cachedPerformanceCards: PerformanceCard[] = [];
  private cachedComparisonCards: ComparisonCard[] = [];
  private cachedActivityGroups: Array<{
    title: string;
    items: ActivityItem[];
    empty: string;
    tone: Tone;
  }> = [];

  constructor(
    private readonly sa: SuperAdminService,
    private readonly cdr: ChangeDetectorRef,
    private readonly destroyRef: DestroyRef,
  ) {
    this.rebuildDerivedCards();
    effect(() => {
      this.theme.activeTheme();
      if (this.viewReady && this.dataReady) this.buildCharts();
    });
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loadRequest?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.loadRequest = this.sa
      .getDashboardBundle()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          const dashboard = res?.dashboard ?? {};
          const analytics = res?.analytics ?? {};
          const health = res?.health ?? null;
          this.analyticsUnavailable = analytics.unavailable === true;
          this.healthUnavailable = health?.unavailable === true;
          this.systemHealth = health && !health.unavailable ? health : null;

          this.metrics = dashboard?.metrics ?? {};
          this.latestOrgs = dashboard?.latestOrgs ?? [];
          this.topDevelopers = dashboard?.topDevelopers ?? [];
          this.activeAdmins = dashboard?.activeAdmins ?? [];
          this.recentActivity = dashboard?.recentActivity ?? this.recentActivity;
          this.summary = analytics?.summary ?? {};
          this.comparisons = analytics?.comparisons ?? {};
          this.charts = dashboard?.charts ?? {};
          this.rebuildDerivedCards();

          this.error = '';
          this.loading = false;
          this.dataReady = true;
          this.cancelRoutePreload?.();
          this.cancelRoutePreload = this.routePreloader?.scheduleForRole('super_admin');

          setTimeout(() => {
            try {
              this.cdr.detectChanges();
            } catch {}

            if (this.viewReady) {
              this.buildCharts();
            }
          }, 0);
        },
        error: () => {
          this.loading = false;
          this.error = 'Unable to load dashboard data right now.';
          try {
            this.cdr.detectChanges();
          } catch {}
        },
      });
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    if (this.dataReady) {
      setTimeout(() => {
        try {
          this.cdr.detectChanges();
        } catch {}
        this.buildCharts();
      }, 0);
    }
  }

  ngOnDestroy(): void {
    this.cancelRoutePreload?.();
    this.destroyCharts();
  }

  get metricCards(): MetricCard[] {
    return this.cachedMetricCards;
  }

  get performanceCards(): PerformanceCard[] {
    return this.cachedPerformanceCards;
  }

  get comparisonCards(): ComparisonCard[] {
    return this.cachedComparisonCards;
  }

  get activityGroups(): Array<{ title: string; items: ActivityItem[]; empty: string; tone: Tone }> {
    return this.cachedActivityGroups;
  }

  private rebuildDerivedCards(): void {
    this.cachedMetricCards = this.buildMetricCards();
    this.cachedPerformanceCards = this.buildPerformanceCards();
    this.cachedComparisonCards = this.buildComparisonCards();
    this.cachedActivityGroups = this.buildActivityGroups();
  }

  private buildMetricCards(): MetricCard[] {
    const platformDelta =
      this.comparisons?.platformOverview?.deltaPct ?? this.metrics.platformGrowth ?? null;
    const orgSeries = this.charts?.userGrowth?.organizations ?? [];
    const recruiterSeries = this.charts?.userGrowth?.recruiters ?? [];
    const developerSeries = this.charts?.userGrowth?.developers ?? [];
    const analysisSeries = this.charts?.analysisGrowth ?? [];
    const health = this.summary?.systemHealth ?? {};
    const overallStatus = this.systemHealth?.overallStatus;
    const dbLatency = this.systemHealth?.database?.latencyMs;
    const healthLabel = overallStatus
      ? overallStatus.charAt(0).toUpperCase() + overallStatus.slice(1)
      : this.healthUnavailable
        ? 'Unavailable'
        : this.analyticsUnavailable
          ? 'Unavailable'
          : health.sampleStatus === 'sampled'
            ? 'Sampled'
            : 'Pending check';

    return [
      {
        label: 'Organizations',
        value: this.metrics.totalOrgs ?? 0,
        sub: `${this.metrics.activeOrgs ?? 0} active · ${this.metrics.suspendedOrgs ?? 0} suspended`,
        trendText: this.trendLabel(platformDelta),
        sparkline: this.sparkline(orgSeries),
        tone: 'blue',
        link: '../organizations',
      },
      {
        label: 'Recruiters',
        value: this.metrics.totalRecruiters ?? 0,
        sub: `${this.metrics.activeRecruiters ?? 0} active · ${this.metrics.inactiveRecruiters ?? 0} inactive`,
        trendText: this.trendLabel(this.summary?.recruiterPerformance?.trendPct),
        sparkline: this.sparkline(recruiterSeries),
        tone: 'green',
        link: '../recruiters',
      },
      {
        label: 'Developers',
        value: this.metrics.totalDevelopers ?? 0,
        sub: `${this.metrics.activeDevelopers ?? 0} active · ${this.metrics.inactiveDevelopers ?? 0} inactive`,
        trendText: this.trendLabel(this.summary?.developerInsights?.githubActivityTrendPct),
        sparkline: this.sparkline(developerSeries),
        tone: 'orange',
        link: '../developers',
      },
      {
        label: 'AI Analyses',
        value: this.metrics.totalAnalyses ?? 0,
        sub: `${this.metrics.totalResumeAnalyses ?? 0} resumes · ${this.metrics.totalRecommendations ?? 0} recs`,
        trendText: this.trendLabel(this.summary?.aiUsage?.githubTrendPct),
        sparkline: this.sparkline(analysisSeries),
        tone: 'purple',
        link: '../analytics',
      },
      {
        label: 'Platform Growth',
        value:
          platformDelta === null || platformDelta === undefined
            ? 'No baseline'
            : `${platformDelta >= 0 ? '+' : ''}${platformDelta}%`,
        sub: `${this.metrics.recentOrgs ?? 0} new orgs in 30 days`,
        trendText: this.trendLabel(platformDelta),
        sparkline: this.sparkline(orgSeries),
        tone: platformDelta !== null && Number(platformDelta) < 0 ? 'red' : 'indigo',
        link: null,
      },
      {
        label: 'System Health',
        value: healthLabel,
        sub:
          dbLatency !== null && dbLatency !== undefined
            ? `MongoDB ${dbLatency} ms · ${health.sampleStatus === 'sampled' ? `${health.avgResponseTimeMs ?? 0} ms API` : 'No API samples'}`
            : health.sampleStatus === 'sampled'
              ? `${Number(health.avgResponseTimeMs || 0)} ms avg response`
              : 'No HTTP samples recorded yet',
        trendText:
          health.sampleStatus === 'sampled' && health.errorRatePct !== null
            ? `${Number(health.errorRatePct || 0)}% error rate`
            : 'Open runtime checks',
        sparkline: '',
        tone:
          overallStatus === 'unavailable'
            ? 'red'
            : overallStatus === 'degraded'
              ? 'orange'
              : 'teal',
        link: '../health',
      },
    ];
  }

  private buildPerformanceCards(): PerformanceCard[] {
    const platform = this.summary?.platformOverview ?? {};
    const recruiter = this.summary?.recruiterPerformance ?? {};
    const ai = this.summary?.aiUsage ?? {};
    const developer = this.summary?.developerInsights ?? {};
    const health = this.summary?.systemHealth ?? {};

    return [
      {
        label: 'Active organizations',
        value: Number(this.metrics.activeOrgs ?? platform.activeOrganizations ?? 0),
        sub: `${Number(this.metrics.suspendedOrgs ?? platform.suspendedOrganizations ?? 0)} suspended · ${Number(this.metrics.activeTeams ?? platform.activeTeams ?? 0)} active teams`,
        tone: 'blue',
      },
      {
        label: 'Recruiter activity',
        value: Number(recruiter.activeRecruiters ?? this.metrics.activeRecruiters ?? 0),
        sub: `${Number(recruiter.candidatesAnalyzed ?? 0)} analyzed · ${Number(recruiter.matchesGenerated ?? this.metrics.totalMatches ?? 0)} matches`,
        tone: 'green',
      },
      {
        label: 'AI usage',
        value: Number(
          ai.totalAnalyses ??
            (ai.githubAnalyses || 0) +
              (ai.resumeAnalyses || 0) +
              (ai.recommendationsGenerated || 0),
        ),
        sub: `${Number(ai.githubAnalyses || 0)} GitHub · ${Number(ai.resumeAnalyses || 0)} resume`,
        tone: 'purple',
      },
      {
        label: 'Developer activity',
        value: Number(this.metrics.activeDevelopers ?? platform.activeDevelopers ?? 0),
        sub:
          developer.profileCompletionPct !== null && developer.profileCompletionPct !== undefined
            ? `${Number(developer.profileCompletionPct)}% avg profile completion`
            : 'No developer profiles in scope',
        tone: 'orange',
      },
      {
        label: 'Platform growth',
        value:
          platform.platformGrowthPct !== null && platform.platformGrowthPct !== undefined
            ? `${Number(platform.platformGrowthPct)}%`
            : 'No baseline',
        sub: `${Number(this.metrics.recentOrgs ?? 0)} new orgs · ${Number(this.metrics.recentUsers ?? 0)} new accounts (30d)`,
        tone: 'indigo',
      },
      {
        label: 'API / system health',
        value:
          health.sampleStatus === 'sampled' && health.errorRatePct !== null
            ? `${Number(health.errorRatePct || 0)}% errors`
            : this.systemHealth?.overallStatus
              ? String(this.systemHealth.overallStatus).toUpperCase()
              : 'No samples',
        sub:
          health.sampleStatus === 'sampled'
            ? `${Number(health.avgResponseTimeMs || 0)} ms avg · ${Number(health.totalRequests || 0)} requests`
            : 'No HTTP traffic sampled yet',
        tone: 'teal',
      },
    ];
  }

  private buildComparisonCards(): ComparisonCard[] {
    const platform = this.comparisons?.platformOverview ?? {};
    const ai = this.comparisons?.aiUsage ?? {};
    const recruiter = this.comparisons?.recruiterPerformance ?? {};
    const recommendation = this.comparisons?.recommendations ?? {};
    const aiSeries = this.charts?.analysisGrowth ?? [];

    return [
      {
        label: 'Organizations',
        current: Number(platform.current || 0),
        previous: Number(platform.previous || 0),
        delta: Number(platform.deltaPct ?? 0),
        deltaText: this.trendLabel(platform.deltaPct),
        sparkline: this.sparkline(this.charts?.userGrowth?.organizations ?? []),
        tone: 'blue',
      },
      {
        label: 'GitHub AI analyses',
        current: Number(ai.current || 0),
        previous: Number(ai.previous || 0),
        delta: Number(ai.deltaPct ?? 0),
        deltaText: this.trendLabel(ai.deltaPct),
        sparkline: this.sparkline(aiSeries),
        tone: 'purple',
      },
      {
        label: 'Recruiter pipeline',
        current: Number(recruiter.current || 0),
        previous: Number(recruiter.previous || 0),
        delta: Number(recruiter.deltaPct ?? 0),
        deltaText: this.trendLabel(recruiter.deltaPct),
        sparkline: this.sparkline(this.charts?.userGrowth?.recruiters ?? []),
        tone: 'green',
      },
      {
        label: 'AI recommendations',
        current: Number(recommendation.current || 0),
        previous: Number(recommendation.previous || 0),
        delta: Number(recommendation.deltaPct ?? 0),
        deltaText: this.trendLabel(recommendation.deltaPct),
        sparkline: this.sparkline(aiSeries),
        tone: 'orange',
      },
    ];
  }

  private buildActivityGroups(): Array<{
    title: string;
    items: ActivityItem[];
    empty: string;
    tone: Tone;
  }> {
    return [
      {
        title: 'New organizations',
        items: this.recentActivity.organizations ?? [],
        empty: 'No organizations have been created yet.',
        tone: 'blue',
      },
      {
        title: 'Recruiter invites',
        items: this.recentActivity.recruiterInvites ?? [],
        empty: 'No recruiter invitations yet.',
        tone: 'purple',
      },
      {
        title: 'Developer registrations',
        items: this.recentActivity.developerRegistrations ?? [],
        empty: 'No developer registrations yet.',
        tone: 'green',
      },
      {
        title: 'AI analyses generated',
        items: this.recentActivity.aiAnalyses ?? [],
        empty: 'No AI analyses have been generated yet.',
        tone: 'orange',
      },
      {
        title: 'Active admins',
        items: this.activeAdmins.map((admin: any) => ({
          id: String(admin._id || admin.id || admin.name),
          title: admin.name || 'Admin',
          meta: '',
          status: 'Active',
          createdAt: admin.createdAt,
          tone: 'teal',
        })),
        empty: 'No active admins yet.',
        tone: 'teal',
      },
    ];
  }

  get topStacks(): Array<{ stack: string; count: number }> {
    return (
      this.summary?.developerInsights?.topStacks ??
      this.charts?.stackDistribution?.map((stack: any) => ({
        stack: stack.stack,
        count: Number(stack.count || 0),
      })) ??
      []
    );
  }

  get topOrganizations(): Array<any> {
    return this.summary?.organizationPerformance?.topOrganizations ?? this.charts?.topOrgs ?? [];
  }

  get hasUserGrowthData(): boolean {
    return (
      this.hasSeries(this.charts?.userGrowth?.organizations) ||
      this.hasSeries(this.charts?.userGrowth?.recruiters) ||
      this.hasSeries(this.charts?.userGrowth?.developers)
    );
  }

  get hasRoleDistributionData(): boolean {
    return Array.isArray(this.charts?.roleDistribution) && this.charts.roleDistribution.length > 0;
  }

  get hasStackDistributionData(): boolean {
    return (
      Array.isArray(this.charts?.stackDistribution) && this.charts.stackDistribution.length > 0
    );
  }

  get hasAnalysisData(): boolean {
    return this.hasSeries(this.charts?.analysisGrowth);
  }

  get hasLoadedOnce(): boolean {
    return this.dataReady;
  }

  private chartTextColor(): string {
    return (
      getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim() ||
      '#475569'
    );
  }

  private chartGridColor(): string {
    return (
      getComputedStyle(document.documentElement).getPropertyValue('--border-color').trim() ||
      'rgba(148, 163, 184, 0.22)'
    );
  }

  private buildCharts(): void {
    this.destroyCharts();
    const c = this.charts ?? {};

    if (this.userGrowthRef?.nativeElement && this.hasUserGrowthData) {
      this.chartInstances.push(
        new Chart(this.userGrowthRef.nativeElement, {
          type: 'line',
          data: {
            labels: c.monthLabels ?? [],
            datasets: [
              {
                label: 'Organizations',
                data: c.userGrowth?.organizations ?? [],
                borderColor: '#38bdf8',
                backgroundColor: 'rgba(56, 189, 248, 0.12)',
                tension: 0.4,
                fill: true,
                pointRadius: 2,
              },
              {
                label: 'Recruiters',
                data: c.userGrowth?.recruiters ?? [],
                borderColor: '#22c55e',
                backgroundColor: 'rgba(34, 197, 94, 0.10)',
                tension: 0.4,
                fill: true,
                pointRadius: 2,
              },
              {
                label: 'Developers',
                data: c.userGrowth?.developers ?? [],
                borderColor: '#f59e0b',
                backgroundColor: 'rgba(245, 158, 11, 0.10)',
                tension: 0.4,
                fill: true,
                pointRadius: 2,
              },
            ],
          },
          options: this.lineOpts(),
        }),
      );
    }

    if (this.roleDistRef?.nativeElement && this.hasRoleDistributionData) {
      this.chartInstances.push(
        new Chart(this.roleDistRef.nativeElement, {
          type: 'doughnut',
          data: {
            labels: c.roleDistribution.map((role: any) => role.role),
            datasets: [
              {
                data: c.roleDistribution.map((role: any) => role.count),
                backgroundColor: ['#7c3aed', '#22c55e', '#f59e0b'],
                borderWidth: 0,
                hoverOffset: 6,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '68%',
            plugins: {
              legend: {
                position: 'bottom',
                labels: {
                  color: this.chartTextColor(),
                  font: { family: "'Manrope', 'Segoe UI', sans-serif", size: 12, weight: 600 },
                  usePointStyle: true,
                  pointStyle: 'circle',
                },
              },
            },
          },
        }),
      );
    }

    if (this.stackDistRef?.nativeElement && this.hasStackDistributionData) {
      this.chartInstances.push(
        new Chart(this.stackDistRef.nativeElement, {
          type: 'bar',
          data: {
            labels: c.stackDistribution.map((stack: any) => stack.stack),
            datasets: [
              {
                label: 'Developers',
                data: c.stackDistribution.map((stack: any) => stack.count),
                backgroundColor: ['#6366f1', '#22c55e', '#f59e0b', '#ec4899', '#06b6d4'],
                borderRadius: 8,
                maxBarThickness: 52,
              },
            ],
          },
          options: this.barOpts(),
        }),
      );
    }

    if (this.analysisRef?.nativeElement && this.hasAnalysisData) {
      this.chartInstances.push(
        new Chart(this.analysisRef.nativeElement, {
          type: 'bar',
          data: {
            labels: c.monthLabels ?? [],
            datasets: [
              {
                label: 'AI analyses',
                data: c.analysisGrowth ?? [],
                backgroundColor: 'rgba(99, 102, 241, 0.78)',
                borderRadius: 6,
                maxBarThickness: 44,
              },
            ],
          },
          options: this.barOpts(),
        }),
      );
    }
  }

  private destroyCharts(): void {
    this.chartInstances.forEach((chart) => chart.destroy());
    this.chartInstances = [];
  }

  private lineOpts(): any {
    const chartFont = { family: "'Manrope', 'Segoe UI', sans-serif", size: 11 };
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { intersect: false, mode: 'index' },
      plugins: {
        legend: {
          labels: {
            color: this.chartTextColor(),
            font: { ...chartFont, size: 12, weight: 600 },
            usePointStyle: true,
            pointStyle: 'circle',
          },
        },
      },
      scales: {
        x: {
          ticks: { color: this.chartTextColor(), font: chartFont },
          grid: { color: this.chartGridColor() },
        },
        y: {
          beginAtZero: true,
          grace: '12%',
          ticks: { color: this.chartTextColor(), font: chartFont, precision: 0 },
          grid: { color: this.chartGridColor() },
        },
      },
    };
  }

  private barOpts(): any {
    const chartFont = { family: "'Manrope', 'Segoe UI', sans-serif", size: 11 };
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { intersect: false, mode: 'index' },
      plugins: {
        legend: { display: false },
      },
      scales: {
        x: {
          ticks: { color: this.chartTextColor(), font: chartFont, maxRotation: 0 },
          grid: { display: false },
        },
        y: {
          beginAtZero: true,
          grace: '12%',
          ticks: { color: this.chartTextColor(), font: chartFont, precision: 0 },
          grid: { color: this.chartGridColor() },
        },
      },
    };
  }

  private hasSeries(values: unknown): boolean {
    return Array.isArray(values) && values.some((value) => Number(value || 0) > 0);
  }

  private trendLabel(delta: number | null | undefined): string {
    if (delta === null || delta === undefined || !Number.isFinite(Number(delta))) {
      return 'No prior baseline';
    }
    const value = Number(delta);
    return `${value >= 0 ? '+' : ''}${value}% vs prior period`;
  }

  private deltaFromPair(
    current: number | string | undefined,
    previous: number | string | undefined,
  ): number {
    const currentValue = Number(current || 0);
    const previousValue = Number(previous || 0);
    if (!previousValue) return currentValue > 0 ? 100 : 0;
    return Math.round(((currentValue - previousValue) / Math.max(previousValue, 1)) * 100);
  }

  private sparkline(values: Array<number | string> = []): string {
    const points = values.map((value) => Math.max(0, Number(value || 0)));
    if (!points.length) return '';

    const width = 90;
    const height = 28;
    const max = Math.max(...points, 1);
    const min = Math.min(...points, 0);
    const span = Math.max(max - min, 1);
    const step = points.length > 1 ? width / (points.length - 1) : width;

    return points
      .map((point, index) => {
        const x = index * step;
        const normalized = (point - min) / span;
        const y = height - normalized * (height - 4) - 2;
        return `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
      })
      .join(' ');
  }
}
