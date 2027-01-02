const { BillingAccount, Membership, Tenant, User } = require('@contexthub/common');
const { recipientAddress } = require('../services/billing/customerPaymentNotificationService');
const { mailService } = require('../services/mailService');

const LANGUAGES = ['tr', 'en'];
const TENANT_LABEL = { tr: 'Varlık', en: 'Organization' };

class ExtensionOwnerNoticeError extends Error {
  constructor(message, code = 'EXTENSION_OWNER_NOTICE_INVALID') {
    super(message);
    this.name = 'ExtensionOwnerNoticeError';
    this.code = code;
  }
}

const isText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const oneLine = (value) => value.replace(/\s+/g, ' ').trim();
const noticeLanguage = (value) => (String(value ?? '').startsWith('en') ? 'en' : 'tr');
const escapeHtml = (value) => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function validate(messages) {
  for (const language of LANGUAGES) {
    const { subject, paragraphs, action } = messages?.[language] ?? {};
    if (
      !isText(subject, 200) ||
      !Array.isArray(paragraphs) || !paragraphs.length || paragraphs.length > 10 ||
      !paragraphs.every((paragraph) => isText(paragraph, 2000))
    ) {
      throw new ExtensionOwnerNoticeError(`the ${language} message needs a subject and paragraphs`);
    }
    // Only pages of the panel can be linked.
    if (action !== undefined && !(isText(action?.label, 80) && /^\/[\w-]+(?:\/[\w-]+)*$/.test(action.path))) {
      throw new ExtensionOwnerNoticeError(`the ${language} action needs a label and a panel path`);
    }
  }
}

function render({ subject, paragraphs, action }, panelUrl, closing = []) {
  const url = action && panelUrl ? `${panelUrl.replace(/\/+$/, '')}${action.path}` : null;
  const lines = [...paragraphs, ...closing];
  return {
    subject: oneLine(subject),
    text: [...lines, ...(url ? [`${action.label}: ${url}`] : [])].join('\n\n'),
    html: [
      '<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333; line-height: 1.6;">',
      ...lines.map((line) => `<p>${escapeHtml(line)}</p>`),
      ...(url ? [`<p><a href="${escapeHtml(url)}">${escapeHtml(action.label)}</a></p>`] : []),
      '</div>',
    ].join('\n'),
  };
}

/** The active owners, and the billing address of the account when it is someone else's. */
async function findRecipients(tenant) {
  const [memberships, account] = await Promise.all([
    Membership.find({ tenantId: tenant._id, role: 'owner', status: 'active' }).select('userId').lean(),
    tenant.accountId ? BillingAccount.findOne({ accountId: tenant.accountId }).select('billingEmail').lean() : null,
  ]);
  const owners = await User.find({ _id: { $in: memberships.map(({ userId }) => userId) } }).select('email language').lean();
  return [...owners, { email: account?.billingEmail, language: owners[0]?.language }];
}

/**
 * Lets a plugin tell the owners of a tenant something about their account. The plugin
 * writes the text, core chooses who gets it: a plugin never sees an address.
 */
function createExtensionOwnerNoticeFacade({
  findTenant = (tenantId) => Tenant.findById(tenantId).select('name accountId').lean(),
  recipientsOf = findRecipients,
  // Not through the mail server of the tenant: the notice comes from the platform.
  send = (mail) => mailService.sendMail({ from: process.env.SMTP_FROM, ...mail }),
  panelUrl = () => process.env.FRONTEND_URL,
} = {}) {
  return Object.freeze({
    async send({ tenantId, messages } = {}) {
      if (!/^[a-f0-9]{24}$/.test(String(tenantId ?? ''))) throw new ExtensionOwnerNoticeError('tenantId is not valid');
      validate(messages);
      const tenant = await findTenant(tenantId);
      if (!tenant) return { recipients: 0, delivered: 0 };

      const languages = new Map();
      for (const { email, language } of await recipientsOf(tenant)) {
        const address = String(email ?? '').trim().toLowerCase();
        if (address && !languages.has(address)) languages.set(address, noticeLanguage(language));
      }
      const results = await Promise.allSettled([...languages].map(async ([address, language]) =>
        send({ to: recipientAddress(address), ...render(messages[language], panelUrl(), [`${TENANT_LABEL[language]}: ${oneLine(tenant.name)}`]) })));
      return { recipients: results.length, delivered: results.filter(({ status }) => status === 'fulfilled').length };
    },
  });
}

module.exports = { ExtensionOwnerNoticeError, createExtensionOwnerNoticeFacade, noticeLanguage, render, validate };
