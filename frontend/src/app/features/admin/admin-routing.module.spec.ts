import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, it, expect, vi } from 'vitest';
import { ADMIN_WORKSPACE_ROUTES } from './admin-routing.module';
import { organizationUnsavedGuard } from './guards/organization-unsaved.guard';
import { organizationAdminGuard } from './guards/organization-admin.guard';
import { AuthService } from '../../shared/services/auth.service';
import { BehaviorSubject, Observable, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { OrganizationGovernanceService } from '../../shared/services/organization-governance.service';
import { OrganizationPolicyState } from '../../shared/services/organization-policy-state.service';
import { TenantContextService } from '../../shared/services/tenant-context.service';
import { policyStateFixture } from '../../shared/testing/organization-policy-state.fixture';
import { AdminConsoleService } from './pages/admin-console/admin-console.service';
import { OrganizationConfigurationStore } from './services/organization-configuration.store';
import {
  governanceFixture,
  preferencesFixture,
} from './testing/organization-configuration.fixture';
import { routes as appRoutes } from '../../app.routes';
import { organizationAuditSummary } from './utils/organization-audit';

@Component({ standalone: true, template: '<h1>{{ route.snapshot.data["title"] }}</h1>' })
class DestinationComponent {
  readonly route = inject(ActivatedRoute);
  readonly dirty = false;
}
describe('Organization navigation contracts', () => {
  it.each(['app/admin-console', 'app/admin-console/overview'])(
    'sends the root legacy alias %s directly to Organization Overview',
    async (alias) => {
      const aliases = appRoutes.filter((route) => route.path?.startsWith('app/admin-console'));
      TestBed.configureTestingModule({
        providers: [
          provideRouter([
            ...aliases,
            { path: 'app/admin/organization', component: DestinationComponent },
          ]),
        ],
      });
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl('/' + alias);
      expect(TestBed.inject(Router).url).toBe('/app/admin/organization');
    },
  );

  it.each([200, 403, 503])(
    'checks current server governance authority before organization navigation (HTTP %s)',
    async (status) => {
      const getGovernance = vi.fn(() => (status === 200 ? of({}) : throwError(() => ({ status }))));
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: AuthService, useValue: { currentUser$: of({ role: 'admin' }) } },
          { provide: OrganizationGovernanceService, useValue: { getGovernance } },
        ],
      });
      const result = TestBed.runInInjectionContext(() =>
        organizationAdminGuard({} as any, { url: '/app/admin/organization/settings' } as any),
      );
      const decision = await firstValueFrom(result as any);
      expect(getGovernance).toHaveBeenCalledOnce();
      if (status === 403) {
        expect(TestBed.inject(Router).serializeUrl(decision as any)).toBe('/app/admin/dashboard');
      } else {
        expect(decision).toBe(true);
      }
    },
  );

  it.each([
    ['console?tab=overview', 'organization'],
    ['console?tab=preferences', 'organization/settings'],
    ['console?tab=invitations', 'organization/invitations'],
    ['console?tab=teams', 'teams'],
    ['console?tab=recruiters', 'recruiters'],
    ['console?tab=activity', 'activity-logs'],
    ['console/performance-statistics', 'performance'],
    ['organization/members', 'organization/members'],
    ['organization/usage', 'organization/usage'],
    ['organization/policies', 'organization/policies'],
  ])('renders the canonical destination for %s', async (legacy, canonical) => {
    const routes = ADMIN_WORKSPACE_ROUTES.map((route) =>
      route.component || route.loadComponent
        ? {
            ...route,
            component: DestinationComponent,
            loadComponent: undefined,
            data: { title: route.title || route.path },
            canDeactivate: [],
          }
        : route,
    );
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: 'app/admin', children: routes }])],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(
      `/app/admin/${legacy}${legacy.includes('?') ? '&' : '?'}source=bookmark`,
    );
    expect(TestBed.inject(Router).url).toBe(`/app/admin/${canonical}?source=bookmark`);
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBeTruthy();
  });
  it('does not infer organization settings access from a non-Admin account', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuthService,
          useValue: {
            currentUser$: of({ role: 'recruiter' }),
            getHomeRoute: () => '/app/recruiter/dashboard',
          },
        },
      ],
    });
    const result = TestBed.runInInjectionContext(() =>
      organizationAdminGuard({} as any, {} as any),
    );
    expect(await new Promise((resolve) => (result as any).subscribe(resolve))).not.toBe(true);
  });
  it('requires explicit discard confirmation for a dirty settings editor', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(organizationUnsavedGuard({ dirty: true }, {} as any, {} as any, {} as any)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });
  it('presents only exposed governance history and keeps redacted values redacted', () => {
    const summary = organizationAuditSummary({
      action: 'ORGANIZATION_CONFIGURATION_UPDATED',
      before: { version: 1, values: { candidateMatching: true } },
      after: {
        version: 2,
        values: {
          candidateMatching: false,
          general: { description: '[REDACTED]' },
          dashboardConfig: '[REDACTED]',
        },
      },
    });
    expect(summary?.policies[0]).toEqual({
      title: 'Allow candidate matching and ranking',
      previous: true,
      value: false,
    });
    expect(summary?.metadataFields).toEqual(['description']);
    expect(summary?.dashboardChanged).toBe(true);
    expect(JSON.stringify(summary)).not.toContain('description value');
  });

  it('seeds verified governance from organizationAdminGuard and coalesces concurrent store loads until context changes', async () => {
    const user$ = new BehaviorSubject<any>({
      _id: 'admin-1',
      role: 'admin',
      organizationId: 'org-a',
    });
    const tenant$ = new BehaviorSubject<any>({ organizationId: 'org-a', myRole: 'admin' });
    const getGovernance = vi.fn(() => of(governanceFixture(3)));
    const preferencesSubject = new Subject<any>();
    const getPreferences = vi.fn(() => preferencesSubject.asObservable());

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { currentUser$: user$ } },
        { provide: TenantContextService, useValue: { state$: tenant$ } },
        { provide: OrganizationPolicyState, useFactory: policyStateFixture },
        { provide: OrganizationGovernanceService, useValue: { getGovernance } },
        { provide: AdminConsoleService, useValue: { getPreferences } },
      ],
    });

    const guard$ = TestBed.runInInjectionContext(() =>
      organizationAdminGuard({} as any, { url: '/app/admin/organization/settings' } as any),
    );
    expect(await firstValueFrom(guard$ as any)).toBe(true);
    expect(getGovernance).toHaveBeenCalledTimes(1);

    const store = TestBed.inject(OrganizationConfigurationStore);
    const firstLoad = firstValueFrom(store.load());
    const secondLoad = firstValueFrom(store.load());

    // First load consumes the verified guard seed and coalesces the concurrent subscriber.
    expect(getGovernance).toHaveBeenCalledTimes(1);
    expect(getPreferences).toHaveBeenCalledTimes(1);

    preferencesSubject.next(preferencesFixture(3));
    preferencesSubject.complete();
    await Promise.all([firstLoad, secondLoad]);
    expect(store.committed()?.version).toBe(3);

    // Changing tenant invalidates cached state and requires a fresh governance check.
    user$.next({ _id: 'admin-1', role: 'admin', organizationId: 'org-2' });
    tenant$.next({ organizationId: 'org-2', myRole: 'admin' });
    expect(store.committed()).toBeNull();
  });

  it('rejects delayed guard responses after a tenant switch even when governance versions match', async () => {
    const user$ = new BehaviorSubject({ _id: 'admin-1', role: 'admin', organizationId: 'org-a' });
    const tenant$ = new BehaviorSubject({ organizationId: 'org-a', myRole: 'admin' });
    const late = new Subject<ReturnType<typeof governanceFixture>>();
    const governance = governanceFixture(3);
    const current = { ...governance, organization: { ...governance.organization, _id: 'org-2' } };
    const preferences = preferencesFixture(3);
    const getGovernance = vi.fn().mockReturnValueOnce(late).mockReturnValue(of(current));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { currentUser$: user$ } },
        { provide: TenantContextService, useValue: { state$: tenant$ } },
        { provide: OrganizationPolicyState, useFactory: policyStateFixture },
        { provide: OrganizationGovernanceService, useValue: { getGovernance } },
        {
          provide: AdminConsoleService,
          useValue: {
            getPreferences: () =>
              of({ ...preferences, organization: { ...preferences.organization, _id: 'org-2' } }),
          },
        },
      ],
    });
    const guard = TestBed.runInInjectionContext(() =>
      organizationAdminGuard({} as any, { url: '/app/admin/organization/settings' } as any),
    );
    const decision = firstValueFrom(guard as Observable<unknown>);
    user$.next({ _id: 'admin-2', role: 'admin', organizationId: 'org-2' });
    tenant$.next({ organizationId: 'org-2', myRole: 'admin' });
    late.next(governance);
    late.complete();
    await expect(decision).resolves.toBe(false);
    const store = TestBed.inject(OrganizationConfigurationStore);
    await firstValueFrom(store.load());
    expect(getGovernance).toHaveBeenCalledTimes(2);
    expect(store.committed()?.organization._id).toBe('org-2');
  });
});
