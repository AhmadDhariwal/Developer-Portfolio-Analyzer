import { Routes } from '@angular/router';
import { authGuard } from './core/guards/auth.guard';
import { publicGuard } from './core/guards/public.guard';
import { adminSettingsGuard } from './core/guards/admin-settings.guard';
import { recruiterRoleGuard } from './core/guards/recruiter-role.guard';
import { noAdminTabsGuard } from './core/guards/no-admin-tabs.guard';
import { superAdminGuard } from './core/guards/super-admin.guard';
import { SUPER_ADMIN_ROUTES } from './features/super-admin/super-admin.routes';

export const routes: Routes = [
  // Public routes
  {
    path: '',
    loadComponent: () =>
      import('./features/public/pages/landing-page/landing-page.component').then(
        (m) => m.LandingPageComponent,
      ),
    canActivate: [publicGuard],
  },
  {
    path: 'privacy',
    loadComponent: () =>
      import('./features/public/pages/privacy-policy/privacy-policy.component').then(
        (m) => m.PrivacyPolicyComponent,
      ),
  },
  {
    path: 'terms',
    loadComponent: () =>
      import('./features/public/pages/terms-of-service/terms-of-service.component').then(
        (m) => m.TermsOfServiceComponent,
      ),
  },
  {
    path: 'api-docs',
    loadComponent: () =>
      import('./features/public/pages/api-docs-page/api-docs-page.component').then(
        (m) => m.ApiDocsPageComponent,
      ),
  },
  {
    path: 'blog',
    loadComponent: () =>
      import('./features/public/pages/public-blog-page/public-blog-page.component').then(
        (m) => m.PublicBlogPageComponent,
      ),
  },
  {
    path: 'contact',
    loadComponent: () =>
      import('./features/public/pages/contact-page/contact-page.component').then(
        (m) => m.ContactPageComponent,
      ),
  },
  {
    path: 'p/:slug',
    loadComponent: () =>
      import('./features/public/pages/public-portfolio/public-portfolio.component').then(
        (m) => m.PublicPortfolioComponent,
      ),
  },
  { path: 'notifications', redirectTo: 'app/notifications', pathMatch: 'full' },
  { path: 'news', redirectTo: 'app/news', pathMatch: 'full' },
  { path: 'landing', redirectTo: '', pathMatch: 'full' },
  { path: 'app/recruiter-dashboard', redirectTo: 'app/recruiter', pathMatch: 'full' },
  { path: 'app/admin-console', redirectTo: 'app/admin/organization', pathMatch: 'full' },
  { path: 'app/admin-console/overview', redirectTo: 'app/admin/organization', pathMatch: 'full' },
  { path: 'app/super-admin', redirectTo: 'app/super-admin/dashboard', pathMatch: 'full' },
  { path: 'app/super-admin/dashboard', redirectTo: 'super-admin/dashboard', pathMatch: 'full' },
  {
    path: 'app/settings/activity-logs',
    redirectTo: 'super-admin/activity-logs',
    pathMatch: 'full',
  },

  // Auth pages (only when NOT logged in)
  {
    path: 'auth/login',
    loadComponent: () => import('./features/auth/pages/login/login.component').then((m) => m.Login),
    canActivate: [publicGuard],
  },
  {
    path: 'auth/signup',
    loadComponent: () =>
      import('./features/auth/pages/signup/signup.component').then((m) => m.Signup),
    canActivate: [publicGuard],
  },
  {
    path: 'auth/forgot-password',
    loadComponent: () =>
      import('./features/auth/pages/forgot-password/forgot-password.component').then(
        (m) => m.ForgotPasswordComponent,
      ),
    canActivate: [publicGuard],
  },
  {
    path: 'auth/otp-verification',
    loadComponent: () =>
      import('./features/auth/pages/otp-verification/otp-verification.component').then(
        (m) => m.OtpVerificationComponent,
      ),
    canActivate: [publicGuard],
  },
  {
    path: 'auth/reset-password',
    loadComponent: () =>
      import('./features/auth/pages/reset-password/reset-password.component').then(
        (m) => m.ResetPasswordComponent,
      ),
    canActivate: [publicGuard],
  },
  // OAuth callback — NO publicGuard: guard would redirect before token can be extracted
  {
    path: 'auth/oauth/callback',
    loadComponent: () =>
      import('./features/auth/pages/oauth-callback/oauth-callback.component').then(
        (m) => m.OAuthCallbackComponent,
      ),
  },

  // Recruiter invitation — public
  {
    path: 'invitations/accept/:token',
    loadComponent: () =>
      import('./features/public/pages/accept-invitation/accept-invitation.component').then(
        (m) => m.AcceptInvitationComponent,
      ),
  },

  // Protected app routes (inside MainLayout)
  {
    path: 'app',
    loadComponent: () =>
      import('./core/layouts/main-layout/main-layout.component').then((m) => m.MainLayout),
    canActivate: [authGuard],
    canActivateChild: [authGuard],
    children: [
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
      {
        path: 'dashboard',
        loadComponent: () =>
          import('./features/developer/pages/dashboard/dashboard.component').then(
            (m) => m.DashboardComponent,
          ),
      },
      {
        path: 'github-analyzer',
        loadComponent: () =>
          import('./features/developer/pages/github-analyzer/github-analyzer.component').then(
            (m) => m.GithubAnalyzerComponent,
          ),
      },
      {
        path: 'resume-analyzer',
        loadComponent: () =>
          import('./features/developer/pages/resume-analyzer/resume-analyzer.component').then(
            (m) => m.ResumeAnalyzerComponent,
          ),
      },
      {
        path: 'skill-gap',
        loadComponent: () =>
          import('./features/developer/pages/skill-gap/skill-gap.component').then(
            (m) => m.SkillGapComponent,
          ),
      },
      {
        path: 'recommendations',
        loadComponent: () =>
          import('./features/developer/pages/recommendations/recommendations.component').then(
            (m) => m.RecommendationsComponent,
          ),
      },
      {
        path: 'courses',
        loadComponent: () =>
          import('./features/developer/pages/courses/courses.component').then(
            (m) => m.CoursesComponent,
          ),
      },
      {
        path: 'jobs',
        loadComponent: () =>
          import('./features/developer/pages/jobs/jobs.component').then((m) => m.JobsComponent),
      },
      {
        path: 'jobs/:id',
        loadComponent: () =>
          import('./features/developer/pages/job-details/job-details.component').then(
            (m) => m.JobDetailsComponent,
          ),
      },
      {
        path: 'integrations',
        loadComponent: () =>
          import('./features/developer/pages/integrations-marketplace/integrations-marketplace.component').then(
            (m) => m.IntegrationsMarketplaceComponent,
          ),
      },
      {
        path: 'scenario-simulator',
        loadComponent: () =>
          import('./features/developer/pages/scenario-simulator/scenario-simulator.component').then(
            (m) => m.ScenarioSimulatorComponent,
          ),
      },
      {
        path: 'profile',
        loadComponent: () =>
          import('./features/developer/pages/profile/profile.component').then(
            (m) => m.ProfileComponent,
          ),
      },
      {
        path: 'support',
        loadComponent: () =>
          import('./features/developer/pages/support/support.component').then(
            (m) => m.SupportComponent,
          ),
      },
      {
        path: 'portfolio',
        loadComponent: () =>
          import('./features/developer/pages/portfolio-settings/portfolio-settings.component').then(
            (m) => m.PortfolioSettingsComponent,
          ),
      },
      {
        path: 'weekly-reports',
        loadComponent: () =>
          import('./features/developer/pages/weekly-reports/weekly-reports.component').then(
            (m) => m.WeeklyReportsComponent,
          ),
      },
      {
        path: 'interview-prep',
        loadComponent: () =>
          import('./features/developer/pages/interview-prep/interview-prep.component').then(
            (m) => m.InterviewPrepComponent,
          ),
      },
      {
        path: 'career-sprint',
        loadComponent: () =>
          import('./features/developer/pages/career-sprint/career-sprint.component').then(
            (m) => m.CareerSprintComponent,
          ),
      },
      {
        path: 'interviews-reports',
        loadComponent: () =>
          import('./features/developer/pages/interviews-reports/interviews-reports.component').then(
            (m) => m.InterviewsReportsComponent,
          ),
      },
      {
        path: 'news',
        loadComponent: () =>
          import('./features/developer/pages/news/news.component').then((m) => m.NewsComponent),
      },
      {
        path: 'notifications',
        loadComponent: () =>
          import('./features/notifications/notifications.component').then(
            (m) => m.NotificationsComponent,
          ),
      },
      {
        path: 'invitations/accept/:token',
        loadComponent: () =>
          import('./features/public/pages/accept-invitation/accept-invitation.component').then(
            (m) => m.AcceptInvitationComponent,
          ),
      },

      // Recruiter hub
      {
        path: 'recruiter',
        canActivate: [noAdminTabsGuard, recruiterRoleGuard],
        loadChildren: () =>
          import('./features/recruiter/recruiter-hub-routing.module').then(
            (m) => m.RECRUITER_ROUTES,
          ),
      },

      // Org Admin Console — now lives inside /app/admin/console
      { path: 'admin-console', redirectTo: 'admin/organization', pathMatch: 'full' },
      { path: 'admin-console/overview', redirectTo: 'admin/organization', pathMatch: 'full' },
      {
        path: 'admin-console/performance-statistics',
        redirectTo: 'admin/console/performance-statistics',
        pathMatch: 'full',
      },

      // Super Admin aliases under /app to preserve role-based landing URLs
      { path: 'super-admin', redirectTo: '/super-admin/dashboard', pathMatch: 'full' },
      { path: 'super-admin/dashboard', redirectTo: '/super-admin/dashboard', pathMatch: 'full' },

      // Admin hiring workspace
      {
        path: 'admin',
        canActivate: [noAdminTabsGuard, adminSettingsGuard],
        loadChildren: () =>
          import('./features/admin/admin-routing.module').then((m) => m.ADMIN_ROUTES),
      },

      // Legacy redirects
      { path: 'team-management', redirectTo: 'settings/user-management', pathMatch: 'full' },
      { path: 'ai-versions', redirectTo: 'settings/ai-versions', pathMatch: 'full' },

      // Settings (super admin only)
      {
        path: 'settings',
        canActivate: [superAdminGuard],
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./features/super-admin/pages/platform-settings/settings-page.component').then(
                (m) => m.SettingsPageComponent,
              ),
          },
          {
            path: 'ai-versions',
            loadComponent: () =>
              import('./features/super-admin/pages/ai-versions/ai-versions.component').then(
                (m) => m.AiVersionsComponent,
              ),
          },
          {
            path: 'user-management',
            loadComponent: () =>
              import('./features/super-admin/pages/team-management/team-management.component').then(
                (m) => m.TeamManagementComponent,
              ),
          },
        ],
      },
    ],
  },

  // Super Admin area — standalone routes, no NgModule
  {
    path: 'super-admin',
    canActivate: [authGuard, superAdminGuard],
    children: SUPER_ADMIN_ROUTES,
  },

  // Wildcard
  { path: '**', redirectTo: '' },
];
