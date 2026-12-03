import { PlatformDirectoryState } from '../shared/platform-directory-state';
import { SaDirectoryFeedbackComponent } from '../shared/components/sa-directory-feedback.component';
import { SaMembershipStatusComponent } from '../shared/components/sa-membership-status.component';
import { Subscription } from 'rxjs';
import { Component, OnInit, ChangeDetectorRef, DestroyRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SuperAdminService } from '../shared/super-admin.service';
import { SaPagerComponent } from '../shared/components/sa-pager/sa-pager.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import { SaKpiCardComponent } from '../shared/components/sa-kpi-card/sa-kpi-card.component';
import { SaStatusBadgeComponent } from '../shared/components/sa-status-badge/sa-status-badge.component';
import { SaUserFormModalComponent } from '../shared/components/sa-user-form-modal/sa-user-form-modal.component';
import { SaRecruiterAnalyticsDrawerComponent } from './components/sa-recruiter-analytics-drawer.component';

@Component({
  selector: 'app-sa-recruiters',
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
    SaKpiCardComponent,
    SaStatusBadgeComponent,
    SaRecruiterAnalyticsDrawerComponent,
  ],
  templateUrl: './sa-recruiters.component.html',
  styleUrls: ['../shared/super-admin.scss', './sa-recruiters.component.scss'],
})
export class SaRecruitersComponent implements OnInit {
  recruiters: any[] = [];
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
  active = '';
  teamId = '';
  joinedFrom = '';
  joinedTo = '';
  sort = 'createdAt';
  sortOrder = 'desc';
  organizations: any[] = [];
  readonly pageSize = 30;
  private analyticsRequest?: Subscription;
  teams: any[] = [];
  analyticsPanelOpen = false;
  analyticsData: any = null;
  analyticsLoading = false;
  analyticsError = '';
  selectedRecruiter: any = null;
  selectedTeamId = '';

  formOpen = false;
  formMode: 'create' | 'edit' = 'create';
  formBusy = false;
  formError = '';
  selected: any = null;

  readonly queryKeys = [
    'search',
    'organizationId',
    'active',
    'teamId',
    'joinedFrom',
    'joinedTo',
    'sort',
    'sortOrder',
  ] as const;

  constructor(
    private readonly sa: SuperAdminService,
    private readonly cdr: ChangeDetectorRef,
    private readonly destroyRef: DestroyRef,
  ) {}
  ngOnInit(): void {
    this.loadOrgs();
    this.feedback.bindQuery(this, this.queryKeys, (page) => this.load(page));
    this.loadTeams();
  }

