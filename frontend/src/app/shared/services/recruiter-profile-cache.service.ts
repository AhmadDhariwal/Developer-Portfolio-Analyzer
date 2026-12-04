import { DestroyRef, Injectable, Optional } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Observable, defer, of, throwError } from 'rxjs';
import { catchError, filter, finalize, shareReplay, tap } from 'rxjs/operators';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';
import { FrontendCacheInvalidationService } from './frontend-cache-invalidation.service';

@Injectable({ providedIn: 'root' })
export class RecruiterProfileCacheService {
  private readonly ttlMs = 60_000;
  private identityKey = '';
  private generation = 0;
  private cached: { identityKey: string; value: any; cachedAt: number } | null = null;
  private inFlight: { identityKey: string; request$: Observable<any> } | null = null;

  constructor(
    private readonly api: ApiService,
    private readonly auth: AuthService,
    @Optional() cacheInvalidation?: FrontendCacheInvalidationService,
    @Optional() destroyRef?: DestroyRef,
  ) {
    this.identityKey = this.buildIdentityKey(this.auth.getCurrentUser?.());
    const userStream$ = destroyRef
      ? this.auth.currentUser$?.pipe(takeUntilDestroyed(destroyRef))
      : this.auth.currentUser$;
    userStream$?.subscribe((user) => {
      const nextKey = this.buildIdentityKey(user);
      if (nextKey === this.identityKey) return;
      this.identityKey = nextKey;
      this.invalidate();
    });
    cacheInvalidation?.register('recruiter-profile', () => this.invalidate());
  }

  getProfile(forceRefresh = false): Observable<any> {
    return defer(() => this.readProfile(forceRefresh));
  }

  private readProfile(forceRefresh: boolean): Observable<any> {
    const key = this.resolveIdentityKey();
    if (forceRefresh) this.invalidate();
    if (!forceRefresh && this.cached && this.cached.identityKey === key) {
      if (Date.now() - this.cached.cachedAt < this.ttlMs) {
        return of(this.cached.value);
      }
      this.cached = null;
    }

    if (!forceRefresh && this.inFlight && this.inFlight.identityKey === key) {
      return this.inFlight.request$;
    }

    const generation = this.generation;
    const isCurrent = () => this.resolveIdentityKey() === key && this.generation === generation;
    const request$ = this.api.getRecruiterHubProfile().pipe(
      filter(isCurrent),
      tap((response) => {
        this.cached = {
          identityKey: key,
          value: response,
          cachedAt: Date.now(),
        };
      }),
      catchError((error) => (isCurrent() ? throwError(() => error) : EMPTY)),
      finalize(() => {
        if (this.inFlight?.request$ === request$) {
          this.inFlight = null;
        }
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
    this.inFlight = { identityKey: key, request$ };
    return request$;
  }

  updateProfile(payload: Record<string, unknown>): Observable<any> {
    return defer(() => {
      const key = this.resolveIdentityKey();
      this.invalidate();
      const generation = this.generation;
      const isCurrent = () => this.resolveIdentityKey() === key && this.generation === generation;
      return this.api.updateRecruiterHubProfile(payload).pipe(
        filter(isCurrent),
        tap((response) => {
          // Reads started while the write was pending must not replace its result.
          this.invalidate();
          if (response && typeof response === 'object') {
            this.cached = { identityKey: key, value: response, cachedAt: Date.now() };
          }
        }),
        catchError((error) => (isCurrent() ? throwError(() => error) : EMPTY)),
      );
    });
  }

  invalidate(): void {
    this.generation++;
    this.cached = null;
    this.inFlight = null;
  }

  private resolveIdentityKey(): string {
    const liveKey = this.buildIdentityKey(this.auth.getCurrentUser?.());
    if (liveKey !== this.identityKey) {
      this.identityKey = liveKey;
      this.invalidate();
    }
    return this.identityKey;
  }

  private buildIdentityKey(user: any): string {
    if (!user) return '';
    return [
      user._id || user.id || '',
      user.role || '',
      user['sessionRevision'] ?? '',
      user['organizationId'] ?? '',
    ].join(':');
  }
}
