import { CommonModule } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, catchError, map, of, startWith, switchMap } from 'rxjs';
import { SaKpiCardComponent } from '../shared/components/sa-kpi-card/sa-kpi-card.component';
import { SaPageHeaderComponent } from '../shared/components/sa-page-header/sa-page-header.component';
import {
  SaStatusBadgeComponent,
  SaTone,
} from '../shared/components/sa-status-badge/sa-status-badge.component';
import { HealthStatus, PlatformSystemHealth } from '../shared/platform-read.models';
import { SuperAdminService } from '../shared/super-admin.service';

@Component({
  selector: 'app-sa-system-health',
  standalone: true,
  imports: [CommonModule, SaPageHeaderComponent, SaKpiCardComponent, SaStatusBadgeComponent],
  templateUrl: './sa-system-health.component.html',
  styleUrls: ['../shared/platform-read.scss', './sa-system-health.component.scss'],
})
export class SaSystemHealthComponent {
  private readonly service = inject(SuperAdminService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reload = new Subject<void>();

  readonly loading = signal(true);
  readonly error = signal('');
  readonly health = signal<PlatformSystemHealth | null>(null);

  readonly statusLegend: { status: HealthStatus; label: string; description: string }[] = [
    {
      status: 'healthy',
      label: 'Healthy',
      description: 'Live check or verified runtime operation succeeded.',
    },
    {
      status: 'degraded',
      label: 'Degraded',
      description: 'Reachable or active with elevated latency, failures, or cooldown.',
    },
    {
      status: 'unavailable',
      label: 'Unavailable',
      description: 'Required runtime dependency or worker is stopped or unreachable.',
    },
    {
      status: 'unconfigured',
      label: 'Unconfigured',
      description: 'Disabled or missing required environment/platform credentials.',
    },
    {
      status: 'unverified',
      label: 'Unverified',
      description: 'Configuration present; no live runtime probe or call verified yet.',
    },
  ];

  constructor() {
    this.reload
      .pipe(
        startWith(undefined),
        switchMap(() => {
          this.loading.set(true);
          this.error.set('');
          return this.service.getSystemHealth().pipe(
            map((data) => ({ data, error: '' })),
            catchError(() =>
              of({ data: null, error: 'Could not load platform system health. Try again.' }),
            ),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ data, error }) => {
        this.health.set(data);
        this.error.set(error);
        this.loading.set(false);
      });
  }

  refresh(): void {
    this.reload.next();
  }

  get isStale(): boolean {
    const checkedAt = this.health()?.checkedAt;
    if (!checkedAt) return false;
    return Date.now() - Date.parse(checkedAt) > 60000;
  }

  formatStatus(status: string | undefined): string {
    if (!status) return 'Unknown';
    return status.charAt(0).toUpperCase() + status.slice(1);
  }

  statusTone(status: string | undefined): SaTone {
    switch (status) {
      case 'healthy':
      case 'running':
        return 'success';
      case 'degraded':
      case 'stale':
        return 'warning';
      case 'unavailable':
        return 'danger';
      case 'unverified':
      case 'idle':
        return 'info';
      default:
        return 'neutral';
    }
  }

  formatUptime(seconds: number | undefined): string {
    const total = Number(seconds || 0);
    const hours = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m ${total % 60}s`;
  }

  formatInterval(ms: number | null): string {
    if (!ms || ms <= 0) return 'Cron / schedule';
    if (ms >= 3600000) return `${Math.round(ms / 3600000)}h`;
    if (ms >= 60000) return `${Math.round(ms / 60000)}m`;
    return `${Math.round(ms / 1000)}s`;
  }

  formatBacklog(verified: boolean | undefined, age: number | null | undefined): string {
    if (!verified) return 'Unavailable';
    if (age == null) return 'No due work';
    return age < 1000 ? '<1s' : this.formatInterval(age);
  }
}
