import { CommonModule } from '@angular/common';
import {
  AfterViewChecked,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
  effect,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { EMPTY, Observable, Subscription, combineLatest, forkJoin, of } from 'rxjs';
import { map, switchMap, tap } from 'rxjs/operators';
import { Chart, ChartConfiguration } from 'chart.js';
import { registerAppCharts } from '../../../../shared/utils/chart-registration';

import { SharedMessageComponent } from '../../../../shared/components/message/message.component';
import { AuthService } from '../../../../shared/services/auth.service';
import { TenantContextService } from '../../../../shared/services/tenant-context.service';
import { ThemeService } from '../../../../shared/services/theme.service';
import { WorkspaceRoutePreloaderService } from '../../../../core/services/workspace-route-preloader.service';
import { AdminChartComponent } from '../../components/admin-chart/admin-chart.component';
import { AdminLoaderComponent } from '../../components/admin-loader/admin-loader.component';
import { AdminStatCardComponent } from '../../components/admin-stat-card/admin-stat-card.component';

import {
  AdminDeveloper,
  AdminHiringService,
  AdminOverview,
  AdminRecruiter,
} from '../../services/admin-hiring.service';
import { AdminConsoleService, ConsolePreferences } from '../admin-console/admin-console.service';
import {
  AdminPerformanceService,
  PerformanceData,
  RecruiterMetric,
  TeamMetric,
} from '../admin-performance/admin-performance.service';

type DetailView = 'team' | 'recruiter' | 'developer' | '';

@Component({
  selector: 'app-admin-dashboard-page',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    SharedMessageComponent,
    AdminLoaderComponent,
    AdminStatCardComponent,
    AdminChartComponent,
  ],
  templateUrl: './admin-dashboard.component.html',
  styleUrls: ['./admin-dashboard.component.scss'],
})
export class AdminDashboardPageComponent implements OnInit, AfterViewChecked, OnDestroy {
  @ViewChild('teamActivityChart') private teamActivityChartRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('recruiterPerformanceChart')
  private recruiterPerformanceChartRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('hiringFunnelChart') private hiringFunnelChartRef?: ElementRef<HTMLCanvasElement>;

  loading = false;
  refreshing = false;
  initialized = false;
  analyticsLoadFailed = false;
  error = '';

  overview: AdminOverview = {
    organizationId: '',
    recruitersCount: 0,
    jobsCount: 0,
    globalDevelopersCount: 0,
    pendingInvitationsCount: 0,
    activeTeamsCount: 0,
    recentActivityCount: 0,
    recentActivity: [],
  };

  preferences: ConsolePreferences | null = null;
  recruiters: AdminRecruiter[] = [];

  private _performance: PerformanceData | null = null;
  get performance(): PerformanceData | null {
    return this._performance;
  }
  set performance(value: PerformanceData | null) {
    this._performance = value;
    this.rebuildPerformanceDerived();
  }

  private _developers: AdminDeveloper[] = [];
  get developers(): AdminDeveloper[] {
    return this._developers;
  }
  set developers(value: AdminDeveloper[]) {
    this._developers = Array.isArray(value) ? value : [];
    this.cachedRecentPublicDevelopers = this._developers.slice(0, 4);
  }

  selectedDays = 30;
  selectedTeamId = '';
  selectedRecruiterId = '';
  selectedStack = '';
  selectedJobStatus = '';
  readonly dayOptions = [7, 14, 30, 60, 90];

  detailView: DetailView = '';
  selectedTeam: TeamMetric | null = null;
  selectedRecruiterMetric: RecruiterMetric | null = null;
  selectedDeveloper: AdminDeveloper | null = null;

