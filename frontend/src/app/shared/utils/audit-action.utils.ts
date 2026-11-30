const EXACT_ACTION_LABELS: Record<string, string> = {
  CAREER_SPRINT_CREATED: 'Career Sprint Created',
  EMAIL_INVITATION_DELIVERY: 'Email Invitation Delivery',
  JOB_CREATED: 'Job Created',
  ORG_CREATED: 'Organization Created',
  ORG_SUSPENDED: 'Organization Suspended',
  ORG_ACTIVATED: 'Organization Activated',
  ORGANIZATION_CONFIGURATION_UPDATED: 'Organization Configuration Updated',
  ORGANIZATION_SETTINGS_UPDATED: 'Organization Settings Updated',
  ORGANIZATION_POLICIES_UPDATED: 'Organization Policies Updated',
  PLATFORM_SETTINGS_UPDATED: 'Platform Settings Updated',
  RECRUITER_CANDIDATE_ANALYZED: 'Recruiter Candidate Analyzed',
  RECRUITER_CANDIDATE_VIEWED: 'Recruiter Candidate Viewed',
  RECRUITER_INVITED: 'Recruiter Invited',
  RECRUITER_REVOKED: 'Recruiter Access Revoked',
  RECRUITER_JOB_ARCHIVED: 'Recruiter Job Archived',
  RECRUITER_JOB_CREATED: 'Recruiter Job Created',
  RECRUITER_JOB_DELETED: 'Recruiter Job Deleted',
  RECRUITER_JOB_UPDATED: 'Recruiter Job Updated',
  RECRUITER_MATCH_GENERATED: 'Recruiter Match Generated',
  RECRUITER_MATCHES_GENERATED: 'Recruiter Matches Generated',
  RECRUITER_PROFILE_UPDATED: 'Recruiter Profile Updated',
  RECRUITER_SHORTLIST_CREATED: 'Candidate Shortlisted',
  RECRUITER_SHORTLIST_ADDED: 'Candidate Shortlisted',
  RECRUITER_SHORTLIST_UPDATED: 'Shortlist Updated',
  RESUME_ANALYZED_DETERMINISTIC: 'Resume Analyzed (Deterministic)',
  USER_LOGIN_SUCCESS: 'User Signed In',
  USER_REGISTERED: 'Account Registered',
  TEAM_CREATED: 'Team Created',
  TEAM_UPDATED: 'Team Updated',
  TEAM_DELETED: 'Team Deleted',
};

