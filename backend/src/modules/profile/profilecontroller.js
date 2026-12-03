const notificationPersistence = require('../notifications/services/notificationPersistenceService');
const developerContext = require('../../core/developer-context/developerContextService');
const User = require('../auth/models/user');
const Analysis = require('../skill-gap/models/analysis');
const ResumeFile = require('../resume/models/resumeFile');
const ResumeAnalysis = require('../resume/models/resumeAnalysis');
const bcrypt = require('bcryptjs');
const platformSettingsService = require('../super-admin/services/platformSettingsService');
const { invalidateNewsSignalCache } = require('../news/services/newsService');
const { invalidatePublicProfileCacheForUser } = require('../public-portfolio/services/publicProfileService');
const { invalidateDashboardSummaryCache } = require('../dashboard/dashboardcontroller');
const { validatePasswordAgainstPolicy } = require('../auth/utils/passwordPolicy');

const VALID_TIMELINES = ['Immediately', '1-3 months', '3-6 months', '6+ months', ''];
const VALID_LEARNING_PREFERENCES = [
  'Project-based',
  'Reading',
  'Video courses',
  'Mentorship',
  'Mixed',
  ''
];

const sanitizeText = (value, maxLength = 240) =>
  String(value || '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);

const profileTimingEnabled = () =>
  String(process.env.PROFILE_TIMING || '') === '1' &&
  String(process.env.NODE_ENV || '').toLowerCase() !== 'production';
const elapsedMs = (startedAt) => Math.round((performance.now() - startedAt) * 100) / 100;

const readFreshDeveloperSettings = async () => {
  if (typeof platformSettingsService.getSettings === 'function') {
    const settings = await platformSettingsService.getSettings({ forceRefresh: true });
    if (settings?.developer) return settings.developer;
  }
  return typeof platformSettingsService.getDeveloperSettingsSync === 'function'
    ? platformSettingsService.getDeveloperSettingsSync() || {}
    : {};
};

const buildProfileHash = developerContext.buildProfileHash;

const invalidateProfileDependentRuntimeCaches = (userId) => {
  invalidateNewsSignalCache(userId);
  invalidateDashboardSummaryCache(userId);
};

// ─── Helper: format member-since date ─────────────────────────────────────
const formatMemberSince = (date) => {
  if (!date) return 'N/A';
  return new Date(date).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
};

const resolveAvatarForResponse = (req, avatarValue) => {
  const raw = String(avatarValue || '').trim();
  if (!raw) return '';
  if (/^data:/i.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) return raw;

  if (raw.startsWith('/uploads/')) {
    return `${String(process.env.PUBLIC_API_ORIGIN || '').replace(/\/+$/, '')}${raw}`;
  }

  if (raw.startsWith('uploads/')) {
    return `${String(process.env.PUBLIC_API_ORIGIN || '').replace(/\/+$/, '')}/${raw}`;
  }

  return raw;
};

const isRecruiterProfileComplete = (user) => {
  if (String(user?.role || '').toLowerCase() !== 'recruiter') {
    return true;
  }

  const hasName = Boolean(String(user?.name || '').trim());
  const hasPhone = Boolean(String(user?.phoneNumber || '').trim());
  const hasProfessionalLink = Boolean(
    String(user?.linkedin || '').trim() || String(user?.githubUsername || '').trim()
  );
  const hasBasicInfo = Boolean(
    String(user?.jobTitle || '').trim() || String(user?.bio || '').trim()
  );

  return hasName && hasPhone && hasProfessionalLink && hasBasicInfo;
};

const computeDeveloperProfileCompletion = (user) => {
  const fields = [
    user?.name,
    developerContext.resolveGithubUsername(user),
    user?.jobTitle,
    user?.location,
    user?.bio,
    user?.linkedin || user?.website,
    developerContext.resolveCareerStack(user),
    developerContext.resolveExperienceLevel(user)
  ];
  const completed = fields.filter((value) => String(value || '').trim().length > 0).length;
  return Math.round((completed / fields.length) * 100);
};
const VALID_CAREER_STACKS = ['Frontend', 'Backend', 'Full Stack', 'AI/ML'];
const VALID_EXPERIENCE_LEVELS = [
  'Student',
  'Intern',
  '0-1 years',
  '1-2 years',
  '2-3 years',
  '3-5 years',
  '5+ years'
];
const VALID_CAREER_GOALS = [
  'Get first job',
  'Improve portfolio',
  'Prepare for interviews',
  'Switch tech stack',
  ''
];
const GITHUB_USERNAME_PATTERN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

const sanitizeGithubUsername = (value) => sanitizeText(value).replace(/^@+/, '');

// @desc  Get logged-in user profile + account stats
// @route GET /api/profile/me
// @access Private
const getProfile = async (req, res) => {
  try {
    const timings = {};
    const requestStartedAt = performance.now();
    const measure = async (name, query) => {
      const startedAt = performance.now();
      const result = await query;
      if (profileTimingEnabled()) timings[name] = elapsedMs(startedAt);
      return result;
    };
    const user = await measure('userQuery', User.findById(req.user._id).select('-password'));
    if (!user) return res.status(404).json({ message: 'User not found.' });

    const activeGithubUsername = developerContext.resolveGithubUsername(user);

    const [defaultResumeFile, activeResumeFile] = await Promise.all([
      user.defaultResumeFileId
        ? measure(
            'defaultResumeQuery',
            ResumeFile.findOne({ _id: user.defaultResumeFileId, userId: user._id })
              .select('_id fileName uploadDate isAnalyzed')
              .lean()
          )
        : null,
      measure(
        'activeResumeQuery',
        developerContext.resolveResumeFile(user._id, user, { ResumeFile })
      )
    ]);
    const resolvedActiveResumeFile = activeResumeFile;

    // Pull stats from latest analyses
    const [analysis, latestResumeAnalysis] = await Promise.all([
      measure(
        'analysisQuery',
        Analysis.findOne({ userId: req.user._id })
          .sort({ updatedAt: -1 })
          .select('githubScore githubStats.repos languageDistribution')
          .lean()
      ),
      measure(
        'resumeAnalysisQuery',
        developerContext.resolveResumeAnalysis(req.user._id, user, {
          ResumeFile,
          ResumeAnalysis,
          resolvedResumeFile: resolvedActiveResumeFile
        })
      )
    ]);

    const scoreAggregationStartedAt = performance.now();
    const githubScore = Number(analysis?.githubScore || 0);
    const resumeScore = latestResumeAnalysis
      ? Math.round(
          (Number(latestResumeAnalysis.atsScore || 0) +
            Number(latestResumeAnalysis.keywordDensity || 0) +
            Number(latestResumeAnalysis.formatScore || 0) +
            Number(latestResumeAnalysis.contentQuality || 0)) /
            4
        )
      : 0;

    const scoreInputs = [githubScore, resumeScore].filter((s) => Number.isFinite(s) && s > 0);
    const developerScore = scoreInputs.length
      ? Math.round(scoreInputs.reduce((sum, v) => sum + v, 0) / scoreInputs.length)
      : 0;

    const resumeSkills = latestResumeAnalysis?.skills
      ? latestResumeAnalysis.skills instanceof Map
        ? Array.from(latestResumeAnalysis.skills.values()).flat()
        : Object.values(latestResumeAnalysis.skills).flat()
      : [];

    const githubSkills = analysis?.languageDistribution
      ? Object.keys(
          analysis.languageDistribution instanceof Map
            ? Object.fromEntries(analysis.languageDistribution)
            : analysis.languageDistribution
        )
      : [];

    const skillsDetected = new Set(
      [...resumeSkills, ...githubSkills]
        .map((s) =>
          String(s || '')
            .trim()
            .toLowerCase()
        )
        .filter(Boolean)
    ).size;

    const stats = {
      developerScore,
      reposAnalyzed: analysis?.githubStats?.repos ?? 0,
      skillsDetected,
      memberSince: formatMemberSince(user.createdAt)
    };
    if (profileTimingEnabled()) timings.scoreAggregation = elapsedMs(scoreAggregationStartedAt);

    const profileResponse = {
      _id: user._id,
      name: user.name,
      email: user.email,
      phoneNumber: user.phoneNumber || '',
      countryCode: user.countryCode || '',
      githubUsername: user.githubUsername,
      activeGithubUsername,
      avatar: resolveAvatarForResponse(req, user.avatar),
      jobTitle: user.jobTitle || '',
      location: user.location || '',
      bio: user.bio || '',
      website: user.website || '',
      twitter: user.twitter || '',
      linkedin: user.linkedin || '',
      isPublic: Boolean(user.isPublic),
      role: user.role || 'developer',
      notifications: user.notifications || {
        weeklyScoreReport: true,
        skillTrendAlerts: true,
        newRecommendations: false,
        jobMatchAlerts: true
      },
      careerStack: user.careerStack || 'Full Stack',
      experienceLevel: user.experienceLevel || 'Student',
      activeCareerStack: developerContext.resolveCareerStack(user) || 'Full Stack',
      activeExperienceLevel: developerContext.resolveExperienceLevel(user) || 'Student',
      careerGoal: user.careerGoal || '',
      targetTimeline: user.targetTimeline || '',
      learningPreference: user.learningPreference || '',
      profileHash: buildProfileHash(user),
      careerProfileSetAt: user.careerProfileSetAt || null,
      isConfigured: !!user.careerProfileSetAt,
      profileCompleted: isRecruiterProfileComplete(user),
      defaultResume: defaultResumeFile
        ? {
            fileId: defaultResumeFile._id,
            fileName: defaultResumeFile.fileName,
            uploadDate: defaultResumeFile.uploadDate,
            isAnalyzed: defaultResumeFile.isAnalyzed
          }
        : null,
      activeResume: resolvedActiveResumeFile
        ? {
            fileId: resolvedActiveResumeFile._id,
            fileName: resolvedActiveResumeFile.fileName,
            uploadDate: resolvedActiveResumeFile.uploadDate,
            isAnalyzed: resolvedActiveResumeFile.isAnalyzed
          }
        : null,
      stats
    };

    if (profileTimingEnabled()) {
      const serializationStartedAt = performance.now();
      const serializedResponse = JSON.stringify(profileResponse);
      timings.responseSerialization = elapsedMs(serializationStartedAt);
      timings.total = elapsedMs(requestStartedAt);
      res.set('X-Profile-Timing', JSON.stringify(timings));
      return res.type('application/json').send(serializedResponse);
    }

    return res.json(profileResponse);
  } catch (error) {
    console.error('Profile GET error:', error.message);
    res.status(500).json({ message: 'Server error fetching profile.' });
  }
};

// @desc  Update profile fields + notification preferences
// @route PUT /api/profile/me
// @access Private
const updateProfile = async (req, res) => {
  try {
    const {
      name,
      githubUsername,
      defaultResumeFileId,
      jobTitle,
      location,
      bio,
      website,
      twitter,
      linkedin,
      phoneNumber,
      notifications,
      targetTimeline,
      learningPreference
    } = req.body;

    const textFields = [
      'name',
      'githubUsername',
      'jobTitle',
      'location',
      'bio',
      'website',
      'twitter',
      'linkedin',
      'phoneNumber',
      'targetTimeline',
      'learningPreference'
    ];
    if (textFields.some((key) => req.body[key] !== undefined && typeof req.body[key] !== 'string'))
      return res.status(400).json({ message: 'Profile fields must be strings.' });
    if (defaultResumeFileId && !require('mongoose').isObjectIdOrHexString(defaultResumeFileId))
      return res.status(400).json({ message: 'Selected default resume file is invalid.' });
    for (const [field, value] of [
      ['website', website],
      ['linkedin', linkedin]
    ]) {
      if (!value) continue;
      try {
        const normalized = /^[a-z][a-z0-9+.-]*:/i.test(value)
          ? value
          : field === 'linkedin' && /^in\//i.test(value)
            ? `https://linkedin.com/${value}`
            : `https://${value}`;
        const url = new URL(normalized);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
          throw Error();
      } catch {
        return res
          .status(400)
          .json({ message: 'Website and LinkedIn must be valid HTTP(S) URLs.' });
      }
    }
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });
    const previousProfileHash = buildProfileHash(user);
    const developerSettings = await readFreshDeveloperSettings();

    let hasChanges = false;

    if (name !== undefined) {
      const normalizedName = sanitizeText(name);
      if (!normalizedName) {
        return res.status(400).json({ message: 'Full name is required.' });
      }
      if (normalizedName !== user.name) {
        user.name = normalizedName;
        hasChanges = true;
      }
    }

    if (githubUsername !== undefined) {
      const normalizedGithub = sanitizeGithubUsername(githubUsername);
      if (
        !normalizedGithub &&
        user.role !== 'recruiter' &&
        developerSettings.githubRequirement !== false
      ) {
        return res.status(400).json({ message: 'GitHub username cannot be empty.' });
      }
      if (normalizedGithub && !GITHUB_USERNAME_PATTERN.test(normalizedGithub)) {
        return res.status(400).json({ message: 'Invalid GitHub username.' });
      }
      if (normalizedGithub !== user.githubUsername) {
        user.githubUsername = normalizedGithub;
        user.activeGithubUsername = normalizedGithub;
        user.lastSearchedGithub = '';
        hasChanges = true;
      }
    }

    if (defaultResumeFileId !== undefined) {
      if (!defaultResumeFileId) {
        if (user.defaultResumeFileId || user.activeResumeFileId) {
          user.defaultResumeFileId = null;
          user.activeResumeFileId = null;
          hasChanges = true;
        }
      } else {
        const resumeFile = await ResumeFile.findOne({
          _id: defaultResumeFileId,
          userId: user._id
        });
        if (!resumeFile) {
          return res.status(400).json({ message: 'Selected default resume file is invalid.' });
        }
        if (String(user.defaultResumeFileId || '') !== String(resumeFile._id)) {
          user.defaultResumeFileId = resumeFile._id;
          user.activeResumeFileId = resumeFile._id;
          hasChanges = true;
        }
      }
    }
    if (jobTitle !== undefined && jobTitle !== user.jobTitle) {
      user.jobTitle = sanitizeText(jobTitle, 120);
      hasChanges = true;
    }
    if (location !== undefined && location !== user.location) {
      user.location = sanitizeText(location, 120);
      hasChanges = true;
    }
    if (bio !== undefined && bio !== user.bio) {
      user.bio = sanitizeText(bio, 600);
      hasChanges = true;
    }
    if (website !== undefined && website !== user.website) {
      user.website = sanitizeText(website, 180);
      hasChanges = true;
    }
    if (twitter !== undefined && twitter !== user.twitter) {
      user.twitter = sanitizeText(twitter, 80);
      hasChanges = true;
    }
    if (linkedin !== undefined && linkedin !== user.linkedin) {
      user.linkedin = sanitizeText(linkedin, 180);
      hasChanges = true;
    }
    if (phoneNumber !== undefined && phoneNumber !== user.phoneNumber) {
      user.phoneNumber = sanitizeText(phoneNumber, 40);
      hasChanges = true;
    }
    if (targetTimeline !== undefined) {
      const normalizedTimeline = sanitizeText(targetTimeline, 40);
      if (!VALID_TIMELINES.includes(normalizedTimeline)) {
        return res.status(400).json({ message: 'Invalid targetTimeline.' });
      }
      if (normalizedTimeline !== user.targetTimeline) {
        user.targetTimeline = normalizedTimeline;
        hasChanges = true;
      }
    }
    if (learningPreference !== undefined) {
      const normalizedPreference = sanitizeText(learningPreference, 40);
      if (!VALID_LEARNING_PREFERENCES.includes(normalizedPreference)) {
        return res.status(400).json({ message: 'Invalid learningPreference.' });
      }
      if (normalizedPreference !== user.learningPreference) {
        user.learningPreference = normalizedPreference;
        hasChanges = true;
      }
    }

    if (notifications !== undefined) {
      const notificationKeys = [
        'weeklyScoreReport',
        'skillTrendAlerts',
        'newRecommendations',
        'jobMatchAlerts'
      ];
      if (
        !notifications ||
        typeof notifications !== 'object' ||
        Array.isArray(notifications) ||
        Object.entries(notifications).some(
          ([key, value]) => !notificationKeys.includes(key) || typeof value !== 'boolean'
        )
      ) {
        return res.status(400).json({ message: 'Invalid notification preferences.' });
      }
      for (const [key, value] of Object.entries(notifications)) {
        if (value !== user.notifications?.[key]) {
          user.set(`notifications.${key}`, value);
          hasChanges = true;
        }
      }
    }

    if (!hasChanges) {
      return res.json({ message: 'No changes detected.' });
    }

    const updated = await notificationPersistence.commit(
      user._id,
      (session) => user.save({ session }),
      {
        type: 'profile_update',
        title: 'Profile Updated',
        message: 'Your profile settings were updated successfully.',
        dedupeKey: `profile_update:${require('node:crypto')
          .createHash('sha256')
          .update(
            JSON.stringify(Object.entries(req.body || {}).sort(([a], [b]) => a.localeCompare(b)))
          )
          .digest('hex')}`,
        dedupeWindowHours: 1 / 60
      },
      Number(req.user.sessionRevision || 0)
    );
    const nextProfileHash = buildProfileHash(updated);
    if (previousProfileHash !== nextProfileHash) {
      invalidateProfileDependentRuntimeCaches(updated._id);
    }

    const [defaultResume, activeResume] = await Promise.all([
      updated.defaultResumeFileId
        ? ResumeFile.findOne({ _id: updated.defaultResumeFileId, userId: updated._id }).lean()
        : null,
      developerContext.resolveResumeFile(updated._id, updated, { ResumeFile })
    ]);

    res.json({
      _id: updated._id,
      name: updated.name,
      email: updated.email,
      phoneNumber: updated.phoneNumber || '',
      countryCode: updated.countryCode || '',
      githubUsername: updated.githubUsername,
      activeGithubUsername: developerContext.resolveGithubUsername(updated),
      defaultResume: defaultResume
        ? {
            fileId: defaultResume._id,
            fileName: defaultResume.fileName,
            uploadDate: defaultResume.uploadDate,
            isAnalyzed: defaultResume.isAnalyzed
          }
        : null,
      activeResume: activeResume
        ? {
            fileId: activeResume._id,
            fileName: activeResume.fileName,
            uploadDate: activeResume.uploadDate,
            isAnalyzed: activeResume.isAnalyzed
          }
        : null,
      jobTitle: updated.jobTitle,
      location: updated.location,
      bio: updated.bio,
      website: updated.website,
      twitter: updated.twitter,
      linkedin: updated.linkedin,
      careerStack: updated.careerStack || 'Full Stack',
      experienceLevel: updated.experienceLevel || 'Student',
      activeCareerStack: developerContext.resolveCareerStack(updated) || 'Full Stack',
      activeExperienceLevel: developerContext.resolveExperienceLevel(updated) || 'Student',
      careerGoal: updated.careerGoal || '',
      targetTimeline: updated.targetTimeline || '',
      learningPreference: updated.learningPreference || '',
      profileHash: nextProfileHash,
      profileCompleted: isRecruiterProfileComplete(updated),
      notifications: updated.notifications
    });
  } catch (error) {
    console.error('Profile PUT error:', error.message);
    res.status(500).json({ message: 'Server error updating profile.' });
  }
};

