import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'sa-membership-status',
  standalone: true,
  imports: [CommonModule],
  template: `
    @if (account.hasDirectOrganizationMembership) {
      <span>{{ account.directOrganizationMembershipStatus | titlecase }}</span>
      @if (account.directOrganizationMembershipRole) {
        <small>{{ account.directOrganizationMembershipRole | titlecase }} authority</small>
      }
    } @else {
      <span>{{ account.organizationId ? 'Affiliation only' : 'No organization affiliation' }}</span>
      <small>No direct membership record</small>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 9rem;
      }
      small {
        display: block;
        margin-top: 0.25rem;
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
