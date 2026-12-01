import { CommonModule } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subject, catchError, distinctUntilChanged, map, of, startWith, switchMap } from 'rxjs';
import { SaPagerComponent } from '../shared/components/sa-pager/sa-pager.component';
import { OrganizationDetail } from '../shared/platform-read.models';
import { SuperAdminService } from '../shared/super-admin.service';

import { PlatformDirectoryState } from '../shared/platform-directory-state';
import { SaDirectoryFeedbackComponent } from '../shared/components/sa-directory-feedback.component';

type Directory = 'teams' | 'admins' | 'recruiters';

@Component({
  selector: 'app-sa-organization-detail',
  standalone: true,
  imports: [CommonModule, RouterLink, SaPagerComponent, SaDirectoryFeedbackComponent],
  templateUrl: './sa-organization-detail.component.html',
  styleUrl: '../shared/platform-read.scss',
})
export class SaOrganizationDetailComponent {
  private readonly service = inject(SuperAdminService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reload = new Subject<void>();
  private id = '';
  readonly feedback = new PlatformDirectoryState();
  private pages: Record<string, number> = {};
  readonly detail = signal<OrganizationDetail | null>(null);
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
