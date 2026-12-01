import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { RouterModule } from '@angular/router';
import { SaKpiCardComponent } from '../../shared/components/sa-kpi-card/sa-kpi-card.component';
import {
  SaStatusBadgeComponent,
  SaTone,
} from '../../shared/components/sa-status-badge/sa-status-badge.component';
import { CapacityStatus, PlatformCapacityResponse } from '../../shared/platform-read.models';

/**
 * Modular Operational Capacity panel displaying an estimated UTC daily AI record count
 * against the configured target and per-organization team and recruiter utilization against configured limits.
 */
@Component({
  selector: 'app-sa-capacity-panel',
  standalone: true,
  imports: [CommonModule, RouterModule, SaKpiCardComponent, SaStatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="sa-section" aria-label="Operational capacity">
      <div class="sa-section__head">
        <div>
          <h2 class="sa-section__title">Operational Capacity</h2>
          <p class="sa-section__hint">
            Active team and recruiter allocation versus enforced organization limits, plus an
            estimated UTC daily AI record count against the configured target
          </p>
        </div>
        @if (loading && capacity) {
          <span class="sa-refresh-pill" role="status">Updating capacity…</span>
        }
      </div>

      @if (loading && !capacity) {
        <div class="sa-state" role="status">Loading operational capacity…</div>
      }

      @if (!loading && error) {
        <div class="sa-error-banner" role="alert">
          <span>{{ error }}</span>
          <button type="button" class="sa-btn-secondary" (click)="retry.emit()">Retry</button>
        </div>
      }

      @if (!error && capacity; as cap) {
        <div class="sa-capacity-kpis">
          @if (cap.platform.aiDailyUsage; as ai) {
            <app-sa-kpi-card
              label="Est. Daily AI Records (UTC)"
              [value]="ai.used + ' / ' + ai.limit"
              [subtitle]="
                'Document-count estimate vs configured target · ' +
                ai.remaining +
                ' below target (' +
                formatStatus(ai.status) +
                ')'
              "
              [progressPct]="utilizationPct(ai.used, ai.limit)"
              [tone]="kpiToneForStatus(ai.status)"
            />
          }

          <app-sa-kpi-card
            label="Within Limit Orgs"
            [value]="cap.platform.totals.withinLimit"
            subtitle="Below 80% of team & recruiter limits"
            tone="green"
          />

          <app-sa-kpi-card
            label="Near / At Limit Orgs"
            [value]="cap.platform.totals.nearLimit + cap.platform.totals.atLimit"
            [subtitle]="
              cap.platform.totals.nearLimit + ' near · ' + cap.platform.totals.atLimit + ' at limit'
            "
            tone="orange"
          />

          <app-sa-kpi-card
            label="Exceeded Orgs"
            [value]="cap.platform.totals.exceeded"
            [subtitle]="
              'Limits: ' +
              cap.limits.maxTeamsPerOrganization +
              ' teams · ' +
              cap.limits.recruiterLimitPerOrg +
              ' recruiters/org'
            "
            [tone]="cap.platform.totals.exceeded > 0 ? 'red' : 'teal'"
          />
        </div>

        <article class="sa-table-card">
          <header class="sa-table-head">
            <strong>Organization capacity utilization</strong>
            <span>
              {{ cap.organizations.length }}
              {{ cap.organizations.length === 1 ? 'organization' : 'organizations' }} evaluated
            </span>
          </header>

          @if (cap.organizations.length > 0) {
            <div class="sa-table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Organization</th>
                    <th>Teams (Used / Limit)</th>
                    <th>Active Recruiters (Used / Limit)</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  @for (org of cap.organizations; track org._id) {
                    <tr>
                      <td>
                        <a class="sa-link" [routerLink]="['/super-admin/organizations', org._id]">
                          {{ org.name }}
                        </a>
                      </td>
                      <td>
                        <div class="sa-usage-cell">
                          <div class="sa-usage-cell__top">
                            <strong>{{ org.teams.used }} / {{ org.teams.limit }}</strong>
                            <span>({{ org.teams.remaining }} left)</span>
                          </div>
                          <div class="sa-usage-bar" role="presentation">
                            <span
                              class="sa-usage-bar__fill"
                              [class]="
                                'sa-usage-bar__fill sa-usage-bar__fill--' +
                                badgeTone(org.teams.status)
                              "
                              [style.width.%]="utilizationPct(org.teams.used, org.teams.limit)"
                            ></span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div class="sa-usage-cell">
                          <div class="sa-usage-cell__top">
                            <strong>{{ org.recruiters.used }} / {{ org.recruiters.limit }}</strong>
                            <span>({{ org.recruiters.remaining }} left)</span>
                          </div>
                          <div class="sa-usage-bar" role="presentation">
                            <span
                              class="sa-usage-bar__fill"
                              [class]="
                                'sa-usage-bar__fill sa-usage-bar__fill--' +
                                badgeTone(org.recruiters.status)
                              "
                              [style.width.%]="
                                utilizationPct(org.recruiters.used, org.recruiters.limit)
                              "
                            ></span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <app-sa-status-badge
                          [label]="formatStatus(org.overallStatus)"
                          [tone]="badgeTone(org.overallStatus)"
                        />
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <div class="sa-empty-wrap">
              <div class="sa-empty">No organizations found for capacity evaluation.</div>
            </div>
          }
        </article>
      }
    </section>
  `,
  styles: [
    `
      @use '../../shared/_super-admin-ui' as sa;

      :host {
        display: block;
        min-width: 0;
      }

      .sa-section {
        @include sa.section-block;
      }

      .sa-section__head {
        @include sa.section-head;
      }

      .sa-section__title {
        margin: 0;
        font-family: var(--dev-font, var(--font-heading));
        font-size: var(--dev-text-section, 1.1875rem);
        font-weight: 700;
        line-height: 1.3;
        letter-spacing: -0.02em;
        color: var(--text-primary);
      }

      .sa-section__hint {
        margin: 2px 0 0;
        font-size: 0.8125rem;
        line-height: 1.5;
        color: var(--text-muted);
      }

      .sa-refresh-pill {
        display: inline-flex;
        align-items: center;
        padding: 3px 10px;
        border-radius: 999px;
        background: var(--color-primary-soft);
        border: 1px solid var(--color-primary-border);
        color: var(--color-primary-text);
        font-size: 0.72rem;
        font-weight: 600;
      }

      .sa-state {
        @include sa.card-surface(18px);
        color: var(--text-secondary);
        font-size: 0.875rem;
      }

      .sa-error-banner {
        @include sa.alert-banner(danger);
      }

      .sa-btn-secondary {
        @include sa.btn-secondary;
        @include sa.btn-sm;
      }

      .sa-capacity-kpis {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 14px;
        min-width: 0;
      }

      .sa-table-card {
        @include sa.table-card;
      }

      .sa-table-head {
        @include sa.table-head;
      }

      .sa-table-scroll {
        @include sa.table-scroll;
      }

      table {
        @include sa.data-table(660px);
      }

      .sa-link {
        color: var(--color-primary-text, var(--color-primary));
        font-weight: 600;
        text-decoration: none;

        &:hover {
          text-decoration: underline;
        }
      }

      .sa-usage-cell {
        display: grid;
        gap: 6px;
        min-width: 150px;
      }

      .sa-usage-cell__top {
        display: flex;
        align-items: baseline;
        gap: 6px;
        font-size: 0.82rem;

        strong {
          font-weight: 700;
          color: var(--text-primary);
        }

        span {
          font-size: 0.75rem;
          color: var(--text-muted);
        }
      }

      .sa-usage-bar {
        height: 6px;
        border-radius: 999px;
        background: var(--surface-secondary);
        border: 1px solid var(--border-subtle, var(--border-color));
        overflow: hidden;
      }

      .sa-usage-bar__fill {
        display: block;
        height: 100%;
        border-radius: 999px;
        background: var(--color-primary);
        transition: width 220ms ease;

        &--success {
          background: var(--color-success);
        }

        &--warning {
          background: var(--color-warning);
        }

        &--danger {
          background: var(--color-danger);
        }

        &--info {
          background: var(--color-info);
        }
      }

      .sa-empty-wrap {
        padding: 16px;
      }

      .sa-empty {
        @include sa.empty-state;
      }

      @media (max-width: 1180px) {
        .sa-capacity-kpis {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      @media (max-width: 640px) {
        .sa-capacity-kpis {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class SaCapacityPanelComponent {
  @Input() capacity: PlatformCapacityResponse | null = null;
  @Input() loading = false;
  @Input() error = '';
  @Output() retry = new EventEmitter<void>();

  formatStatus(status: string | undefined): string {
    if (!status) {
      return 'Unknown';
    }
    return status
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  badgeTone(status: CapacityStatus | string | undefined): SaTone {
    switch (status) {
      case 'exceeded':
        return 'danger';
      case 'at_limit':
      case 'near_limit':
        return 'warning';
      case 'within_limit':
        return 'success';
      default:
        return 'neutral';
    }
  }

  kpiToneForStatus(
    status: CapacityStatus | string | undefined,
  ): 'green' | 'orange' | 'red' | 'indigo' {
    switch (status) {
      case 'exceeded':
        return 'red';
      case 'at_limit':
      case 'near_limit':
        return 'orange';
      case 'within_limit':
        return 'green';
      default:
        return 'indigo';
    }
  }

  utilizationPct(used: number, limit: number): number {
    if (!limit || limit <= 0) {
      return 0;
    }
    return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
  }
}
