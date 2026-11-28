const Job = require('../../recruiter/models/Job');
const {
  createJob,
  updateJob,
  closeJob,
  deleteJob,
  listCandidates,
  listOrganizationJobsPage
} = require('../../recruiter/services/matching/matchingService');
const { rankCandidates } = require('../../recruiter/services/matching/aiRankingService');

const getAdminJobs = async (req, res) => {
  try {
    const result = await listOrganizationJobsPage({
      organizationId: req.organizationId,
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      stack: req.query.stack,
      status: req.query.status,
      employmentType: req.query.employmentType,
      location: req.query.location,
      sortBy: req.query.sortBy,
      sortOrder: req.query.sortOrder
    });

    return res.status(200).json(result);
  } catch (error) {
    if (error.code === 400) {
      return res.status(400).json({ message: error.message });
    }

    console.error('Admin jobs error:', error.message);
    return res.status(500).json({ message: 'Failed to load organization jobs.' });
  }
};

const updateAdminJob = async (req, res) => {
  try {
    const job = await updateJob({
      organizationId: req.organizationId,
      jobId: req.params.id,
      payload: req.body || {}
    });

    if (!job) {
      return res.status(404).json({ message: 'Job not found.' });
    }

    return res.status(200).json({ job });
  } catch (error) {
    if (error.code === 400) {
      return res.status(400).json({ message: error.message });
    }

    console.error('Admin update job error:', error.message);
    return res.status(500).json({ message: 'Failed to update organization job.' });
  }
};

const closeAdminJob = async (req, res) => {
  try {
    const job = await closeJob({
      organizationId: req.organizationId,
      jobId: req.params.id
    });

    if (!job) {
      return res.status(404).json({ message: 'Job not found.' });
    }

    return res.status(200).json({ job });
  } catch (error) {
    if (error.code === 400) {
      return res.status(400).json({ message: error.message });
    }

    console.error('Admin close job error:', error.message);
    return res.status(500).json({ message: 'Failed to close organization job.' });
  }
};

const deleteAdminJob = async (req, res) => {
  try {
    const deleted = await deleteJob({
      organizationId: req.organizationId,
      jobId: req.params.id
    });

    if (!deleted) {
      return res.status(404).json({ message: 'Job not found.' });
    }

    return res.status(200).json({ message: 'Job deleted successfully.' });
  } catch (error) {
    if (error.code === 400) {
      return res.status(400).json({ message: error.message });
    }

    console.error('Admin delete job error:', error.message);
    return res.status(500).json({ message: 'Failed to delete organization job.' });
  }
};

const createAdminJob = async (req, res) => {
  try {
    const payload = req.body || {};

    if (
      typeof payload.title !== 'string' ||
      !payload.title.trim() ||
      typeof payload.description !== 'string' ||
      !payload.description.trim()
    ) {
      return res.status(400).json({ message: 'title and description are required.' });
    }

    const job = await createJob({
      recruiterId: req.user._id,
      organizationId: req.organizationId,
      payload
    });

    return res.status(201).json({ job });
  } catch (error) {
    const status = error.statusCode || error.status || error.code;
    if ([400, 403, 404, 409].includes(status)) {
      return res.status(status).json({ message: error.message });
    }
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ message: 'Invalid organization job.' });
    }

    console.error('Admin create job error:', error.message);
    return res.status(500).json({ message: 'Failed to create organization job.' });
  }
};

const aiRankCandidates = async (req, res) => {
  try {
    const { jobId, candidates: inlineCandidates = [], candidateIds = [] } = req.body || {};

    if (
      typeof jobId !== 'string' ||
      !/^[a-f0-9]{24}$/i.test(jobId) ||
      !Array.isArray(inlineCandidates) ||
      inlineCandidates.length > 500 ||
      inlineCandidates.some(
        (candidate) => !candidate || typeof candidate !== 'object' || Array.isArray(candidate)
      ) ||
      !Array.isArray(candidateIds) ||
      candidateIds.length > 500 ||
      candidateIds.some((id) => typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id))
    ) {
      return res.status(400).json({ message: 'Invalid job or candidate selection.' });
    }

    const job = await Job.findOne({ _id: jobId, organizationId: req.organizationId }).lean();
    if (!job) {
      return res.status(404).json({ message: 'Job not found in this organization.' });
    }

    let candidates = Array.isArray(inlineCandidates) ? inlineCandidates : [];
    if (!candidates.length) {
      const visibleCandidates = await listCandidates({
        organizationId: req.organizationId,
        stack: String(job.stack || '').trim(),
        limit: 500
      });

      if (Array.isArray(candidateIds) && candidateIds.length) {
        const selected = new Set(candidateIds.map((id) => String(id).trim()).filter(Boolean));
        candidates = visibleCandidates.filter((candidate) => {
          const candidateId = String(candidate.id || '').trim();
          const userId = String(candidate.userId || '').trim();
          return selected.has(candidateId) || selected.has(userId);
        });
      } else {
        candidates = visibleCandidates;
      }
    }

    const ranked = rankCandidates({ job, candidates });
    return res.status(200).json({
      job,
      ...ranked
    });
  } catch (error) {
    console.error('Admin AI rank error:', error.message);
    return res.status(500).json({ message: 'Failed to rank candidates.' });
  }
};

module.exports = {
  getAdminJobs,
  createAdminJob,
  updateAdminJob,
  closeAdminJob,
  deleteAdminJob,
  aiRankCandidates
};
