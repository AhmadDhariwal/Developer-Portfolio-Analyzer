import { NgModule, inject } from '@angular/core';
import { RouterModule, Routes, RedirectFunction, Router } from '@angular/router';

import { organizationUnsavedGuard } from './guards/organization-unsaved.guard';
import { organizationAdminGuard } from './guards/organization-admin.guard';

export const CONSOLE_DESTINATIONS: Record<string, string> = {
  overview: 'organization',
  teams: 'teams',
  recruiters: 'recruiters',
  invitations: 'organization/invitations',
  preferences: 'organization/settings',
  activity: 'activity-logs',
  performance: 'performance',
};
export const consoleRedirect: RedirectFunction = ({ queryParams, params }) => {
  const { tab, ...remaining } = queryParams;
  return inject(Router).createUrlTree(
    ['/app/admin/' + (CONSOLE_DESTINATIONS[params['tab'] || tab] || 'organization')],
    { queryParams: remaining },
  );
};

export const ADMIN_WORKSPACE_ROUTES: Routes = [
  { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
  {
    path: 'dashboard',
    loadComponent: () =>
      import('./pages/admin-dashboard/admin-dashboard.component').then(
        (m) => m.AdminDashboardPageComponent,
      ),
  },
  {
    path: 'recruiters',
    loadComponent: () =>
      import('./pages/admin-recruiters/admin-recruiters.component').then(
        (m) => m.AdminRecruitersPageComponent,
      ),
  },
  {
    path: 'teams',
    loadComponent: () =>
      import('./pages/admin-teams/admin-teams.component').then((m) => m.AdminTeamsPageComponent),
  },
  {
    path: 'developers',
    loadComponent: () =>
      import('./pages/admin-developers/admin-developers.component').then(
        (m) => m.AdminDevelopersPageComponent,
      ),
  },
  {
    path: 'jobs',
    loadComponent: () =>
      import('./pages/admin-jobs/admin-jobs.component').then((m) => m.AdminJobsPageComponent),
  },
  {
    path: 'organization',
    loadComponent: () =>
      import('./pages/organization-overview/organization-overview.component').then(
        (m) => m.OrganizationOverviewComponent,
      ),
    title: 'Organization overview',
  },
  {
    path: 'organization/settings',
    loadComponent: () =>
      import('./pages/organization-settings/organization-settings.component').then(
        (m) => m.OrganizationSettingsComponent,
      ),
    title: 'General settings',
    canDeactivate: [organizationUnsavedGuard],
  },
  {
    path: 'organization/policies',
    loadComponent: () =>
      import('./pages/organization-policies/organization-policies.component').then(
        (m) => m.OrganizationPoliciesComponent,
      ),
    title: 'Policies & permissions',
    canDeactivate: [organizationUnsavedGuard],
  },
  {
    path: 'organization/members',
    loadComponent: () =>
      import('./pages/organization-members/organization-members.component').then(
        (m) => m.OrganizationMembersComponent,
      ),
    title: 'Members & access',
  },
  {
    path: 'organization/invitations',
    loadComponent: () =>
      import('./pages/organization-invitations/organization-invitations.component').then(
        (m) => m.OrganizationInvitationsComponent,
      ),
    title: 'Invitations',
  },
  {
    path: 'organization/usage',
    loadComponent: () =>
      import('./pages/organization-usage/organization-usage.component').then(
        (m) => m.OrganizationUsageComponent,
      ),
    title: 'Resource usage',
  },
  { path: 'console', redirectTo: consoleRedirect, pathMatch: 'full' },
  { path: 'console/performance-statistics', redirectTo: 'performance', pathMatch: 'full' },
  { path: 'console/:tab', redirectTo: consoleRedirect, pathMatch: 'full' },
  {
    path: 'activity-logs',
    loadComponent: () =>
      import('./pages/activity-logs/admin-activity-logs.component').then(
        (m) => m.AdminActivityLogsComponent,
      ),
  },
  {
    path: 'performance',
    loadComponent: () =>
      import('./pages/admin-performance/admin-performance.component').then(
        (m) => m.AdminPerformanceComponent,
      ),
    title: 'Performance & statistics',
  },
];

export const ADMIN_ROUTES: Routes = [
  { path: '', canActivateChild: [organizationAdminGuard], children: ADMIN_WORKSPACE_ROUTES },
];

@NgModule({
  imports: [RouterModule.forChild(ADMIN_ROUTES)],
  exports: [RouterModule],
})
export class AdminRoutingModule {}
