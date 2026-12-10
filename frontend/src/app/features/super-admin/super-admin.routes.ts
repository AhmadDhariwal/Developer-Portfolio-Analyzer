import { Routes } from '@angular/router';

export const SUPER_ADMIN_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./sa-shell.component').then((m) => m.SaShellComponent),
    children: [
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
      {
        path: 'dashboard',
        loadComponent: () =>
          import('./dashboard/super-admin-dashboard.component').then(
            (m) => m.SuperAdminDashboardComponent,
          ),
      },
      {
        path: 'organizations',
        loadComponent: () =>
          import('./organizations/sa-organizations.component').then(
            (m) => m.SaOrganizationsComponent,
          ),
      },
      {
        path: 'organizations/:id',
        loadComponent: () =>
          import('./organizations/sa-organization-detail.component').then(
            (m) => m.SaOrganizationDetailComponent,
          ),
      },
      {
        path: 'activity-logs',
        loadComponent: () =>
          import('./activity/sa-platform-activity.component').then(
            (m) => m.SaPlatformActivityComponent,
          ),
      },
      {
        path: 'admins',
        loadComponent: () =>
          import('./admins/sa-admins.component').then((m) => m.SaAdminsComponent),
      },
      {
        path: 'recruiters',
        loadComponent: () =>
          import('./recruiters/sa-recruiters.component').then((m) => m.SaRecruitersComponent),
      },
      {
        path: 'developers',
        loadComponent: () =>
          import('./developers/sa-developers.component').then((m) => m.SaDevelopersComponent),
      },
      {
        path: 'teams',
        loadComponent: () => import('./teams/sa-teams.component').then((m) => m.SaTeamsComponent),
      },
      {
        path: 'analytics',
        loadComponent: () =>
          import('./analytics/sa-analytics.component').then((m) => m.SaAnalyticsComponent),
      },
      {
        path: 'health',
        loadComponent: () =>
          import('./health/sa-system-health.component').then((m) => m.SaSystemHealthComponent),
      },
      {
        path: 'support',
        loadComponent: () =>
          import('./support/sa-support.component').then((m) => m.SaSupportComponent),
      },
      {
        path: 'users/:id',
        loadComponent: () =>
          import('./user-details/sa-user-details.component').then((m) => m.SaUserDetailsComponent),
      },
      {
        path: 'settings',
        loadComponent: () =>
          import('./settings/super-admin-settings.component').then(
            (m) => m.SuperAdminSettingsComponent,
          ),
      },
    ],
  },
];