// @desc  Change password
// @route PUT /api/profile/password
// @access Private
const updatePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (
      typeof currentPassword !== 'string' ||
      typeof newPassword !== 'string' ||
      !currentPassword ||
      !newPassword ||
      Buffer.byteLength(currentPassword) > 72 ||
      Buffer.byteLength(newPassword) > 72
    ) {
      return res.status(400).json({ message: 'Both current and new passwords are required.' });
    }
    const passwordPolicy = validatePasswordAgainstPolicy(newPassword);
    if (!passwordPolicy.valid) {
      return res.status(400).json({ message: passwordPolicy.message });
    }

    const user = await User.findById(req.user._id).select('+password');
    if (!user) return res.status(404).json({ message: 'User not found.' });

    if (!user.password)
      return res.status(400).json({ message: 'This account does not have a password yet.' });

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      return res.status(401).json({
        code: 'CURRENT_PASSWORD_INCORRECT',
        message: 'Current password is incorrect.'
      });
    }

    const salt = await bcrypt.genSalt(10);
    const password = await bcrypt.hash(newPassword, salt);
    await notificationPersistence.commit(
      user._id,
      async (session) => {
        const changed = await User.updateOne(
          { _id: user._id, password: user.password },
          { $set: { password }, $inc: { sessionRevision: 1 }, $addToSet: { providers: 'local' } },
          { session }
        );
        if (!changed.matchedCount)
          throw Object.assign(Error('Account security changed. Refresh and retry.'), {
            status: 409
          });
      },
      {
        type: 'profile_update',
        security: true,
        title: 'Password Updated',
        message: 'Your password was updated successfully.',
        eventId: `password_update:${user._id}:${Number(user.sessionRevision || 0) + 1}`
      },
      Number(req.user.sessionRevision || 0)
    );

    require('../../core/middleware/storedImageMiddleware').mediaSession(
      { user: { _id: user._id, sessionRevision: Number(user.sessionRevision || 0) + 1 } },
      res,
      () => {}
    );
    res.json({
      message: 'Password updated successfully.',
      token: require('../auth/utils/authSessionToken').sign({
        _id: user._id,
        sessionRevision: Number(user.sessionRevision || 0) + 1
      })
    });
  } catch (error) {
    console.error('Password update error:', error.message);
    res
      .status(error.status || 500)
      .json({ message: error.status === 409 ? error.message : 'Server error updating password.' });
  }
};

