import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import type { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { BehaviorSubject, Observable, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { superAdminGuard } from '../../core/guards/super-admin.guard';
import { ApiService } from '../../shared/services/api.service';
import { AuthService } from '../../shared/services/auth.service';
import { SaPlatformActivityComponent } from './activity/sa-platform-activity.component';
import { SaOrganizationDetailComponent } from './organizations/sa-organization-detail.component';
import { SaOrganizationsComponent } from './organizations/sa-organizations.component';
import { ActivityLogsComponent } from './pages/activity-logs/activity-logs.component';
import { OrganizationDetail } from './shared/platform-read.models';
import { SuperAdminService } from './shared/super-admin.service';

const emptyDirectory = { records: [], page: 1, total: 0, totalPages: 1 };
const detail: OrganizationDetail = {
  organization: {
    _id: 'org-a',
    name: 'Fixture organization',
    slug: 'fixture',
    description: '',
    industry: '',
    isSuspended: false,
    createdAt: '2024-01-01',
  },
  teams: emptyDirectory,
  admins: emptyDirectory,
  recruiters: emptyDirectory,
  statistics: { openJobs: 0 },
};

describe('Super Admin organization detail and activity', () => {
  for (const scenario of [
    {
      name: 'active direct Admin',
      isActive: true,
      present: true,
      status: 'active',
      label: 'Active',
    },
    {
      name: 'disabled direct Admin',
      isActive: true,
      present: true,
      status: 'disabled',
      label: 'Disabled',
    },
    { name: 'inactive account', isActive: false, present: true, status: 'active', label: 'Active' },
    {
      name: 'affiliation only',
      isActive: true,
      present: false,
      status: null,
      label: 'No direct membership record (account affiliation only)',
    },
    {
      name: 'account without membership',
      isActive: false,
      present: false,
      status: null,
      label: 'No direct membership record (account affiliation only)',
    },
    {
      name: 'team only',
      isActive: true,
      present: false,
      status: null,
      label: 'No direct membership record (account affiliation only)',
    },
    {
      name: 'invited direct Admin',
      isActive: true,
      present: true,
      status: 'invited',
      label: 'Invited',
    },
  ] as const) {
    it('labels account and direct membership independently for ' + scenario.name, () => {
      const value: OrganizationDetail = {
        ...detail,
        admins: {
          ...emptyDirectory,
          total: 1,
          records: [
            {
              _id: 'admin',
              name: scenario.name,
              isActive: scenario.isActive,
              hasDirectOrganizationMembership: scenario.present,
              directOrganizationMembershipStatus: scenario.status,
            },
          ],
        },
      };
      TestBed.configureTestingModule({
        imports: [SaOrganizationDetailComponent],
        providers: [
          provideRouter([]),
          {
            provide: ActivatedRoute,
            useValue: { paramMap: of(convertToParamMap({ id: 'org-a' })) },
          },
          { provide: SuperAdminService, useValue: { getOrganizationDetail: () => of(value) } },
        ],
      });
      const fixture = TestBed.createComponent(SaOrganizationDetailComponent);
      fixture.detectChanges();
      const row = fixture.nativeElement.querySelector('section li');
      expect(
        Array.from(row.querySelectorAll('dt'), (node: any) => node.textContent.trim()),
      ).toEqual(['Account', 'Direct organization membership']);
      expect(
        Array.from(row.querySelectorAll('dd'), (node: any) => node.textContent.trim()),
      ).toEqual([scenario.isActive ? 'Active' : 'Inactive', scenario.label]);
      expect(row.querySelector('button')).toBeNull();
    });
  }

  it('links each organization name to its detail route', async () => {
    TestBed.configureTestingModule({
      imports: [SaOrganizationsComponent],
      providers: [
        provideRouter([]),
        {
          provide: SuperAdminService,
          useValue: {
            getOrganizations: () => of({ organizations: [detail.organization], total: 1 }),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(SaOrganizationsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('tbody a').getAttribute('href')).toBe('/org-a');
  });

  it('cancels the previous organization read, reports 404, and retries the current ID', () => {
    const route = new BehaviorSubject(convertToParamMap({ id: 'org-old' }));
    const old = new Subject<OrganizationDetail>();
    const getOrganizationDetail = vi
      .fn()
      .mockReturnValueOnce(old)
      .mockReturnValueOnce(throwError(() => ({ status: 404 })))
      .mockReturnValue(of(detail));
    TestBed.configureTestingModule({
      imports: [SaOrganizationDetailComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: route } },
        { provide: SuperAdminService, useValue: { getOrganizationDetail } },
      ],
    });
    const { componentInstance: component } = TestBed.createComponent(SaOrganizationDetailComponent);
    expect(component.loading()).toBe(true);
    route.next(convertToParamMap({ id: 'org-a' }));
    old.next({ ...detail, organization: { ...detail.organization, _id: 'org-old' } });
    expect(component.detail()).toBeNull();
    expect(component.error()).toBe('Organization not found.');
    component.refresh();
    expect(component.detail()?.organization._id).toBe('org-a');
    component.setPage('teams', 2);
    expect(getOrganizationDetail).toHaveBeenLastCalledWith('org-a', { teamsPage: 2 });
  });

  it('refreshes read-only details after the existing suspend action', () => {
    const getOrganizationDetail = vi.fn().mockReturnValue(of(detail));
    const suspendOrganization = vi.fn().mockReturnValue(of({}));
    TestBed.configureTestingModule({
      imports: [SaOrganizationDetailComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'org-a' })) } },
        { provide: SuperAdminService, useValue: { getOrganizationDetail, suspendOrganization } },
      ],
    });
    const { componentInstance: component } = TestBed.createComponent(SaOrganizationDetailComponent);
    component.toggleSuspension();
    expect(suspendOrganization).not.toHaveBeenCalled();
    component.feedback.confirm();
    expect(suspendOrganization).toHaveBeenCalledWith('org-a');
    expect(getOrganizationDetail).toHaveBeenCalledTimes(2);
  });

  it('retries a filtered audit page without losing its submitted filters', () => {
    const empty = of({ logs: [], page: 2, total: 0, totalPages: 1 });
    const getPlatformActivity = vi.fn().mockReturnValue(empty);
    TestBed.configureTestingModule({
      imports: [SaPlatformActivityComponent],
      providers: [{ provide: SuperAdminService, useValue: { getPlatformActivity } }],
    });
    const { componentInstance: component } = TestBed.createComponent(SaPlatformActivityComponent);
    component.filters.method = 'PATCH';
    component.filters.outcome = 'failure';
    component.apply();
    getPlatformActivity.mockReturnValueOnce(throwError(() => new Error()));
    component.load(2);
    expect(component.error()).toContain('Could not load');
    component.load();
    expect(getPlatformActivity).toHaveBeenLastCalledWith({
      method: 'PATCH',
      outcome: 'failure',
      page: 2,
      limit: 20,
    });
    expect(component.page()?.logs).toEqual([]);
  });

  it('guards the platform activity route from unauthenticated and organization Admin sessions', async () => {
    const user = new BehaviorSubject<{ role: string } | null>(null);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuthService,
          useValue: {
            currentUser$: user,
            getHomeRoute: (value: unknown) => (value ? '/app/admin/dashboard' : '/auth/login'),
          },
        },
      ],
    });
    const router = TestBed.inject(Router);
    vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    const check = () =>
      firstValueFrom(
        TestBed.runInInjectionContext(() =>
          superAdminGuard(
            {} as ActivatedRouteSnapshot,
            { url: '/super-admin/activity-logs' } as RouterStateSnapshot,
          ),
        ) as Observable<boolean>,
      );
    expect(await check()).toBe(false);
    expect(router.navigateByUrl).toHaveBeenLastCalledWith('/auth/login');
    user.next({ role: 'admin' });
    expect(await check()).toBe(false);
    expect(router.navigateByUrl).toHaveBeenLastCalledWith('/app/admin/dashboard');
    user.next({ role: 'super_admin' });
    expect(await check()).toBe(true);
  });
});

