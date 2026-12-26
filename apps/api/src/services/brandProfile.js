const { Media, TenantSettings } = require('@contexthub/common');

// The brand profile lives in TenantSettings.branding. Readers build pages, mails
// and styles from it, so only plain values are stored: no markup and no CSS.
const TEXT_FIELDS = Object.freeze({
  siteName: { max: 120 },
  tagline: { max: 160 },
  description: { max: 500, multiline: true },
  longDescription: { max: 3000, multiline: true },
  voice: { max: 1000, multiline: true, markup: true },
  'organization.legalName': { max: 200 },
  'organization.address.street': { max: 300, multiline: true },
  'organization.address.city': { max: 120 },
  'organization.address.region': { max: 120 },
  'organization.address.postalCode': { max: 20 },
});
const COLOR_FIELDS = Object.freeze(['primaryColor', 'secondaryColor', 'accentColor']);
const FONT_FIELDS = Object.freeze(['headingFont', 'bodyFont']);
const IMAGE_FIELDS = Object.freeze(['logo', 'logoDark', 'icon', 'favicon', 'shareImage']);
const SOCIAL_PLATFORMS = Object.freeze([
  'instagram', 'x', 'facebook', 'linkedin', 'youtube', 'tiktok', 'whatsapp', 'telegram',
  'threads', 'bluesky', 'mastodon', 'pinterest', 'github', 'medium', 'other',
]);
const MAX_SOCIAL_LINKS = 20;
const MAX_URL_LENGTH = 2048;

const COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const FONT_PATTERN = /^(?=.{1,64}$)[\p{L}\p{N}]+(?:[ _-][\p{L}\p{N}]+)*$/u;
const EMAIL_PATTERN = /^[^\s@<>"'(),;:\\]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const PHONE_PATTERN = /^(?=(?:\D*\d){5,15}\D*$)\+?[\d ()./-]{5,32}$/;
const COUNTRY_PATTERN = /^[A-Z]{2}$/;
const MARKUP_PATTERN = /<\s*[a-z!/?]/i;
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

const MESSAGES = Object.freeze({
  too_long: 'is too long',
  markup: 'cannot contain HTML',
  color: 'must be a hex color such as #1D4ED8',
  font: 'must be a font family name of letters, digits, spaces and hyphens',
  url: 'must be an http or https address',
  email: 'must be an email address',
  phone: 'must be a phone number',
  country: 'must be a two-letter country code',
  media: 'must be an active image in the media library',
  format: 'must be a brand profile object',
  platform: 'is not a supported platform',
  too_many: `can have at most ${MAX_SOCIAL_LINKS} links`,
});

class BrandProfileError extends Error {
  constructor(field, reason) {
    super(`branding.${field} ${MESSAGES[reason]}`);
    this.name = 'BrandProfileError';
    this.field = field;
    this.reason = reason;
  }
}

const read = (source, path) => path.split('.').reduce((value, key) => value?.[key], source);
const clean = (value) => (value === null || value === undefined ? '' : String(value).trim());

function checkText(field, value) {
  const { max, multiline, markup } = TEXT_FIELDS[field];
  // Control characters never belong here; line breaks do in the longer texts.
  const text = multiline
    ? value.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '')
    : value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (text.length > max) throw new BrandProfileError(field, 'too_long');
  if (!markup && MARKUP_PATTERN.test(text)) throw new BrandProfileError(field, 'markup');
  return text;
}

function checkPattern(field, value, pattern, reason) {
  if (!pattern.test(value)) throw new BrandProfileError(field, reason);
  return value;
}

function checkUrl(field, value) {
  let url = null;
  try { url = new URL(value); } catch { /* reported below */ }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || value.length > MAX_URL_LENGTH || /[\s<>"'`\\]/.test(value)) {
    throw new BrandProfileError(field, 'url');
  }
  return value;
}