  load(page = 1): void {
    this.page = page;
    this.feedback.remember(this, this.queryKeys, page);
    const params: Record<string, string> = { page: String(page), limit: String(this.pageSize) };
    if (this.search) params['search'] = this.search;
    if (this.organizationId) params['affiliationId'] = this.organizationId;
    if (this.active) params['active'] = this.active;
    if (this.teamId) params['teamId'] = this.teamId;
    if (this.joinedFrom) params['joinedFrom'] = this.joinedFrom;
    if (this.joinedTo) params['joinedTo'] = this.joinedTo;
    if (this.sort) params['sort'] = this.sort;
    if (this.sortOrder) params['sortOrder'] = this.sortOrder;
    this.feedback.read(this.sa.getRecruiters(params), (res) => {
      this.hasLoadedOnce = true;
      this.recruiters = res.recruiters || [];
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

  loadTeams(): void {
    this.feedback.options(
      'team',
      this.sa.getTeamOptions(),
      (rows) => {
        this.teams = rows;
      },
      () => this.loadTeams(),
    );
  }

  reset(): void {
    this.search = '';
    this.organizationId = '';
    this.active = '';
    this.teamId = '';
    this.joinedFrom = '';
    this.joinedTo = '';
    this.sort = 'createdAt';
    this.sortOrder = 'desc';
    this.load(1);
  }

  get activeOnPage(): number {
    return this.recruiters.filter((row) => row.isActive !== false).length;
  }
  get directActiveOnPage(): number {
    return this.recruiters.filter((row) => row.directOrganizationMembershipStatus === 'active')
      .length;
  }
  get filterTeams(): any[] {
    return this.teams.filter(
      (team) =>
        !this.organizationId ||
        String(team.organizationId?._id || team.organizationId) === this.organizationId,
    );
  }
  get assignmentTeams(): any[] {
    const account = this.selectedRecruiter;
    if (
      !account ||
      account.isActive === false ||
      (account.hasDirectOrganizationMembership &&
        account.directOrganizationMembershipStatus !== 'active')
    )
      return [];
    return this.teams.filter(
      (team) =>
        team.isActive !== false &&
        String(team.organizationId?._id || team.organizationId) ===
          String(account.organizationId?._id || account.organizationId),
    );
  }

  openCreate(): void {
    this.selected = null;
    this.formMode = 'create';
    this.formError = '';
    this.formOpen = true;
  }

  openEdit(user: any): void {
    this.selected = user;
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

  viewAnalytics(user: any): void {
    this.analyticsRequest?.unsubscribe();
    this.selectedRecruiter = user;
    this.analyticsData = null;
    this.analyticsPanelOpen = true;
    this.analyticsLoading = true;
    this.analyticsError = '';
    this.analyticsRequest = this.sa
      .getRecruiterAnalytics(user._id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          this.analyticsData = res?.analytics ?? res?.data ?? res;
          this.analyticsPanelOpen = true;
          this.analyticsLoading = false;
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.analyticsLoading = false;
          this.analyticsError = err?.error?.message || 'Unable to load recruiter analytics.';
          this.analyticsPanelOpen = true;
          this.cdr.detectChanges();
        },
      });
  }

  closeAnalytics(): void {
    this.analyticsRequest?.unsubscribe();
    this.analyticsPanelOpen = false;
    this.analyticsError = '';
    this.selectedRecruiter = null;
    this.selectedTeamId = '';
  }

  assignSelectedTeam(): void {
    const account = this.selectedRecruiter;
    const team = this.assignmentTeams.find((entry) => String(entry._id) === this.selectedTeamId);
    if (!account || !team) return;
    this.feedback.ask(
      'Assign team',
      `Assign ${account.name} to ${team.name}? This creates member authority only.`,
      () => {
        this.feedback.mutate(
          this.sa.assignTeamToRecruiter(account._id, team._id),
          () => {
            account.assignedTeams = [
              ...(account.assignedTeams || []).filter((entry: any) => entry._id !== team._id),
              { _id: team._id, name: team.name },
            ];
            this.selectedTeamId = '';
            this.load(this.page);
          },
          'Team assignment saved.',
        );
      },
    );
  }

  removeSelectedTeam(teamId: string): void {
    const account = this.selectedRecruiter;
    if (!account || !teamId) return;
    this.feedback.ask(
      'Remove team assignment',
      `Remove this team grant from ${account.name}?`,
      () => {
        this.feedback.mutate(
          this.sa.removeRecruiterTeam(account._id, teamId),
          () => {
            account.assignedTeams = (account.assignedTeams || []).filter(
              (entry: any) => entry._id !== teamId,
            );
            this.load(this.page);
          },
          'Team assignment removed.',
        );
      },
    );
  }

  removeRecruiter(user: any): void {
    if (!user?._id) return;
    this.feedback.ask(
      'Delete recruiter account',
      `Delete ${user.name}? This permanently removes the account under the existing retention policy.`,
      () => {
        this.feedback.mutate(
          this.sa.deleteUser(user._id),
          () => this.load(this.page),
          'Recruiter account deleted.',
        );
      },
    );
  }

  analyticsBarWidth(value: number, multiplier = 1): number {
    return Math.max(6, Math.min(100, Number(value || 0) * multiplier));
  }

  teamNames(teams: Array<{ name?: string }> = []): string {
    return teams
      .map((team) => team?.name)
      .filter(Boolean)
      .join(', ');
  }
}