// @desc  Delete account and all associated data
// @route DELETE /api/profile/me
// @access Private
const deleteAccount = async (req, res) => {
  try {
    await require('../auth/services/accountDeletionService').deleteAccount(req.user._id);
    res.json({ message: 'Account deleted successfully.' });
  } catch (error) {
    console.error('Delete account error:', error.message);
    res.status(error.status || 500).json({
      message: error.status === 409 ? error.message : 'Server error deleting account.'
    });
  }
};

// @desc  Save career stack, experience level, and career goal
// @route PUT /api/profile/career
// @access Private
const updateCareerProfile = async (req, res) => {
  try {
    const normalizedCareerStack = sanitizeText(req.body?.careerStack);
    const normalizedExperienceLevel = sanitizeText(req.body?.experienceLevel);
    const normalizedCareerGoal =
      req.body?.careerGoal === undefined ? undefined : sanitizeText(req.body.careerGoal);
    const normalizedTimeline =
      req.body?.targetTimeline === undefined
        ? undefined
        : sanitizeText(req.body.targetTimeline, 40);
    const normalizedLearningPreference =
      req.body?.learningPreference === undefined
        ? undefined
        : sanitizeText(req.body.learningPreference, 40);

    if (!normalizedCareerStack || !VALID_CAREER_STACKS.includes(normalizedCareerStack)) {
      return res.status(400).json({ message: 'Invalid or missing careerStack.' });
    }
    if (
      !normalizedExperienceLevel ||
      !VALID_EXPERIENCE_LEVELS.includes(normalizedExperienceLevel)
    ) {
      return res.status(400).json({ message: 'Invalid or missing experienceLevel.' });
    }
    if (normalizedCareerGoal !== undefined && !VALID_CAREER_GOALS.includes(normalizedCareerGoal)) {
      return res.status(400).json({ message: 'Invalid careerGoal.' });
    }
    if (normalizedTimeline !== undefined && !VALID_TIMELINES.includes(normalizedTimeline)) {
      return res.status(400).json({ message: 'Invalid targetTimeline.' });
    }
    if (
      normalizedLearningPreference !== undefined &&
      !VALID_LEARNING_PREFERENCES.includes(normalizedLearningPreference)
    ) {
      return res.status(400).json({ message: 'Invalid learningPreference.' });
    }

    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });
    const previousProfileHash = buildProfileHash(user);

    user.careerStack = normalizedCareerStack;
    user.experienceLevel = normalizedExperienceLevel;
    user.activeCareerStack = normalizedCareerStack;
    user.activeExperienceLevel = normalizedExperienceLevel;
    if (normalizedCareerGoal !== undefined) user.careerGoal = normalizedCareerGoal;
    if (normalizedTimeline !== undefined) user.targetTimeline = normalizedTimeline;
    if (normalizedLearningPreference !== undefined)
      user.learningPreference = normalizedLearningPreference;

    if (!user.careerProfileSetAt) {
      user.careerProfileSetAt = new Date();
    }

    await user.save();
    if (previousProfileHash !== buildProfileHash(user)) {
      invalidateProfileDependentRuntimeCaches(user._id);
    }

    res.json({
      careerStack: user.careerStack,
      experienceLevel: user.experienceLevel,
      activeCareerStack: user.activeCareerStack,
      activeExperienceLevel: user.activeExperienceLevel,
      careerGoal: user.careerGoal,
      targetTimeline: user.targetTimeline || '',
      learningPreference: user.learningPreference || '',
      profileHash: buildProfileHash(user),
      careerProfileSetAt: user.careerProfileSetAt,
      isConfigured: !!user.careerProfileSetAt
    });
  } catch (error) {
    console.error('Career profile update error:', error.message);
    res.status(500).json({ message: 'Server error updating career profile.' });
  }
};