const CHECKS = Object.freeze({
  ...Object.fromEntries(Object.keys(TEXT_FIELDS).map((field) => [field, checkText])),
  ...Object.fromEntries(COLOR_FIELDS.map((field) => [field, (name, value) => checkPattern(name, value, COLOR_PATTERN, 'color')])),
  ...Object.fromEntries(FONT_FIELDS.map((field) => [field, (name, value) => checkPattern(name, value, FONT_PATTERN, 'font')])),
  logoUrl: checkUrl,
  'organization.website': checkUrl,
  'organization.email': (field, value) => checkPattern(field, value, EMAIL_PATTERN, 'email'),
  'organization.phone': (field, value) => checkPattern(field, value, PHONE_PATTERN, 'phone'),
  'organization.address.country': (field, value) => checkPattern(field, value.toUpperCase(), COUNTRY_PATTERN, 'country'),
});

function checkSocialLinks(links) {
  const list = links || [];
  if (list.length > MAX_SOCIAL_LINKS) throw new BrandProfileError('socialLinks', 'too_many');
  return list.map((link, index) => {
    const platform = clean(link?.platform).toLowerCase();
    if (!SOCIAL_PLATFORMS.includes(platform)) throw new BrandProfileError(`socialLinks.${index}.platform`, 'platform');
    return { platform, url: checkUrl(`socialLinks.${index}.url`, clean(link.url)) };
  });
}

async function findImages(tenantId, ids) {
  if (!ids.length) return new Map();
  const rows = await Media.find({
    _id: { $in: ids }, tenantId, status: 'active', isPublic: { $ne: false }, mimeType: /^image\//,
  }).select('url altText width height mimeType').lean();
  return new Map(rows.map((row) => [String(row._id), row]));
}

/**
 * Applies a partial branding payload to a TenantSettings document.
 * Fields that keep their stored value are not checked again: values saved before
 * these rules, and links to an image deleted since, must not block other edits.
 */
async function applyBranding(target, payload, tenantId) {
  if (!target.branding) target.branding = {};
  // Paths are set on the subdocument: Mongoose drops the ones nested this deep
  // when they are set from the parent.
  const { branding } = target;
  for (const [field, check] of Object.entries(CHECKS)) {
    const input = read(payload, field);
    if (input === undefined) continue;
    const value = clean(input);
    if (value === clean(branding.get(field))) continue;
    branding.set(field, value ? check(field, value) || undefined : undefined);
  }

  const linked = [];
  for (const name of IMAGE_FIELDS) {
    const input = payload.images?.[name];
    if (input === undefined) continue;
    const id = clean(input).toLowerCase();
    if (id === clean(branding.get(`images.${name}`))) continue;
    if (id && !OBJECT_ID_PATTERN.test(id)) throw new BrandProfileError(`images.${name}`, 'media');
    if (id) linked.push([name, id]);
    branding.set(`images.${name}`, id || undefined);
  }
  const found = await findImages(tenantId, linked.map(([, id]) => id));
  const missing = linked.find(([, id]) => !found.has(id));
  if (missing) throw new BrandProfileError(`images.${missing[0]}`, 'media');

  if (payload.socialLinks !== undefined) branding.set('socialLinks', checkSocialLinks(payload.socialLinks));
}

// What the settings screen reads and sends back: empty strings, and image ids.
function serializeBranding(branding) {
  const text = (field) => read(branding, field) ?? '';
  return {
    siteName: text('siteName'),
    tagline: text('tagline'),
    description: text('description'),
    longDescription: text('longDescription'),
    logoUrl: text('logoUrl'),
    images: Object.fromEntries(IMAGE_FIELDS.map((name) => {
      const id = branding?.images?.[name];
      return [name, id ? String(id) : null];
    })),
    primaryColor: text('primaryColor'),
    secondaryColor: text('secondaryColor'),
    accentColor: text('accentColor'),
    headingFont: text('headingFont'),
    bodyFont: text('bodyFont'),
    organization: {
      legalName: text('organization.legalName'),
      email: text('organization.email'),
      phone: text('organization.phone'),
      website: text('organization.website'),
      address: Object.fromEntries(['street', 'city', 'region', 'postalCode', 'country']
        .map((name) => [name, text(`organization.address.${name}`)])),
    },
    socialLinks: (branding?.socialLinks || []).map(({ platform, url }) => ({ platform, url })),
    voice: text('voice'),
  };
}

