import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { AdminRoutingModule } from './admin-routing.module';
import { SharedLoaderComponent } from '../../shared/components/loader/loader.component';
import { SharedMessageComponent } from '../../shared/components/message/message.component';
import { SharedEmptyStateComponent } from '../../shared/components/empty-state/empty-state.component';
import { AdminLoaderComponent } from './components/admin-loader/admin-loader.component';
import { AdminStatCardComponent } from './components/admin-stat-card/admin-stat-card.component';
import { AdminChartComponent } from './components/admin-chart/admin-chart.component';

import { AdminDashboardPageComponent } from './pages/admin-dashboard/admin-dashboard.component';
import { AdminRecruitersPageComponent } from './pages/admin-recruiters/admin-recruiters.component';
import { AdminDevelopersPageComponent } from './pages/admin-developers/admin-developers.component';
import { AdminJobsPageComponent } from './pages/admin-jobs/admin-jobs.component';
import { AdminActivityLogsComponent } from './pages/activity-logs/admin-activity-logs.component';
import { AdminTeamsPageComponent } from './pages/admin-teams/admin-teams.component';

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    AdminRoutingModule,
    SharedLoaderComponent,
    SharedMessageComponent,
    SharedEmptyStateComponent,
    AdminLoaderComponent,
    AdminStatCardComponent,
    AdminChartComponent,
    AdminDashboardPageComponent,
    AdminRecruitersPageComponent,
    AdminDevelopersPageComponent,
    AdminJobsPageComponent,
    AdminActivityLogsComponent,
    AdminTeamsPageComponent,
  ],
  exports: [
    AdminDashboardPageComponent,
    AdminRecruitersPageComponent,
    AdminDevelopersPageComponent,
    AdminJobsPageComponent,
    AdminActivityLogsComponent,
    AdminTeamsPageComponent,
  ],
})
export class AdminModule {}
