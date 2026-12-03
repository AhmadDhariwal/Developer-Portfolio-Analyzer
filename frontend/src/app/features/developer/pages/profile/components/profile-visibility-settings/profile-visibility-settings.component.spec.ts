import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { UserProfile } from '../../../../../../shared/services/profile.service';
import { ProfileVisibilitySettingsComponent } from './profile-visibility-settings.component';

describe('ProfileVisibilitySettingsComponent', () => {
  it('distinguishes policy restriction errors from success feedback', () => {
    const fixture = TestBed.createComponent(ProfileVisibilitySettingsComponent);
    const component = fixture.componentInstance;

    fixture.componentRef.setInput('profile', { isPublic: false } as UserProfile);
    fixture.componentRef.setInput('isTogglingVisibility', false);
    fixture.componentRef.setInput(
      'visibilityMessage',
      'Public portfolio visibility is disabled by Super Admin settings.',
    );
    fixture.componentRef.setInput('visibilityMessageIsError', true);
    fixture.detectChanges();

    const alertEl = fixture.nativeElement.querySelector('[role="alert"]');
    expect(alertEl).not.toBeNull();
    expect(alertEl?.classList.contains('visibility-alert--error')).toBe(true);
    expect(fixture.nativeElement.querySelector('.visibility-success')).toBeNull();

    const toggleSpy = vi.fn();
    component.toggleVisibilityIntent.subscribe(toggleSpy);
    fixture.nativeElement.querySelector('button.toggle-btn').click();
    expect(toggleSpy).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput(
      'visibilityMessage',
      'Your profile is now visible to recruiters.',
    );
    fixture.componentRef.setInput('visibilityMessageIsError', false);
    fixture.detectChanges();

    const statusEl = fixture.nativeElement.querySelector('[role="status"]');
    expect(statusEl?.classList.contains('visibility-success')).toBe(true);
    expect(fixture.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });
});
