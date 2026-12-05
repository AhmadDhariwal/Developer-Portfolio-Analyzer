import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs/operators';
import { UiErrorStateComponent } from '../../../../shared/components/ui-error-state/ui-error-state.component';
import { LoaderComponent } from '../../components/loader/loader.component';
import { RecruiterPerformanceChartComponent } from '../../components/recruiter-performance-chart/recruiter-performance-chart.component';
import { RecruiterStatCardComponent } from '../../components/recruiter-stat-card/recruiter-stat-card.component';
import { RecruiterHubService } from '../../services/recruiter-hub.service';

@Component({
  selector: 'app-recruiter-analytics',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    UiErrorStateComponent,
    LoaderComponent,
    RecruiterStatCardComponent,
    RecruiterPerformanceChartComponent,
  ],
  templateUrl: './recruiter-analytics.component.html',
  styleUrl: './recruiter-analytics.component.scss',
})
export class RecruiterAnalyticsComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  loading = true;
  error = '';
  metricsReady = false;
  highlightsReady = false;
  chartsReady = false;
  analytics: any = this.defaultAnalytics();

  constructor(private readonly hubService: RecruiterHubService) {}

  ngOnInit(): void {
    this.loadAnalytics();
  }

  loadAnalytics(): void {
    this.loading = true;
    this.error = '';
    this.metricsReady = false;
    this.highlightsReady = false;
    this.chartsReady = false;

    this.hubService
      .getAnalytics()
      .pipe(finalize(() => this.cdr.markForCheck()))
      .subscribe({
        next: (analytics) => {
          this.analytics = this.normalizeAnalytics(analytics);
          this.metricsReady = true;
          this.highlightsReady = true;
          this.chartsReady = true;
          this.loading = false;
        },
        error: (err) => {
          this.error = err?.error?.message || 'Unable to load recruiter analytics.';
          this.loading = false;
        },
      });
  }

  get topJobs(): any[] {
    return this.analytics?.highlights?.mostActiveJobs || [];
  }

  get topMatchedSkills(): any[] {
    const explicit = this.analytics?.highlights?.mostMatchedSkills || [];
    return explicit.length ? explicit : (this.analytics?.charts?.topSkillsDemand || []).slice(0, 5);
  }

  get successGaugeItems(): Array<{ label: string; value: number }> {
    const value = this.analytics?.reporting
      ? this.analytics.reporting.matches.shortlistConversion
      : this.analytics?.metrics?.successRate;
    return typeof value === 'number' ? [{ label: 'Shortlisted matches', value }] : [];
  }

  get shortlistConversionLabel(): string {
    const value = this.successGaugeItems[0]?.value;
    return value === undefined ? 'No matches' : `${value}%`;
  }

  get successRateHint(): string {
    const shortlistCount = this.analytics?.reporting?.matches?.shortlisted;
    return shortlistCount === undefined
      ? 'Share of matches marked shortlisted'
      : `${shortlistCount} matches marked shortlisted`;
  }

  get hasSupplyDemandDemand(): boolean {
    return (this.analytics?.charts?.supplyVsDemand || []).some(
      (item: any) => Number(item?.demand || 0) > 0,
    );
  }

  get supplyVsDemandSubtitle(): string {
    const exact = this.analytics?.meta?.candidatePopulation?.mode === 'exact';
    if (!exact) {
      return 'Candidate supply compared against your job requirements; coverage unreported';
    }
    return this.hasSupplyDemandDemand
      ? 'Complete eligible candidate supply compared against your created job requirements'
      : 'Complete eligible candidate supply per skill · Create jobs with required skills to populate demand';
  }

  get populationAccuracyHint(): string {
    const population = this.analytics?.meta?.candidatePopulation;
    return population?.mode === 'exact'
      ? `Candidate averages, distributions and skill supply cover all ${Number(population.total || 0).toLocaleString('en-US')} currently eligible candidates.`
      : 'Candidate population coverage is not reported by this response.';
  }

  get boundedAccuracyHint(): string {
    const activity = this.analytics?.meta?.activity;
    const cards = this.analytics?.meta?.topCandidates;
    const hints: string[] = [];
    if (activity?.mode === 'bounded')
      hints.push(`Activity indicators use up to ${activity.limit} recent audit events.`);
    if (cards?.mode === 'bounded')
      hints.push(
        `Top Candidates is a bounded list selected from up to ${cards.poolLimit} discovery profiles.`,
      );
    return hints.join(' ');
  }

  trendLabelFor(items: any[]): string {
    const list = Array.isArray(items) ? items : [];
    if (list.length < 2) return 'Current cycle';
    const latest = Number(list[list.length - 1]?.count || list[list.length - 1]?.value || 0);
    const previous = Number(list[list.length - 2]?.count || list[list.length - 2]?.value || 0);
    if (previous <= 0) return latest > 0 ? '+100%' : 'Stable';
    const delta = Math.round(((latest - previous) / previous) * 100);
    return `${delta > 0 ? '+' : ''}${delta}%`;
  }

  totalFor(items: any[]): number {
    return (Array.isArray(items) ? items : []).reduce((sum, item) => {
      const value = Number(item?.count ?? item?.value ?? 0);
      return sum + (Number.isFinite(value) ? value : 0);
    }, 0);
  }

  trackByItem(index: number, item: any): string {
    return String(item?._id || item?.id || item?.label || item?.name || item?.date || index);
  }

  private normalizeAnalytics(response: any): any {
    const payload = response?.analytics || response || {};
    const defaults = this.defaultAnalytics();
    return {
      reporting: payload?.reporting || null,
      meta: payload?.meta || {},
      metrics: {
        ...defaults.metrics,
        ...(payload?.metrics || {}),
      },
      charts: {
        candidateActivityTrend: this.asArray(payload?.charts?.candidateActivityTrend),
        matchGenerationTrend: this.asArray(payload?.charts?.matchGenerationTrend),
        aiUsageGraph: this.asArray(payload?.charts?.aiUsageGraph),
        topSkillsDemand: this.asArray(payload?.charts?.topSkillsDemand),
        supplyVsDemand: this.asArray(payload?.charts?.supplyVsDemand),
        weeklyRecruiterActivity: this.asArray(payload?.charts?.weeklyRecruiterActivity),
        skillDemandChart: this.asArray(payload?.charts?.skillDemandChart),
      },
      highlights: {
        mostActiveJobs: this.asArray(payload?.highlights?.mostActiveJobs),
        mostMatchedSkills: this.asArray(payload?.highlights?.mostMatchedSkills),
      },
    };
  }

  private defaultAnalytics(): any {
    return {
      meta: {},
      metrics: {
        candidatesViewed: 0,
        candidatesAnalyzed: 0,
        matchesGenerated: 0,
        shortlistedCandidates: 0,
        successRate: 0,
        recruiterActivityScore: 0,
        openJobs: 0,
      },
      charts: {
        candidateActivityTrend: [],
        matchGenerationTrend: [],
        aiUsageGraph: [],
        topSkillsDemand: [],
        supplyVsDemand: [],
        weeklyRecruiterActivity: [],
        skillDemandChart: [],
      },
      highlights: {
        mostActiveJobs: [],
        mostMatchedSkills: [],
      },
    };
  }

  private asArray<T = any>(value: unknown): T[] {
    return Array.isArray(value) ? value : [];
  }
}
