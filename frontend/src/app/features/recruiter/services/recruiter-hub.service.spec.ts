import { BehaviorSubject, Subject, firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ApiService } from '../../../shared/services/api.service';
import { AuthService } from '../../../shared/services/auth.service';
import { RecruiterProfileCacheService } from '../../../shared/services/recruiter-profile-cache.service';
import { RecruiterHubService } from './recruiter-hub.service';

describe('RecruiterHubService', () => {
  it('loads dashboard and analytics again after the active account or organization changes', async () => {
    let scope = 'account-one/org-a';
    const api = {
      getRecruiterHubDashboard: vi.fn(() => of({ scope })),
      getRecruiterHubAnalytics: vi.fn(() => of({ scope })),
    };
    const service = new RecruiterHubService(api as unknown as ApiService);
    const load = () =>
      Promise.all([firstValueFrom(service.getDashboard()), firstValueFrom(service.getAnalytics())]);

    await expect(load()).resolves.toEqual([{ scope }, { scope }]);
    scope = 'account-two/org-b';
    await expect(load()).resolves.toEqual([{ scope }, { scope }]);
    scope = 'account-two/org-c';
    await expect(load()).resolves.toEqual([{ scope }, { scope }]);
    expect(api.getRecruiterHubDashboard).toHaveBeenCalledTimes(3);
    expect(api.getRecruiterHubAnalytics).toHaveBeenCalledTimes(3);
  });

  it('shares cached recruiter profile responses and updates cache on save', async () => {
    const user$ = new BehaviorSubject<any>({ _id: 'rec-1', role: 'recruiter' });
    const api = {
      getRecruiterHubProfile: vi.fn(() => of({ profile: { name: 'Initial Name' } })),
      updateRecruiterHubProfile: vi.fn((payload) =>
        of({ profile: { name: String(payload['name']) } }),
      ),
    };
    const auth = { currentUser$: user$, getCurrentUser: () => user$.value };
    const cache = new RecruiterProfileCacheService(
      api as unknown as ApiService,
      auth as unknown as AuthService,
    );
    const service = new RecruiterHubService(api as unknown as ApiService, cache);

    await expect(firstValueFrom(service.getProfile())).resolves.toEqual({
      profile: { name: 'Initial Name' },
    });
    await expect(firstValueFrom(service.getProfile())).resolves.toEqual({
      profile: { name: 'Initial Name' },
    });
    expect(api.getRecruiterHubProfile).toHaveBeenCalledTimes(1);

    await expect(firstValueFrom(service.updateProfile({ name: 'Updated Name' }))).resolves.toEqual({
      profile: { name: 'Updated Name' },
    });
    await expect(firstValueFrom(service.getProfile())).resolves.toEqual({
      profile: { name: 'Updated Name' },
    });
    expect(api.getRecruiterHubProfile).toHaveBeenCalledTimes(1);
  });

  it('drops a delayed save after changing account and tenant', async () => {
    const user$ = new BehaviorSubject({ _id: 'a', role: 'recruiter', organizationId: 'org-a' });
    const saved = new Subject<unknown>();
    const api = {
      getRecruiterHubProfile: vi.fn(() => of({ profile: { name: 'Account B' } })),
      updateRecruiterHubProfile: vi.fn(() => saved),
    };
    const auth = { currentUser$: user$, getCurrentUser: () => user$.value };
    const cache = new RecruiterProfileCacheService(
      api as unknown as ApiService,
      auth as unknown as AuthService,
    );
    const service = new RecruiterHubService(api as unknown as ApiService, cache);
    const stale = vi.fn();
    service.updateProfile({}).subscribe(stale);
    user$.next({ _id: 'b', role: 'recruiter', organizationId: 'org-b' });
    saved.next({ profile: { name: 'Account A' } });
    saved.complete();

    expect(stale).not.toHaveBeenCalled();
    await expect(firstValueFrom(service.getProfile())).resolves.toEqual({
      profile: { name: 'Account B' },
    });
    expect(api.getRecruiterHubProfile).toHaveBeenCalledOnce();
  });

  it('discards an older read after invalidation and a read overtaken by a save', async () => {
    const oldRead = new Subject<unknown>();
    const readDuringSave = new Subject<unknown>();
    const saved = new Subject<unknown>();
    const api = {
      getRecruiterHubProfile: vi
        .fn()
        .mockReturnValueOnce(oldRead)
        .mockReturnValueOnce(readDuringSave),
      updateRecruiterHubProfile: vi.fn(() => saved),
    };
    const user = { _id: 'a', role: 'recruiter' };
    const auth = { currentUser$: of(user), getCurrentUser: () => user };
    const cache = new RecruiterProfileCacheService(
      api as unknown as ApiService,
      auth as AuthService,
    );
    const stale = vi.fn();
    cache.getProfile().subscribe(stale);
    cache.invalidate();
    oldRead.next({ profile: { name: 'Invalidated' } });
    oldRead.complete();
    const update = firstValueFrom(cache.updateProfile({}));
    cache.getProfile().subscribe(stale);
    saved.next({ profile: { name: 'Saved' } });
    saved.complete();
    await update;
    readDuringSave.next({ profile: { name: 'Before save' } });
    readDuringSave.complete();
    expect(stale).not.toHaveBeenCalled();
    await expect(firstValueFrom(cache.getProfile())).resolves.toEqual({
      profile: { name: 'Saved' },
    });
    expect(api.getRecruiterHubProfile).toHaveBeenCalledTimes(2);
  });
});
