import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'sa-membership-status',
  standalone: true,
  imports: [CommonModule],
  template: `
    <span
      class="membership-pill"
      [class.membership-pill--direct]="account.hasDirectOrganizationMembership"
      [class.membership-pill--affiliated]="
        !account.hasDirectOrganizationMembership && !!account.organizationId
      "
      [class.membership-pill--none]="
        !account.hasDirectOrganizationMembership && !account.organizationId
      "
    >
      @if (account.hasDirectOrganizationMembership) {
        <span>{{ account.directOrganizationMembershipStatus | titlecase }}</span>
        @if (account.directOrganizationMembershipRole) {
          <small>{{ account.directOrganizationMembershipRole | titlecase }} authority</small>
        }
      } @else {
        <span>{{
          account.organizationId ? 'Affiliation only' : 'No organization affiliation'
        }}</span>
        <small>No direct membership record</small>
      }
    </span>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 9rem;
      }
      .membership-pill {
        display: grid;
        gap: 3px;
        padding: 6px 10px;
        border-radius: 8px;
        border: 1px solid var(--color-neutral-border);
        background: var(--color-neutral-soft);
        font-size: 0.78rem;
        font-weight: 600;
        line-height: 1.3;
        color: var(--text-primary);
      }
      .membership-pill--direct {
        background: var(--color-success-soft);
        border-color: var(--color-success-border);
        color: var(--color-success-text);
      }
      .membership-pill--affiliated {
        background: var(--color-info-soft);
        border-color: var(--color-info-border);
        color: var(--color-info-text);
      }
      .membership-pill--none {
        background: var(--color-neutral-soft);
        border-color: var(--color-neutral-border);
        color: var(--text-secondary);
      }
      small {
        display: block;
        font-size: 0.72rem;
        font-weight: 500;
        color: var(--text-secondary);
      }
    `,
  ],
})
export class SaMembershipStatusComponent {
  @Input({ required: true }) account!: {
    organizationId?: unknown;
    hasDirectOrganizationMembership?: boolean;
    directOrganizationMembershipStatus?: string | null;
    directOrganizationMembershipRole?: string | null;
  };
}
