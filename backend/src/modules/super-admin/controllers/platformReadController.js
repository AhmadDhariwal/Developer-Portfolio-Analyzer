const Organization = require('../../admin/models/organization');
const Team = require('../../admin/models/team');
const User = require('../../auth/models/user');
const Membership = require('../../admin/models/membership');
const Job = require('../../recruiter/models/Job');
const AuditLog = require('../../admin/models/auditLog');
const dto = require('../dto/platformResponses');

const detailPageSize = 10;

async function directoryPage(model, filter, projection, page = 1) {
  page = Number(page);
  const [records, total] = await Promise.all([
    model
      .find(filter)
      .select(projection)
      .sort({ name: 1, _id: 1 })
      .skip((page - 1) * detailPageSize)
      .limit(detailPageSize)
      .lean(),
    model.countDocuments(filter)
  ]);
  return {
    records,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / detailPageSize))
  };
}

const getOrganizationDetail = async (req, res) => {
  try {
    const organization = await Organization.findById(req.params.id)
      .select('_id name slug description industry isSuspended createdAt ownerId')
      .populate('ownerId', 'name')
      .lean();
    if (!organization) return res.status(404).json({ message: 'Organization not found.' });

    const scope = { organizationId: organization._id };
    const { teamsPage, adminsPage, recruitersPage } = req.query;
    const [teams, admins, recruiters, openJobs] = await Promise.all([
      directoryPage(Team, scope, '_id name isActive', teamsPage),
      directoryPage(User, { ...scope, role: 'admin' }, '_id name isActive', adminsPage),
      directoryPage(User, { ...scope, role: 'recruiter' }, '_id name isActive', recruitersPage),
      Job.countDocuments({ ...scope, status: 'open' })
    ]);
    const memberships = await Membership.find({
      organizationId: organization._id,
      teamId: null,
      userId: { $in: [...admins.records, ...recruiters.records].map(({ _id }) => _id) }
    })
      .select('userId status')
      .lean();
    const directMemberships = new Map(memberships.map((record) => [String(record.userId), record]));
    const mapDirectory = ({ records, ...pagination }, includeMembership = false) => ({
      ...pagination,
      records: records.map(({ _id, name, isActive }) => ({
        _id: String(_id),
        name,
        isActive: isActive !== false,
        ...(includeMembership
          ? {
              hasDirectOrganizationMembership: directMemberships.has(String(_id)),
              directOrganizationMembershipStatus: directMemberships.get(String(_id))?.status ?? null
            }
          : {})
      }))
    });
    return res.json({
      organization: {
        ...dto.organization(organization),
        description: organization.description ?? '',
        industry: organization.industry ?? ''
      },
      teams: mapDirectory(teams),
      admins: mapDirectory(admins, true),
      recruiters: mapDirectory(recruiters, true),
      statistics: { openJobs }
    });
  } catch (_error) {
    return res.status(500).json({ message: 'Failed to load organization details.' });
  }
};

const { platformEvents } = require('../../../core/observability/platformAuditEvents');
const { getPlatformCapacitySnapshot } = require('../services/platformCapacityService');
const { getPlatformSecuritySummary } = require('../services/platformSecuritySummaryService');
const { getPlatformSystemHealth } = require('../services/platformHealthService');

const getPlatformCapacity = async (req, res) => {
  try {
    const payload = await getPlatformCapacitySnapshot(req.query);
    return res.json(payload);
  } catch (_error) {
    return res.status(500).json({ message: 'Failed to load platform capacity metrics.' });
  }
};

const getPlatformSecurity = async (req, res) => {
  try {
    const payload = await getPlatformSecuritySummary(req.query);
    return res.json(payload);
  } catch (_error) {
    return res.status(500).json({ message: 'Failed to load platform security summary.' });
  }
};

const getPlatformHealth = async (_req, res) => {
  try {
    const payload = await getPlatformSystemHealth();
    return res.json(payload);
  } catch (_error) {
    return res.status(500).json({ message: 'Failed to load platform system health.' });
  }
};

const getPlatformActivityLogs = async (req, res) => {
  try {
    const { method, outcome, dateFrom, dateTo } = req.query;
    const page = Number(req.query.page ?? 1);
    const limit = Number(req.query.limit ?? 20);
    const events = platformEvents.filter((event) => !method || event.method === method);
    const filter = {
      deleted: { $ne: true },
      $or: [
        {
          organizationId: null,
          teamId: null,
          $or: events.map(({ method, route }) => ({ method, route }))
        },
        ...events
          .filter((event) => event.action)
          .map(({ action, method, route }) => ({ action, method, route }))
      ]
    };
    if (outcome) filter.statusCode = outcome === 'success' ? { $lt: 400 } : { $gte: 400 };
    if (dateFrom || dateTo) {
      filter.timestamp = {};
      if (dateFrom) filter.timestamp.$gte = new Date(dateFrom);
      if (dateTo) {
        if (dateTo.length === 10) filter.timestamp.$lt = new Date(Date.parse(dateTo) + 86400000);
        else filter.timestamp.$lte = new Date(dateTo);
      }
    }
    const [records, total] = await Promise.all([
      AuditLog.find(filter)
        .select('_id method route statusCode timestamp')
        .sort({ timestamp: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      AuditLog.countDocuments(filter)
    ]);
    return res.json({
      logs: records.map(({ _id, method, route, statusCode, timestamp }) => ({
        _id: String(_id),
        action: events.find((event) => event.method === method && event.route.test(route)).label,
        method,
        statusCode,
        timestamp
      })),
      page,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    });
  } catch (_error) {
    return res.status(500).json({ message: 'Failed to load platform activity logs.' });
  }
};

module.exports = {
  getOrganizationDetail,
  getPlatformActivityLogs,
  getPlatformCapacity,
  getPlatformSecurity,
  getPlatformHealth
};
