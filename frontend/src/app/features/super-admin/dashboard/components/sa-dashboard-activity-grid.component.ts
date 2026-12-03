import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import {
  SaStatusBadgeComponent,
  SaTone,
} from '../../shared/components/sa-status-badge/sa-status-badge.component';
import { DashboardActivityGroup, DashboardTone } from './dashboard.types';

/**
 * Modular 2x2 Bento activity feed for recent tenant, invite, developer, and AI events.
 */
@Component({
  selector: 'app-sa-dashboard-activity-grid',
  standalone: true,
  imports: [CommonModule, SaStatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="sa-section" aria-label="Recent platform activity">
      <div class="sa-section__head">
        <div>
          <h2 class="sa-section__title">Recent Platform Activity</h2>
          <p class="sa-section__hint">
            Latest organizations, recruiter invites, developer registrations, and AI evaluations
          </p>
        </div>
      </div>

      <div class="sa-activity-grid">
        @for (group of groups; track group.title; let last = $last) {
          <article
            class="sa-panel sa-activity-card"
            [class.sa-activity-card--wide]="groups.length % 2 === 1 && last"
          >
            <header class="sa-panel__head">
              <h3>{{ group.title }}</h3>
              <span class="sa-count-pill">
                {{ group.items.length }} {{ group.items.length === 1 ? 'item' : 'items' }}
              </span>
            </header>

            @if (group.items.length > 0) {
              <ul class="sa-activity-list">
                @for (item of group.items; track item.id) {
                  <li class="sa-activity-item">
                    <div class="sa-activity-item__main">
                      <strong>{{ item.title }}</strong>
                      <p>{{ item.meta }}</p>
                    </div>
                    <div class="sa-activity-item__meta">
                      <app-sa-status-badge
                        [label]="item.status"
                        [tone]="mapTone(item.tone)"
                        [compact]="true"
                      />
                      @if (item.createdAt) {
                        <span class="sa-activity-item__date">
                          {{ item.createdAt | date: 'MMM d, y' }}
                        </span>
                      }
                    </div>
                  </li>
                }
              </ul>
            } @else {
              <div class="sa-empty">{{ group.empty }}</div>
            }
          </article>
        }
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

      .sa-activity-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
        min-width: 0;
      }

      .sa-activity-card--wide {
        grid-column: 1 / -1;

        .sa-activity-list {
          grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
        }
      }

      .sa-panel {
        @include sa.card-surface(16px 18px);
        display: grid;
        align-content: start;
        gap: 12px;
      }

      .sa-panel__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding-bottom: 10px;
        border-bottom: 1px solid var(--border-color);

        h3 {
          margin: 0;
          font-family: var(--dev-font, var(--font-heading));
          font-size: 1rem;
          font-weight: 700;
          line-height: 1.35;
          letter-spacing: -0.015em;
          color: var(--text-primary);
        }
      }

      .sa-count-pill {
        display: inline-flex;
        align-items: center;
        min-height: 22px;
        padding: 2px 9px;
        border-radius: 999px;
        border: 1px solid var(--border-color);
        background: var(--surface-secondary);
        color: var(--text-secondary);
        font-size: 0.72rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }

      .sa-activity-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 8px;
      }

      .sa-activity-item {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--border-subtle, var(--border-color));
        background: var(--surface-secondary);
      }

      .sa-activity-item__main {
        min-width: 0;
        display: grid;
        gap: 2px;

        strong {
          font-size: 0.845rem;
          font-weight: 600;
          color: var(--text-primary);
          overflow-wrap: anywhere;
        }

        p {
          margin: 0;
          font-size: 0.78rem;
          color: var(--text-secondary);
          overflow-wrap: anywhere;
        }
      }

      .sa-activity-item__meta {
        display: grid;
        justify-items: end;
        gap: 5px;
        flex-shrink: 0;
      }

      .sa-activity-item__date {
        font-size: 0.72rem;
        color: var(--text-muted);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }

      .sa-empty {
        @include sa.empty-state;
        padding: 20px 14px;
      }

      @media (max-width: 960px) {
        .sa-activity-grid {
          grid-template-columns: 1fr;
        }
      }

      @media (max-width: 520px) {
        .sa-activity-item {
          flex-direction: column;
        }

        .sa-activity-item__meta {
          display: flex;
          align-items: center;
          justify-content: space-between;
          width: 100%;
        }
      }
    `,
  ],
})
export class SaDashboardActivityGridComponent {
  @Input({ required: true }) groups: DashboardActivityGroup[] = [];

  mapTone(tone: DashboardTone): SaTone {
    switch (tone) {
      case 'green':
      case 'teal':
        return 'success';
      case 'red':
        return 'danger';
      case 'orange':
        return 'warning';
      case 'blue':
        return 'info';
      case 'purple':
      case 'indigo':
      case 'pink':
        return 'primary';
      default:
        return 'neutral';
    }
  }
}