describe('Legacy Activity Logs compatibility', () => {
  function setup(role: string) {
    const paged = (key: string) =>
      vi.fn((params: Record<string, string>) =>
        of({ [key]: [{ _id: key + params['page'], name: key + params['page'] }], totalPages: 2 }),
      );
    const service = {
      getOrganizations: paged('organizations'),
      getTeams: paged('teams'),
      getAdmins: paged('admins'),
      getRecruiters: paged('recruiters'),
      getDevelopers: paged('developers'),
    };
    const api = {
      getOrganizations: vi.fn(() => of({ organizations: [{ _id: 'tenant-a', name: 'Tenant A' }] })),
      getAuditLogs: vi.fn(() => of({ logs: [], actorOptions: [{ _id: 'tenant-actor' }] })),
    };
    TestBed.configureTestingModule({
      imports: [ActivityLogsComponent],
      providers: [
        { provide: SuperAdminService, useValue: service },
        { provide: ApiService, useValue: api },
        { provide: AuthService, useValue: { getCurrentUser: () => ({ role, _id: 'operator' }) } },
      ],
    });
    return {
      component: TestBed.createComponent(ActivityLogsComponent).componentInstance,
      service,
      api,
    };
  }

  it('uses supported pagination for every directory and retains organization, team and role filters', () => {
    const { component, service } = setup('super_admin');
    component.selectedOrganizationId = 'org-a';
    component.selectedTeamId = 'teams2';
    component.ngOnInit();
    for (const request of [
      service.getTeams,
      service.getAdmins,
      service.getRecruiters,
      service.getDevelopers,
    ]) {
      expect(request).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenLastCalledWith(
        expect.objectContaining({
          limit: '100',
          page: '2',
          organizationId: 'org-a',
        }),
      );
    }
    expect(component.teams.map((team) => team._id)).toEqual(['teams1', 'teams2']);
    expect(component.actorSelectOptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'recruiters2', label: expect.any(String) }),
      ]),
    );
    component.selectedRole = 'recruiter';
    component.onRoleChange();
    expect(service.getAdmins).toHaveBeenCalledTimes(2);
    expect(service.getRecruiters).toHaveBeenLastCalledWith({
      page: '2',
      limit: '100',
      organizationId: 'org-a',
      teamId: 'teams2',
    });
  });

  it('retains tenant API requests and audit actor options for original tenant use', () => {
    const { component, service, api } = setup('admin');
    component.selectedOrganizationId = 'tenant-a';
    component.ngOnInit();
    expect(api.getAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'tenant-a', limit: 20 }),
    );
    expect(component.organizations[0]._id).toBe('tenant-a');
    expect(component.actorOptions[0]._id).toBe('tenant-actor');
    expect(service.getTeams).not.toHaveBeenCalled();
  });
});
