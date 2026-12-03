const AuditLog = require('../../modules/admin/models/auditLog');

const toDeliveryStatus = (result) => {
  if (result?.sent) return 'delivered';
  if (result?.deliveryUncertain) return 'uncertain';
  if (result?.skipped) return 'skipped';
  if (result?.reason === 'No email provider configured.') return 'provider_not_configured';
  return 'failed';
};

const logEmailDeliveryAudit = async ({
  actor,
  organizationId,
  teamId,
  invitationId,
  role,
  provider,
  result,
  attemptType,
  attemptNumber
}) => {
  try {
    await AuditLog.create({
      actor: actor || null,
      organizationId: organizationId || null,
      teamId: teamId || null,
      action: 'EMAIL_INVITATION_DELIVERY',
      method: 'POST',
      route: '/api/tenant/organizations/:organizationId/invitations/email',
      before: {
        organizationId,
        teamId: teamId || null,
        invitationId,
        role,
        attemptType,
        attemptNumber
      },
      after: {
        provider: provider || null,
        deliveryStatus: toDeliveryStatus(result),
        sent: Boolean(result?.sent)
      },
      statusCode: result?.sent ? 200 : 502
    });
  } catch {
    console.error('Email delivery audit log failed.');
  }
};

module.exports = {
  logEmailDeliveryAudit
};