const ROUTE_ACTION_RULES: Array<[RegExp, string]> = [
  [/^POST \/api\/auth\/login$/i, 'User Signed In'],
  [/^POST \/api\/auth\/register$/i, 'Account Registered'],
  [/^POST \/api\/auth\/verify-otp$/i, 'Email Verification Completed'],
  [/^POST \/api\/auth\/forgot-password$/i, 'Password Reset Requested'],
  [/^PUT \/api\/super-admin\/settings$/i, 'Platform Settings Updated'],
  [/^POST \/api\/super-admin\/users$/i, 'User Created by Super Admin'],
  [/^PATCH \/api\/super-admin\/users\/[^/]+\/toggle-active$/i, 'User Activation Toggled'],
  [/^PATCH \/api\/super-admin\/organizations\/[^/]+\/suspend$/i, 'Organization Suspended'],
  [/^PATCH \/api\/super-admin\/organizations\/[^/]+\/activate$/i, 'Organization Activated'],
  [/^PATCH \/api\/admin-console\/governance$/i, 'Organization Governance Updated'],
  [/^PATCH \/api\/admin-console\/preferences$/i, 'Organization Preferences Updated'],
  [/^POST \/api\/admin-console\/teams$/i, 'Team Created'],
  [/^PATCH \/api\/admin-console\/teams\/[^/]+$/i, 'Team Updated'],
  [/^DELETE \/api\/admin-console\/teams\/[^/]+$/i, 'Team Deleted'],
  [/^POST \/api\/admin-console\/teams\/[^/]+\/recruiters$/i, 'Recruiter Assigned to Team'],
  [
    /^DELETE \/api\/admin-console\/teams\/[^/]+\/recruiters\/[^/]+$/i,
    'Recruiter Removed from Team',
  ],
  [/^POST \/api\/admin\/jobs$/i, 'Admin Job Created'],
  [/^PUT \/api\/admin\/jobs\/[^/]+$/i, 'Admin Job Updated'],
  [/^PATCH \/api\/admin\/jobs\/[^/]+\/close$/i, 'Admin Job Closed'],
  [/^DELETE \/api\/admin\/jobs\/[^/]+$/i, 'Admin Job Deleted'],
  [/^POST \/api\/admin\/ai-rank$/i, 'Admin AI Candidate Ranking Run'],
  [/^POST \/api\/admin\/recruiters\/direct$/i, 'Recruiter Provisioned Directly'],
  [/^POST \/api\/admin\/(invite-recruiter|recruiter)$/i, 'Recruiter Invitation Sent'],
  [/^PATCH \/api\/admin\/recruiters\/[^/]+\/revoke$/i, 'Recruiter Access Revoked'],
  [/^POST \/api\/tenant\/organizations$/i, 'Organization Created'],
  [/^POST \/api\/tenant\/organizations\/[^/]+\/teams$/i, 'Team Created'],
  [/^POST \/api\/tenant\/organizations\/[^/]+\/invitations$/i, 'Invitation Sent'],
  [
    /^PATCH \/api\/tenant\/organizations\/[^/]+\/invitations\/[^/]+\/revoke$/i,
    'Invitation Revoked',
  ],
  [/^POST \/api\/tenant\/invitations\/accept\/.+$/i, 'Invitation Accepted'],
  [/^POST \/api\/recruiter-hub\/jobs\/?$/i, 'Recruiter Job Created'],
  [/^PATCH \/api\/recruiter-hub\/jobs\/[^/]+$/i, 'Recruiter Job Updated'],
  [/^POST \/api\/recruiter-hub\/jobs\/[^/]+\/archive$/i, 'Recruiter Job Archived'],
  [/^DELETE \/api\/recruiter-hub\/jobs\/[^/]+$/i, 'Recruiter Job Deleted'],
  [/^POST \/api\/recruiter-hub\/matches\/generate$/i, 'Candidate Matches Generated'],
  [/^PATCH \/api\/recruiter-hub\/matches\/[^/]+\/status$/i, 'Candidate Match Status Updated'],
  [/^POST \/api\/recruiter-hub\/shortlists\/?$/i, 'Candidate Shortlisted'],
  [/^PATCH \/api\/recruiter-hub\/shortlists\/[^/]+$/i, 'Shortlist Entry Updated'],
  [/^POST \/api\/recruiter-hub\/candidates\/[^/]+\/analyze$/i, 'Candidate Profile Analyzed'],
  [/^POST \/api\/recruiter-hub\/comparison$/i, 'Candidate Comparison Run'],
  [/^PATCH \/api\/recruiter-hub\/profile$/i, 'Recruiter Profile Updated'],
  [/^PUT \/api\/profile\/me$/i, 'Account Profile Updated'],
  [/^PUT \/api\/profile\/visibility$/i, 'Talent Pool Visibility Updated'],
  [/^PUT \/api\/profile\/career(\/active)?$/i, 'Career Preferences Updated'],
  [/^POST \/api\/profile\/avatar$/i, 'Profile Avatar Updated'],
  [/^PUT \/api\/public-profiles\/me$/i, 'Public Portfolio Updated'],
  [/^POST \/api\/github\/analyze(-save)?$/i, 'GitHub Profile Analyzed'],
  [/^POST \/api\/resume\/upload$/i, 'Resume Uploaded'],
  [/^POST \/api\/resume\/analyze$/i, 'Resume Analyzed'],
  [/^PUT \/api\/resume\/active$/i, 'Active Resume Switched'],
  [/^POST \/api\/analysis\/portfolio-score$/i, 'Portfolio Score Calculated'],
  [/^POST \/api\/skillgap\/skill-gap$/i, 'Skill Gap Analysis Run'],
  [/^POST \/api\/recommendations\/?$/i, 'Career Recommendations Generated'],
  [/^POST \/api\/interview-prep\/?$/i, 'Interview Prep Session Started'],
  [/^POST \/api\/interview-prep\/generate$/i, 'Interview Prep Questions Generated'],
  [/^POST \/api\/interview-prep\/ask-question$/i, 'Interview Prep Question Asked'],
  [/^POST \/api\/career-sprints\/generate-(ai-)?plan$/i, 'Career Sprint Plan Generated'],
  [/^POST \/api\/career-sprints\/generate-ai-tasks$/i, 'AI Sprint Tasks Generated'],
  [/^PUT \/api\/career-sprints\/preferences$/i, 'Career Sprint Preferences Updated'],
  [/^POST \/api\/career-sprints\/[^/]+\/import-scenario$/i, 'Scenario Imported to Career Sprint'],
  [/^POST \/api\/career-sprints\/[^/]+\/(ai-plans|tasks).*$/i, 'Career Sprint Task Created'],
  [/^PUT \/api\/career-sprints\/[^/]+\/tasks\/[^/]+$/i, 'Career Sprint Task Updated'],
  [/^POST \/api\/simulator\/create-sprint$/i, 'Sprint Created from Simulator'],
  [/^POST \/api\/simulator\/save$/i, 'Scenario Simulation Saved'],
  [/^POST \/api\/simulator\/what-if$/i, 'Scenario What-If Executed'],
  [/^POST \/api\/weekly-reports\/generate$/i, 'Weekly Report Generated'],
  [/^POST \/api\/weekly-reports\/[^/]+\/resend-email$/i, 'Weekly Report Email Resent'],
  [
    /^POST \/api\/integrations\/(manual\/connect|oauth\/callback|oauth\/start)$/i,
    'Integration Connected',
  ],
  [/^POST \/api\/integrations\/(ingest|sync-now)$/i, 'Integration Synced'],
  [/^DELETE \/api\/integrations\/connections\/.+$/i, 'Integration Disconnected'],
  [/^POST \/api\/news\/save$/i, 'News Article Saved'],
  [/^PATCH \/api\/news\/save\/[^/]+\/read$/i, 'Saved News Marked Read'],
  [/^DELETE \/api\/news\/save\/[^/]+$/i, 'Saved News Removed'],
  [/^POST \/api\/jobs\/hidden-access\/unlock$/i, 'Hidden Jobs Unlocked'],
  [/^POST \/api\/jobs\/hidden-access\/lock$/i, 'Hidden Jobs Locked'],
  [/^PUT \/api\/notifications\/read-all$/i, 'All Notifications Marked Read'],
  [/^PUT \/api\/notifications\/[^/]+\/read$/i, 'Notification Marked Read'],
  [/^DELETE \/api\/notifications\/[^/]+$/i, 'Notification Deleted'],
  [/^POST \/api\/support\/tickets$/i, 'Support Ticket Submitted'],
  [/^DELETE \/api\/support\/tickets\/[^/]+$/i, 'Support Ticket Deleted'],
];

