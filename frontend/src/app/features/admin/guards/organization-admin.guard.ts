import { inject } from '@angular/core';
import { CanActivateChildFn, Router } from '@angular/router';
import { of } from 'rxjs';
import { catchError, map, switchMap, take } from 'rxjs/operators';

import { AuthService } from '../../../shared/services/auth.service';
import { OrganizationGovernanceService } from '../../../shared/services/organization-governance.service';
import { OrganizationConfigurationStore } from '../services/organization-configuration.store';

export const organizationAdminGuard: CanActivateChildFn = (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const isOrganizationRoute = state.url?.split('?')[0].startsWith('/app/admin/organization');
  const governance = isOrganizationRoute ? inject(OrganizationGovernanceService) : null;
  const store = isOrganizationRoute
    ? inject(OrganizationConfigurationStore, { optional: true })
    : null;
  return auth.currentUser$.pipe(
    take(1),
    switchMap((user) => {
      if (String(user?.role).toLowerCase() !== 'admin') {
        return of(router.parseUrl(auth.getHomeRoute(user)));
      }
      if (!governance) return of(true);
      const epoch = store?.captureGovernanceEpoch();
      const isCurrent = () =>
        epoch === undefined || store?.isCurrentGovernanceEpoch(epoch) === true;
      // Account role and persisted tenant preferences cannot grant governance authority.
      return governance.getGovernance().pipe(
        map((result) => {
          if (!isCurrent()) return false;
          if (epoch !== undefined) store?.seedVerifiedGovernance(result, epoch);
          return true;
        }),
        catchError((error) =>
          of(
            !isCurrent()
              ? false
              : error.status === 403
                ? router.parseUrl('/app/admin/dashboard')
                : true,
          ),
        ),
      );
    }),
  );
};
