import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import {
  SaKpiAccent,
  SaKpiCardComponent,
} from '../../shared/components/sa-kpi-card/sa-kpi-card.component';
import { DashboardMetricCard, DashboardTone } from './dashboard.types';

/**
 * Modular 6-card Bento KPI grid for the Super Admin executive dashboard.
 */
@Component({
  selector: 'app-sa-dashboard-kpi-grid',
  standalone: true,
  imports: [CommonModule, SaKpiCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="sa-section" aria-label="Platform key metrics">
      <div class="sa-section__head">
        <div>
          <h2 class="sa-section__title">Platform Footprint</h2>
          <p class="sa-section__hint">
            Tenant organizations, identities, AI workload volume, and live subsystem health
          </p>
        </div>
      </div>

      <div class="sa-kpi-grid">
        @for (card of cards; track card.label) {
          <app-sa-kpi-card
            [label]="card.label"
            [value]="card.value"
            [subtitle]="card.sub"
            [trendText]="card.trendText"
            [trendTone]="trendToneFor(card.trendText)"
            [tone]="accentFor(card.tone)"
            [sparkline]="card.sparkline"
            [link]="card.link"
          />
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

      .sa-kpi-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 14px;
        min-width: 0;
      }

      @media (max-width: 1120px) {
        .sa-kpi-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      @media (max-width: 640px) {
        .sa-kpi-grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class SaDashboardKpiGridComponent {
  @Input({ required: true }) cards: DashboardMetricCard[] = [];

  trendToneFor(trendText: string): 'up' | 'down' | 'neutral' {
    if (trendText.startsWith('+')) {
      return 'up';
    }
    if (trendText.startsWith('-')) {
      return 'down';
    }
    return 'neutral';
  }

  accentFor(tone: DashboardTone): SaKpiAccent {
    return tone;
  }
}