const WORD_EXPANSIONS: Record<string, string> = {
  ai: 'AI',
  api: 'API',
  auth: 'Authentication',
  config: 'Configuration',
  cv: 'CV',
  dev: 'Developer',
  id: 'ID',
  mgr: 'Manager',
  org: 'Organization',
  orgs: 'Organizations',
  otp: 'OTP',
  pdf: 'PDF',
  perm: 'Permission',
  perms: 'Permissions',
  qa: 'QA',
  rec: 'Recruiter',
  skillgap: 'Skill Gap',
  sso: 'SSO',
  ui: 'UI',
  url: 'URL',
};

const METHOD_VERB: Record<string, string> = {
  POST: 'Created',
  PUT: 'Updated',
  PATCH: 'Updated',
  DELETE: 'Deleted',
  GET: 'Viewed',
};

function formatWords(text: string): string {
  return text
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((token) => {
      const lower = token.toLowerCase();
      if (WORD_EXPANSIONS[lower]) return WORD_EXPANSIONS[lower];
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function isOpaqueSegment(segment: string): boolean {
  const value = segment.trim();
  if (!value) return true;
  if (/^[a-f0-9]{16,}$/i.test(value)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value)) return true;
  if (/^not-an-id$/i.test(value)) return true;
  return false;
}

export function formatAuditActionLabel(
  action: unknown,
  options: { stripRecruiterPrefix?: boolean; emptyLabel?: string } = {},
): string {
  const raw = String(action || '').trim();
  if (!raw) return options.emptyLabel || 'Activity Event';

  const normalizedUpper = raw.toUpperCase();
  if (EXACT_ACTION_LABELS[normalizedUpper]) {
    if (options.stripRecruiterPrefix && normalizedUpper.startsWith('RECRUITER_')) {
      return EXACT_ACTION_LABELS[normalizedUpper].replace(/^Recruiter\s+/i, '');
    }
    return EXACT_ACTION_LABELS[normalizedUpper];
  }

  for (const [pattern, label] of ROUTE_ACTION_RULES) {
    if (pattern.test(raw)) {
      return label;
    }
  }

  const routeMatch = raw.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\/.*)$/i);
  if (routeMatch) {
    const method = routeMatch[1].toUpperCase();
    const path = routeMatch[2].split('?')[0];
    const segments = path
      .replace(/^\/api\/?/i, '')
      .split('/')
      .filter((seg) => !isOpaqueSegment(seg));

    if (segments.length === 0) {
      return `${METHOD_VERB[method] || 'API'} Request`;
    }

    const formattedSegments = segments.map((seg) => formatWords(seg));
    const verb = METHOD_VERB[method] || formatWords(method);
    const tail = formattedSegments[formattedSegments.length - 1];
    if (/^(Create|Update|Delete|Sync|Generate|Analyze|Upload|Resend|Switch)/i.test(tail)) {
      return formattedSegments.join(' · ');
    }
    return `${formattedSegments.join(' · ')} (${verb})`;
  }

  const normalizedEnum = options.stripRecruiterPrefix ? raw.replace(/^RECRUITER_/i, '') : raw;
  if (/^[A-Z0-9_]+$/.test(normalizedEnum)) {
    return formatWords(normalizedEnum);
  }

  return raw;
}
