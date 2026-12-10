const nodemailer = require('nodemailer');

let transporter = null;

const value = (key, fallback = '') => String(process.env[key] || fallback).trim();
const numberValue = (key, fallback) => Number.parseInt(process.env[key] || '', 10) || fallback;

const getEmailConfig = () => {
  const user = value('SMTP_USER', value('EMAIL_USER'));
  const pass = value('SMTP_PASS', value('EMAIL_PASS'));
  if (!user || !pass) {
    throw new Error('Email service is not configured.');
  }

  const port = numberValue('SMTP_PORT', 587);
  return {
    transport: {
      host: value('SMTP_HOST', 'smtp.gmail.com'),
      port,
      secure: value('SMTP_SECURE', port === 465 ? 'true' : 'false') === 'true',
      auth: { user, pass },
      connectionTimeout: numberValue('SMTP_CONNECTION_TIMEOUT_MS', 10000),
      socketTimeout: numberValue('SMTP_SOCKET_TIMEOUT_MS', 15000)
    },
    from: value('SMTP_FROM_EMAIL', user)
  };
};

const getTransporter = () => {
  if (transporter) return transporter;

  const { transport } = getEmailConfig();

  transporter = nodemailer.createTransport(transport);

  return transporter;
};

const sendConfiguredEmail = async ({ from, ...mailOptions }) => {
  const { from: defaultFrom } = getEmailConfig();
  return getTransporter().sendMail({ from: from || defaultFrom, ...mailOptions });
};

const sendEmailOTP = async (email, otp) => {
  const recipient = String(email || '')
    .trim()
    .toLowerCase();
  if (!recipient) {
    throw new Error('Recipient email is required.');
  }

  await sendConfiguredEmail({
    to: recipient,
    subject: 'DevInsight AI OTP Verification',
    text: `Your OTP is ${otp}. It expires in 5 minutes.`,
    html: `<p>Your OTP is <strong>${otp}</strong>.</p><p>It expires in <strong>5 minutes</strong>.</p>`
  });
};

module.exports = { getEmailConfig, getTransporter, sendConfiguredEmail, sendEmailOTP };
