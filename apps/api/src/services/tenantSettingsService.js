const { TenantSettings } = require('@contexthub/common');
const { encryptSecret, decryptSecret, isEncrypted } = require('../utils/secretUtils');
const edgeGatewaySyncService = require('./edgeGatewaySyncService');
const edgeCachePurgeService = require('./edgeCachePurgeService');
const { invalidateTenantOriginPolicyCache } = require('./tenantOriginPolicy');
const { emitDomainEvent } = require('../lib/domainEvents');
const { IMAGE_FIELDS, applyBranding, serializeBranding } = require('./brandProfile');

const DEFAULT_SETTINGS = Object.freeze({
  smtp: {
    enabled: false,
    host: '',
    port: null,
    secure: true,
    username: '',
    fromName: '',
    fromEmail: '',
    hasPassword: false
  },
  webhook: {
    enabled: false,
    url: '',
    hasSecret: false
  },
  branding: serializeBranding(null),
  limits: {
    entries: null,
    media: null,
    users: null,
    apiCalls: null,
    emailPerMonth: null,
    custom: {}
  },
  edgeGateway: {
    publicReadEnabled: true,
    allowLocalhost: true,
    allowedOrigins: []
  },
  turnstile: {
    siteKey: '',
    hasSecretKey: false
  },
  features: {},
  metadata: {}
});

function normalizeAllowedOrigins(value) {
  const list = Array.isArray(value) ? value : [];
  return Array.from(new Set(list
    .map((item) => String(item || '').trim())
    .filter(Boolean)));
}

const SECTIONS = Object.keys(DEFAULT_SETTINGS);

class TenantSettingsService {
  async getSettings(tenantId) {
    const doc = await TenantSettings.findOne({ tenantId })
      .select('+smtp.password +webhook.secret +turnstile.secretKey')
      .lean();

    return this.#serialize(tenantId, doc);
  }

  async getSmtpCredentials(tenantId) {
    const doc = await TenantSettings.findOne({ tenantId })
      .select('+smtp.password')
      .lean();

    if (!doc || !doc.smtp) {
      return null;
    }

    let password = doc.smtp.password;

    if (password) {
      try {
        password = isEncrypted(password) ? decryptSecret(password) : password;
      } catch (error) {
        console.error('[TenantSettings] SMTP parolası çözülemedi:', error.message);
        throw error;
      }
    }

    return {
      enabled: doc.smtp.enabled ?? false,
      host: doc.smtp.host,
      port: doc.smtp.port,
      secure: doc.smtp.secure,
      username: doc.smtp.username,
      password,
      fromName: doc.smtp.fromName,
      fromEmail: doc.smtp.fromEmail
    };
  }

  /**
   * Turnstile keys for server-side verification. Returns null when the tenant
   * has not configured a secret key.
   */
  async getTurnstileCredentials(tenantId) {
    const doc = await TenantSettings.findOne({ tenantId })
      .select('+turnstile.secretKey')
      .lean();

    const stored = doc?.turnstile?.secretKey;
    if (!stored) {
      return null;
    }

    return {
      siteKey: doc.turnstile.siteKey || '',
      secretKey: isEncrypted(stored) ? decryptSecret(stored) : stored
    };
  }

