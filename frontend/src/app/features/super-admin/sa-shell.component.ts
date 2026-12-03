import { CommonModule } from '@angular/common';
import { Component, DestroyRef, HostListener, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { AuthService } from '../../shared/services/auth.service';
import { ThemeService } from '../../shared/services/theme.service';

const ROUTE_BREADCRUMBS: Record<string, string> = {
  dashboard: 'Dashboard',
  organizations: 'Organizations',
  admins: 'Admin accounts',
  recruiters: 'Recruiters',
  developers: 'Developers',
  teams: 'Teams',
  analytics: 'Analytics',
  health: 'System Health',
  support: 'Support',
  settings: 'Platform Settings',
  'activity-logs': 'Activity Logs',
};

/**
 * Super Admin root shell with a collapsible dark navigation sidebar on desktop,
 * non-pushing slide-over drawer on mobile/tablet, and sticky top workspace bar.
 */
@Component({
  selector: 'app-sa-shell',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './sa-shell.component.html',
  styleUrl: './sa-shell.component.scss',
})
export class SaShellComponent implements OnInit {
  readonly theme = inject(ThemeService);
  private readonly destroyRef = inject(DestroyRef);

  readonly collapsed = signal(false);
  readonly mobileOpen = signal(false);
  readonly breadcrumb = signal('Dashboard');

  constructor(
    private readonly auth: AuthService,
    private readonly router: Router,
  ) {}

  ngOnInit(): void {
    this.collapsed.set(
      typeof localStorage !== 'undefined' && localStorage.getItem('sa_nav_collapsed') === 'true',
    );
    this.updateBreadcrumb();
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.updateBreadcrumb();
        this.mobileOpen.set(false);
      });
  }

  @HostListener('document:keydown.escape')
  onEscapeKey(): void {
    if (this.mobileOpen()) {
      this.mobileOpen.set(false);
    }
  }

  toggleCollapse(): void {
    const next = !this.collapsed();
    this.collapsed.set(next);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('sa_nav_collapsed', String(next));
    }
  }

  toggleMobileNav(): void {
    this.mobileOpen.update((open) => !open);
  }

  closeMobileNav(): void {
    this.mobileOpen.set(false);
  }

  logout(): void {
    this.mobileOpen.set(false);
    this.auth.logout();
    this.router.navigate(['/auth/login']);
  }

  private updateBreadcrumb(): void {
    const path = this.router.url.split('?')[0].split('/').filter(Boolean);
    const section = path[1] || 'dashboard';
    const hasChildId = path.length > 2;

    if (section === 'organizations' && hasChildId) {
      this.breadcrumb.set('Organization details');
      return;
    }
    if (section === 'users' && hasChildId) {
      this.breadcrumb.set('Account details');
      return;
    }

    this.breadcrumb.set(ROUTE_BREADCRUMBS[section] || 'Dashboard');
  }
}
