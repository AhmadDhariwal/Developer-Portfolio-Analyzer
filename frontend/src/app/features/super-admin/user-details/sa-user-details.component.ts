import { CommonModule } from '@angular/common';
import { Component, DestroyRef, OnInit, ChangeDetectorRef } from '@angular/core';
import { Subject, startWith, switchMap, catchError, of, tap } from 'rxjs';
import { SaMembershipStatusComponent } from '../shared/components/sa-membership-status.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import { SaStatusBadgeComponent } from '../shared/components/sa-status-badge/sa-status-badge.component';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SuperAdminService } from '../shared/super-admin.service';

@Component({
  selector: 'app-sa-user-details',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    SaMembershipStatusComponent,
    SaPageHeaderComponent,
    SaStatusBadgeComponent,
  ],
  templateUrl: './sa-user-details.component.html',
  styleUrls: ['../shared/super-admin.scss', './sa-user-details.component.scss'],
})
export class SaUserDetailsComponent implements OnInit {
  loading = true;
  user: any = null;
  memberships: any[] = [];
  error = '';
  private readonly reload = new Subject<void>();

  constructor(
    private readonly route: ActivatedRoute,
    private readonly sa: SuperAdminService,
    private readonly destroyRef: DestroyRef,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.route.paramMap
      .pipe(
        switchMap((params) =>
          this.reload.pipe(
            startWith(undefined),
            tap(() => {
              this.loading = true;
              this.error = '';
              this.user = null;
            }),
            switchMap(() =>
              this.sa.getUserDetails(params.get('id') || '').pipe(
                catchError(() => {
                  this.error = 'Could not load account details. Try again.';
                  return of(null);
                }),
              ),
            ),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((res) => {
        this.user = res?.user || null;
        this.memberships = res?.memberships || [];
        this.loading = false;
        this.cdr.markForCheck();
      });
  }

  refresh(): void {
    this.reload.next();
  }
}
