import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from '../../shared/services/auth.service';

export type WorkspaceRole = 'admin' | 'super_admin' | 'recruiter' | 'developer';

export type ChunkLoader = () => Promise<unknown>;

const ROLE_CHUNK_LOADERS: ReadonlyMap<WorkspaceRole, readonly ChunkLoader[]> = new Map([
  [
    'admin',
    [
      () =>
        import('../../features/admin/pages/organization-overview/organization-overview.component'),
      () =>
        import('../../features/admin/pages/organization-settings/organization-settings.component'),
      () => import('../../features/admin/pages/admin-recruiters/admin-recruiters.component'),
      () => import('../../features/admin/pages/admin-performance/admin-performance.component'),
    ],
  ],
  [
    'super_admin',
    [
      () => import('../../features/super-admin/organizations/sa-organizations.component'),
      () => import('../../features/super-admin/admins/sa-admins.component'),
      () => import('../../features/super-admin/recruiters/sa-recruiters.component'),
      () => import('../../features/super-admin/analytics/sa-analytics.component'),
      () => import('../../features/super-admin/health/sa-system-health.component'),
    ],
  ],
  [
    'recruiter',
    [
      () => import('../../features/recruiter/pages/jobs/jobs.component'),
      () => import('../../features/recruiter/pages/recruiter-profile/recruiter-profile.component'),
      () =>
        import('../../features/recruiter/pages/recruiter-analytics/recruiter-analytics.component'),
    ],
  ],
  [
    'developer',
    [
      () => import('../../features/developer/pages/jobs/jobs.component'),
      () => import('../../features/notifications/notifications.component'),
    ],
  ],
]);

export function normalizeWorkspaceRole(role: string | null | undefined): WorkspaceRole | null {
  const normalized = String(role || '')
    .trim()
    .toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized === 'user' || normalized === 'guest' || normalized === 'developer') {
    return 'developer';
  }
  if (normalized === 'super-admin' || normalized === 'superadmin' || normalized === 'super_admin') {
    return 'super_admin';
  }
  if (normalized === 'admin' || normalized === 'recruiter') {
    return normalized;
  }
  return null;
}

@Injectable({ providedIn: 'root' })
export class WorkspaceRoutePreloaderService {
  private readonly authService = inject(AuthService, { optional: true });
  private readonly destroyRef = inject(DestroyRef);

  private readonly preloadedRoles = new Set<WorkspaceRole>();
  private readonly activeRoleTimers = new Map<WorkspaceRole, () => void>();
  private readonly chunkLoaders: ReadonlyMap<WorkspaceRole, readonly ChunkLoader[]> =
    ROLE_CHUNK_LOADERS;

  constructor() {
    if (this.authService?.currentUser$) {
      this.authService.currentUser$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((user) => {
        const activeRole = normalizeWorkspaceRole(user?.role);
        if (!user || !activeRole) {
          this.cancelAll();
          this.preloadedRoles.clear();
          return;
        }
        for (const [scheduledRole, cancel] of Array.from(this.activeRoleTimers.entries())) {
          if (scheduledRole !== activeRole) {
            cancel();
          }
        }
        for (const role of Array.from(this.preloadedRoles)) {
          if (role !== activeRole) {
            this.preloadedRoles.delete(role);
          }
        }
      });
    }
  }

  /**
   * Schedules background ES-module preloading for the authenticated user's own workspace routes
   * after initial dashboard paint, yielding via requestAnimationFrame + macrotask.
   */
  scheduleForRole(role: string | null | undefined): () => void {
    const targetRole = normalizeWorkspaceRole(role);
    if (!targetRole || !this.isAuthorizedForRole(targetRole)) {
      return () => undefined;
    }
    if (this.preloadedRoles.has(targetRole) || this.activeRoleTimers.has(targetRole)) {
      return this.activeRoleTimers.get(targetRole) ?? (() => undefined);
    }

    const loaders = this.chunkLoaders.get(targetRole);
    if (!loaders || loaders.length === 0) {
      return () => undefined;
    }

    let cancelled = false;
    let rafId: number | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (cancelled) {
        return;
      }
      cancelled = true;
      if (rafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (this.activeRoleTimers.get(targetRole) === cleanup) {
        this.activeRoleTimers.delete(targetRole);
      }
    };

    const runPreload = (): void => {
      timeoutId = null;
      if (this.activeRoleTimers.get(targetRole) === cleanup) {
        this.activeRoleTimers.delete(targetRole);
      }
      if (
        cancelled ||
        !this.isAuthorizedForRole(targetRole) ||
        this.preloadedRoles.has(targetRole)
      ) {
        return;
      }
      this.preloadedRoles.add(targetRole);
      void Promise.allSettled(
        loaders.map((loadChunk) =>
          Promise.resolve()
            .then(() => loadChunk())
            .catch(() => undefined),
        ),
      );
    };

    const enqueueAfterPaint = (): void => {
      rafId = null;
      if (cancelled || !this.isAuthorizedForRole(targetRole)) {
        cleanup();
        return;
      }
      timeoutId = setTimeout(runPreload, 0);
    };

    this.activeRoleTimers.set(targetRole, cleanup);
    if (typeof globalThis.requestAnimationFrame === 'function') {
      rafId = globalThis.requestAnimationFrame(enqueueAfterPaint);
    } else {
      timeoutId = setTimeout(runPreload, 0);
    }

    return cleanup;
  }

  cancelAll(): void {
    for (const cancel of Array.from(this.activeRoleTimers.values())) {
      cancel();
    }
    this.activeRoleTimers.clear();
  }

  private isAuthorizedForRole(targetRole: WorkspaceRole): boolean {
    if (!this.authService || !this.authService.isLoggedIn?.()) {
      return false;
    }
    const currentUser = this.authService.getCurrentUser?.();
    return normalizeWorkspaceRole(currentUser?.role) === targetRole;
  }
}
