const { getSettings, updateSettings } = require('../services/platformSettingsService');

const getPlatformSettings = async (req, res) => {
  try {
    const settings = await getSettings();
    return res.json({ settings });
  } catch (error) {
    const status = error.status === 503 ? 503 : 500;
    return res.status(status).json({ message: 'Failed to load platform settings.' });
  }
};

const updatePlatformSettings = async (req, res) => {
  try {
    const settings = await updateSettings(req.body || {}, req.user?._id || null);
    return res.json({ message: 'Settings updated successfully.', settings });
  } catch (error) {
    if (error.status === 409) {
      return res.status(409).json({ message: 'Settings changed concurrently. Please retry.' });
    }
    const status = error.status === 503 ? 503 : 500;
    return res.status(status).json({ message: 'Failed to update platform settings.' });
  }
};

module.exports = {
  getPlatformSettings,
  updatePlatformSettings
};