// @desc  Update active (session-level) career stack + level only
// @route PUT /api/profile/career/active
// @access Private
const updateActiveCareerProfile = async (req, res) => {
  try {
    const normalizedCareerStack = sanitizeText(req.body?.careerStack);
    const normalizedExperienceLevel = sanitizeText(req.body?.experienceLevel);

    if (!normalizedCareerStack || !VALID_CAREER_STACKS.includes(normalizedCareerStack)) {
      return res.status(400).json({ message: 'Invalid or missing careerStack.' });
    }
    if (
      !normalizedExperienceLevel ||
      !VALID_EXPERIENCE_LEVELS.includes(normalizedExperienceLevel)
    ) {
      return res.status(400).json({ message: 'Invalid or missing experienceLevel.' });
    }

    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });
    const previousProfileHash = buildProfileHash(user);

    user.activeCareerStack = normalizedCareerStack;
    user.activeExperienceLevel = normalizedExperienceLevel;
    await notificationPersistence.commit(
      user._id,
      (session) => user.save({ session }),
      {
        type: 'career_update',
        title: 'Session Career Filter Changed',
        message: `Active career filter switched to ${user.activeCareerStack} (${user.activeExperienceLevel}).`,
        dedupeKey: `career_active:${user._id}:${user.activeCareerStack}:${user.activeExperienceLevel}`,
        dedupeWindowHours: 2
      },
      Number(req.user.sessionRevision || 0)
    );
    if (previousProfileHash !== buildProfileHash(user))
      invalidateProfileDependentRuntimeCaches(user._id);

    return res.json({
      careerStack: user.activeCareerStack,
      experienceLevel: user.activeExperienceLevel,
      activeCareerStack: user.activeCareerStack,
      activeExperienceLevel: user.activeExperienceLevel,
      careerGoal: user.careerGoal || '',
      targetTimeline: user.targetTimeline || '',
      learningPreference: user.learningPreference || '',
      profileHash: buildProfileHash(user),
      isConfigured: !!user.careerProfileSetAt
    });
  } catch (error) {
    console.error('Active career profile update error:', error.message);
    return res.status(500).json({ message: 'Server error updating active career profile.' });
  }
};