// An image that was deleted or withdrawn since it was linked reads as null.
async function resolveBrandImages(tenantId, branding) {
  const ids = IMAGE_FIELDS.map((name) => branding?.images?.[name]).filter(Boolean).map(String);
  const found = await findImages(tenantId, ids);
  return Object.fromEntries(IMAGE_FIELDS.map((name) => {
    const media = found.get(String(branding?.images?.[name]));
    return [name, media ? {
      url: media.url,
      alt: media.altText || null,
      width: media.width ?? null,
      height: media.height ?? null,
      mimeType: media.mimeType,
    } : null];
  }));
}

/**
 * What API tokens receive. `voice` is left out on purpose: it is guidance for
 * writers, not for visitors, and has its own endpoint.
 */
async function getPublicBranding(tenant, branding) {
  const images = await resolveBrandImages(tenant._id, branding);
  const profile = serializeBranding(branding);
  delete profile.voice;
  const emptyToNull = (value) => Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key, item && typeof item === 'object' && !Array.isArray(item) ? emptyToNull(item) : item === '' ? null : item,
  ]));
  return {
    ...emptyToNull(profile),
    name: branding.name || tenant.name,
    logo: branding.logo || null,
    logoUrl: images.logo?.url || branding.logoUrl || null,
    favicon: branding.favicon || null,
    faviconUrl: images.favicon?.url || branding.faviconUrl || null,
    images,
  };
}

const LEGACY_FIELDS = Object.freeze(['name', 'logo', 'favicon', 'faviconUrl']);
const EMPTY_BRANDING = JSON.stringify(serializeBranding(null));

function hasStoredBranding(branding) {
  return Boolean(branding && (
    LEGACY_FIELDS.some((field) => typeof branding[field] === 'string' && branding[field].trim()) ||
    JSON.stringify(serializeBranding(branding)) !== EMPTY_BRANDING
  ));
}

function isLocalBrandUrl(value) {
  return value.startsWith('/') && !value.startsWith('//') && !/[\s<>"'`\\]/.test(value)
    && value.length <= MAX_URL_LENGTH;
}

async function prepareRestoredBranding(tenantId, branding, { resolveMedia = false } = {}) {
  if (!branding || typeof branding !== 'object' || Array.isArray(branding)) {
    throw new BrandProfileError('profile', 'format');
  }
  if (!hasStoredBranding(branding)) return null;

  const { images, ...values } = serializeBranding(branding);
  const draft = new TenantSettings({ tenantId, branding: {} });

  // Preserve safe values accepted before the current edit validation was added.
  for (const field of COLOR_FIELDS) {
    if (/^[a-z]{3,24}$/i.test(values[field])) draft.branding.set(field, values[field]);
  }
  if (isLocalBrandUrl(values.logoUrl)) draft.branding.set('logoUrl', values.logoUrl);
  await applyBranding(draft, values, tenantId);
  const restored = draft.branding.toObject({ minimize: true });

  for (const field of LEGACY_FIELDS) {
    const value = clean(branding[field]);
    if (!value) continue;
    if (field === 'name') restored[field] = checkText('siteName', value);
    else restored[field] = isLocalBrandUrl(value) ? value : checkUrl(field, value);
  }

  const validIds = Object.values(images).filter((id) => id && OBJECT_ID_PATTERN.test(id));
  const found = resolveMedia ? await findImages(tenantId, validIds) : new Map();
  const linked = Object.entries(images).filter(([, id]) => found.has(id));
  if (linked.length) {
    for (const [field, id] of linked) draft.branding.set(`images.${field}`, id);
    restored.images = draft.branding.toObject().images;
  }
  return { branding: restored, omittedImages: Object.values(images).filter((id) => id && !found.has(id)).length };
}

module.exports = {
  BrandProfileError,
  IMAGE_FIELDS,
  SOCIAL_PLATFORMS,
  applyBranding,
  getPublicBranding,
  hasStoredBranding,
  prepareRestoredBranding,
  resolveBrandImages,
  serializeBranding,
};
