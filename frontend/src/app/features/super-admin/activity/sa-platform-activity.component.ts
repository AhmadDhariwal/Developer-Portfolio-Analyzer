import { CommonModule } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Subject, catchError, map, of, startWith, switchMap } from 'rxjs';
import { SaPagerComponent } from '../shared/components/sa-pager/sa-pager.component';
import { PlatformActivityPage } from '../shared/platform-read.models';
import { SuperAdminService } from '../shared/super-admin.service';

@Component({
  selector: 'app-sa-platform-activity',
  standalone: true,
  imports: [CommonModule, FormsModule, SaPagerComponent],
  templateUrl: './sa-platform-activity.component.html',
  styleUrl: '../shared/platform-read.scss',
})
export class SaPlatformActivityComponent {
  private readonly service = inject(SuperAdminService);
  private readonly requests = new Subject<number>();
  readonly limit = 20;
  readonly page = signal<PlatformActivityPage | null>(null);
  readonly loading = signal(true);
  readonly error = signal('');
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
        takeUntilDestroyed(inject(DestroyRef)),
      )
      .subscribe(({ result, error }) => {
        this.page.set(result);
        this.error.set(error);
        this.loading.set(false);
      });
  }

  apply(): void {
    this.appliedFilters = Object.fromEntries(
      Object.entries(this.filters).filter(([, value]) => value),
    );
    this.load(1);
  }

  reset(): void {
    this.filters = { method: '', outcome: '', dateFrom: '', dateTo: '' };
    this.apply();
  }

  load(page = this.requestedPage): void {
    this.requestedPage = page;
    this.requests.next(page);
  }
}