// @desc  Upload or replace avatar image
// @route POST /api/profile/avatar
// @access Private
const uploadAvatar = async (req, res) => {
  let committed = false;
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'Avatar file is required.' });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      await require('../../core/storage/publicImageStorageService').remove(req.file.publicPath);
      return res.status(404).json({ message: 'User not found.' });
    }

    const images = require('../../core/storage/publicImageStorageService');
    const nextAvatarPath = req.file.publicPath;
    // Atomic exchange makes concurrent replacements clean up only the displaced image.
    const managed = require('../../core/storage/storedAssetService');
    const notification = {
      type: 'profile_update',
      title: 'Profile Photo Updated',
      message: 'Your profile photo has been updated.',
      eventId: `profile_avatar:${nextAvatarPath}`
    };
    const previous =
      managed.parse(nextAvatarPath) || managed.parse(user.avatar) || process.env.B2_IMAGES_BUCKET
        ? await managed.commitAvatar(user._id, nextAvatarPath, notification)
        : await notificationPersistence.commit(
            user._id,
            (session) =>
              User.findOneAndUpdate(
                { _id: user._id },
                { $set: { avatar: nextAvatarPath } },
                { session, returnDocument: 'before' }
              ).lean(),
            notification,
            Number(req.user.sessionRevision || 0)
          );
    if (!previous) {
      await images.remove(nextAvatarPath);
      return res.status(404).json({ message: 'User not found.' });
    }
    committed = true;
    // Managed replacements already have an atomic cleanup receipt. Let the
    // bounded worker perform provider I/O after this successful reference swap.
    if (!managed.parse(previous.avatar))
      await images.remove(previous.avatar).catch(() => console.warn('Avatar cleanup pending.'));
    await invalidatePublicProfileCacheForUser(user._id);

    return res.json({
      message: 'Avatar updated successfully.',
      avatar: resolveAvatarForResponse(req, nextAvatarPath)
    });
  } catch (error) {
    if (!committed && req.file?.publicPath)
      await require('../../core/storage/publicImageStorageService')
        .remove(req.file.publicPath)
        .catch(() => {});
    console.error('Avatar upload error:', error.message);
    return res.status(500).json({ message: 'Server error uploading avatar.' });
  }
};

