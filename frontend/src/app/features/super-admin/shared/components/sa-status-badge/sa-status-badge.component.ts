import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

export type SaTone = 'success' | 'warning' | 'danger' | 'info' | 'primary' | 'neutral';

/**
 * Accessible semantic status badge shared across Super Admin tables, drawers,
 * and health monitors. Supports tabular labels and optional status indicator dot.
 */
@Component({
  selector: 'app-sa-status-badge',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span
      class="sa-badge"
      [class]="'sa-badge sa-badge--' + tone"
      [class.sa-badge--compact]="compact"
    >
      @if (dot) {
        <span class="sa-badge__dot" aria-hidden="true"></span>
      }
      <span class="sa-badge__text">{{ label }}</span>
    </span>
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        max-width: 100%;
      }

      .sa-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 24px;
        padding: 3px 10px;
        border-radius: 999px;
        border: 1px solid var(--color-neutral-border);
        background: var(--color-neutral-soft);
        color: var(--color-neutral-text);
        font-size: 0.72rem;
        font-weight: 700;
        line-height: 1.2;
        letter-spacing: 0.01em;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }

      .sa-badge--compact {
        min-height: 20px;
        padding: 2px 8px;
        font-size: 0.6875rem;
      }

      .sa-badge__dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: currentColor;
        flex-shrink: 0;
      }

      .sa-badge--success {
        background: var(--color-success-soft);
        border-color: var(--color-success-border);
        color: var(--color-success-text);
      }

      .sa-badge--warning {
        background: var(--color-warning-soft);
        border-color: var(--color-warning-border);
        color: var(--color-warning-text);
      }

      .sa-badge--danger {
        background: var(--color-danger-soft);
        border-color: var(--color-danger-border);
        color: var(--color-danger-text);
      }

      .sa-badge--info {
        background: var(--color-info-soft);
        border-color: var(--color-info-border);
        color: var(--color-info-text);
      }

      .sa-badge--primary {
        background: var(--color-primary-soft);
        border-color: var(--color-primary-border);
        color: var(--color-primary-text);
      }

      .sa-badge--neutral {
        background: var(--color-neutral-soft);
        border-color: var(--color-neutral-border);
        color: var(--color-neutral-text);
      }
    `,
  ],
})
export class SaStatusBadgeComponent {
  @Input() label = '';
  @Input() tone: SaTone = 'neutral';
  @Input() dot = true;
  @Input() compact = false;
}
