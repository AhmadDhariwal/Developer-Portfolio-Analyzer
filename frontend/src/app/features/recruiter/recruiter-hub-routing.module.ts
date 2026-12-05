import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { CandidateService } from './services/candidate.service';
import { RecruiterHubService } from './services/recruiter-hub.service';
import { RecruiterJobService } from './services/recruiter-job.service';
import { RecruiterMatchService } from './services/recruiter-match.service';
import { RECRUITER_CHILD_ROUTES } from './recruiter.routes';

export { RECRUITER_CHILD_ROUTES };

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
