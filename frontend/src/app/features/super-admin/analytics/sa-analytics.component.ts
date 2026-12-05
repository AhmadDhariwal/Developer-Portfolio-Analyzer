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
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { map } from 'rxjs/operators';
import { Chart } from 'chart.js';
import { registerAppCharts } from '../../../shared/utils/chart-registration';
import { ThemeService } from '../../../shared/services/theme.service';
import { SuperAdminService } from '../shared/super-admin.service';
import { PlatformCapacityResponse } from '../shared/platform-read.models';
import { ChartContainerComponent } from '../../../shared/components/chart-container/chart-container.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import {
  AnalyticsKpiCard,
  SaAnalyticsKpiRowComponent,
} from './components/sa-analytics-kpi-row.component';
import { SaCapacityPanelComponent } from './components/sa-capacity-panel.component';

registerAppCharts();

type AnalyticsFilters = {
  organizationId: string;
  dateFrom: string;
  dateTo: string;
  stack: string;
  role: string;
};

type AnalyticsCard = AnalyticsKpiCard;

@Component({
  selector: 'app-sa-analytics',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    ChartContainerComponent,
    SaPageHeaderComponent,
    SaAnalyticsKpiRowComponent,
    SaCapacityPanelComponent,
  ],
  templateUrl: './sa-analytics.component.html',
  styleUrls: ['./sa-analytics.component.scss'],
})
export class SaAnalyticsComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('platformChart') platformChartRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('aiUsageChart') aiUsageChartRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('recruiterChart') recruiterChartRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('orgChart') orgChartRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('developerChart') developerChartRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('systemChart') systemChartRef!: ElementRef<HTMLCanvasElement>;

  loading = true;
  error = '';
  capacityLoading = false;
  capacityError = '';
  organizations: any[] = [];
  data: any = {};
  capacity: PlatformCapacityResponse | null = null;

  filters: AnalyticsFilters = this.createDefaultFilters();

  readonly stacks = ['Frontend', 'Backend', 'Full Stack', 'AI/ML'];
  readonly roles = [
    { value: '', label: 'All roles' },
    { value: 'admin', label: 'Admin' },
    { value: 'recruiter', label: 'Recruiter' },
    { value: 'developer', label: 'Developer' },
  ];

  private readonly theme = inject(ThemeService);
  private analyticsRequest?: Subscription;
  private capacityRequest?: Subscription;
  private orgsRequest?: Subscription;
  private charts: Chart[] = [];
  private viewReady = false;
  private dataReady = false;

  constructor(
    private readonly sa: SuperAdminService,
    private readonly cdr: ChangeDetectorRef,
    private readonly destroyRef: DestroyRef,
  ) {
    effect(() => {
      this.theme.activeTheme();
      if (this.viewReady && this.dataReady) {
        this.renderCharts();
      }
    });
  }

  ngOnInit(): void {
    this.loadOrganizations();
    this.loadAnalytics();
    this.loadCapacity();
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    if (this.dataReady) {
      queueMicrotask(() => this.renderCharts());
    }
  }

  ngOnDestroy(): void {
    this.destroyCharts();
  }

  loadAnalytics(): void {
    this.analyticsRequest?.unsubscribe();
    this.loading = true;
    this.error = '';

    this.analyticsRequest = this.sa
      .getAnalytics(this.requestParams())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.data = res || {};
          this.loading = false;
          this.dataReady = true;
          queueMicrotask(() => {
            try {
              this.cdr.detectChanges();
            } catch {}
            if (this.viewReady) this.renderCharts();
          });
        },
        error: () => {
          this.loading = false;
          this.error = 'Unable to load analytics right now.';
          queueMicrotask(() => {
            try {
              this.cdr.detectChanges();
            } catch {}
          });
        },
      });
  }

  loadCapacity(): void {
    if (typeof this.sa.getCapacity !== 'function') return;
    this.capacityRequest?.unsubscribe();
    this.capacityLoading = true;
    this.capacityError = '';
    const params: Record<string, string | number> = { limit: 20 };
    if (this.filters.organizationId) params['organizationId'] = this.filters.organizationId;

    this.capacityRequest = this.sa
      .getCapacity(params)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.capacity = res || null;
          this.capacityLoading = false;
          try {
            this.cdr.detectChanges();
          } catch {}
        },
        error: () => {
          this.capacity = null;
          this.capacityLoading = false;
          this.capacityError = 'Unable to load operational capacity right now.';
          try {
            this.cdr.detectChanges();
          } catch {}
        },
      });
  }

  applyFilters(): void {
    this.loadAnalytics();
    this.loadCapacity();
  }

  resetFilters(): void {
    this.filters = this.createDefaultFilters();
    this.loadAnalytics();
    this.loadCapacity();
  }

  trendLabel(delta: number | null | undefined): string {
    if (delta === null || delta === undefined || !Number.isFinite(Number(delta))) {
      return 'No prior baseline';
    }
    const n = Number(delta);
    return `${n >= 0 ? '+' : ''}${n}% vs prior period`;
  }

  formatCapacityStatus(status: string | undefined): string {
    if (!status) return 'Unknown';
    return status
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  get platformCards(): AnalyticsCard[] {
    const summary = this.data?.summary?.platformOverview || {};
    const growth = summary.platformGrowthPct;
    return [
      {
        label: 'Total organizations',
        value: summary.totalOrganizations ?? 0,
        sub: `${summary.activeOrganizations ?? 0} active · ${summary.suspendedOrganizations ?? 0} suspended`,
        trend: growth,
        tone: 'blue',
      },
      {
        label: 'Total admins',
        value: summary.totalAdmins ?? 0,
        sub: `${summary.activeAdmins ?? 0} active · ${summary.inactiveAdmins ?? 0} inactive`,
        tone: 'purple',
      },
      {
        label: 'Total recruiters',
        value: summary.totalRecruiters ?? 0,
        sub: `${summary.activeRecruiters ?? 0} active · ${summary.inactiveRecruiters ?? 0} inactive`,
        tone: 'green',
      },
      {
        label: 'Total developers',
        value: summary.totalDevelopers ?? 0,
        sub: `${summary.activeDevelopers ?? 0} active · ${summary.inactiveDevelopers ?? 0} inactive`,
        tone: 'orange',
      },
      {
        label: 'Active users',
        value: summary.activeUsers ?? 0,
        sub: `${summary.inactiveUsers ?? 0} inactive across managed accounts`,
        tone: 'teal',
      },
      {
        label: 'Platform growth %',
        value: growth === null || growth === undefined ? 'No baseline' : `${growth}%`,
        sub: 'Adjacent window comparison',
        trend: growth,
        tone: growth !== null && Number(growth) < 0 ? 'red' : 'indigo',
      },
    ];
  }

  get aiCards(): AnalyticsCard[] {
    const summary = this.data?.summary?.aiUsage || {};
    return [
      {
        label: 'GitHub analyses',
        value: summary.githubAnalyses ?? 0,
        sub: 'Skill-gap and repository evaluations',
        trend: summary.githubTrendPct,
        tone: 'blue',
      },
      {
        label: 'Resume analyses',
        value: summary.resumeAnalyses ?? 0,
        sub: 'ATS & content reviews',
        trend: summary.resumeTrendPct,
        tone: 'green',
      },
      {
        label: 'AI recommendations',
        value: summary.recommendationsGenerated ?? 0,
        sub: 'Career roadmap recommendations',
        trend: summary.recommendationTrendPct,
        tone: 'purple',
      },
    ];
  }

  get jobClosureRate(): number | null {
    const summary = this.data?.summary?.recruiterPerformance;
    return summary?.reporting
      ? summary.reporting.jobs.closureRate
      : (summary?.hiringSuccessPct ?? null);
  }

  get recruiterCards(): AnalyticsCard[] {
    const summary = this.data?.summary?.recruiterPerformance || {};
    const closure = this.jobClosureRate;
    const jobs = summary.reporting?.jobs;
    return [
      {
        label: 'Active recruiters',
        value: summary.activeRecruiters ?? 0,
        sub: `${summary.inactiveRecruiters ?? 0} inactive recruiters`,
        tone: 'green',
      },
      {
        label: 'Candidate analyses',
        value: summary.reporting?.analysisEvents ?? summary.candidatesAnalyzed ?? 0,
        sub: 'Successful recorded analysis events',
        trend: summary.trendPct,
        tone: 'blue',
      },
      {
        label: 'Matches generated',
        value: summary.matchesGenerated ?? 0,
        sub: 'Persisted recruiter match records',
        tone: 'purple',
      },
      {
        label: 'Job closure rate',
        value: closure === null ? 'No jobs' : `${closure}%`,
        sub: `${jobs?.closed ?? summary.closedJobs ?? 0} closed / ${jobs?.total ?? summary.totalJobs ?? 0} jobs`,
        tone: 'orange',
      },
    ];
  }

  get organizationCards(): AnalyticsCard[] {
    const summary = this.data?.summary?.organizationPerformance || {};
    return [
      {
        label: 'Top organizations',
        value: summary.topOrganizations?.length ?? 0,
        sub: 'Ranked by active direct members',
        tone: 'indigo',
      },
      {
        label: 'Active teams',
        value: summary.activeTeams ?? 0,
        sub: `${summary.inactiveTeams ?? 0} inactive teams`,
        tone: 'cyan',
      },
      {
        label: 'Total teams',
        value: summary.teamActivity ?? 0,
        sub: 'Platform teams in scope',
        tone: 'green',
      },
      {
        label: 'Organization growth %',
        value:
          summary.organizationGrowthPct === null || summary.organizationGrowthPct === undefined
            ? 'No baseline'
            : `${summary.organizationGrowthPct}%`,
        sub: 'Adjacent window comparison',
        trend: summary.organizationGrowthPct,
        tone: 'blue',
      },
    ];
  }

  get developerCards(): AnalyticsCard[] {
    const summary = this.data?.summary?.developerInsights || {};
    const completion = summary.profileCompletionPct;
    const activityTrend = summary.githubActivityTrendPct;
    return [
      {
        label: 'Top stacks',
        value: summary.topStacks?.length ?? 0,
        sub: 'Stacks with active developer profiles',
        tone: 'orange',
      },
      {
        label: 'Most active developers',
        value: summary.mostActiveDevelopers?.length ?? 0,
        sub: 'Top scored analysis runs',
        tone: 'purple',
      },
      {
        label: 'GitHub activity trend',
        value:
          activityTrend === null || activityTrend === undefined
            ? 'No baseline'
            : `${activityTrend}%`,
        sub: 'Analyses vs prior period',
        trend: activityTrend,
        tone: 'teal',
      },
      {
        label: 'Profile completion %',
        value: completion === null || completion === undefined ? 'No data' : `${completion}%`,
        sub: `Across ${summary.developerCount ?? 0} developer profiles`,
        tone: 'green',
      },
    ];
  }

  get systemCards(): AnalyticsCard[] {
    const summary = this.data?.summary?.systemHealth || {};
    const noSamples = summary.sampleStatus === 'no_samples';
    return [
      {
        label: 'Avg response time',
        value:
          noSamples || summary.avgResponseTimeMs === null || summary.avgResponseTimeMs === undefined
            ? 'No samples'
            : `${summary.avgResponseTimeMs} ms`,
        sub: 'Mean API response duration',
        tone: 'blue',
      },
      {
        label: 'P95 response time',
        value:
          noSamples || summary.p95ResponseTimeMs === null || summary.p95ResponseTimeMs === undefined
            ? 'No samples'
            : `${summary.p95ResponseTimeMs} ms`,
        sub: '95th percentile latency bucket',
        tone: 'purple',
      },
      {
        label: 'Failed requests',
        value: summary.failedRequests ?? 0,
        sub: 'HTTP 5xx error responses',
        tone: 'red',
      },
      {
        label: 'Error rate',
        value:
          noSamples || summary.errorRatePct === null || summary.errorRatePct === undefined
            ? 'No samples'
            : `${summary.errorRatePct}%`,
        sub: 'Failed vs total sampled requests',
        tone: 'orange',
      },
      {
        label: 'Server uptime',
        value: `${summary.serverUptimeHours ?? 0} hrs`,
        sub: 'Current Node process uptime',
        tone: 'teal',
      },
      {
        label: 'Total requests',
        value: summary.totalRequests ?? 0,
        sub: noSamples ? 'No HTTP traffic sampled yet' : 'Sampled API requests',
        tone: 'indigo',
      },
    ];
  }

  get hasLoadedOnce(): boolean {
    return this.dataReady;
  }

  get hasSystemSamples(): boolean {
    return this.data?.summary?.systemHealth?.sampleStatus === 'sampled';
  }

  get topOrganizations() {
    return this.data?.summary?.organizationPerformance?.topOrganizations || [];
  }

  get topStacks() {
    return this.data?.summary?.developerInsights?.topStacks || [];
  }

  get mostActiveDevelopers() {
    return this.data?.summary?.developerInsights?.mostActiveDevelopers || [];
  }

  get capacityOrganizations() {
    return this.capacity?.organizations || [];
  }

  get aiDailyCapacity() {
    return this.capacity?.platform?.aiDailyUsage || null;
  }

  get chartSummary() {
    return this.data?.charts || {};
  }

  private requestParams(): Record<string, string> {
    const params: Record<string, string> = {};
    if (this.filters.organizationId) params['organizationId'] = this.filters.organizationId;
    if (this.filters.dateFrom) params['dateFrom'] = this.filters.dateFrom;
    if (this.filters.dateTo) params['dateTo'] = this.filters.dateTo;
    if (this.filters.stack) params['stack'] = this.filters.stack;
    if (this.filters.role) params['role'] = this.filters.role;
    return params;
  }

  private loadOrganizations(): void {
    this.orgsRequest?.unsubscribe();
    const request$ =
      typeof this.sa.getOrganizationOptions === 'function'
        ? this.sa
            .getOrganizationOptions()
            .pipe(map((orgs: unknown) => (Array.isArray(orgs) ? orgs : [])))
        : this.sa
            .getOrganizations({ page: '1', limit: '100' })
            .pipe(map((res) => res?.organizations || []));

    this.orgsRequest = request$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (orgs) => {
        this.organizations = orgs;
        try {
          this.cdr.detectChanges();
        } catch {}
      },
    });
  }

  private renderCharts(): void {
    this.destroyCharts();
    const charts = this.chartSummary;

    if (this.platformChartRef?.nativeElement && charts.aiUsageMonthly) {
      this.charts.push(
        new Chart(this.platformChartRef.nativeElement, {
          type: 'line',
          data: {
            labels: charts.aiUsageMonthly.labels || [],
            datasets: [
              this.lineDataset(
                'GitHub analyses',
                charts.aiUsageMonthly.githubAnalyses || [],
                '#38bdf8',
              ),
              this.lineDataset(
                'Resume analyses',
                charts.aiUsageMonthly.resumeAnalyses || [],
                '#22c55e',
              ),
              this.lineDataset(
                'Recommendations',
                charts.aiUsageMonthly.recommendations || [],
                '#a855f7',
              ),
            ],
          },
          options: this.lineOptions(),
        }),
      );
    }

    if (this.aiUsageChartRef?.nativeElement && charts.aiUsageDaily) {
      this.charts.push(
        new Chart(this.aiUsageChartRef.nativeElement, {
          type: 'bar',
          data: {
            labels: charts.aiUsageDaily.labels || [],
            datasets: [
              this.barDataset(
                'GitHub analyses',
                charts.aiUsageDaily.githubAnalyses || [],
                '#38bdf8',
              ),
              this.barDataset(
                'Resume analyses',
                charts.aiUsageDaily.resumeAnalyses || [],
                '#22c55e',
              ),
              this.barDataset(
                'Recommendations',
                charts.aiUsageDaily.recommendations || [],
                '#a855f7',
              ),
            ],
          },
          options: this.barOptions(true),
        }),
      );
    }

    if (this.recruiterChartRef?.nativeElement && charts.recruiterPerformance) {
      const values = charts.recruiterPerformance.values || [];
      this.charts.push(
        new Chart(this.recruiterChartRef.nativeElement, {
          type: 'bar',
          data: {
            labels: charts.recruiterPerformance.labels || [
              'Active recruiters',
              'Candidates analyzed',
              'Matches generated',
            ],
            datasets: [
              {
                label: 'Recruiter pipeline (selected window)',
                data: values,
                backgroundColor: ['#22c55e', '#38bdf8', '#a855f7'],
                borderRadius: 8,
                maxBarThickness: 48,
              },
            ],
          },
          options: this.barOptions(false, true),
        }),
      );
    }

    if (this.orgChartRef?.nativeElement && this.topOrganizations.length) {
      this.charts.push(
        new Chart(this.orgChartRef.nativeElement, {
          type: 'doughnut',
          data: {
            labels: this.topOrganizations.map((org: any) => org.name),
            datasets: [
              {
                data: this.topOrganizations.map((org: any) => org.memberCount || 0),
                backgroundColor: ['#38bdf8', '#8b5cf6', '#22c55e', '#f59e0b', '#ec4899'],
                borderWidth: 0,
                hoverOffset: 8,
              },
            ],
          },
          options: this.doughnutOptions(),
        }),
      );
    }

    if (this.developerChartRef?.nativeElement && this.topStacks.length) {
      this.charts.push(
        new Chart(this.developerChartRef.nativeElement, {
          type: 'line',
          data: {
            labels: this.topStacks.map((stack: any) => stack.stack),
            datasets: [
              {
                label: 'Stack distribution',
                data: this.topStacks.map((stack: any) => stack.count || 0),
                borderColor: '#f59e0b',
                backgroundColor: 'rgba(245, 158, 11, 0.15)',
                borderWidth: 2.5,
                tension: 0.35,
                fill: true,
                pointRadius: 5,
                pointHoverRadius: 7,
              },
            ],
          },
          options: this.lineOptions(true),
        }),
      );
    }

    if (this.systemChartRef?.nativeElement && this.hasSystemSamples) {
      const health = this.data.summary.systemHealth;
      this.charts.push(
        new Chart(this.systemChartRef.nativeElement, {
          type: 'bar',
          data: {
            labels: ['Avg ms', 'P95 ms', 'Error rate %'],
            datasets: [
              {
                label: 'Sampled runtime metrics',
                data: [
                  Number(health.avgResponseTimeMs || 0),
                  Number(health.p95ResponseTimeMs || 0),
                  Number(health.errorRatePct || 0),
                ],
                backgroundColor: ['#38bdf8', '#8b5cf6', '#f59e0b'],
                borderRadius: 8,
                maxBarThickness: 48,
              },
            ],
          },
          options: this.barOptions(false, false),
        }),
      );
    }
  }

  private destroyCharts(): void {
    this.charts.forEach((chart) => chart.destroy());
    this.charts = [];
  }

  private lineDataset(label: string, data: number[], color: string) {
    return {
      label,
      data,
      borderColor: color,
      backgroundColor: `${color}22`,
      tension: 0.35,
      fill: true,
      pointRadius: 2.5,
    };
  }

  private barDataset(label: string, data: number[], color: string) {
    return {
      label,
      data,
      backgroundColor: `${color}cc`,
      borderRadius: 8,
      maxBarThickness: 42,
    };
  }

  private chartColors(): { legend: string; tick: string; grid: string } {
    const styles = getComputedStyle(document.documentElement);
    return {
      legend: styles.getPropertyValue('--chart-label').trim() || '#475569',
      tick: styles.getPropertyValue('--chart-tick').trim() || '#526075',
      grid: styles.getPropertyValue('--chart-grid').trim() || 'rgba(148, 163, 184, 0.2)',
    };
  }

  private lineOptions(integerY = true): any {
    const colors = this.chartColors();
    const chartFont = { family: "'Manrope', 'Segoe UI', sans-serif", size: 11 };
    return {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: {
            color: colors.legend,
            font: { ...chartFont, size: 12, weight: 600 },
            usePointStyle: true,
            pointStyle: 'circle',
          },
        },
      },
      scales: {
        x: {
          ticks: { color: colors.tick, font: chartFont, maxRotation: 0 },
          grid: { color: colors.grid },
        },
        y: {
          beginAtZero: true,
          grace: '15%',
          ticks: { color: colors.tick, font: chartFont, ...(integerY ? { precision: 0 } : {}) },
          grid: { color: colors.grid },
        },
      },
    };
  }

  private barOptions(stacked = false, integerY = true): any {
    const colors = this.chartColors();
    const chartFont = { family: "'Manrope', 'Segoe UI', sans-serif", size: 11 };
    return {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: {
            color: colors.legend,
            font: { ...chartFont, size: 12, weight: 600 },
            usePointStyle: true,
            pointStyle: 'circle',
          },
        },
      },
      scales: {
        x: {
          stacked,
          ticks: { color: colors.tick, font: chartFont, maxRotation: 0 },
          grid: { display: false },
        },
        y: {
          stacked,
          beginAtZero: true,
          grace: '12%',
          ticks: { color: colors.tick, font: chartFont, ...(integerY ? { precision: 0 } : {}) },
          grid: { color: colors.grid },
        },
      },
    };
  }

  private doughnutOptions(): any {
    const colors = this.chartColors();
    return {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '66%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            color: colors.legend,
            font: { family: "'Manrope', 'Segoe UI', sans-serif", size: 12, weight: 600 },
            usePointStyle: true,
            pointStyle: 'circle',
          },
        },
      },
    };
  }

  private createDefaultFilters(): AnalyticsFilters {
    return {
      organizationId: '',
      dateFrom: '',
      dateTo: '',
      stack: '',
      role: '',
    };
  }
}