  async upsertSettings(tenantId, payload = {}, { userId = null } = {}) {
    const doc = await TenantSettings.findOne({ tenantId })
      .select('+smtp.password +webhook.secret +turnstile.secretKey');

    const target = doc || new TenantSettings({ tenantId });
    const before = this.#serialize(tenantId, target.toObject({ depopulate: true }));

    if (payload.smtp) {
      target.smtp = target.smtp || {};
      if (typeof payload.smtp.enabled === 'boolean') {
        target.smtp.enabled = payload.smtp.enabled;
      }
      if (payload.smtp.host !== undefined) {
        target.smtp.host = this.#emptyToUndefined(payload.smtp.host);
      }
      if (payload.smtp.port !== undefined) {
        target.smtp.port = this.#toNullableNumber(payload.smtp.port);
      }
      if (payload.smtp.secure !== undefined) {
        target.smtp.secure = Boolean(payload.smtp.secure);
      }
      if (payload.smtp.username !== undefined) {
        target.smtp.username = this.#emptyToUndefined(payload.smtp.username);
      }
      if (payload.smtp.fromName !== undefined) {
        target.smtp.fromName = this.#emptyToUndefined(payload.smtp.fromName);
      }
      if (payload.smtp.fromEmail !== undefined) {
        target.smtp.fromEmail = this.#emptyToUndefined(payload.smtp.fromEmail);
      }
      if (payload.smtp.password !== undefined) {
        const value = this.#emptyToUndefined(payload.smtp.password);
        if (value === undefined) {
          target.smtp.password = undefined;
        } else {
          target.smtp.password = encryptSecret(value);
        }
      }
    }

    if (payload.webhook) {
      target.webhook = target.webhook || {};
      if (typeof payload.webhook.enabled === 'boolean') {
        target.webhook.enabled = payload.webhook.enabled;
      }
      if (payload.webhook.url !== undefined) {
        target.webhook.url = this.#emptyToUndefined(payload.webhook.url);
      }
      if (payload.webhook.secret !== undefined) {
        const secret = this.#emptyToUndefined(payload.webhook.secret);
        if (secret === undefined) {
          target.webhook.secret = undefined;
        } else {
          target.webhook.secret = secret;
        }
      }
    }

    if (payload.branding) {
      await applyBranding(target, payload.branding, tenantId);
    }

    if (payload.limits) {
      target.limits = target.limits || {};
      if (payload.limits.entries !== undefined) {
        target.limits.entries = this.#toNullableNumber(payload.limits.entries);
      }
      if (payload.limits.media !== undefined) {
        target.limits.media = this.#toNullableNumber(payload.limits.media);
      }
      if (payload.limits.users !== undefined) {
        target.limits.users = this.#toNullableNumber(payload.limits.users);
      }
      if (payload.limits.apiCalls !== undefined) {
        target.limits.apiCalls = this.#toNullableNumber(payload.limits.apiCalls);
      }
      if (payload.limits.emailPerMonth !== undefined) {
        target.limits.emailPerMonth = this.#toNullableNumber(payload.limits.emailPerMonth);
      }
      if (payload.limits.custom !== undefined && typeof payload.limits.custom === 'object' && payload.limits.custom !== null) {
        target.limits.custom = new Map(Object.entries(payload.limits.custom).map(([key, value]) => [key, this.#toNullableNumber(value)]));
      }
    }

    if (payload.edgeGateway) {
      target.edgeGateway = target.edgeGateway || {};
      if (payload.edgeGateway.publicReadEnabled !== undefined) {
        target.edgeGateway.publicReadEnabled = Boolean(payload.edgeGateway.publicReadEnabled);
      }
      if (payload.edgeGateway.allowLocalhost !== undefined) {
        target.edgeGateway.allowLocalhost = Boolean(payload.edgeGateway.allowLocalhost);
      }
      if (payload.edgeGateway.allowedOrigins !== undefined) {
        target.edgeGateway.allowedOrigins = normalizeAllowedOrigins(payload.edgeGateway.allowedOrigins);
      }
    }

    if (payload.turnstile) {
      target.turnstile = target.turnstile || {};
      if (payload.turnstile.siteKey !== undefined) {
        target.turnstile.siteKey = this.#emptyToUndefined(payload.turnstile.siteKey);
      }
      if (payload.turnstile.secretKey !== undefined) {
        const value = this.#emptyToUndefined(payload.turnstile.secretKey);
        target.turnstile.secretKey = value === undefined ? undefined : encryptSecret(value);
      }
    }

    if (payload.features !== undefined) {
      target.features = new Map();
      if (payload.features && typeof payload.features === 'object') {
        Object.entries(payload.features).forEach(([key, value]) => {
          target.features.set(key, Boolean(value));
        });
      }
    }

    if (payload.metadata !== undefined) {
      target.metadata = new Map();
      if (payload.metadata && typeof payload.metadata === 'object') {
        Object.entries(payload.metadata).forEach(([key, value]) => {
          target.metadata.set(key, value);
        });
      }
    }

    const saved = await target.save();
    invalidateTenantOriginPolicyCache();
    try {
      await edgeGatewaySyncService.syncTenantBundle({ tenantId });
    } catch (error) {
      console.error('[TenantSettings] Edge gateway sync failed:', error.message);
    }
    edgeCachePurgeService.purgeTenantCache(tenantId).catch((error) => {
      console.error('[TenantSettings] Edge cache purge failed:', error.message);
    });
    const settings = this.#serialize(tenantId, saved.toObject({ depopulate: true }));
    const changed = SECTIONS.filter((name) => JSON.stringify(settings[name]) !== JSON.stringify(before[name]));
    if (changed.length) {
      await this.#emitUpdated(tenantId, { changed, updatedAt: saved.updatedAt, userId });
    }
    return settings;
  }

  async notifyBrandingRestored(tenantId, updatedAt) {
    edgeCachePurgeService.purgeTenantCache(tenantId).catch((error) => {
      console.error('[TenantSettings] Edge cache purge failed:', error.message);
    });
    await this.#emitUpdated(tenantId, { changed: ['branding'], updatedAt });
  }

  // Deleting a linked image, or editing its alt text, changes the brand as well.
  async notifyBrandMediaChanged(tenantId, mediaIds) {
    const linked = await TenantSettings.exists({
      tenantId,
      $or: IMAGE_FIELDS.map((name) => ({ [`branding.images.${name}`]: { $in: mediaIds } }))
    });
    if (linked) {
      await this.#emitUpdated(tenantId, { changed: ['branding'], updatedAt: new Date() });
    }
  }

  // Names the changed sections only. Settings hold credentials, so their values
  // stay out of the event and receivers read what they need from the API.
  async #emitUpdated(tenantId, { changed, updatedAt, userId }) {
    try {
      const eventId = await emitDomainEvent(tenantId, 'tenantSettings.updated', {
        changed,
        updatedAt: updatedAt.toISOString()
      }, {
        triggeredBy: userId ? 'user' : 'system',
        source: 'tenant-settings',
        ...(userId ? { userId: String(userId) } : {})
      });
      if (eventId) {
        // Loaded here because webhook alerts are mailed with the settings read above.
        require('../lib/webhookTrigger').triggerWebhooksForTenant(tenantId);
      }
    } catch (error) {
      console.error('[TenantSettings] Failed to emit domain event:', error.message);
    }
  }

  #serialize(tenantId, doc) {
    const base = {
      tenantId,
      ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
      createdAt: doc?.createdAt || null,
      updatedAt: doc?.updatedAt || null
    };

    if (!doc) {
      return base;
    }

    const result = { ...base };

    if (doc.smtp) {
      result.smtp = {
        ...base.smtp,
        enabled: doc.smtp.enabled ?? base.smtp.enabled,
        host: doc.smtp.host ?? base.smtp.host,
        port: doc.smtp.port ?? base.smtp.port,
        secure: doc.smtp.secure ?? base.smtp.secure,
        username: doc.smtp.username ?? base.smtp.username,
        fromName: doc.smtp.fromName ?? base.smtp.fromName,
        fromEmail: doc.smtp.fromEmail ?? base.smtp.fromEmail,
        hasPassword: Boolean(doc.smtp.password)
      };
    }

    if (doc.webhook) {
      result.webhook = {
        ...base.webhook,
        enabled: doc.webhook.enabled ?? base.webhook.enabled,
        url: doc.webhook.url ?? base.webhook.url,
        hasSecret: Boolean(doc.webhook.secret)
      };
    }

    if (doc.branding) {
      result.branding = serializeBranding(doc.branding);
    }

    if (doc.limits) {
      result.limits = {
        ...base.limits,
        entries: doc.limits.entries ?? base.limits.entries,
        media: doc.limits.media ?? base.limits.media,
        users: doc.limits.users ?? base.limits.users,
        apiCalls: doc.limits.apiCalls ?? base.limits.apiCalls,
        emailPerMonth: doc.limits.emailPerMonth ?? base.limits.emailPerMonth,
        custom: doc.limits.custom instanceof Map
          ? Object.fromEntries(Array.from(doc.limits.custom.entries()))
          : doc.limits.custom ?? base.limits.custom
      };
    }

    if (doc.edgeGateway) {
      result.edgeGateway = {
        ...base.edgeGateway,
        publicReadEnabled: doc.edgeGateway.publicReadEnabled ?? base.edgeGateway.publicReadEnabled,
        allowLocalhost: doc.edgeGateway.allowLocalhost ?? base.edgeGateway.allowLocalhost,
        allowedOrigins: normalizeAllowedOrigins(doc.edgeGateway.allowedOrigins)
      };
    }

    if (doc.turnstile) {
      result.turnstile = {
        ...base.turnstile,
        siteKey: doc.turnstile.siteKey ?? base.turnstile.siteKey,
        hasSecretKey: Boolean(doc.turnstile.secretKey)
      };
    }

    if (doc.features) {
      result.features = doc.features instanceof Map
        ? Object.fromEntries(Array.from(doc.features.entries()))
        : doc.features;
    }

    if (doc.metadata) {
      result.metadata = doc.metadata instanceof Map
        ? Object.fromEntries(Array.from(doc.metadata.entries()))
        : doc.metadata;
    }

    return result;
  }

  #emptyToUndefined(value) {
    if (value === null || value === undefined) {
      return undefined;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length ? trimmed : undefined;
    }
    return value;
  }

  #toNullableNumber(value) {
    if (value === null || value === undefined || value === '') {
      return null;
    }
    const num = Number(value);
    return Number.isNaN(num) ? null : num;
  }
}

module.exports = new TenantSettingsService();
