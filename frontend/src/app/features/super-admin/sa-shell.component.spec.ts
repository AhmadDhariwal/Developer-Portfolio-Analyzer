import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import { SaShellComponent } from './sa-shell.component';
import { AuthService } from '../../shared/services/auth.service';
import { ThemeService } from '../../shared/services/theme.service';

@Component({ standalone: true, template: '<p>Dummy route</p>' })
class DummyRouteComponent {}

describe('SaShellComponent', () => {
  let fixture: ComponentFixture<SaShellComponent>;
  let router: Router;
  const logoutSpy = vi.fn();

  beforeEach(async () => {
    localStorage.removeItem('sa_nav_collapsed');
    logoutSpy.mockReset();

    await TestBed.configureTestingModule({
      imports: [SaShellComponent],
      providers: [
        provideRouter([
          {
            path: 'super-admin',
            component: SaShellComponent,
            children: [
              { path: 'dashboard', component: DummyRouteComponent },
              { path: 'organizations/:id', component: DummyRouteComponent },
              { path: 'users/:id', component: DummyRouteComponent },
              { path: 'health', component: DummyRouteComponent },
            ],
          },
        ]),
        { provide: AuthService, useValue: { logout: logoutSpy } },
        {
          provide: ThemeService,
          useValue: {
            preference: signal('light'),
            themeOptions: [
              { id: 'light', label: 'Light' },
              { id: 'dark', label: 'Dark' },
            ],
            setTheme: vi.fn(),
          },
        },
      ],
    }).compileComponents();

    router = TestBed.inject(Router);
    fixture = TestBed.createComponent(SaShellComponent);
  });

  it('preserves the .sa-shell root class and toggles desktop collapse persistence', () => {
    fixture.detectChanges();
    const root = fixture.debugElement.query(By.css('.sa-shell'));
    expect(root).toBeTruthy();

    const collapseBtn = fixture.debugElement.query(By.css('.sa-nav__collapse-btn'))
      .nativeElement as HTMLButtonElement;
    collapseBtn.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.collapsed()).toBe(true);
    expect(localStorage.getItem('sa_nav_collapsed')).toBe('true');
    expect(root.classes['sa-shell--collapsed']).toBe(true);
  });

  it('updates breadcrumbs on navigation and auto-closes mobile drawer', async () => {
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const menuBtn = fixture.debugElement.query(By.css('.sa-topbar__menu-btn'))
      .nativeElement as HTMLButtonElement;
    menuBtn.click();
    fixture.detectChanges();
    expect(component.mobileOpen()).toBe(true);

    await router.navigateByUrl('/super-admin/organizations/org-42');
    fixture.detectChanges();

    expect(component.breadcrumb()).toBe('Organization details');
    expect(component.mobileOpen()).toBe(false);

    await router.navigateByUrl('/super-admin/health');
    fixture.detectChanges();
    expect(component.breadcrumb()).toBe('System Health');
  });

  it('closes mobile drawer on Escape and calls AuthService logout', () => {
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.toggleMobileNav();
    fixture.detectChanges();
    expect(component.mobileOpen()).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(component.mobileOpen()).toBe(false);

    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    component.logout();
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith(['/auth/login']);
  });
});
