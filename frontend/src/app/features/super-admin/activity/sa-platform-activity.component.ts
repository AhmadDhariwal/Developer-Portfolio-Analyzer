import { CommonModule } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Subject, catchError, map, of, startWith, switchMap } from 'rxjs';
import { SaKpiCardComponent } from '../shared/components/sa-kpi-card/sa-kpi-card.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import { SaPagerComponent } from '../shared/components/sa-pager/sa-pager.component';
import {
  SaStatusBadgeComponent,
  SaTone,
} from '../shared/components/sa-status-badge/sa-status-badge.component';
import { PlatformActivityPage, PlatformSecuritySummary } from '../shared/platform-read.models';
import { SuperAdminService } from '../shared/super-admin.service';

@Component({
  selector: 'app-sa-platform-activity',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    SaPagerComponent,
    SaPageHeaderComponent,
    SaKpiCardComponent,
    SaStatusBadgeComponent,
  ],
  templateUrl: './sa-platform-activity.component.html',
  styleUrls: ['../shared/platform-read.scss', './sa-platform-activity.component.scss'],
})
export class SaPlatformActivityComponent {
  private readonly service = inject(SuperAdminService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly requests = new Subject<number>();
  private readonly securityReload = new Subject<void>();
  readonly limit = 20;
  readonly page = signal<PlatformActivityPage | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
  readonly securitySummary = signal<PlatformSecuritySummary | null>(null);
  readonly securityLoading = signal(false);
  readonly securityError = signal('');
  readonly methods = ['POST', 'PATCH', 'PUT', 'DELETE'];
  filters = { method: '', outcome: '', dateFrom: '', dateTo: '' };
  private appliedFilters: Record<string, string> = {};
  private requestedPage = 1;

  constructor() {
    this.requests
      .pipe(
        startWith(1),
        switchMap((page) => {
          this.loading.set(true);
          this.error.set('');
          return this.service
            .getPlatformActivity({ ...this.appliedFilters, page, limit: this.limit })
            .pipe(
              map((result) => ({ result, error: '' })),
              catchError(() =>
                of({ result: null, error: 'Could not load platform activity. Try again.' }),
              ),
            );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ result, error }) => {
        this.page.set(result);
        this.error.set(error);
        this.loading.set(false);
      });

    if (typeof this.service.getSecuritySummary === 'function') {
      this.securityReload
        .pipe(
          startWith(undefined),
          switchMap(() => {
            this.securityLoading.set(true);
            this.securityError.set('');
            const params: Record<string, string> = {};
            if (this.appliedFilters['dateFrom'])
              params['dateFrom'] = this.appliedFilters['dateFrom'];
            if (this.appliedFilters['dateTo']) params['dateTo'] = this.appliedFilters['dateTo'];
            return this.service.getSecuritySummary(params).pipe(
              map((summary) => ({ summary, error: '' })),
              catchError(() =>
                of({ summary: null, error: 'Could not load security summary. Try again.' }),
              ),
            );
          }),
          takeUntilDestroyed(this.destroyRef),
        )
        .subscribe(({ summary, error }) => {
          this.securitySummary.set(summary);
          this.securityError.set(error);
          this.securityLoading.set(false);
        });
    }
  }

  apply(): void {
    this.appliedFilters = Object.fromEntries(
      Object.entries(this.filters).filter(([, value]) => value),
    );
    this.load(1);
    this.reloadSecurity();
  }

  reset(): void {
    this.filters = { method: '', outcome: '', dateFrom: '', dateTo: '' };
    this.apply();
  }

  load(page = this.requestedPage): void {
    this.requestedPage = page;
    this.requests.next(page);
  }

  reloadSecurity(): void {
    if (typeof this.service.getSecuritySummary === 'function') {
      this.securityReload.next();
    }
  }

  operationPct(count: number, operations: Array<{ count: number }>): number {
    const max = operations.reduce((acc, item) => Math.max(acc, Number(item.count || 0)), 0);
    if (!max) {
      return 0;
    }
    return Math.max(8, Math.min(100, Math.round((Number(count || 0) / max) * 100)));
  }

  methodTone(method: string | undefined): SaTone {
    switch (method) {
      case 'POST':
        return 'primary';
      case 'PATCH':
      case 'PUT':
        return 'info';
      case 'DELETE':
        return 'danger';
      default:
        return 'neutral';
    }
  }

  statusTone(statusCode: number | undefined): SaTone {
    const code = Number(statusCode || 0);
    if (code >= 500) {
      return 'danger';
    }
    if (code === 401 || code === 403 || code === 409) {
      return 'warning';
    }
    if (code >= 400) {
      return 'danger';
    }
    if (code >= 200 && code < 300) {
      return 'success';
    }
    return 'neutral';
  }
}
