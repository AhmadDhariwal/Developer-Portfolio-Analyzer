import { SaTeamsComponent } from './teams/sa-teams.component';
import { Routes } from '@angular/router';
import { SaShellComponent } from './sa-shell.component';
import { SuperAdminDashboardComponent } from './dashboard/super-admin-dashboard.component';
import { SaOrganizationsComponent } from './organizations/sa-organizations.component';
import { SaAdminsComponent } from './admins/sa-admins.component';
import { SaRecruitersComponent } from './recruiters/sa-recruiters.component';
import { SaDevelopersComponent } from './developers/sa-developers.component';
import { SaAnalyticsComponent } from './analytics/sa-analytics.component';
import { SaSupportComponent } from './support/sa-support.component';
import { SaUserDetailsComponent } from './user-details/sa-user-details.component';
import { SuperAdminSettingsComponent } from './settings/super-admin-settings.component';
import { SaOrganizationDetailComponent } from './organizations/sa-organization-detail.component';
import { SaPlatformActivityComponent } from './activity/sa-platform-activity.component';
import { SaSystemHealthComponent } from './health/sa-system-health.component';

export const SUPER_ADMIN_ROUTES: Routes = [
  {
    path: '',
    component: SaShellComponent,
    children: [
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
      { path: 'dashboard', component: SuperAdminDashboardComponent },
      { path: 'organizations', component: SaOrganizationsComponent },
      { path: 'organizations/:id', component: SaOrganizationDetailComponent },
      { path: 'activity-logs', component: SaPlatformActivityComponent },
      { path: 'admins', component: SaAdminsComponent },
      { path: 'recruiters', component: SaRecruitersComponent },
      { path: 'developers', component: SaDevelopersComponent },
      { path: 'teams', component: SaTeamsComponent },
      { path: 'analytics', component: SaAnalyticsComponent },
      { path: 'health', component: SaSystemHealthComponent },
      { path: 'support', component: SaSupportComponent },
      { path: 'users/:id', component: SaUserDetailsComponent },
      { path: 'settings', component: SuperAdminSettingsComponent },
    ],
  },
];