  private readonly destroyRef = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly routePreloader = inject(WorkspaceRoutePreloaderService, { optional: true });
  private cancelRoutePreload?: () => void;
  private configApplied = false;
  private hasInitialized = false;
  private dashboardLoading = false;
  private loadCycle = 0;
  private contextKey = '';
  private dashboardRequest?: Subscription;
  private developersRequest?: Subscription;
  private performanceRequest?: Subscription;
  private chartsNeedRender = false;
  private teamChart: Chart | null = null;
  private recruiterChart: Chart | null = null;
  private funnelChart: Chart | null = null;
  private cachedHiringFunnelValues: number[] = [0, 0, 0, 0];
  private cachedHasHiringFunnelData = false;
  private cachedTopTeams: TeamMetric[] = [];
  private cachedLowActivityTeams: TeamMetric[] = [];
  private cachedRecruiterHighlights: RecruiterMetric[] = [];
  private cachedRecentPublicDevelopers: AdminDeveloper[] = [];
  private cachedMonthlyTrendChartItems: Array<{ label: string; value: number }> = [];
  private cachedHiringFunnelTotal = 0;
  private cachedHiringFunnelLegend: Array<{ label: string; value: number; color: string }> = [
    { label: 'Open Jobs', value: 0, color: '#4f46e5' },
    { label: 'Draft Jobs', value: 0, color: '#0ea5e9' },
    { label: 'Closed Jobs', value: 0, color: '#10b981' },
    { label: 'Accepted Invites', value: 0, color: '#f59e0b' },
  ];

  constructor(
    private readonly adminService: AdminHiringService,
    private readonly consoleService: AdminConsoleService,
    private readonly performanceService: AdminPerformanceService,
    private readonly router: Router,
  ) {
    registerAppCharts();
    const theme = inject(ThemeService);
    const auth = inject(AuthService, { optional: true });
    const tenant = inject(TenantContextService, { optional: true });
    effect(() => {
      theme.activeTheme();
      this.chartsNeedRender = true;
      this.cdr.markForCheck();
    });
    if (auth?.currentUser$ && tenant?.state$) {
      let contextInitialized = false;
      combineLatest([auth.currentUser$, tenant.state$])
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(([user, state]) => {
          const nextKey = user
            ? [
                user._id,
                user.role,
                user['sessionRevision'],
                state.organizationId || user['organizationId'],
                state.myRole,
              ].join(':')
            : '';
          if (!contextInitialized) {
            contextInitialized = true;
            this.contextKey = nextKey;
            return;
          }
          if (nextKey === this.contextKey) return;
          this.contextKey = nextKey;
          this.resetDashboardContext();
          if (this.hasInitialized && nextKey) {
            this.loadDashboard();
          }
        });
    }
  }

  ngOnInit(): void {
    this.hasInitialized = true;
    this.loadDashboard();
  }

  ngAfterViewChecked(): void {
    if (this.chartsNeedRender) {
      this.chartsNeedRender = false;
      this.renderCharts();
    }
  }

  ngOnDestroy(): void {
    this.cancelRoutePreload?.();
    this.dashboardRequest?.unsubscribe();
    this.developersRequest?.unsubscribe();
    this.performanceRequest?.unsubscribe();
    this.destroyCharts();
  }

  get dashboardConfig(): Required<
    NonNullable<ConsolePreferences['organization']['dashboardConfig']>
  > {
    const config = this.preferences?.organization?.dashboardConfig;
    return {
      preferredDateRangeDays: config?.preferredDateRangeDays || 30,
      defaultTeamId: config?.defaultTeamId || '',
      showKpiCards: config?.showKpiCards !== false,
      showTeamAnalytics: config?.showTeamAnalytics !== false,
      showRecruiterPerformance: config?.showRecruiterPerformance !== false,
      showJobTrends: config?.showJobTrends !== false,
      showActivityFeed: config?.showActivityFeed !== false,
    };
  }

  get orgName(): string {
    return this.preferences?.organization?.name || 'Organization';
  }

  get organizationPerformanceScore(): number {
    return Number(this.performance?.summary?.organizationPerformanceScore || 0);
  }

