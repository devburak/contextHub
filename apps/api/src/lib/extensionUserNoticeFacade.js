const { User } = require('@contexthub/common');
const { recipientAddress } = require('../services/billing/customerPaymentNotificationService');
const { mailService } = require('../services/mailService');
const { ExtensionOwnerNoticeError, noticeLanguage, render, validate } = require('./extensionOwnerNoticeFacade');

/**
 * Lets a plugin write to one person about something of their own. The plugin writes the text
 * and never sees the address. Closed accounts get nothing.
 */
function createExtensionUserNoticeFacade({
  findUser = (userId) => User.findOne({ _id: userId, status: 'active' }).select('email language').lean(),
  send = (mail) => mailService.sendMail({ from: process.env.SMTP_FROM, ...mail }),
  panelUrl = () => process.env.FRONTEND_URL,
} = {}) {
  return Object.freeze({
    async send({ userId, messages } = {}) {
      if (!/^[a-f0-9]{24}$/.test(String(userId ?? ''))) throw new ExtensionOwnerNoticeError('userId is not valid');
      validate(messages);
      const user = await findUser(userId);
      if (!user?.email) return { delivered: false };
      await send({ to: recipientAddress(user.email), ...render(messages[noticeLanguage(user.language)], panelUrl()) });
      return { delivered: true };
    },
  });
}

module.exports = { createExtensionUserNoticeFacade };
