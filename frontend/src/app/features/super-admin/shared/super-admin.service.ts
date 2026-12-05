import { DestroyRef, Injectable, Optional } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  EMPTY,
  Observable,
  catchError,
  filter,
  finalize,
  forkJoin,
  map,
  of,
  shareReplay,
  tap,
  throwError,
} from 'rxjs';
import { environment } from '../../../../environments/environment';
import { AuthService } from '../../../shared/services/auth.service';
import { readPlatformDirectory } from './platform-directory-pages';
import {
  OrganizationDetail,
  PlatformActivityPage,
  PlatformCapacityResponse,
  PlatformSecuritySummary,
  PlatformSystemHealth,
} from './platform-read.models';

interface OptionsCacheEntry {
  identityKey: string;
  value: any[];
  cachedAt: number;
}

interface OptionsInFlightEntry {
  identityKey: string;
  request$: Observable<any[]>;
}

@Injectable({ providedIn: 'root' })
export class SuperAdminService {
  private readonly base = `${environment.apiBaseUrl}/super-admin`;
  private readonly directoryOptionsTtlMs = 60_000;
  private identityKey = '';
  private directoryOptionsGeneration = 0;
  private orgOptionsCache: OptionsCacheEntry | null = null;
  private orgOptionsInFlight: OptionsInFlightEntry | null = null;
  private teamOptionsCache: OptionsCacheEntry | null = null;
  private teamOptionsInFlight: OptionsInFlightEntry | null = null;

  constructor(
    private readonly http: HttpClient,
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly destroyRef?: DestroyRef,
  ) {
    this.identityKey = this.buildIdentityKey(this.auth?.getCurrentUser?.());
    const userStream$ = this.destroyRef
      ? this.auth?.currentUser$?.pipe(takeUntilDestroyed(this.destroyRef))
      : this.auth?.currentUser$;
    userStream$?.subscribe((user) => {
      const nextKey = this.buildIdentityKey(user);
      if (nextKey === this.identityKey) return;
      this.identityKey = nextKey;
      this.invalidateDirectoryOptions();
    });
  }

  getDashboard(): Observable<any> {
    return this.http.get(`${this.base}/dashboard`);
  }

  getDashboardBundle(params: Record<string, string> = {}): Observable<any> {
    return forkJoin({
      dashboard: this.getDashboard(),
      analytics: this.getAnalytics(params).pipe(catchError(() => of({ unavailable: true }))),
      health: this.getSystemHealth().pipe(catchError(() => of({ unavailable: true }))),
    });
  }

  getCapacity(params: Record<string, string | number> = {}): Observable<PlatformCapacityResponse> {
    return this.http.get<PlatformCapacityResponse>(`${this.base}/capacity`, { params });
  }

  getSecuritySummary(
    params: Record<string, string | number> = {},
  ): Observable<PlatformSecuritySummary> {
    return this.http.get<PlatformSecuritySummary>(`${this.base}/security-summary`, { params });
  }

  getSystemHealth(): Observable<PlatformSystemHealth> {
    return this.http.get<PlatformSystemHealth>(`${this.base}/health`);
  }

  getMetrics(): Observable<any> {
    return this.http.get(`${this.base}/metrics`);
  }

