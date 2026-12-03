import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { PlatformDirectoryState } from './shared/platform-directory-state';
import { SaMembershipStatusComponent } from './shared/components/sa-membership-status.component';
import { SaRecruitersComponent } from './recruiters/sa-recruiters.component';
import { SaTeamsComponent } from './teams/sa-teams.component';
import { SuperAdminService } from './shared/super-admin.service';
import { SaAdminsComponent } from './admins/sa-admins.component';
import { SaDevelopersComponent } from './developers/sa-developers.component';

@Component({ standalone: true, template: '' })
class HostComponent {
  readonly state = new PlatformDirectoryState();
}

describe('Super Admin workspace oversight', () => {
  it('cancels stale reads and keeps failure distinct from an empty successful page', () => {
    TestBed.configureTestingModule({ imports: [HostComponent], providers: [provideRouter([])] });
    const host = TestBed.createComponent(HostComponent).componentInstance;
    const old = new Subject<number>();
    const latest = new Subject<number>();
    const accept = vi.fn();
    host.state.read(old, accept);
    host.state.read(latest, accept);
    old.next(1);
    expect(accept).not.toHaveBeenCalled();
    latest.error(new Error('unavailable'));
    expect(host.state.loading).toBe(false);
    expect(host.state.error).toContain('Could not load');
    host.state.read(of(0), accept);
    expect(host.state.error).toBe('');
    expect(accept).toHaveBeenCalledWith(0);
  });

  it('confirms explicitly, prevents duplicate mutation submits and surfaces server conflicts', () => {
    TestBed.configureTestingModule({ imports: [HostComponent], providers: [provideRouter([])] });
    const { state } = TestBed.createComponent(HostComponent).componentInstance;
    const action = vi.fn();
    state.ask('Deactivate', 'Target account', action);
    expect(action).not.toHaveBeenCalled();
    state.confirm();
    expect(action).toHaveBeenCalledOnce();
    const response = new Subject<void>();
    const complete = vi.fn();
    state.mutate(response, complete, 'Saved');
    state.mutate(of(undefined), complete, 'Duplicate');
    expect(complete).not.toHaveBeenCalled();
    response.error({ error: { message: 'Account changed. Please retry.' } });
    expect(state.busy).toBe(false);
    expect(state.actionError).toBe('Account changed. Please retry.');
    state.mutate(of(undefined), complete, 'Saved');
    expect(state.actionError).toBe('');
    expect(state.success).toBe('Saved');
  });

  it('restores URL filters and responds to browser history without using stale filters', () => {
    const query = new BehaviorSubject(convertToParamMap({ search: 'North', page: '2' }));
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { queryParamMap: query } },
      ],
    });
    const { state } = TestBed.createComponent(HostComponent).componentInstance;
    const owner = { search: '', sort: 'createdAt' };
    const load = vi.fn();
    state.bindQuery(owner, ['search', 'sort'], load);
    expect(owner.search).toBe('North');
    expect(load).toHaveBeenLastCalledWith(2);
    query.next(convertToParamMap({ search: 'South', page: '1' }));
    expect(owner.search).toBe('South');
    expect(load).toHaveBeenLastCalledWith(1);
  });

  it('labels direct authority separately from account activity and does not invent grants', () => {
    const fixture = TestBed.createComponent(SaMembershipStatusComponent);
    fixture.componentRef.setInput('account', {
      organizationId: 'a',
      isActive: true,
      hasDirectOrganizationMembership: true,
      directOrganizationMembershipStatus: 'disabled',
      directOrganizationMembershipRole: 'member',
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Disabled');
    expect(fixture.nativeElement.textContent).toContain('Member authority');
    fixture.componentRef.setInput('account', {
      organizationId: 'a',
      hasDirectOrganizationMembership: false,
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Affiliation only');
    expect(fixture.nativeElement.textContent).toContain('No direct membership record');
  });

  for (const [component, method, key] of [
    [SaAdminsComponent, 'getAdmins', 'admins'],
    [SaDevelopersComponent, 'getDevelopers', 'developers'],
  ] as const) {
    it(`exposes ${key} directory errors and sends affiliation independently of membership filters`, () => {
      const request = vi.fn().mockReturnValue(throwError(() => new Error('outage')));
      TestBed.configureTestingModule({
        imports: [component],
        providers: [
          provideRouter([]),
          { provide: SuperAdminService, useValue: { [method]: request } },
        ],
      });
      const directory = TestBed.createComponent<SaAdminsComponent | SaDevelopersComponent>(
        component,
      ).componentInstance;
      directory.organizationId = 'org';
      directory.load(1);
      expect(directory.feedback.error).toContain('Could not load');
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ affiliationId: 'org', limit: '30' }),
      );
    });
  }

  it('returns to the final valid page when a deletion shrinks the directory', () => {
    const getTeams = vi
      .fn()
      .mockReturnValueOnce(of({ teams: [], total: 30, totalPages: 1 }))
      .mockReturnValue(of({ teams: [{ _id: 'remaining' }], total: 30, totalPages: 1 }));
    TestBed.configureTestingModule({
      imports: [SaTeamsComponent],
      providers: [provideRouter([]), { provide: SuperAdminService, useValue: { getTeams } }],
    });
    const directory = TestBed.createComponent(SaTeamsComponent).componentInstance;
    directory.load(2);
    expect(getTeams).toHaveBeenLastCalledWith(expect.objectContaining({ page: '1' }));
    expect(directory.page).toBe(1);
    expect(directory.teams[0]._id).toBe('remaining');
  });

  it('bounds team paging and lists explicit active grant counts without tenant-management calls', () => {
    const getTeams = vi
      .fn()
      .mockReturnValue(of({ teams: [{ _id: 't', activeMemberships: 2 }], total: 1 }));
    TestBed.configureTestingModule({
      imports: [SaTeamsComponent],
      providers: [provideRouter([]), { provide: SuperAdminService, useValue: { getTeams } }],
    });
    const directory = TestBed.createComponent(SaTeamsComponent).componentInstance;
    directory.organizationId = 'org';
    directory.load(2);
    expect(getTeams).toHaveBeenCalledWith(
      expect.objectContaining({ page: '2', limit: '30', organizationId: 'org' }),
    );
    expect(directory.teams[0].activeMemberships).toBe(2);
  });

  it('limits assignment choices to eligible teams in the selected account affiliation', () => {
    TestBed.configureTestingModule({
      imports: [SaRecruitersComponent],
      providers: [provideRouter([]), { provide: SuperAdminService, useValue: {} }],
    });
    const directory = TestBed.createComponent(SaRecruitersComponent).componentInstance;
    directory.selectedRecruiter = { _id: 'r', organizationId: { _id: 'a' }, isActive: true };
    directory.teams = [
      { _id: 'valid', organizationId: { _id: 'a' }, isActive: true },
      { _id: 'foreign', organizationId: { _id: 'b' }, isActive: true },
      { _id: 'inactive', organizationId: { _id: 'a' }, isActive: false },
    ];
    expect(directory.assignmentTeams.map((team) => team._id)).toEqual(['valid']);
    directory.selectedRecruiter.hasDirectOrganizationMembership = true;
    directory.selectedRecruiter.directOrganizationMembershipStatus = 'disabled';
    expect(directory.assignmentTeams).toEqual([]);
  });
});