  get pendingInvitationsDisplay(): string {
    const scopedPending =
      this.finiteNonNegative(this.performance?.summary?.pendingInvitations) ??
      this.finiteNonNegative(this.performance?.hiringAnalytics?.invitationFunnel?.pending);
    if (scopedPending !== null) {
      return String(scopedPending);
    }
    if (this.selectedTeamId) {
      return '—';
    }
    const overviewPending = this.finiteNonNegative(this.overview?.pendingInvitationsCount);
    return overviewPending !== null ? String(overviewPending) : '—';
  }

  get showInitialSkeleton(): boolean {
    return this.loading && !this.initialized;
  }

  get showRefreshState(): boolean {
    return this.refreshing;
  }

  get hasPerformanceData(): boolean {
    return Boolean(
      this.performance &&
      (this.performance.teamMetrics.length ||
        this.performance.recruiterMetrics.length ||
        this.performance.hiringAnalytics.total ||
        this.hasHiringFunnelData ||
        this.performance.candidateAnalytics?.candidatesAnalyzed ||
        this.recentActivityFeed.length),
    );
  }

  get recentActivityFeed(): Array<{
    _id: string;
    action: string;
    method?: string;
    route?: string;
    statusCode: number;
    timestamp: string;
    actorName: string;
  }> {
    return this.performance?.recentActivity ?? this.overview.recentActivity;
  }

  get hasHiringFunnelData(): boolean {
    return this.cachedHasHiringFunnelData;
  }

  private get hiringFunnelValues(): number[] {
    return this.cachedHiringFunnelValues;
  }

  get topTeams(): TeamMetric[] {
    return this.cachedTopTeams;
  }

  get lowActivityTeams(): TeamMetric[] {
    return this.cachedLowActivityTeams;
  }

  get recruiterHighlights(): RecruiterMetric[] {
    return this.cachedRecruiterHighlights;
  }

  get recentPublicDevelopers(): AdminDeveloper[] {
    return this.cachedRecentPublicDevelopers;
  }

  get focusTeam(): TeamMetric | null {
    if (!this.performance?.teamMetrics?.length) {
      return null;
    }
    return (
      this.performance.teamMetrics.find((team) => team._id === this.selectedTeamId) ||
      this.performance.teamMetrics[0]
    );
  }

  get focusRecruiterMetric(): RecruiterMetric | null {
    if (!this.performance?.recruiterMetrics?.length) {
      return null;
    }
    return (
      this.performance.recruiterMetrics.find(
        (recruiter) => recruiter._id === this.selectedRecruiterId,
      ) || this.performance.recruiterMetrics[0]
    );
  }

  get monthlyTrendChartItems(): Array<{ label: string; value: number }> {
    return this.cachedMonthlyTrendChartItems;
  }

  get hiringFunnelTotal(): number {
    return this.cachedHiringFunnelTotal;
  }

  get hiringFunnelLegend(): Array<{ label: string; value: number; color: string }> {
    return this.cachedHiringFunnelLegend;
  }

  private rebuildPerformanceDerived(): void {
    const hiring = this._performance?.hiringAnalytics;
    const funnelValues = [
      hiring?.open,
      hiring?.draft,
      hiring?.closed,
      hiring?.invitationFunnel?.accepted,
    ].map((value) => this.chartValue(value));

    this.cachedHiringFunnelValues = funnelValues;
    this.cachedHasHiringFunnelData = funnelValues.some((value) => value > 0);
    this.cachedHiringFunnelTotal = funnelValues.reduce((sum, value) => sum + Number(value || 0), 0);

    const labels = ['Open Jobs', 'Draft Jobs', 'Closed Jobs', 'Accepted Invites'];
    const colors = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b'];
    this.cachedHiringFunnelLegend = labels.map((label, idx) => ({
      label,
      value: funnelValues[idx] || 0,
      color: colors[idx],
    }));

    const teamMetrics = this._performance?.teamMetrics || [];
    this.cachedTopTeams = [...teamMetrics]
      .sort(
        (a, b) =>
          Number(b.performanceScore || b.engagementScore || 0) -
          Number(a.performanceScore || a.engagementScore || 0),
      )
      .slice(0, 4);
    this.cachedLowActivityTeams = [...teamMetrics]
      .sort((a, b) => Number(a.engagementScore || 0) - Number(b.engagementScore || 0))
      .slice(0, 4);
    this.cachedRecruiterHighlights = (this._performance?.recruiterMetrics || []).slice(0, 6);
    this.cachedMonthlyTrendChartItems = (hiring?.monthlyTrend || []).map((item) => ({
      label: item.label,
      value: Number(item.count || 0),
    }));
  }

