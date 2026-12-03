import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import {
  SaKpiAccent,
  SaKpiCardComponent,
} from '../../shared/components/sa-kpi-card/sa-kpi-card.component';

export interface AnalyticsKpiCard {
  label: string;
  value: string | number;
  sub: string;
  trend?: number | null;
  tone: string;
}

/**
 * Reusable responsive metric row for Super Admin Analytics subsections.
 */
@Component({
  selector: 'app-sa-analytics-kpi-row',
  standalone: true,
  imports: [CommonModule, SaKpiCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="sa-analytics-kpi-grid"
      [class.sa-analytics-kpi-grid--compact]="compact"
      [class.sa-analytics-kpi-grid--three]="cards.length === 3 || cards.length === 6"
    >
      @for (card of cards; track card.label) {
        <app-sa-kpi-card
          [label]="card.label"
          [value]="card.value"
          [subtitle]="card.sub"
          [trendText]="trendTextFor(card.trend)"
          [trendTone]="trendToneFor(card.trend)"
          [tone]="toneFor(card.tone)"
        />
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }

      .sa-analytics-kpi-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 14px;
        min-width: 0;
      }

      .sa-analytics-kpi-grid--three {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }

      @media (max-width: 1180px) {
        .sa-analytics-kpi-grid,
        .sa-analytics-kpi-grid--compact {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }

        .sa-analytics-kpi-grid--three {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
      }

      @media (max-width: 900px) {
        .sa-analytics-kpi-grid--three {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      @media (max-width: 640px) {
        .sa-analytics-kpi-grid,
        .sa-analytics-kpi-grid--compact,
        .sa-analytics-kpi-grid--three {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class SaAnalyticsKpiRowComponent {
  @Input({ required: true }) cards: AnalyticsKpiCard[] = [];
  @Input() compact = false;

  trendTextFor(trend: number | null | undefined): string {
    if (trend === undefined) {
      return '';
    }
    if (trend === null) {
      return 'No baseline';
    }
    return `${trend >= 0 ? '+' : ''}${trend}%`;
  }

  trendToneFor(trend: number | null | undefined): 'up' | 'down' | 'neutral' {
    if (trend === null || trend === undefined) {
      return 'neutral';
    }
    return trend >= 0 ? 'up' : 'down';
  }

  toneFor(tone: string): SaKpiAccent {
    switch (tone) {
      case 'blue':
      case 'purple':
      case 'green':
      case 'orange':
      case 'teal':
      case 'red':
      case 'indigo':
      case 'pink':
        return tone;
      default:
        return 'indigo';
    }
  }
}
