import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  Input,
  OnChanges,
  SimpleChanges,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { map } from 'rxjs/operators';
import { DirectApplication, JobApplicationsService } from '../../services/job-applications.service';
import { formatInitials, truncateSha256 } from './direct-application-ui.utils';
import { ConfirmDialogComponent } from '../confirm-dialog/confirm-dialog.component';
import { ApplicationTimelineComponent } from './application-timeline.component';
import { SubmittedPortfolioComponent } from './submitted-portfolio.component';
@Component({
  selector: 'app-job-applicants',
  standalone: true,
  imports: [
    CommonModule,
    SubmittedPortfolioComponent,
    ApplicationTimelineComponent,
    RouterLink,
    ConfirmDialogComponent,
  ],
  templateUrl: './job-applicants.component.html',
  styleUrl: './job-applicants.component.scss',
})
export class JobApplicantsComponent implements OnChanges {
  @Input({ required: true }) jobId = '';
  @Input() applicationId = '';
  private readonly api = inject(JobApplicationsService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  applications: DirectApplication[] = [];
  loading = false;
  busy = false;
  error = '';
  actionError = '';
  notice = '';
  private loadVersion = 0;
  private activeLoad?: Subscription;
  rejection: DirectApplication | null = null;
  filterStatus: 'all' | 'submitted' | 'reviewing' | 'rejected' | 'withdrawn' = 'all';

  get filteredApplications(): DirectApplication[] {
    if (this.filterStatus === 'all') return this.applications;
    return this.applications.filter((app) => app.status === this.filterStatus);
  }

  countByStatus(status: 'submitted' | 'reviewing' | 'rejected' | 'withdrawn'): number {
    return this.applications.filter((app) => app.status === status).length;
  }

  initials(name?: string): string {
    return formatInitials(name);
  }

  shortHash(digest?: string): string {
    return truncateSha256(digest);
  }
  ngOnChanges(changes?: SimpleChanges) {
    if (changes && !changes['jobId'] && !changes['applicationId']) return;
    this.busy = false;
    this.actionError = '';
    this.notice = '';
    this.filterStatus = 'all';
    this.load();
  }
  load() {
    if (!this.jobId) return;
    this.activeLoad?.unsubscribe();
    const version = ++this.loadVersion;
    this.rejection = null;
    const jobId = this.jobId;
    this.loading = true;
    this.applications = [];
    this.error = '';
    const applicationId = this.applicationId;
    const request = applicationId
      ? this.api
          .application(this.jobId, applicationId)
          .pipe(map((response) => ({ applications: [response.application] })))
      : this.api.applicants(this.jobId);
    this.activeLoad = request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (r) => {
        if (
          jobId !== this.jobId ||
          applicationId !== this.applicationId ||
          version !== this.loadVersion
        )
          return;
        this.applications = r.applications;
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        if (
          jobId !== this.jobId ||
          applicationId !== this.applicationId ||
          version !== this.loadVersion
        )
          return;
        this.error = 'Unable to load applicants. Please retry.';
        this.loading = false;
        this.cdr.markForCheck();
      },
    });
  }
  shortlist(application: DirectApplication) {
    if (
      this.busy ||
      this.loading ||
      application.shortlist ||
      !['submitted', 'reviewing'].includes(application.status)
    )
      return;
    const jobId = this.jobId;
    const version = this.loadVersion;
    this.busy = true;
    this.actionError = '';
    this.notice = '';
    this.api
      .shortlist(jobId, application._id, application.status)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          if (jobId !== this.jobId || version !== this.loadVersion) return;
          this.busy = false;
          this.notice = result.created
            ? 'Added to internal shortlist. Application status is unchanged.'
            : 'Already on the internal shortlist.';
          this.load();
          this.cdr.markForCheck();
        },
        error: (error) => {
          if (jobId !== this.jobId || version !== this.loadVersion) return;
          this.busy = false;
          if ([403, 404, 409].includes(error.status)) this.load();
          this.actionError =
            error.error?.message ||
            'Unable to add this application to the shortlist. Please retry.';
          this.cdr.markForCheck();
        },
      });
  }
  status(application: DirectApplication, status: string) {
    if (
      this.busy ||
      this.loading ||
      !this.applications.includes(application) ||
      !['submitted', 'reviewing'].includes(application.status) ||
      !['reviewing', 'rejected'].includes(status) ||
      status === application.status
    )
      return;
    if (status === 'rejected') {
      this.rejection = application;
      return;
    }
    this.applyStatus(application, status);
  }
  confirmRejection() {
    const application = this.rejection;
    this.rejection = null;
    if (
      application &&
      this.applications.includes(application) &&
      ['submitted', 'reviewing'].includes(application.status)
    )
      this.applyStatus(application, 'rejected');
  }
  private applyStatus(application: DirectApplication, status: string) {
    if (this.busy || this.loading) return;
    const version = this.loadVersion;
    const jobId = this.jobId;
    this.busy = true;
    this.actionError = '';
    this.notice = '';
    this.api
      .status(jobId, application._id, status, application.status)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          if (version !== this.loadVersion || jobId !== this.jobId) return;
          this.busy = false;
          this.load();
          this.notice = `Application status updated to ${status}.`;
          this.cdr.markForCheck();
        },
        error: (e) => {
          if (version !== this.loadVersion || jobId !== this.jobId) return;
          this.busy = false;
          if ([403, 404, 409, 503].includes(e.status)) this.load();
          this.actionError =
            e.status === 409
              ? 'Application changed. Refresh and review the current status before trying again.'
              : e.error?.message || 'Unable to change status.';
          this.cdr.markForCheck();
        },
      });
  }
  download(application: DirectApplication) {
    if (this.busy || this.loading) return;
    this.busy = true;
    this.actionError = '';
    this.api
      .resume(this.jobId, application._id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (blob) => {
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = 'submitted-resume.pdf';
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          this.busy = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.busy = false;
          this.actionError = 'Unable to download submitted resume.';
          this.cdr.markForCheck();
        },
      });
  }
}