// @desc  Toggle profile visibility in the talent pool (developers & recruiters only)
// @route PUT /api/profile/visibility
// @access Private
const updateProfileVisibility = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found.' });
    const developerSettings = await readFreshDeveloperSettings();

    // Admins are not part of the talent pool — block them from enabling visibility.
    if (!['developer', 'recruiter'].includes(user.role)) {
      return res.status(403).json({ message: 'Admins cannot appear in the talent pool.' });
    }

    const { isPublic } = req.body;
    if (typeof isPublic !== 'boolean') {
      return res.status(400).json({ message: 'isPublic must be a boolean.' });
    }

    if (isPublic && developerSettings.publicPortfolioVisibility === false) {
      return res
        .status(403)
        .json({ message: 'Public portfolio visibility is disabled by Super Admin settings.' });
    }

    if (
      isPublic &&
      developerSettings.githubRequirement !== false &&
      !String(developerContext.resolveGithubUsername(user) || '').trim()
    ) {
      return res
        .status(400)
        .json({ message: 'A GitHub username is required before enabling public visibility.' });
    }

    if (isPublic) {
      const completion = computeDeveloperProfileCompletion(user);
      const requiredCompletion = Number(developerSettings.profileCompletionRequirement || 0);
      if (completion < requiredCompletion) {
        return res.status(400).json({
          message: `Profile must be at least ${requiredCompletion}% complete before enabling public visibility.`
        });
      }
    }

    user.isPublic = isPublic;
    await notificationPersistence.commit(
      user._id,
      (session) => user.save({ session }),
      {
        type: 'profile_update',
        title: 'Profile Visibility Updated',
        message: isPublic
          ? 'Your profile is now visible to recruiters in the talent pool.'
          : 'Your profile is now hidden from the talent pool.',
        dedupeKey: `profile_visibility:${user._id}:${isPublic}`,
        dedupeWindowHours: 1
      },
      Number(req.user.sessionRevision || 0)
    );

    return res.json({ isPublic: user.isPublic });
  } catch (error) {
    console.error('Profile visibility update error:', error.message);
    return res.status(500).json({ message: 'Server error updating profile visibility.' });
  }
};

module.exports = {
  __test: { computeDeveloperProfileCompletion, buildProfileHash },
  getProfile,
  updateProfile,
  updatePassword,
  deleteAccount,
  updateCareerProfile,
  updateActiveCareerProfile,
  uploadAvatar,
  updateProfileVisibility
};
