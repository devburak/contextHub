const crypto = require('node:crypto');

const LANGUAGES = ['tr', 'en'];
const isText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;

class ExtensionAccountDeletionError extends Error {
  constructor(message, { code = 'EXTENSION_ACCOUNT_DELETION_INVALID', statusCode, cause } = {}) {
    super(message, { cause });
    this.name = 'ExtensionAccountDeletionError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function readMessages(value) {
  return Object.fromEntries(LANGUAGES.map((language) => {
    const { title, paragraphs, acknowledgement } = value?.[language] ?? {};
    if (
      !isText(title, 200) || !isText(acknowledgement, 500) ||
      !Array.isArray(paragraphs) || !paragraphs.length || paragraphs.length > 10 ||
      !paragraphs.every((paragraph) => isText(paragraph, 1000))
    ) {
      throw new ExtensionAccountDeletionError(`the ${language} notice needs a title, paragraphs and an acknowledgement`);
    }
    return [language, { title, paragraphs, acknowledgement }];
  }));
}

/**
 * Lets a plugin tell people what they lose when they delete their account. The person has to
 * accept each notice. The revision ties that to the text they saw, so a changed text asks again.
 */
function createAccountDeletionRegistry() {
  const reviews = new Map();
  return Object.freeze({
    facade: (plugin) => Object.freeze({
      register(review) {
        if (typeof review !== 'function') throw new ExtensionAccountDeletionError('an account deletion review must be a function');
        reviews.set(plugin, review);
      },
    }),

    async notices(userId) {
      const found = await Promise.all([...reviews].map(async ([plugin, review]) => {
        try {
          const value = await review({ userId: String(userId) });
          if (!value) return null;
          const messages = readMessages(value);
          const revision = crypto.createHash('sha256').update(JSON.stringify([plugin, messages])).digest('hex');
          return { plugin, revision, messages };
        } catch (cause) {
          // Without the answer nobody knows what would be lost, so the account stays for now.
          throw new ExtensionAccountDeletionError(`account deletion review of ${plugin} failed`, {
            code: 'AccountDeletionCheckUnavailable', statusCode: 503, cause,
          });
        }
      }));
      return found.filter(Boolean);
    },
  });
}

module.exports = {
  ExtensionAccountDeletionError,
  accountDeletionRegistry: createAccountDeletionRegistry(),
  createAccountDeletionRegistry,
};
