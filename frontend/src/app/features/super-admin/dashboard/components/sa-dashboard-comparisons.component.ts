import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { RouterModule } from '@angular/router';
import {
  DashboardComparisonCard,
  DashboardTopOrganization,
  DashboardTopStack,
} from './dashboard.types';

/**
 * Modular period-over-period comparisons and Top Technical Stacks / Organizations tables.
 */
@Component({
  selector: 'app-sa-dashboard-comparisons',
  standalone: true,
  imports: [CommonModule, RouterModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="sa-section" aria-label="Period comparisons and top leaders">
      <div class="sa-section__head">
        <div>
          <h2 class="sa-section__title">Comparisons & Ecosystem Leaders</h2>
          <p class="sa-section__hint">
            Organization, recruiter, stack, and hiring trend comparisons against the prior period
          </p>
        </div>
      </div>

      <div class="sa-comparison-grid">
        @for (card of comparisons; track card.label) {
          <article class="sa-comparison-card" [attr.data-tone]="card.tone">
            <div class="sa-comparison-card__head">
              <span class="sa-comparison-card__label">{{ card.label }}</span>
              <span
                class="sa-comparison-card__delta"
                [class.is-up]="card.delta >= 0 && card.deltaText !== 'No prior baseline'"
                [class.is-down]="card.delta < 0"
              >
                {{ card.deltaText }}
              </span>
            </div>

            <div class="sa-comparison-card__body">
              <div class="sa-comparison-card__values">
                <div>
                  <span class="sa-comparison-card__sub">Current</span>
                  <strong>{{ card.current }}</strong>
                </div>
                <div>
                  <span class="sa-comparison-card__sub">Previous</span>
                  <strong>{{ card.previous }}</strong>
                </div>
              </div>

              @if (card.sparkline) {
                <svg
                  class="sa-comparison-card__sparkline"
                  viewBox="0 0 90 28"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    [attr.d]="card.sparkline"
                  />
                </svg>
              }
            </div>
          </article>
        }
      </div>

      <div class="sa-comparison-split">
        <article class="sa-table-card">
          <header class="sa-table-head">
            <strong>Top Technical Stacks</strong>
            <span>{{ topStacks.length }} {{ topStacks.length === 1 ? 'stack' : 'stacks' }}</span>
          </header>

          @if (topStacks.length > 0) {
            <div class="sa-table-scroll">
              <table class="sa-stat-table">
                <thead>
                  <tr>
                    <th>Stack</th>
                    <th>Developers</th>
                  </tr>
                </thead>
                <tbody>
                  @for (stack of topStacks; track stack.stack) {
                    <tr>
                      <td>
                        <strong>{{ stack.stack }}</strong>
                      </td>
                      <td>{{ stack.count }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <div class="sa-empty-wrap">
              <div class="sa-empty">No stack distribution recorded yet.</div>
            </div>
          }
        </article>

        <article class="sa-table-card">
          <header class="sa-table-head">
            <strong>Top Active Organizations</strong>
            <span>
              {{ topOrganizations.length }}
              {{ topOrganizations.length === 1 ? 'organization' : 'organizations' }}
            </span>
          </header>

          @if (topOrganizations.length > 0) {
            <div class="sa-table-scroll">
              <table class="sa-orgs-table">
                <thead>
                  <tr>
                    <th>Organization</th>
                    <th>Members</th>
                    <th>Teams</th>
                    <th>Open Jobs</th>
                    <th>Matches</th>
                  </tr>
                </thead>
                <tbody>
                  @for (org of topOrganizations; track org.name) {
                    <tr>
                      <td>
                        @if (org._id || org.id) {
                          <a class="sa-link" [routerLink]="['../organizations', org._id || org.id]">
                            {{ org.name }}
                          </a>
                        } @else {
                          <strong>{{ org.name }}</strong>
                        }
                      </td>
                      <td>{{ org.memberCount || 0 }}</td>
                      <td>{{ org.teamCount || 0 }}</td>
                      <td>{{ org.openJobs ?? org.jobs ?? 0 }}</td>
                      <td>{{ org.matchesGenerated || 0 }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <div class="sa-empty-wrap">
              <div class="sa-empty">No active organizations ranked yet.</div>
            </div>
          }
        </article>
      </div>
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

      .sa-comparison-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 14px;
        min-width: 0;
      }

      .sa-comparison-card {
        @include sa.card-surface(16px 18px);
        display: grid;
        gap: 12px;
      }

      .sa-comparison-card__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .sa-comparison-card__label {
        font-size: 0.78rem;
        font-weight: 700;
        color: var(--text-secondary);
      }

      .sa-comparison-card__delta {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 0.6875rem;
        font-weight: 700;
        background: var(--color-neutral-soft);
        color: var(--color-neutral-text);
        white-space: nowrap;

        &.is-up {
          background: var(--color-success-soft);
          color: var(--color-success-text);
        }

        &.is-down {
          background: var(--color-danger-soft);
          color: var(--color-danger-text);
        }
      }

      .sa-comparison-card__body {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 10px;
      }

      .sa-comparison-card__values {
        display: flex;
        align-items: baseline;
        gap: 16px;

        div {
          display: grid;
          gap: 2px;
        }

        strong {
          font-family: var(--dev-font, var(--font-heading));
          font-size: 1.25rem;
          font-weight: 800;
          color: var(--text-primary);
          font-variant-numeric: tabular-nums;
        }
      }

      .sa-comparison-card__sub {
        font-size: 0.6875rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--text-muted);
      }

      .sa-comparison-card__sparkline {
        width: 72px;
        height: 24px;
        color: var(--color-primary);
        flex-shrink: 0;
      }

      .sa-comparison-split {
        display: grid;
        grid-template-columns: minmax(260px, 1fr) minmax(0, 1.8fr);
        gap: 16px;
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

      .sa-stat-table {
        @include sa.data-table(240px);

        th:last-child,
        td:last-child {
          text-align: right;
        }
      }

      .sa-orgs-table {
        @include sa.data-table(520px);

        th:not(:first-child),
        td:not(:first-child) {
          text-align: right;
        }
      }

      .sa-link {
        color: var(--color-primary-text, var(--color-primary));
        font-weight: 600;
        text-decoration: none;

        &:hover {
          text-decoration: underline;
        }
      }

      .sa-empty-wrap {
        padding: 16px;
      }

      .sa-empty {
        @include sa.empty-state;
      }

      @media (max-width: 1180px) {
        .sa-comparison-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }

        .sa-comparison-split {
          grid-template-columns: 1fr;
        }
      }

      @media (max-width: 640px) {
        .sa-comparison-grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class SaDashboardComparisonsComponent {
  @Input({ required: true }) comparisons: DashboardComparisonCard[] = [];
  @Input() topStacks: DashboardTopStack[] = [];
  @Input() topOrganizations: DashboardTopOrganization[] = [];
}
