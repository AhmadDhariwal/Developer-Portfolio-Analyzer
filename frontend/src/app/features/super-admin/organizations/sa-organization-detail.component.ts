import { CommonModule } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subject, catchError, distinctUntilChanged, map, of, startWith, switchMap } from 'rxjs';
import { SaPagerComponent } from '../shared/components/sa-pager/sa-pager.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import {
  SaStatusBadgeComponent,
  SaTone,
} from '../shared/components/sa-status-badge/sa-status-badge.component';
import { OrganizationCapacityRecord, OrganizationDetail } from '../shared/platform-read.models';
import { SuperAdminService } from '../shared/super-admin.service';

import { PlatformDirectoryState } from '../shared/platform-directory-state';
import { SaDirectoryFeedbackComponent } from '../shared/components/sa-directory-feedback.component';

type Directory = 'teams' | 'admins' | 'recruiters';

@Component({
  selector: 'app-sa-organization-detail',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    SaPagerComponent,
    SaDirectoryFeedbackComponent,
    SaPageHeaderComponent,
    SaStatusBadgeComponent,
  ],
  templateUrl: './sa-organization-detail.component.html',
  styleUrls: ['../shared/platform-read.scss', './sa-organization-detail.component.scss'],
})
export class SaOrganizationDetailComponent {
  private readonly service = inject(SuperAdminService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reload = new Subject<void>();
  private id = '';
  readonly feedback = new PlatformDirectoryState();
  private pages: Record<string, number> = {};
  readonly detail = signal<OrganizationDetail | null>(null);
  readonly capacity = signal<OrganizationCapacityRecord | null>(null);
  readonly capacityUnavailable = signal(false);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly saving = signal(false);
  readonly mutationError = signal('');
  readonly directories: { key: Directory; label: string }[] = [
    { key: 'teams', label: 'Teams' },
    { key: 'admins', label: 'Admins' },
    { key: 'recruiters', label: 'Recruiters' },
  ];

  constructor() {
    inject(ActivatedRoute)
      .paramMap.pipe(
        map((params) => (params.get('id') ?? '').toLowerCase()),
        distinctUntilChanged(),
        switchMap((id) => {
          this.id = id;
          this.feedback.confirmation = null;
          this.pages = {};
          this.detail.set(null);
          this.saving.set(false);
          this.mutationError.set('');
          return this.reload.pipe(
            startWith(undefined),
            switchMap(() => {
              this.loading.set(true);
              this.error.set('');
              if (typeof this.service.getCapacity === 'function') {
                this.service
                  .getCapacity({ organizationId: id })
                  .pipe(
                    map((res) => ({
                      record: res?.organizations?.[0] ?? null,
                      unavailable: false,
                    })),
                    catchError(() => of({ record: null, unavailable: true })),
                    takeUntilDestroyed(this.destroyRef),
                  )
                  .subscribe(({ record, unavailable }) => {
                    if (this.id === id) {
                      this.capacity.set(record);
                      this.capacityUnavailable.set(unavailable);
                    }
                  });
              } else {
                this.capacity.set(null);
                this.capacityUnavailable.set(false);
              }
              return this.service.getOrganizationDetail(id, this.pages).pipe(
                map((detail) => ({ detail, error: '' })),
                catchError((error) =>
                  of({
                    detail: null,
                    error:
                      error?.status === 404
                        ? 'Organization not found.'
                        : 'Could not load organization details.',
                  }),
                ),
              );
            }),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ detail, error }) => {
        this.detail.set(detail);
        this.error.set(error);
        this.loading.set(false);
      });
  }

  refresh(): void {
    this.reload.next();
  }

  setPage(directory: Directory, page: number): void {
    this.pages = { ...this.pages, [directory + 'Page']: page };
    this.refresh();
  }

  capacityTone(status: string | undefined): SaTone {
    switch (status) {
      case 'exceeded':
        return 'danger';
      case 'at_limit':
      case 'near_limit':
        return 'warning';
      case 'within_limit':
        return 'success';
      default:
        return 'neutral';
    }
  }

  utilizationPct(used: number, limit: number): number {
    if (!limit || limit <= 0) {
      return 0;
    }
    return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
  }

  toggleSuspension(): void {
    const org = this.detail()?.organization;
    if (!org || this.saving() || this.loading()) return;
    const action = org.isSuspended ? 'Reactivate' : 'Suspend';
    this.feedback.ask(
      `${action} organization`,
      `${action} ${org.name}? Organization access will change for its accounts.`,
      () => this.applySuspension(),
    );
  }

  private applySuspension(): void {
    const org = this.detail()?.organization;
    if (!org || this.saving() || this.loading()) return;
    this.saving.set(true);
    this.mutationError.set('');
    const request = org.isSuspended
      ? this.service.activateOrganization(org._id)
      : this.service.suspendOrganization(org._id);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        if (this.id !== org._id) return;
        this.saving.set(false);
        this.feedback.success = 'Organization status updated.';
        this.refresh();
      },
      error: () => {
        if (this.id !== org._id) return;
        this.saving.set(false);
        this.mutationError.set('Could not change organization status. Try again.');
      },
    });
  }
}
