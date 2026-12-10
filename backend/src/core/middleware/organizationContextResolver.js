const User = require('../../modules/auth/models/user');
const Membership = require('../../modules/admin/models/membership');
const Organization = require('../../modules/admin/models/organization');
const { normalizeUserRole } = require('./authmiddleware');

const isOrganizationId = (value) => /^[0-9a-f]{24}$/i.test(value);
const invalid = (reason) => ({ status: 'invalid', reason });
const absent = { status: 'absent' };
const suspended = { status: 'suspended' };

// The transaction callers provide an account read in their own session.
// A candidate from ownership or a team never bypasses a non-active direct row.
async function checkOrganization(actor, organization, role, source, membershipRole, session) {
  if (!organization) return invalid('dangling_organization');
  if (organization.isSuspended === true) return suspended;
  let directMembership;
  if (role === 'admin' || role === 'recruiter') {
    directMembership = await Membership.findOne({
      userId: actor._id,
      organizationId: organization._id,
      teamId: null
    })
      .select('status role')
      .session(session)
      .lean();
    if (directMembership && directMembership.status !== 'active')
      return invalid('non_active_direct_membership');
    if (role === 'admin') membershipRole = directMembership?.role || null;
  }
  return {
    status: 'valid',
    source,
    directMembership,
    context: { organizationId: String(organization._id), role, membershipRole }
  };
}

// A diagnostic must not select a different grant or turn an accepted selection
// into a denial when the extra read is unavailable.
async function noteConflict(result, enabled, exists) {
  if (enabled && result.context && (await exists().catch(() => false)))
    return { ...result, status: 'ambiguous', reason: 'competing_fallback_references' };
  return result;
}

async function resolveAccountTenant(actor, { session = null, diagnose = false } = {}) {
  if (!actor?._id || actor.isActive === false) return absent;
  const role = normalizeUserRole(actor.role);
  const accountOrgId = String(actor.organizationId || '').trim();
  let accountIssue;
  if (isOrganizationId(accountOrgId)) {
    const organization = await Organization.findById(accountOrgId)
      .select('isSuspended')
      .session(session)
      .lean();
    if (organization)
      return checkOrganization(actor, organization, role, 'affiliation', null, session);
    accountIssue = 'dangling_affiliation';
  } else if (accountOrgId) {
    accountIssue = 'malformed_affiliation';
  }

  let result;
  const ownerFilter = { ownerId: actor._id, isSuspended: { $ne: true } };
  const owned =
    role === 'admin' &&
    (await Organization.findOne(ownerFilter).select('isSuspended').session(session).lean());
  if (owned) {
    result = await checkOrganization(actor, owned, role, 'owner', null, session);
    result = await noteConflict(result, diagnose, () =>
      Organization.exists({ ...ownerFilter, _id: { $ne: owned._id } })
    );
  } else {
    const filter = {
      userId: actor._id,
      status: 'active',
      ...(role === 'admin' && { teamId: null, role: 'admin' })
    };
    const membership = await Membership.findOne(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .select('organizationId role teamId')
      .session(session)
      .lean();
    if (!membership) {
      result = accountIssue ? invalid(accountIssue) : absent;
    } else if (!isOrganizationId(String(membership.organizationId))) {
      result = invalid('malformed_membership');
    } else {
      const organization = await Organization.findById(membership.organizationId)
        .select('isSuspended')
        .session(session)
        .lean();
      result = await checkOrganization(
        actor,
        organization,
        role,
        'membership',
        String(membership.role || 'member'),
        session
      );
      if (result.context) result.selectedMembership = membership;
      result = await noteConflict(result, diagnose, () =>
        Membership.exists({ ...filter, organizationId: { $ne: membership.organizationId } })
      );
    }
  }
  return accountIssue ? { ...result, accountIssue } : result;
}

async function resolveTenant(userId) {
  if (!userId) return absent;
  const actor = await User.findById(userId).select('organizationId role isActive').lean();
  return resolveAccountTenant(actor, { diagnose: true });
}

async function hasRecruiterMembershipFallback(actor, organizationId, session) {
  if (actor?.role !== 'recruiter') return false;
  const { context, source } = await resolveAccountTenant(actor, { session });
  return source === 'membership' && context.organizationId === String(organizationId);
}

module.exports = { resolveTenant, resolveAccountTenant, hasRecruiterMembershipFallback };
