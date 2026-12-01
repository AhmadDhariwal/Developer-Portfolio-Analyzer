import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { SuperAdminDashboardComponent } from './dashboard/super-admin-dashboard.component';
import { SaOrganizationsComponent } from './organizations/sa-organizations.component';
import { SaRecruitersComponent } from './recruiters/sa-recruiters.component';
import { SuperAdminSettingsComponent } from './settings/super-admin-settings.component';
import { SuperAdminService } from './shared/super-admin.service';

function create<T>(component: Type<T>, service: Partial<Record<keyof SuperAdminService, unknown>>) {
  TestBed.configureTestingModule({
    imports: [component],
    providers: [provideRouter([]), { provide: SuperAdminService, useValue: service }],
  });
  return TestBed.createComponent(component).componentInstance;
}

describe('Super Admin component contracts', () => {
  it('shows dashboard loading until the bundle arrives and maps organization counts', () => {
    const bundle = new Subject<unknown>();
    const dashboard = create(SuperAdminDashboardComponent, {
      getDashboardBundle: vi.fn().mockReturnValue(bundle),
    });

    dashboard.ngOnInit();
    expect(dashboard.loading).toBe(true);
    bundle.next({ dashboard: { metrics: { totalOrgs: 7 } }, analytics: {} });
    expect(dashboard.loading).toBe(false);
    expect(dashboard.metricCards.find((card) => card.label === 'Organizations')?.value).toBe(7);
  });

  it('turns dashboard transport errors into a readable message', () => {
    const dashboard = create(SuperAdminDashboardComponent, {
      getDashboardBundle: vi.fn().mockReturnValue(throwError(() => new Error('Internal fixture'))),
    });

    dashboard.ngOnInit();
    expect(dashboard.loading).toBe(false);
    expect(dashboard.error).toBe('Unable to load dashboard data right now.');
  });

  it('loads the settings snapshot and does not submit invalid form data', () => {
    const updateSettings = vi.fn();
    const settings = create(SuperAdminSettingsComponent, {
      getSettings: vi
        .fn()
        .mockReturnValue(of({ settings: { general: { platformName: 'Fixture Platform' } } })),
      updateSettings,
    });

    settings.ngOnInit();
    expect(settings.form.get('general.platformName')?.value).toBe('Fixture Platform');
    settings.form.get('security.passwordMinLength')?.setValue(-1);
    expect(settings.form.invalid).toBe(true);
    settings.save();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('sends bounded organization pagination and reloads after suspension', () => {
    const getOrganizations = vi.fn().mockReturnValue(of({ organizations: [], total: 0 }));
    const suspendOrganization = vi.fn().mockReturnValue(of({}));
    const directory = create(SaOrganizationsComponent, { getOrganizations, suspendOrganization });

    directory.search = 'Example';
    directory.load(2);
    expect(getOrganizations).toHaveBeenLastCalledWith({
      page: '2',
      limit: '30',
      search: 'Example',
      sort: 'createdAt',
      sortOrder: 'desc',
    });
    directory.toggleSuspend({ _id: 'fixture-org', isSuspended: false });
    expect(suspendOrganization).not.toHaveBeenCalled();
    directory.feedback.confirm();
    expect(suspendOrganization).toHaveBeenCalledWith('fixture-org');
    expect(getOrganizations).toHaveBeenCalledTimes(2);
    expect(directory.organizations).toEqual([]);
  });

  it('propagates the recruiter team and organization filters and displays the returned list', () => {
    const recruiter = { _id: 'fixture-recruiter', activityScore: 9 };
    const getRecruiters = vi.fn().mockReturnValue(of({ recruiters: [recruiter], total: 1 }));
    const directory = create(SaRecruitersComponent, { getRecruiters });

    directory.organizationId = 'fixture-org';
    directory.teamId = 'fixture-team';
    directory.load(2);
    expect(getRecruiters).toHaveBeenCalledWith(
      expect.objectContaining({ page: '2', affiliationId: 'fixture-org', teamId: 'fixture-team' }),
    );
    expect(directory.recruiters).toEqual([recruiter]);
    expect(directory.loading).toBe(false);
  });
});
