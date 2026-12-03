import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';

@Component({
  selector: 'sa-pager',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="sa-pager sa-pager--enhanced">
      <div class="sa-pager__meta" *ngIf="total !== null && pageSize !== null">
        <span class="sa-pager__label">Showing</span>
        <strong>{{ rangeStart }}-{{ rangeEnd }}</strong>
        <span class="sa-pager__label">of {{ total }}</span>
      </div>
      <div class="sa-pager__controls">
        <button class="sa-pager__button" [disabled]="page <= 1" (click)="change.emit(page - 1)">
          Previous
        </button>
        <span class="sa-pager__page">Page {{ page }} / {{ totalPages }}</span>
        <button
          class="sa-pager__button"
          [disabled]="page >= totalPages"
          (click)="change.emit(page + 1)"
        >
          Next
        </button>
      </div>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
      }

      .sa-pager {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px 16px;
        flex-wrap: wrap;
        padding: 12px 18px;
        border-top: 1px solid var(--border-color);
        background: var(--surface-card);
        font-family: var(--dev-font, var(--font-sans));
        font-variant-numeric: tabular-nums;
      }

      .sa-pager__meta,
      .sa-pager__controls {
        display: inline-flex;
        align-items: center;
        gap: 8px;
      }

      .sa-pager__meta {
        font-size: 0.8125rem;
        color: var(--text-secondary);
        white-space: nowrap;

        strong {
          color: var(--text-primary);
          font-weight: 700;
        }
      }

      .sa-pager__label {
        color: var(--text-muted);
      }

      .sa-pager__page {
        padding: 0 6px;
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--text-primary);
        white-space: nowrap;
      }

      .sa-pager__controls {
        gap: 8px;
        justify-content: flex-end;
        flex-wrap: wrap;
      }

      .sa-pager__button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 34px;
        min-width: 84px;
        padding: 0 12px;
        border-radius: var(--dev-radius-control, 6px);
        border: 1px solid var(--border-strong, var(--border-color));
        background: var(--surface-card);
        color: var(--text-primary);
        font-family: inherit;
        font-size: 0.8125rem;
        font-weight: 600;
        cursor: pointer;
        transition:
          background-color var(--transition-fast),
          border-color var(--transition-fast),
          color var(--transition-fast);
      }

      .sa-pager__button:hover:not(:disabled) {
        background: var(--surface-hover, var(--bg-hover));
        border-color: var(--color-primary-border, var(--color-primary));
        color: var(--text-primary);
      }

      .sa-pager__button:focus-visible {
        outline: none;
        box-shadow: var(--focus-ring);
      }

      .sa-pager__button:disabled {
        opacity: var(--opacity-disabled, 0.55);
        cursor: not-allowed;
      }

      @media (max-width: 768px) {
        .sa-pager__button {
          min-height: 44px;
        }
      }

      @media (max-width: 640px) {
        .sa-pager {
          padding: 12px 14px;
          justify-content: center;
        }

        .sa-pager__meta,
        .sa-pager__controls {
          width: 100%;
          justify-content: space-between;
        }

        .sa-pager__button {
          min-width: 96px;
        }
      }
    `,
  ],
})
export class SaPagerComponent {
  @Input() page = 1;
  @Input() totalPages = 1;
  @Input() total: number | null = null;
  @Input() pageSize: number | null = null;
  @Output() change = new EventEmitter<number>();

  get rangeStart() {
    if (this.total === null || this.pageSize === null) return 0;
    return this.total === 0 ? 0 : (this.page - 1) * this.pageSize + 1;
  }

  get rangeEnd() {
    if (this.total === null || this.pageSize === null) return 0;
    return Math.min(this.page * this.pageSize, this.total);
  }
}
