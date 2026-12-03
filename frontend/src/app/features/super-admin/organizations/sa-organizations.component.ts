import { PlatformDirectoryState } from '../shared/platform-directory-state';
import { SaDirectoryFeedbackComponent } from '../shared/components/sa-directory-feedback.component';
import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SuperAdminService } from '../shared/super-admin.service';
import { SaPagerComponent } from '../shared/components/sa-pager/sa-pager.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import { SaStatusBadgeComponent } from '../shared/components/sa-status-badge/sa-status-badge.component';

@Component({
  selector: 'app-sa-organizations',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    SaPagerComponent,
    SaDirectoryFeedbackComponent,
    SaPageHeaderComponent,
    SaStatusBadgeComponent,
  ],
  templateUrl: './sa-organizations.component.html',
  styleUrls: ['../shared/super-admin.scss', './sa-organizations.component.scss'],
})
export class SaOrganizationsComponent implements OnInit {
  organizations: any[] = [];
  total = 0;
  page = 1;
  totalPages = 1;
  hasLoadedOnce = false;
  readonly feedback = new PlatformDirectoryState();
  get loading(): boolean {
    return this.feedback.loading;
  }
  search = '';
  suspended = '';
  sort = 'createdAt';
  sortOrder = 'desc';
  readonly pageSize = 30;

  readonly queryKeys = ['search', 'suspended', 'sort', 'sortOrder'] as const;

  constructor(private readonly sa: SuperAdminService) {}

  ngOnInit(): void {
    this.feedback.bindQuery(this, this.queryKeys, (page) => this.load(page));
  }

  load(page = 1): void {
    this.page = page;
    this.feedback.remember(this, this.queryKeys, page);
    const params: Record<string, string> = { page: String(page), limit: String(this.pageSize) };
    if (this.search) params['search'] = this.search;
    if (this.suspended) params['suspended'] = this.suspended;
    if (this.sort) params['sort'] = this.sort;
    if (this.sortOrder) params['sortOrder'] = this.sortOrder;
    this.feedback.read(this.sa.getOrganizations(params), (res) => {
      this.hasLoadedOnce = true;
      this.organizations = res.organizations || [];
      this.total = res.total || 0;
      this.totalPages = res.totalPages || 1;
      if (res.totalPages && page > this.totalPages) this.load(this.totalPages);
    });
  }

  reset(): void {
    this.search = '';
    this.suspended = '';
    this.sort = 'createdAt';
    this.sortOrder = 'desc';
    this.load(1);
  }

  toggleSuspend(org: any): void {
    const action = org.isSuspended ? 'Reactivate' : 'Suspend';
    this.feedback.ask(
      `${action} organization`,
      `${action} ${org.name}? Organization access will change for its accounts.`,
      () => {
        const request = org.isSuspended
          ? this.sa.activateOrganization(org._id)
          : this.sa.suspendOrganization(org._id);
        this.feedback.mutate(request, () => this.load(this.page), 'Organization status updated.');
      },
    );
  }
}
