import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../shared/services/auth.service';
import { SuperAdminDashboardComponent } from './dashboard/super-admin-dashboard.component';
import { SuperAdminService } from './shared/super-admin.service';

describe('Super Admin performance and caching contracts', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('caches and coalesces directory options, invalidates on mutations, and clears on identity change', () => {
    const user$ = new BehaviorSubject<any>({
      _id: 'sa-1',
      role: 'super_admin',
      sessionRevision: 1,
    });

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AuthService,
          useValue: { currentUser$: user$, getCurrentUser: () => user$.value },
        },
      ],
    });

    const service = TestBed.inject(SuperAdminService);
    const http = TestBed.inject(HttpTestingController);

    const resultsA: any[] = [];
    const resultsB: any[] = [];
    service.getOrganizationOptions().subscribe((orgs) => resultsA.push(orgs));
    service.getOrganizationOptions().subscribe((orgs) => resultsB.push(orgs));

    const firstReq = http.expectOne((req) => req.url.endsWith('/super-admin/organizations'));
    firstReq.flush({ organizations: [{ _id: 'org-1', name: 'Alpha' }], totalPages: 1 });

    expect(resultsA).toEqual([[{ _id: 'org-1', name: 'Alpha' }]]);
    expect(resultsB).toEqual([[{ _id: 'org-1', name: 'Alpha' }]]);

    // Subsequent call within TTL reuses cached options without another HTTP request.
    let cachedResult: any[] = [];
    service.getOrganizationOptions().subscribe((orgs) => {
      cachedResult = orgs;
    });
    expect(cachedResult).toEqual([{ _id: 'org-1', name: 'Alpha' }]);
    http.expectNone((req) => req.url.endsWith('/super-admin/organizations'));

    // Suspension invalidates directory options cache.
    service.suspendOrganization('org-1').subscribe();
    http.expectOne((req) => req.url.endsWith('/super-admin/organizations/org-1/suspend')).flush({});

    service.getOrganizationOptions().subscribe();
    http
      .expectOne((req) => req.url.endsWith('/super-admin/organizations'))
      .flush({ organizations: [{ _id: 'org-1', name: 'Alpha' }], totalPages: 1 });

    // Identity/session change clears cached options as well.
    user$.next({ _id: 'sa-2', role: 'super_admin', sessionRevision: 2 });
    service.getOrganizationOptions().subscribe();
    http
      .expectOne((req) => req.url.endsWith('/super-admin/organizations'))
      .flush({ organizations: [], totalPages: 1 });

    http.verify();
  });

  it('discards directory reads that complete after a mutation or identity switch', () => {
    const user$ = new BehaviorSubject({ _id: 'a', role: 'super_admin' });
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AuthService,
          useValue: { currentUser$: user$, getCurrentUser: () => user$.value },
        },
      ],
    });
    const service = TestBed.inject(SuperAdminService);
    const http = TestBed.inject(HttpTestingController);
    const orgRequest = () =>
      http.expectOne((req) => req.url.endsWith('/super-admin/organizations'));
    const stale = vi.fn();
    service.getOrganizationOptions().subscribe(stale);
    const beforeMutation = orgRequest();
    service.suspendOrganization('org-1').subscribe();
    http.expectOne((req) => req.url.endsWith('/organizations/org-1/suspend')).flush({});
    beforeMutation.flush({ organizations: [{ name: 'Before suspension' }], totalPages: 1 });
    service.getOrganizationOptions().subscribe(stale);
    const beforeSwitch = orgRequest();
    user$.next({ _id: 'b', role: 'super_admin' });
    beforeSwitch.flush({ organizations: [{ name: 'Previous account' }], totalPages: 1 });
    const fresh = vi.fn();
    service.getOrganizationOptions().subscribe(fresh);
    orgRequest().flush({ organizations: [{ name: 'Current' }], totalPages: 1 });
    expect(stale).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledWith([{ name: 'Current' }]);
    http.verify();
  });

  it('memoizes SuperAdminDashboardComponent card arrays and cancels superseded loads', () => {
    const first = new Subject<any>();
    const second = new Subject<any>();
    const getDashboardBundle = vi
      .fn()
      .mockReturnValueOnce(first.asObservable())
      .mockReturnValueOnce(second.asObservable());

    TestBed.configureTestingModule({
      imports: [SuperAdminDashboardComponent],
      providers: [
        provideRouter([]),
        { provide: SuperAdminService, useValue: { getDashboardBundle } },
      ],
    });

    const fixture = TestBed.createComponent(SuperAdminDashboardComponent);
    const component = fixture.componentInstance;

    component.load();
    component.load();
    expect(getDashboardBundle).toHaveBeenCalledTimes(2);
    expect(first.observed).toBe(false);

    second.next({
      dashboard: {
        metrics: { totalOrgs: 5, activeOrgs: 4, suspendedOrgs: 1 },
        recentActivity: {},
        charts: {},
      },
      analytics: { summary: {}, comparisons: {} },
    });
    second.complete();

    expect(component.loading).toBe(false);
    expect(component.metricCards).toBe(component.metricCards);
    expect(component.performanceCards).toBe(component.performanceCards);
    expect(component.comparisonCards).toBe(component.comparisonCards);
    expect(component.activityGroups).toBe(component.activityGroups);
    expect(component.metricCards.find((c) => c.label === 'Organizations')?.value).toBe(5);
  });
});
