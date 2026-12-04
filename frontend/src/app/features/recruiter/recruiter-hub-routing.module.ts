import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { CandidateService } from './services/candidate.service';
import { RecruiterHubService } from './services/recruiter-hub.service';
import { RecruiterJobService } from './services/recruiter-job.service';
import { RecruiterMatchService } from './services/recruiter-match.service';

export const RECRUITER_CHILD_ROUTES: Routes = [
  { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
  {
    path: 'dashboard',
    loadComponent: () =>
      import('./pages/recruiter-dashboard/recruiter-dashboard.component').then(
        (m) => m.RecruiterDashboardComponent,
      ),
  },
  {
    path: 'notifications',
    loadComponent: () =>
      import('../notifications/notifications.component').then((m) => m.NotificationsComponent),
  },
  {
    path: 'candidates',
    loadComponent: () =>
      import('./pages/candidates/candidates.component').then((m) => m.CandidatesComponent),
  },
  {
    path: 'candidates/:id',
    loadComponent: () =>
      import('./pages/candidate-details/candidate-details.component').then(
        (m) => m.CandidateDetailsComponent,
      ),
  },
  {
    path: 'jobs',
    loadComponent: () => import('./pages/jobs/jobs.component').then((m) => m.JobsComponent),
  },
  {
    path: 'jobs/:id',
    loadComponent: () =>
      import('./pages/job-details/job-details.component').then((m) => m.JobDetailsComponent),
  },
  {
    path: 'matches',
    loadComponent: () =>
      import('./pages/matches/matches.component').then((m) => m.MatchesComponent),
  },
  {
    path: 'shortlists',
    loadComponent: () =>
      import('./pages/shortlists/shortlists.component').then((m) => m.ShortlistsComponent),
  },
  {
    path: 'comparison',
    loadComponent: () =>
      import('./pages/comparison/comparison.component').then((m) => m.ComparisonComponent),
  },
  {
    path: 'analytics',
    loadComponent: () =>
      import('./pages/recruiter-analytics/recruiter-analytics.component').then(
        (m) => m.RecruiterAnalyticsComponent,
      ),
  },
  {
    path: 'activity-logs',
    loadComponent: () =>
      import('./pages/activity-logs/activity-logs.component').then(
        (m) => m.RecruiterActivityLogsComponent,
      ),
  },
  {
    path: 'profile',
    loadComponent: () =>
      import('./pages/recruiter-profile/recruiter-profile.component').then(
        (m) => m.RecruiterProfileComponent,
      ),
  },
];

export const RECRUITER_ROUTES: Routes = [
  {
    path: '',
    providers: [RecruiterHubService, CandidateService, RecruiterJobService, RecruiterMatchService],
    children: RECRUITER_CHILD_ROUTES,
  },
];

@NgModule({
  imports: [RouterModule.forChild(RECRUITER_CHILD_ROUTES)],
  exports: [RouterModule],
})
export class RecruiterHubRoutingModule {}
