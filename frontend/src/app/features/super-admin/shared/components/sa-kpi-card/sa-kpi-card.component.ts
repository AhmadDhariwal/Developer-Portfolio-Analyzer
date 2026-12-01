import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { RouterModule } from '@angular/router';

export type SaKpiAccent =
  | 'blue'
  | 'purple'
  | 'green'
  | 'orange'
  | 'teal'
  | 'red'
  | 'indigo'
  | 'pink'
  | 'neutral';

/**
 * Zero-shift Bento KPI metric card with tabular numerals, semantic accent rail,
 * optional delta pill, progress meter, and SVG sparkline.
 */
@Component({
  selector: 'app-sa-kpi-card',
  standalone: true,
  imports: [CommonModule, RouterModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (link) {
      <a
        class="sa-kpi sa-kpi--link"
        [class]="'sa-kpi sa-kpi--link sa-kpi--' + tone"
        [routerLink]="link"
      >
        <ng-container *ngTemplateOutlet="cardContent"></ng-container>
      </a>
    } @else {
      <article class="sa-kpi" [class]="'sa-kpi sa-kpi--' + tone">
        <ng-container *ngTemplateOutlet="cardContent"></ng-container>
      </article>
    }

    <ng-template #cardContent>
      <div class="sa-kpi__top">
        <span class="sa-kpi__label">{{ label }}</span>
        @if (trendText) {
          <span class="sa-kpi__trend" [class]="'sa-kpi__trend sa-kpi__trend--' + trendTone">
            {{ trendText }}
          </span>
        }
      </div>

      <div class="sa-kpi__value-row">
        <strong class="sa-kpi__value">{{ value }}</strong>
        @if (sparkline) {
          <svg
            class="sa-kpi__sparkline"
            viewBox="0 0 90 28"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            @if (isPathSparkline) {
              <path
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                [attr.d]="sparkline"
              />
            } @else {
              <polyline
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                [attr.points]="sparkline"
              />
            }
          </svg>
        }
      </div>

      @if (progressPct !== null) {
        <div class="sa-kpi__meter" role="presentation">
          <span class="sa-kpi__meter-fill" [style.width.%]="clampedProgress"></span>
        </div>
      }

      @if (subtitle) {
        <span class="sa-kpi__subtitle">{{ subtitle }}</span>
      }
    </ng-template>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
        height: 100%;
      }

      .sa-kpi {
        --kpi-accent: var(--color-primary);
        position: relative;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 10px;
        height: 100%;
        min-height: 110px;
        padding: 16px 18px;
        border-radius: 10px;
        border: 1px solid var(--border-color);
        background: var(--surface-card);
        color: var(--text-primary);
        text-decoration: none;
        box-shadow: var(--shadow-xs);
        transition:
          border-color var(--transition-fast),
          background-color var(--transition-fast);

        &::before {
          content: '';
          position: absolute;
          top: 14px;
          bottom: 14px;
          left: 0;
          width: 3px;
          border-radius: 0 3px 3px 0;
          background: var(--kpi-accent);
        }
      }

      .sa-kpi--link {
        cursor: pointer;

        &:hover {
          border-color: var(--color-primary-border);
          background: var(--surface-hover);
        }

        &:focus-visible {
          outline: none;
          box-shadow: var(--focus-ring);
        }
      }

      .sa-kpi--blue {
        --kpi-accent: var(--color-info);
      }

      .sa-kpi--purple {
        --kpi-accent: var(--color-secondary);
      }

      .sa-kpi--green,
      .sa-kpi--teal {
        --kpi-accent: var(--color-success);
      }

      .sa-kpi--orange {
        --kpi-accent: var(--color-warning);
      }

      .sa-kpi--red {
        --kpi-accent: var(--color-danger);
      }

      .sa-kpi--indigo {
        --kpi-accent: var(--color-primary);
      }

      .sa-kpi--pink {
        --kpi-accent: #db2777;
      }

      .sa-kpi--neutral {
        --kpi-accent: var(--border-strong);
      }

      .sa-kpi__top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
      }

      .sa-kpi__label {
        font-size: 0.72rem;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--text-muted);
        line-height: 1.35;
      }

      .sa-kpi__trend {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 0.6875rem;
        font-weight: 700;
        line-height: 1.25;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }

      .sa-kpi__trend--up {
        background: var(--color-success-soft);
        color: var(--color-success-text);
      }

      .sa-kpi__trend--down {
        background: var(--color-danger-soft);
        color: var(--color-danger-text);
      }

      .sa-kpi__trend--neutral {
        background: var(--color-neutral-soft);
        color: var(--color-neutral-text);
      }

      .sa-kpi__value-row {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 12px;
      }

      .sa-kpi__value {
        font-family: var(--dev-font, var(--font-heading, inherit));
        font-size: clamp(1.375rem, 1.8vw, 1.75rem);
        font-weight: 800;
        line-height: 1.1;
        letter-spacing: -0.025em;
        font-variant-numeric: tabular-nums;
        color: var(--text-primary);
      }

      .sa-kpi__sparkline {
        width: 76px;
        height: 24px;
        flex-shrink: 0;
        color: var(--kpi-accent);
        opacity: 0.9;
      }

      .sa-kpi__meter {
        height: 5px;
        border-radius: 999px;
        background: var(--surface-secondary);
        overflow: hidden;
      }

      .sa-kpi__meter-fill {
        display: block;
        height: 100%;
        border-radius: 999px;
        background: var(--kpi-accent);
        transition: width 220ms ease;
      }

      .sa-kpi__subtitle {
        font-size: 0.78rem;
        line-height: 1.4;
        color: var(--text-secondary);
        font-variant-numeric: tabular-nums;
      }
    `,
  ],
})
export class SaKpiCardComponent {
  @Input({ required: true }) label!: string;
  @Input({ required: true }) value!: string | number;
  @Input() subtitle = '';
  @Input() trendText = '';
  @Input() trendTone: 'up' | 'down' | 'neutral' = 'neutral';
  @Input() tone: SaKpiAccent = 'indigo';
  @Input() sparkline = '';
  @Input() link: string | null = null;
  @Input() progressPct: number | null = null;

  get isPathSparkline(): boolean {
    const trimmed = this.sparkline.trim();
    return trimmed.startsWith('M') || trimmed.startsWith('m');
  }

  get clampedProgress(): number {
    if (this.progressPct === null || Number.isNaN(this.progressPct)) {
      return 0;
    }
    return Math.max(0, Math.min(100, this.progressPct));
  }
}
