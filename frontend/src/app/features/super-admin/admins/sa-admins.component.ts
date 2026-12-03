import { PlatformDirectoryState } from '../shared/platform-directory-state';
import { SaDirectoryFeedbackComponent } from '../shared/components/sa-directory-feedback.component';
import { SaMembershipStatusComponent } from '../shared/components/sa-membership-status.component';
import { Component, OnInit, ChangeDetectorRef, DestroyRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SuperAdminService } from '../shared/super-admin.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { SaPagerComponent } from '../shared/components/sa-pager/sa-pager.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import { SaStatusBadgeComponent } from '../shared/components/sa-status-badge/sa-status-badge.component';
import { SaUserFormModalComponent } from '../shared/components/sa-user-form-modal/sa-user-form-modal.component';

@Component({
  selector: 'app-sa-admins',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    SaPagerComponent,
    SaUserFormModalComponent,
    SaDirectoryFeedbackComponent,
    SaMembershipStatusComponent,
    SaPageHeaderComponent,
    SaStatusBadgeComponent,
  ],
  templateUrl: './sa-admins.component.html',
  styleUrls: ['../shared/super-admin.scss', './sa-admins.component.scss'],
})
export class SaAdminsComponent implements OnInit {
  admins: any[] = [];
  total = 0;
  page = 1;
  totalPages = 1;
  hasLoadedOnce = false;
  readonly feedback = new PlatformDirectoryState();
  get loading(): boolean {
    return this.feedback.loading;
  }
  search = '';
  organizationId = '';
  active = ''; // '', 'true', 'false'
  organizations: any[] = [];
  sort = 'createdAt';
  sortOrder = 'desc';
  readonly pageSize = 30;

  formOpen = false;
  formMode: 'create' | 'edit' = 'create';
  formBusy = false;
  formError = '';
  selected: any = null;

  readonly queryKeys = ['search', 'organizationId', 'active', 'sort', 'sortOrder'] as const;

  constructor(
    private readonly sa: SuperAdminService,
    private readonly cdr: ChangeDetectorRef,
    private readonly destroyRef: DestroyRef,
  ) {}
  ngOnInit(): void {
    this.loadOrgs();
    this.feedback.bindQuery(this, this.queryKeys, (page) => this.load(page));
  }

  load(page = 1): void {
    this.page = page;
    this.feedback.remember(this, this.queryKeys, page);
    const params: Record<string, string> = { page: String(page), limit: String(this.pageSize) };
    if (this.search) params['search'] = this.search;
    if (this.organizationId) params['affiliationId'] = this.organizationId;
    if (this.active) params['active'] = this.active;
    if (this.sort) params['sort'] = this.sort;
    if (this.sortOrder) params['sortOrder'] = this.sortOrder;
    this.feedback.read(this.sa.getAdmins(params), (res) => {
      this.hasLoadedOnce = true;
      this.admins = res.admins || [];
      this.total = res.total || 0;
      this.totalPages = res.totalPages || 1;
      if (res.totalPages && page > this.totalPages) this.load(this.totalPages);
    });
  }

  loadOrgs(): void {
    this.feedback.options(
      'organization',
      this.sa.getOrganizationOptions(),
      (rows) => {
        this.organizations = rows;
      },
      () => this.loadOrgs(),
    );
  }

  reset(): void {
    this.search = '';
    this.organizationId = '';
    this.active = '';
    this.sort = 'createdAt';
    this.sortOrder = 'desc';
    this.load(1);
  }

  openCreate(): void {
    if (this.organizations.length === 0) this.loadOrgs();
    this.selected = null;
    this.formMode = 'create';
    this.formError = '';
    this.formOpen = true;
  }

  openEdit(admin: any): void {
    if (this.organizations.length === 0) this.loadOrgs();
    this.selected = admin;
    this.formMode = 'edit';
    this.formError = '';
    this.formOpen = true;
  }

  save(payload: Record<string, any>): void {
    if (this.formBusy) return;
    this.formBusy = true;
    this.formError = '';

    const req$ =
      this.formMode === 'create'
        ? this.sa.createUser(payload)
        : this.sa.updateUser(this.selected?._id, payload);

    req$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.formBusy = false;
        this.formOpen = false;
        this.feedback.success = 'Account saved.';
        this.load(this.page);
        try {
          this.cdr.detectChanges();
        } catch {}
      },
      error: (err) => {
        this.formBusy = false;
        this.formError = err?.error?.message || 'Failed to save.';
        try {
          this.cdr.detectChanges();
        } catch {}
      },
    });
  }

  toggle(user: any): void {
    const action = user.isActive !== false ? 'Deactivate' : 'Reactivate';
    this.feedback.ask(
      `${action} account`,
      `${action} ${user.name}? This changes account access, not direct membership status.`,
      () => {
        this.feedback.mutate(
          this.sa.toggleUserActive(user._id),
          () => this.load(this.page),
          'Account status updated.',
        );
      },
    );
  }
}
