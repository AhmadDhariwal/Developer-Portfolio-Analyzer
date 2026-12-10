// Windows does not deliver POSIX signals to detached Node children. Exercise the
// registered handlers through IPC there. Unix runners send actual OS signals.
const { randomUUID } = require('node:crypto');

require('dotenv').config = () => ({ parsed: {} });
const emailMode = process.env.P02_EMAIL_LIFECYCLE === 'true';
let releaseDelivery;
if (emailMode) {
  const delivery = new Promise((resolve) => {
    releaseDelivery = resolve;
  });
  const provider = require('../../core/messaging/invitationEmailService');
  provider.getEmailProviderStatus = () => ({ configured: true, provider: 'fixture' });
  provider.sendInvitationEmail = () => {
    process.send({ phase: 'delivery-started' });
    return delivery;
  };
  require('../../modules/jobs/services/jobService').refreshJobCache = async () => ({
    skipped: true
  });
}
process.on('message', async ({ signal, op }) => {
  if (op === 'expire-settings') {
    const settings = require('../../modules/super-admin/services/platformSettingsService');
    settings.stopSettingsSynchronization();
    await settings.getSettings();
    const now = Date.now;
    Date.now = () => now() + 31000;
    process.send({ phase: 'settings-expired' });
    return;
  }
  if (op === 'enqueue' && emailMode) {
    const mongoose = require('mongoose');
    const jobs = require('../../core/messaging/emailRetryQueueService');
    const model = require('../../core/messaging/models/emailDeliveryJob');
    const Organization = require('../../modules/admin/models/organization');
    const Invitation = require('../../modules/admin/models/invitation');
    const User = require('../../modules/auth/models/user');
    const key = randomUUID();
    await Promise.all([Organization, Invitation, User, model].map((entry) => entry.init()));
    const job = await mongoose.connection.transaction(async (session) => {
      const organizationId = new mongoose.Types.ObjectId();
      const inviterId = new mongoose.Types.ObjectId();
      await User.collection.insertOne(
        {
          _id: inviterId,
          name: 'Invitation fixture owner',
          email: `${key}-owner@example.test`,
          role: 'admin',
          isActive: true,
          organizationId
        },
        { session }
      );
      await Organization.create(
        [
          {
            _id: organizationId,
            name: 'Invitation fixture',
            slug: key,
            ownerId: inviterId,
            createdBy: inviterId
          }
        ],
        { session }
      );
      const [invitation] = await Invitation.create(
        [
          {
            organizationId,
            email: `${key}-invite@example.test`,
            role: 'member',
            invitedBy: inviterId,
            token: randomUUID(),
            expiresAt: new Date(Date.now() + 3600000)
          }
        ],
        { session }
      );
      return jobs.persistInvitationDelivery({ invitation, actorId: inviterId, session });
    });
    process.send({
      phase: 'queued',
      jobId: String(job._id),
      invitationId: String(job.invitationId)
    });
    return;
  }
  if (op === 'release' && emailMode) {
    releaseDelivery({ sent: true, provider: 'fixture' });
    process.disconnect();
    return;
  }
  if (op === 'disconnect') {
    process.disconnect();
    return;
  }
  if (process.platform !== 'win32' || !['SIGTERM', 'SIGINT'].includes(signal)) return;
  process.emit(signal);
  process.emit(signal);
  if (!emailMode) process.disconnect();
});
require('../../../index.js');
