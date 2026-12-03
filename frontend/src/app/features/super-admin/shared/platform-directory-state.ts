import { ChangeDetectorRef, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, Subscription } from 'rxjs';

export class PlatformDirectoryState {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private pending?: Subscription;
  private queryBound = false;
  private signature = '';
  private readonly optionRetries = new Map<string, () => void>();
  readonly optionErrors = new Map<string, string>();
  loading = false;
  busy = false;
  error = '';
  actionError = '';
  success = '';
  confirmation: { title: string; message: string; action: () => void } | null = null;

  read<T>(request: Observable<T>, accept: (result: T) => void): void {
    this.pending?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.pending = request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (result) => {
        this.loading = false;
        accept(result);
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.loading = false;
        this.error =
          error?.status === 400
            ? 'Check the selected filters and date range, then try again.'
            : 'Could not load this directory. Try again.';
        this.cdr.markForCheck();
      },
    });
  }

  options<T>(
    key: string,
    request: Observable<T>,
    accept: (result: T) => void,
    retry: () => void,
  ): void {
    this.optionRetries.set(key, retry);
    this.optionErrors.delete(key);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (result) => {
        accept(result);
        this.cdr.markForCheck();
      },
      error: () => {
        this.optionErrors.set(key, `Could not load ${key} choices.`);
        this.cdr.markForCheck();
      },
    });
  }

  retryOptions(): void {
    for (const key of this.optionErrors.keys()) this.optionRetries.get(key)?.();
  }

  ask(title: string, message: string, action: () => void): void {
    if (!this.busy) this.confirmation = { title, message, action };
  }

  confirm(): void {
    const confirmation = this.confirmation;
    this.confirmation = null;
    if (!this.busy) confirmation?.action();
  }

  mutate<T>(request: Observable<T>, complete: () => void, success: string): void {
    if (this.busy) return;
    this.busy = true;
    this.actionError = '';
    this.success = '';
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy = false;
        this.success = success;
        complete();
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.busy = false;
        this.actionError = error?.error?.message || 'The action could not be completed. Try again.';
        this.cdr.markForCheck();
      },
    });
  }

  bindQuery<T extends object>(
    owner: T,
    keys: readonly (keyof T & string)[],
    load: (page: number) => void,
  ): void {
    const defaults = Object.fromEntries(keys.map((key) => [key, owner[key]]));
    this.queryBound = true;
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((query) => {
      const page = Math.max(1, Math.min(10000, Math.trunc(Number(query.get('page'))) || 1));
      const values = Object.fromEntries(keys.map((key) => [key, query.get(key) ?? defaults[key]]));
      const signature = this.serialize({ ...values, page });
      if (signature === this.signature) return;
      Object.assign(owner, values);
      this.signature = signature;
      load(page);
    });
  }

  remember<T extends object>(owner: T, keys: readonly (keyof T & string)[], page: number): void {
    if (!this.queryBound) return;
    const params = Object.fromEntries(
      keys.map((key) => [key, owner[key]]).filter(([, value]) => value !== ''),
    );
    const signature = this.serialize({ ...params, page });
    if (signature === this.signature) return;
    this.signature = signature;
    void this.router.navigate([], { relativeTo: this.route, queryParams: { ...params, page } });
  }

  private serialize(params: Record<string, unknown>): string {
    return JSON.stringify(
      Object.entries(params)
        .filter(([, value]) => value !== '')
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  }
}
