import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService, SessionUser } from '../../shared/services/auth.service';
import {
  ChunkLoader,
  WorkspaceRole,
  WorkspaceRoutePreloaderService,
  normalizeWorkspaceRole,
} from './workspace-route-preloader.service';

describe('WorkspaceRoutePreloaderService', () => {
  let currentUser$: BehaviorSubject<SessionUser | null>;
  let isLoggedInFlag: boolean;
  let authServiceMock: {
    currentUser$: BehaviorSubject<SessionUser | null>;
    isLoggedIn: ReturnType<typeof vi.fn>;
    getCurrentUser: ReturnType<typeof vi.fn>;
  };

  let adminLoaderSpy: ReturnType<typeof vi.fn<ChunkLoader>>;
  let superAdminLoaderSpy: ReturnType<typeof vi.fn<ChunkLoader>>;
  let recruiterLoaderSpy: ReturnType<typeof vi.fn<ChunkLoader>>;
  let developerLoaderSpy: ReturnType<typeof vi.fn<ChunkLoader>>;

  beforeEach(() => {
    vi.useFakeTimers();
    isLoggedInFlag = true;
    currentUser$ = new BehaviorSubject<SessionUser | null>({
      _id: 'u1',
      role: 'admin',
      name: 'Admin User',
    });

    authServiceMock = {
      currentUser$,
      isLoggedIn: vi.fn(() => isLoggedInFlag),
      getCurrentUser: vi.fn(() => currentUser$.value),
    };

    adminLoaderSpy = vi.fn<ChunkLoader>().mockResolvedValue({});
    superAdminLoaderSpy = vi.fn<ChunkLoader>().mockResolvedValue({});
    recruiterLoaderSpy = vi.fn<ChunkLoader>().mockResolvedValue({});
    developerLoaderSpy = vi.fn<ChunkLoader>().mockResolvedValue({});

    TestBed.configureTestingModule({
      providers: [
        WorkspaceRoutePreloaderService,
        { provide: AuthService, useValue: authServiceMock },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function createServiceWithSpyLoaders(): WorkspaceRoutePreloaderService {
    const service = TestBed.inject(WorkspaceRoutePreloaderService);
    const spyMap = new Map<WorkspaceRole, readonly ChunkLoader[]>([
      ['admin', [adminLoaderSpy]],
      ['super_admin', [superAdminLoaderSpy]],
      ['recruiter', [recruiterLoaderSpy]],
      ['developer', [developerLoaderSpy]],
    ]);
    (
      service as unknown as { chunkLoaders: Map<WorkspaceRole, readonly ChunkLoader[]> }
    ).chunkLoaders = spyMap;
    return service;
  }

  it('normalizes legacy and role aliases consistently', () => {
    expect(normalizeWorkspaceRole('user')).toBe('developer');
    expect(normalizeWorkspaceRole('guest')).toBe('developer');
    expect(normalizeWorkspaceRole('developer')).toBe('developer');
    expect(normalizeWorkspaceRole('super-admin')).toBe('super_admin');
    expect(normalizeWorkspaceRole('superadmin')).toBe('super_admin');
    expect(normalizeWorkspaceRole('super_admin')).toBe('super_admin');
    expect(normalizeWorkspaceRole('admin')).toBe('admin');
    expect(normalizeWorkspaceRole('recruiter')).toBe('recruiter');
    expect(normalizeWorkspaceRole('unknown')).toBeNull();
  });

  it('preloads only the authenticated user role chunks after paint and stays idempotent', async () => {
    const service = createServiceWithSpyLoaders();

    service.scheduleForRole('admin');
    service.scheduleForRole('admin');
    service.scheduleForRole('super_admin');
    service.scheduleForRole('recruiter');
    service.scheduleForRole('developer');

    expect(adminLoaderSpy).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();

    expect(adminLoaderSpy).toHaveBeenCalledTimes(1);
    expect(superAdminLoaderSpy).not.toHaveBeenCalled();
    expect(recruiterLoaderSpy).not.toHaveBeenCalled();
    expect(developerLoaderSpy).not.toHaveBeenCalled();

    service.scheduleForRole('admin');
    await vi.runAllTimersAsync();
    expect(adminLoaderSpy).toHaveBeenCalledTimes(1);
  });

  it('cancels pending preload cleanly on teardown or logout before firing', async () => {
    const service = createServiceWithSpyLoaders();

    const cancel = service.scheduleForRole('admin');
    cancel();

    await vi.runAllTimersAsync();
    expect(adminLoaderSpy).not.toHaveBeenCalled();

    service.scheduleForRole('admin');
    isLoggedInFlag = false;
    currentUser$.next(null);

    await vi.runAllTimersAsync();
    expect(adminLoaderSpy).not.toHaveBeenCalled();
  });

  it('cancels pending previous role chunks when session role switches and allows the new role', async () => {
    const service = createServiceWithSpyLoaders();

    service.scheduleForRole('admin');
    currentUser$.next({ _id: 'sa1', role: 'super_admin', name: 'Super Admin' });

    await vi.runAllTimersAsync();
    expect(adminLoaderSpy).not.toHaveBeenCalled();

    service.scheduleForRole('super_admin');
    await vi.runAllTimersAsync();
    expect(superAdminLoaderSpy).toHaveBeenCalledTimes(1);
  });

  it('swallows individual chunk import rejections silently', async () => {
    adminLoaderSpy.mockRejectedValueOnce(new Error('Chunk fetch interrupted'));
    const service = createServiceWithSpyLoaders();

    service.scheduleForRole('admin');
    await expect(vi.runAllTimersAsync()).resolves.toBeDefined();
    expect(adminLoaderSpy).toHaveBeenCalledTimes(1);
  });

  it('does nothing safely when user is unauthenticated or AuthService is absent', async () => {
    const service = createServiceWithSpyLoaders();
    isLoggedInFlag = false;

    service.scheduleForRole('admin');
    await vi.runAllTimersAsync();
    expect(adminLoaderSpy).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [WorkspaceRoutePreloaderService],
    });
    const standaloneService = TestBed.inject(WorkspaceRoutePreloaderService);
    const cancel = standaloneService.scheduleForRole('admin');
    expect(() => cancel()).not.toThrow();
  });
});
