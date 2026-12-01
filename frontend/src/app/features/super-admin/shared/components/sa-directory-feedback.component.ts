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
      <div class="feedback" role="alert">
        {{ state.error }} <button type="button" (click)="retry.emit()">Retry</button>
      </div>
    }
    @if (state.optionErrors.size) {
      <div class="feedback" role="alert">
        Some filter choices are unavailable.
        <button type="button" (click)="state.retryOptions()">Retry choices</button>
      </div>
    }
    @if (state.actionError) {
      <p class="feedback" role="alert">{{ state.actionError }}</p>
    }
    @if (state.success) {
      <p class="feedback" role="status">{{ state.success }}</p>
    }
    @if (state.busy) {
      <p class="feedback" role="status">Saving changes…</p>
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
        padding: 1rem;
        margin: 0 0 1rem;
        background: var(--bg-card);
        color: var(--text-primary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-md);
        overflow-wrap: anywhere;
      }
      button {
        margin-left: 0.5rem;
        padding: 0.4rem 0.7rem;
        background: var(--bg-main);
        color: var(--text-primary);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        cursor: pointer;
      }
    `,
  ],
})
export class SaDirectoryFeedbackComponent {
  @Input({ required: true }) state!: PlatformDirectoryState;
  @Output() retry = new EventEmitter<void>();
}
