import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { RouterModule } from '@angular/router';

/**
 * Standardized zero-fluctuation Super Admin page header card with an overlaid
 * indeterminate progress bar, breadcrumb/back affordance, and responsive action slot.
 */
@Component({
  selector: 'app-sa-page-header',
  standalone: true,
  imports: [CommonModule, RouterModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="sa-header" [class.is-loading]="loading">
      @if (loading) {
        <div class="sa-header__progress" role="progressbar" aria-label="Refreshing view">
          <span></span>
        </div>
      }

      <div class="sa-header__main">
        @if (backLink) {
          <a class="sa-header__back" [routerLink]="backLink">
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M10.5 3.5L6 8l4.5 4.5"
                stroke="currentColor"
                stroke-width="1.75"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span>{{ backLabel }}</span>
          </a>
        }

        @if (eyebrow) {
          <div class="sa-header__eyebrow">
            <span class="sa-header__eyebrow-dot" aria-hidden="true"></span>
            <span>{{ eyebrow }}</span>
          </div>
        }

        <div class="sa-header__title-row">
          <h1 class="sa-header__title">{{ title }}</h1>
          @if (metaPill) {
            <span class="sa-header__meta-pill">{{ metaPill }}</span>
          }
        </div>

        @if (subtitle) {
          <p class="sa-header__subtitle">{{ subtitle }}</p>
        }
      </div>

      <div class="sa-header__actions">
        <ng-content select="[header-actions]"></ng-content>
      </div>
    </header>
  `,
  styles: [
    `
      @use '../../_super-admin-ui.scss' as sa;

      :host {
        display: block;
        min-width: 0;
      }

      .sa-header {
        @include sa.canvas-header;
      }

      .sa-header__progress {
        @include sa.progress-track;
      }

      .sa-header__main {
        @include sa.header-copy;
      }

      .sa-header__back {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        width: fit-content;
        min-height: 28px;
        padding: 2px 10px 2px 6px;
        margin-bottom: 4px;
        border-radius: 999px;
        border: 1px solid var(--border-color);
        background: var(--surface-secondary);
        color: var(--text-secondary);
        font-size: 0.78rem;
        font-weight: 600;
        text-decoration: none;
        transition:
          border-color var(--transition-fast),
          color var(--transition-fast),
          background-color var(--transition-fast);

        svg {
          width: 14px;
          height: 14px;
          flex-shrink: 0;
        }

        &:hover {
          color: var(--text-primary);
          border-color: var(--color-primary-border);
          background: var(--surface-hover);
        }

        &:focus-visible {
          outline: none;
          box-shadow: var(--focus-ring);
        }
      }

      .sa-header__eyebrow {
        @include sa.eyebrow;
      }

      .sa-header__eyebrow-dot {
        @include sa.eyebrow-dot;
      }

      .sa-header__title-row {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
      }

      .sa-header__title {
        @include sa.page-title;
      }

      .sa-header__meta-pill {
        display: inline-flex;
        align-items: center;
        min-height: 24px;
        padding: 2px 10px;
        border-radius: 999px;
        border: 1px solid var(--border-color);
        background: var(--surface-secondary);
        color: var(--text-secondary);
        font-size: 0.75rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }

      .sa-header__subtitle {
        @include sa.page-subtitle;
      }

      .sa-header__actions {
        @include sa.header-actions;
      }

      .sa-header__actions:empty {
        display: none;
      }
    `,
  ],
})
export class SaPageHeaderComponent {
  @Input() eyebrow = '';
  @Input({ required: true }) title!: string;
  @Input() subtitle = '';
  @Input() loading = false;
  @Input() backLink?: string | unknown[];
  @Input() backLabel = 'Back';
  @Input() metaPill = '';
}
