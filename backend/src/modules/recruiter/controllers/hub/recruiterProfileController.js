const {
  getRecruiterProfile,
  updateRecruiterProfile
} = require('../../services/hub/recruiterProfileService');

const profileScope = (req) => ({
  recruiterId: req.user._id,
  organizationId: req.organizationId,
  sessionRevision: Number(req.user.sessionRevision || 0)
});

const getProfile = async (req, res) => {
  try {
    const profile = await getRecruiterProfile(profileScope(req));
    return res.status(200).json({ profile });
  } catch (error) {
    console.error('Recruiter hub profile error:', error.message);
    return res.status(error.statusCode || 500).json({
      message: error.message || 'Failed to load recruiter profile.',
      errors: error.errors || undefined
    });
  }
};

const patchProfile = async (req, res) => {
  try {
    const profile = await updateRecruiterProfile({
      ...profileScope(req),
      payload: req.body || {},
      route: req.originalUrl
    });

    req.recruiterAuditRecorded = true;
    return res.status(200).json({ profile });
  } catch (error) {
    console.error('Recruiter hub update profile error:', error.message);
    return res.status(error.statusCode || 500).json({
      message: error.message || 'Failed to update recruiter profile.',
      errors: error.errors || undefined
    });
  }
};

module.exports = {
  getProfile,
  patchProfile
};
