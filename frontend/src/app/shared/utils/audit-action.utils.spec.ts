import { describe, expect, it } from 'vitest';
import { formatAuditActionLabel } from './audit-action.utils';

describe('formatAuditActionLabel', () => {
  it('formats screaming-snake-case organization & audit enum actions cleanly', () => {
    expect(formatAuditActionLabel('ORGANIZATION_CONFIGURATION_UPDATED')).toBe(
      'Organization Configuration Updated',
    );
    expect(formatAuditActionLabel('EMAIL_INVITATION_DELIVERY')).toBe('Email Invitation Delivery');
    expect(formatAuditActionLabel('ORG_CREATED')).toBe('Organization Created');
    expect(formatAuditActionLabel('CUSTOM_AI_API_SYNC')).toBe('Custom AI API Sync');
  });

  it('formats raw HTTP route audit actions without exposing Mongo ObjectIds or tokens', () => {
    expect(formatAuditActionLabel('PUT /api/super-admin/settings')).toBe(
      'Platform Settings Updated',
    );
    expect(
      formatAuditActionLabel('POST /api/tenant/organizations/69be8916c7d458c7654858ec/invitations'),
    ).toBe('Invitation Sent');
    expect(
      formatAuditActionLabel(
        'POST /api/tenant/invitations/accept/64f39c104ad21a37d239397e5c49703f7185171ea00bb75b',
      ),
    ).toBe('Invitation Accepted');
    expect(formatAuditActionLabel('PATCH /api/custom-module/69be8916c7d458c7654858ec/rules')).toBe(
      'Custom Module · Rules (Updated)',
    );
  });

  it('supports recruiter prefix stripping while preserving readable labels', () => {
    expect(
      formatAuditActionLabel('RECRUITER_CANDIDATE_ANALYZED', { stripRecruiterPrefix: true }),
    ).toBe('Candidate Analyzed');
    expect(
      formatAuditActionLabel('RECRUITER_SHORTLIST_ADDED', { stripRecruiterPrefix: true }),
    ).toBe('Candidate Shortlisted');
    expect(formatAuditActionLabel('Updated job posting')).toBe('Updated job posting');
  });
});