  getAnalytics(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/analytics`, { params });
  }

  getOrganizations(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/organizations`, { params });
  }

  getOrganizationOptions(): Observable<any[]> {
    return this.readCachedOptions('org', () =>
      readPlatformDirectory<any>((params) =>
        this.getOrganizations(params).pipe(
          map((page) => ({ items: page.organizations || [], totalPages: page.totalPages })),
        ),
      ),
    );
  }

  getTeamOptions(): Observable<any[]> {
    return this.readCachedOptions('team', () =>
      readPlatformDirectory<any>((params) =>
        this.getTeams(params).pipe(
          map((page) => ({ items: page.teams || [], totalPages: page.totalPages })),
        ),
      ),
    );
  }

  invalidateDirectoryOptions(): void {
    this.directoryOptionsGeneration++;
    this.orgOptionsCache = null;
    this.orgOptionsInFlight = null;
    this.teamOptionsCache = null;
    this.teamOptionsInFlight = null;
  }

  private readCachedOptions(
    kind: 'org' | 'team',
    loader: () => Observable<any[]>,
  ): Observable<any[]> {
    const key = this.resolveIdentityKey();
    const cache = kind === 'org' ? this.orgOptionsCache : this.teamOptionsCache;
    if (cache && cache.identityKey === key) {
      if (Date.now() - cache.cachedAt < this.directoryOptionsTtlMs) {
        return of(cache.value);
      }
      if (kind === 'org') this.orgOptionsCache = null;
      else this.teamOptionsCache = null;
    }

    const inFlight = kind === 'org' ? this.orgOptionsInFlight : this.teamOptionsInFlight;
    if (inFlight && inFlight.identityKey === key) {
      return inFlight.request$;
    }

    const generation = this.directoryOptionsGeneration;
    const isCurrent = () =>
      this.resolveIdentityKey() === key && this.directoryOptionsGeneration === generation;
    const request$ = loader().pipe(
      filter(isCurrent),
      tap((items) => {
        const entry: OptionsCacheEntry = { identityKey: key, value: items, cachedAt: Date.now() };
        if (kind === 'org') this.orgOptionsCache = entry;
        else this.teamOptionsCache = entry;
      }),
      catchError((error) => (isCurrent() ? throwError(() => error) : EMPTY)),
      finalize(() => {
        if (kind === 'org' && this.orgOptionsInFlight?.request$ === request$) {
          this.orgOptionsInFlight = null;
        } else if (kind === 'team' && this.teamOptionsInFlight?.request$ === request$) {
          this.teamOptionsInFlight = null;
        }
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    if (kind === 'org') this.orgOptionsInFlight = { identityKey: key, request$ };
    else this.teamOptionsInFlight = { identityKey: key, request$ };
    return request$;
  }

  private resolveIdentityKey(): string {
    const liveKey = this.buildIdentityKey(this.auth?.getCurrentUser?.());
    if (liveKey !== this.identityKey) {
      this.identityKey = liveKey;
      this.invalidateDirectoryOptions();
    }
    return this.identityKey;
  }

  private buildIdentityKey(user: any): string {
    if (!user) return '';
    return [user._id || user.id || '', user.role || '', user['sessionRevision'] ?? ''].join(':');
  }

  getOrganizationDetail(
    id: string,
    params: Record<string, number> = {},
  ): Observable<OrganizationDetail> {
    return this.http.get<OrganizationDetail>(
      `${this.base}/organizations/${encodeURIComponent(id)}`,
      { params },
    );
  }

  getPlatformActivity(params: Record<string, string | number>): Observable<PlatformActivityPage> {
    return this.http.get<PlatformActivityPage>(`${this.base}/activity-logs`, { params });
  }

  suspendOrganization(id: string): Observable<any> {
    return this.http
      .patch(`${this.base}/organizations/${id}/suspend`, {})
      .pipe(tap(() => this.invalidateDirectoryOptions()));
  }

  activateOrganization(id: string): Observable<any> {
    return this.http
      .patch(`${this.base}/organizations/${id}/activate`, {})
      .pipe(tap(() => this.invalidateDirectoryOptions()));
  }

  getAdmins(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/admins`, { params });
  }

  getRecruiters(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/recruiters`, { params });
  }

  getDevelopers(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/developers`, { params });
  }

  getTeams(params: Record<string, string> = {}): Observable<any> {
    return this.http.get(`${this.base}/teams`, { params });
  }

  toggleUserActive(id: string): Observable<any> {
    return this.http.patch(`${this.base}/users/${id}/toggle-active`, {});
  }

  getUserDetails(id: string): Observable<any> {
    return this.http.get(`${this.base}/users/${id}`);
  }

  createUser(payload: Record<string, any>): Observable<any> {
    return this.http.post(`${this.base}/users`, payload);
  }

  updateUser(id: string, payload: Record<string, any>): Observable<any> {
    return this.http.patch(`${this.base}/users/${id}`, payload);
  }

  getSettings(): Observable<any> {
    return this.http.get(`${this.base}/settings`);
  }

  updateSettings(payload: Record<string, any>): Observable<any> {
    return this.http.put(`${this.base}/settings`, payload);
  }

  deleteUser(id: string): Observable<any> {
    return this.http.delete(`${this.base}/users/${encodeURIComponent(id)}`);
  }

  getRecruiterAnalytics(recruiterId: string): Observable<any> {
    return this.http.get(`${this.base}/recruiters/${recruiterId}/analytics`);
  }

  assignTeamToRecruiter(recruiterId: string, teamId: string): Observable<any> {
    return this.http
      .post(`${this.base}/recruiters/${recruiterId}/teams`, { teamId })
      .pipe(tap(() => this.invalidateDirectoryOptions()));
  }

  removeRecruiterTeam(recruiterId: string, teamId: string): Observable<any> {
    return this.http
      .delete(`${this.base}/recruiters/${recruiterId}/teams/${teamId}`)
      .pipe(tap(() => this.invalidateDirectoryOptions()));
  }
}
