import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SuperAdminService } from '../shared/super-admin.service';
import { PlatformDirectoryState } from '../shared/platform-directory-state';
import { SaDirectoryFeedbackComponent } from '../shared/components/sa-directory-feedback.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import { SaPagerComponent } from '../shared/components/sa-pager/sa-pager.component';
import { SaStatusBadgeComponent } from '../shared/components/sa-status-badge/sa-status-badge.component';

@Component({
  selector: 'app-sa-teams',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    SaDirectoryFeedbackComponent,
    SaPagerComponent,
    SaPageHeaderComponent,
    SaStatusBadgeComponent,
  ],
  templateUrl: './sa-teams.component.html',
  styleUrls: ['../shared/super-admin.scss', './sa-teams.component.scss'],
})
export class SaTeamsComponent implements OnInit {
  readonly feedback = new PlatformDirectoryState();
  readonly queryKeys = ['search', 'organizationId', 'sort', 'sortOrder'] as const;
  readonly pageSize = 30;
  search = '';
  organizationId = '';
  sort = 'createdAt';
  sortOrder = 'desc';
  teams: any[] = [];
  organizations: any[] = [];
  total = 0;
  page = 1;
  totalPages = 1;
  hasLoadedOnce = false;

  constructor(private readonly service: SuperAdminService) {}

  ngOnInit(): void {
    this.loadOrganizations();
    this.feedback.bindQuery(this, this.queryKeys, (page) => this.load(page));
  }

  loadOrganizations(): void {
    this.feedback.options(
      'organization',
      this.service.getOrganizationOptions(),
      (rows) => (this.organizations = rows),
      () => this.loadOrganizations(),
    );
  }

  load(page = 1): void {
    this.page = page;
    this.feedback.remember(this, this.queryKeys, page);
    const params: Record<string, string> = {
      page: String(page),
      limit: String(this.pageSize),
      sort: this.sort,
      sortOrder: this.sortOrder,
    };
    if (this.search) params['search'] = this.search;
    if (this.organizationId) params['organizationId'] = this.organizationId;
    this.feedback.read(this.service.getTeams(params), (result) => {
      this.hasLoadedOnce = true;
      this.teams = result.teams || [];
      this.total = result.total || 0;
      this.totalPages = result.totalPages || 1;
      if (result.totalPages && page > this.totalPages) this.load(this.totalPages);
    });
  }

  reset(): void {
    this.search = '';
    this.organizationId = '';
    this.sort = 'createdAt';
    this.sortOrder = 'desc';
    this.load();
  }
}