  loadDashboard(): void {
    if (this.dashboardLoading) return;

    this.dashboardRequest?.unsubscribe();
    this.developersRequest?.unsubscribe();
    this.performanceRequest?.unsubscribe();
    const cycle = ++this.loadCycle;

    this.dashboardLoading = true;
    this.loading = true;
    this.refreshing = this.initialized;
    this.error = '';
    this.cdr.markForCheck();

    // Load recent developers independently so a slower directory query does not delay KPI/charts.
    this.developersRequest = this.adminService
      .getDevelopers({
        page: 1,
        limit: 4,
        sortBy: 'lastAnalyzedAt',
        sortOrder: 'desc',
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (developers) => {
          if (cycle !== this.loadCycle) return;
          this.developers = developers?.developers || [];
          this.cdr.markForCheck();
        },
        error: () => {
          if (cycle !== this.loadCycle) return;
          this.developers = [];
          this.cdr.markForCheck();
        },
      });

    const context$ = forkJoin({
      overview: this.adminService.getOverview(),
      recruiters: this.adminService.getRecruiters(),
    }).pipe(
      tap(({ overview, recruiters }) => {
        if (cycle !== this.loadCycle) return;
        this.overview = overview;
        this.recruiters = recruiters;
        this.cdr.markForCheck();
      }),
    );

    const performanceFlow$ = this.configApplied
      ? forkJoin({
          preferences: this.consoleService.getPreferences(),
          performance: this.fetchPerformance(),
        }).pipe(
          tap(({ preferences }) => {
            if (cycle !== this.loadCycle) return;
            this.preferences = preferences;
          }),
          map(({ performance }) => performance),
        )
      : this.consoleService.getPreferences().pipe(
          switchMap((preferences) => {
            if (cycle !== this.loadCycle) return EMPTY;
            this.preferences = preferences;
            if (!this.configApplied) {
              this.selectedDays = this.dashboardConfig.preferredDateRangeDays || 30;
              this.selectedTeamId = '';
              this.configApplied = true;
            }
            return this.fetchPerformance();
          }),
        );

    this.dashboardRequest = forkJoin({
      context: context$,
      performance: performanceFlow$,
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ performance }) => {
          if (cycle !== this.loadCycle) return;
          this.dashboardLoading = false;
          this.loading = false;
          this.refreshing = false;
          this.initialized = true;
          this.analyticsLoadFailed = false;
          this.performance = performance;
          this.chartsNeedRender = true;
          this.cdr.markForCheck();
          this.cancelRoutePreload?.();
          this.cancelRoutePreload = this.routePreloader?.scheduleForRole('admin');
        },
        error: (err) => {
          if (cycle !== this.loadCycle) return;
          this.dashboardLoading = false;
          this.handleLoadError(err?.error?.message || 'Failed to load organization dashboard.');
        },
      });
  }

  private resetDashboardContext(): void {
    this.loadCycle++;
    this.cancelRoutePreload?.();
    this.dashboardRequest?.unsubscribe();
    this.developersRequest?.unsubscribe();
    this.performanceRequest?.unsubscribe();
    this.dashboardLoading = false;
    this.loading = false;
    this.refreshing = false;
    this.initialized = false;
    this.configApplied = false;
    this.analyticsLoadFailed = false;
    this.error = '';
    this.selectedTeamId = '';
    this.selectedRecruiterId = '';
    this.selectedStack = '';
    this.selectedJobStatus = '';
    this.preferences = null;
    this.recruiters = [];
    this.developers = [];
    this.performance = null;
    this.closeDetail();
    this.destroyCharts();
    this.cdr.markForCheck();
  }

  loadPerformance(): void {
    if (this.dashboardLoading) return;

    this.performanceRequest?.unsubscribe();
    const cycle = ++this.loadCycle;
    this.loading = true;
    this.refreshing = this.initialized;
    this.error = '';
    this.cdr.markForCheck();
    this.performanceRequest = this.fetchPerformance()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          if (cycle !== this.loadCycle) return;
          this.loading = false;
          this.refreshing = false;
          this.initialized = true;
          this.analyticsLoadFailed = false;
          this.performance = data;
          this.chartsNeedRender = true;
          this.cdr.markForCheck();
        },
        error: (err) => {
          if (cycle !== this.loadCycle) return;
          this.handleLoadError(err?.error?.message || 'Failed to load organization analytics.');
        },
      });
  }

  private fetchPerformance(): Observable<PerformanceData> {
    return this.performanceService
      .getPerformance(this.selectedDays, {
        teamId: this.selectedTeamId || undefined,
        recruiterId: this.selectedRecruiterId || undefined,
        stack: this.selectedStack || undefined,
        jobStatus: this.selectedJobStatus || undefined,
      })
      .pipe(
        switchMap((data) =>
          this.normalizeSelectedFilters(data) ? this.fetchPerformance() : of(data),
        ),
      );
  }

  private handleLoadError(message: string): void {
    this.error = message;
    this.loading = false;
    this.refreshing = false;
    this.analyticsLoadFailed = true;
    this.chartsNeedRender = true;
    this.closeDetail();
    this.cdr.markForCheck();
  }

  onTeamChange(): void {
    this.selectedRecruiterId = '';
    this.loadPerformance();
  }

  onRecruiterChange(): void {
    this.loadPerformance();
  }

  onStackChange(): void {
    this.loadPerformance();
  }

  onJobStatusChange(): void {
    this.loadPerformance();
  }

  onDaysChange(): void {
    this.loadPerformance();
  }

  resetFilters(): void {
    this.selectedDays = this.dashboardConfig.preferredDateRangeDays || 30;
    this.selectedTeamId = '';
    this.selectedRecruiterId = '';
    this.selectedStack = '';
    this.selectedJobStatus = '';
    this.loadPerformance();
  }

  refreshAll(): void {
    this.loadDashboard();
  }

  openTeamsView(): void {
    this.router.navigate(['/app/admin/teams']);
  }

  openRecruitersView(): void {
    this.router.navigate(['/app/admin/recruiters']);
  }

  openJobsView(): void {
    this.router.navigate(['/app/admin/jobs']);
  }

  openDevelopersView(): void {
    this.router.navigate(['/app/admin/developers']);
  }

  openActivityView(): void {
    this.router.navigate(['/app/admin/activity-logs']);
  }

  openPerformanceView(): void {
    this.router.navigate(['/app/admin/console/performance-statistics']);
  }

  applyStackFilter(stack: string): void {
    if (!stack || this.selectedStack === stack) {
      return;
    }
    this.selectedStack = stack;
    this.loadPerformance();
  }

  openTrendDetail(_label: string): void {
    this.openPerformanceView();
  }

  openTopTeam(): void {
    if (this.focusTeam) {
      this.openTeamDetail(this.focusTeam);
    } else {
      this.openTeamsView();
    }
  }

  openTeamDetail(team: TeamMetric): void {
    this.selectedTeam = team;
    this.selectedRecruiterMetric = null;
    this.selectedDeveloper = null;
    this.detailView = 'team';
  }

  openRecruiterDetail(metric: RecruiterMetric): void {
    this.selectedRecruiterMetric = metric;
    this.selectedTeam = null;
    this.selectedDeveloper = null;
    this.detailView = 'recruiter';
  }

  openDeveloperDetail(developer: AdminDeveloper): void {
    this.selectedDeveloper = developer;
    this.selectedTeam = null;
    this.selectedRecruiterMetric = null;
    this.detailView = 'developer';
  }

  closeDetail(): void {
    this.detailView = '';
    this.selectedTeam = null;
    this.selectedRecruiterMetric = null;
    this.selectedDeveloper = null;
  }

  teamRecruiters(team: TeamMetric | null): AdminRecruiter[] {
    if (!team) {
      return [];
    }
    return this.recruiters.filter((recruiter) =>
      (recruiter.teams || []).some((assigned) => assigned._id === team._id),
    );
  }

  recruiterProfile(metric: RecruiterMetric | null): AdminRecruiter | null {
    if (!metric) {
      return null;
    }
    return this.recruiters.find((recruiter) => recruiter._id === metric._id) || null;
  }

  hasExternalLink(value?: string | null): boolean {
    return !!String(value || '').trim();
  }

  scorePct(value: number, max = 100): number {
    const safeValue = Number(value || 0);
    return Math.max(0, Math.min(max, safeValue));
  }

  barPct(value: number, max: number): number {
    return max > 0 ? Math.round((Number(value || 0) / max) * 100) : 0;
  }

  maxValue(values: number[]): number {
    return Math.max(1, ...values.map((value) => Number(value || 0)));
  }

  maxTeamCandidates(): number {
    return this.maxValue(
      (this.performance?.teamMetrics || []).map((team) => team.candidatesAnalyzed || 0),
    );
  }

  maxTeamAiUsage(): number {
    return this.maxValue((this.performance?.teamMetrics || []).map((team) => team.aiUsage || 0));
  }

  maxMonthlyTrend(): number {
    return this.maxValue(
      (this.performance?.hiringAnalytics?.monthlyTrend || []).map((item) => item.count),
    );
  }

  maxStackDistribution(): number {
    return this.maxValue(
      (this.performance?.hiringAnalytics?.stackDistribution || []).map((item) => item.count),
    );
  }

  leaderboardTooltip(team: TeamMetric): string {
    return `${team.name}: ${team.totalJobs} jobs, ${team.candidatesAnalyzed || 0} candidates, score ${team.performanceScore || team.engagementScore}`;
  }

  formatActivityAction(action?: string, route?: string): string {
    const raw = String(action || route || 'Activity').trim();
    if (!raw) {
      return 'Activity';
    }

    if (raw.startsWith('/api/')) {
      return raw
        .split('/')
        .filter(Boolean)
        .slice(-2)
        .join(' ')
        .replace(/[-_]/g, ' ')
        .replace(/\b\w/g, (char) => char.toUpperCase());
    }

    return raw
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase());
  }

  shortStatusLabel(code: number): string {
    if (code >= 400) {
      return `Error ${code}`;
    }
    if (code >= 200) {
      return `OK ${code}`;
    }
    return String(code || '');
  }

  trackByActivityId(_: number, activity: { _id: string }): string {
    return activity._id;
  }

  trackByTeamId(_: number, team: TeamMetric): string {
    return team._id;
  }

  trackByRecruiterId(_: number, recruiter: RecruiterMetric): string {
    return recruiter._id;
  }

  trackByDeveloperId(_: number, developer: AdminDeveloper): string {
    return developer._id;
  }

  private normalizeSelectedFilters(data: PerformanceData): boolean {
    let changed = false;
    const teams = data?.filters?.teams;
    const recruiters = data?.filters?.recruiters;
    const stacks = data?.filters?.stacks;
    const jobStatuses = data?.filters?.jobStatuses;

    if (
      this.selectedTeamId &&
      Array.isArray(teams) &&
      !teams.some((team) => team._id === this.selectedTeamId)
    ) {
      this.selectedTeamId = '';
      changed = true;
    }

    if (
      this.selectedRecruiterId &&
      Array.isArray(recruiters) &&
      !recruiters.some((recruiter) => recruiter._id === this.selectedRecruiterId)
    ) {
      this.selectedRecruiterId = '';
      changed = true;
    }

    if (this.selectedStack && Array.isArray(stacks) && !stacks.includes(this.selectedStack)) {
      this.selectedStack = '';
      changed = true;
    }

    if (
      this.selectedJobStatus &&
      Array.isArray(jobStatuses) &&
      !jobStatuses.includes(this.selectedJobStatus)
    ) {
      this.selectedJobStatus = '';
      changed = true;
    }

    return changed;
  }

  private renderCharts(): void {
    this.destroyCharts();
    if (!this.performance || this.analyticsLoadFailed) {
      return;
    }

    this.renderTeamActivityChart();
    this.renderRecruiterPerformanceChart();
    this.renderHiringFunnelChart();
  }

  private renderTeamActivityChart(): void {
    const canvas = this.teamActivityChartRef?.nativeElement;
    if (
      !canvas ||
      !this.performance?.teamMetrics.length ||
      typeof canvas.getContext !== 'function' ||
      !canvas.getContext('2d')
    ) {
      return;
    }

    const teams = this.performance.teamMetrics.slice(0, 8);
    const config: ChartConfiguration<'bar' | 'line'> = {
      type: 'bar',
      data: {
        labels: teams.map((team) => team.name),
        datasets: [
          {
            type: 'bar',
            label: 'Engagement Score',
            data: teams.map((team) => this.chartValue(team.engagementScore)),
            backgroundColor: '#4f46e5',
            borderRadius: 6,
            borderSkipped: false,
            maxBarThickness: 28,
          },
          {
            type: 'line',
            label: 'Candidates Analyzed',
            data: teams.map((team) => this.chartValue(team.candidatesAnalyzed)),
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.14)',
            tension: 0.36,
            borderWidth: 2.5,
            fill: true,
            pointRadius: 3.5,
            pointHoverRadius: 5,
            pointBackgroundColor: '#10b981',
            yAxisID: 'y1',
          },
        ],
      },
      options: this.buildChartOptions({
        leftTitle: 'Score',
        rightTitle: 'Candidates',
      }),
    };

    this.teamChart = new Chart(canvas, config);
  }

  private renderRecruiterPerformanceChart(): void {
    const canvas = this.recruiterPerformanceChartRef?.nativeElement;
    if (
      !canvas ||
      !this.performance?.recruiterMetrics.length ||
      typeof canvas.getContext !== 'function' ||
      !canvas.getContext('2d')
    ) {
      return;
    }

    const recruiters = this.performance.recruiterMetrics.slice(0, 8);
    const config: ChartConfiguration<'bar'> = {
      type: 'bar',
      data: {
        labels: recruiters.map((recruiter) => recruiter.name),
        datasets: [
          {
            label: 'Jobs',
            data: recruiters.map((recruiter) => this.chartValue(recruiter.totalJobs)),
            backgroundColor: '#4f46e5',
            borderRadius: 6,
            borderSkipped: false,
            maxBarThickness: 22,
          },
          {
            label: 'Matches',
            data: recruiters.map((recruiter) => this.chartValue(recruiter.matchesGenerated)),
            backgroundColor: '#10b981',
            borderRadius: 6,
            borderSkipped: false,
            maxBarThickness: 22,
          },
          {
            label: 'AI Calls',
            data: recruiters.map((recruiter) => this.chartValue(recruiter.totalAnalyses)),
            backgroundColor: '#0ea5e9',
            borderRadius: 6,
            borderSkipped: false,
            maxBarThickness: 22,
          },
        ],
      },
      options: this.buildChartOptions(),
    };

    this.recruiterChart = new Chart(canvas, config);
  }

  private renderHiringFunnelChart(): void {
    const canvas = this.hiringFunnelChartRef?.nativeElement;
    const values = this.hiringFunnelValues;
    if (
      !canvas ||
      !values.some((value) => value > 0) ||
      typeof canvas.getContext !== 'function' ||
      !canvas.getContext('2d')
    ) {
      return;
    }

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const config: ChartConfiguration<'doughnut'> = {
      type: 'doughnut',
      data: {
        labels: ['Open Jobs', 'Draft Jobs', 'Closed Jobs', 'Accepted Invites'],
        datasets: [
          {
            data: values,
            backgroundColor: ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b'],
            borderColor: this.chartToken('--surface-card') || (isDark ? '#141720' : '#ffffff'),
            borderWidth: 2,
            borderRadius: 4,
            spacing: 2,
            hoverOffset: 4,
          },
        ],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        cutout: '75%',
        plugins: {
          legend: {
            display: false,
          },
          tooltip: {
            backgroundColor: isDark ? '#1e293b' : '#0f172a',
            borderColor: isDark ? 'rgba(148, 163, 184, 0.28)' : 'rgba(255, 255, 255, 0.12)',
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            titleColor: '#f8fafc',
            bodyColor: '#e2e8f0',
          },
        },
      },
    };

    this.funnelChart = new Chart(canvas, config);
  }

  private buildChartOptions(axisTitles?: {
    leftTitle?: string;
    rightTitle?: string;
  }): ChartConfiguration<'bar' | 'line'>['options'] {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const gridColor = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(203, 213, 225, 0.55)';
    return {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index',
        intersect: false,
      },
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          labels: {
            color: this.chartToken('--chart-label') || '#64748b',
            usePointStyle: true,
            pointStyle: 'circle',
            boxWidth: 8,
            boxHeight: 8,
            padding: 14,
            font: { size: 11.5, weight: 500 },
          },
        },
        tooltip: {
          backgroundColor: isDark ? '#1e293b' : '#0f172a',
          borderColor: isDark ? 'rgba(148, 163, 184, 0.28)' : 'rgba(255, 255, 255, 0.12)',
          borderWidth: 1,
          padding: 10,
          cornerRadius: 8,
          titleColor: '#f8fafc',
          bodyColor: '#e2e8f0',
        },
      },
      scales: {
        x: {
          ticks: {
            color: this.chartToken('--chart-tick') || '#64748b',
            font: { size: 11 },
          },
          border: { display: false },
          grid: {
            display: false,
          },
        },
        y: {
          beginAtZero: true,
          ticks: {
            precision: 0,
            color: this.chartToken('--chart-tick') || '#64748b',
            font: { size: 11 },
          },
          border: { display: false },
          title: axisTitles?.leftTitle
            ? {
                display: true,
                text: axisTitles.leftTitle,
                color: this.chartToken('--chart-tick') || '#64748b',
                font: { size: 11, weight: 600 },
              }
            : undefined,
          grid: {
            color: gridColor,
          },
        },
        ...(axisTitles?.rightTitle && {
          y1: {
            axis: 'y',
            type: 'linear',
            beginAtZero: true,
            position: 'right',
            border: { display: false },
            ticks: {
              precision: 0,
              color: this.chartToken('--chart-tick') || '#64748b',
              font: { size: 11 },
            },
            title: {
              display: true,
              text: axisTitles.rightTitle,
              color: this.chartToken('--chart-tick') || '#64748b',
              font: { size: 11, weight: 600 },
            },
            grid: {
              drawOnChartArea: false,
            },
          },
        }),
      },
    };
  }

  private chartToken(name: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  private finiteNonNegative(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  }

  private chartValue(value?: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  private destroyCharts(): void {
    this.teamChart?.destroy();
    this.recruiterChart?.destroy();
    this.funnelChart?.destroy();
    this.teamChart = null;
    this.recruiterChart = null;
    this.funnelChart = null;
  }
}
