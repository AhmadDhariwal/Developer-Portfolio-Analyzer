import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { ConfirmDialogComponent } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { PlatformDirectoryState } from '../platform-directory-state';

@Component({
  selector: 'sa-directory-feedback',
  standalone: true,
  imports: [CommonModule, ConfirmDialogComponent],
  template: `
    @if (state.error) {
      <div class="feedback feedback--danger" role="alert">
        <span>{{ state.error }}</span>
        <button type="button" (click)="retry.emit()">Retry</button>
      </div>
    }
    @if (state.optionErrors.size) {
      <div class="feedback feedback--warning" role="alert">
        <span>Some filter choices are unavailable.</span>
        <button type="button" (click)="state.retryOptions()">Retry choices</button>
      </div>
    }
    @if (state.actionError) {
      <p class="feedback feedback--danger" role="alert">{{ state.actionError }}</p>
    }
    @if (state.success) {
      <p class="feedback feedback--success" role="status">{{ state.success }}</p>
    }
    @if (state.busy) {
      <p class="feedback feedback--info" role="status">Saving changes…</p>
    }
    <app-confirm-dialog
      [open]="!!state.confirmation"
      [title]="state.confirmation?.title || 'Confirm action'"
      [message]="state.confirmation?.message || ''"
      (confirmed)="state.confirm()"
      (cancelled)="state.confirmation = null"
    />
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .feedback {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px 14px;
        padding: 11px 16px;
        margin: 0;
        background: var(--surface-card);
        color: var(--text-primary);
        border: 1px solid var(--border-color);
        border-radius: 10px;
        font-size: 0.85rem;
        font-weight: 500;
        overflow-wrap: anywhere;
      }
      .feedback--danger {
        background: var(--color-danger-soft);
        border-color: var(--color-danger-border);
        color: var(--color-danger-text);
      }
      .feedback--warning {
        background: var(--color-warning-soft);
        border-color: var(--color-warning-border);
        color: var(--color-warning-text);
      }
      .feedback--success {
        background: var(--color-success-soft);
        border-color: var(--color-success-border);
        color: var(--color-success-text);
      }
      .feedback--info {
        background: var(--color-primary-soft);
        border-color: var(--color-primary-border);
        color: var(--color-primary-text);
      }
      button {
        display: inline-flex;
        align-items: center;
        min-height: 32px;
        padding: 4px 12px;
        background: var(--surface-card);
        color: var(--text-primary);
        border: 1px solid var(--border-strong, var(--border-color));
        border-radius: 6px;
        font-family: inherit;
        font-size: 0.78rem;
        font-weight: 600;
        cursor: pointer;
        transition:
          background-color var(--transition-fast),
          border-color var(--transition-fast);
      }
      button:hover {
        background: var(--surface-hover);
        border-color: var(--color-primary-border);
      }
      button:focus-visible {
        outline: none;
        box-shadow: var(--focus-ring);
      }
    `,
  ],
})
export class SaDirectoryFeedbackComponent {
  @Input({ required: true }) state!: PlatformDirectoryState;
  @Output() retry = new EventEmitter<void>();
}
