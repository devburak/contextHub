const mongoose = require('mongoose');
const { Schema } = mongoose;

const smtpSchema = new Schema({
  enabled: { type: Boolean, default: false },
  host: { type: String, trim: true },
  port: { type: Number, min: 1, max: 65535 },
  secure: { type: Boolean, default: true },
  username: { type: String, trim: true },
  password: { type: String, select: false },
  fromName: { type: String, trim: true },
  fromEmail: { type: String, trim: true }
}, { _id: false, minimize: false });

const webhookSchema = new Schema({
  enabled: { type: Boolean, default: false },
  url: { type: String, trim: true },
  secret: { type: String, select: false }
}, { _id: false, minimize: false });

const text = { type: String, trim: true };
const mediaLink = { type: Schema.Types.ObjectId, ref: 'Media' };

const brandingSchema = new Schema({
  siteName: text,
  tagline: text,
  description: text,
  longDescription: text,
  // An address typed by hand; images.logo comes first when both are set.
  logoUrl: text,
  images: {
    logo: mediaLink,
    logoDark: mediaLink,
    icon: mediaLink,
    favicon: mediaLink,
    shareImage: mediaLink
  },
  primaryColor: text,
  secondaryColor: text,
  accentColor: text,
  headingFont: text,
  bodyFont: text,
  organization: {
    legalName: text,
    email: text,
    phone: text,
    website: text,
    address: { street: text, city: text, region: text, postalCode: text, country: text }
  },
  socialLinks: { type: [new Schema({ platform: text, url: text }, { _id: false })], default: undefined },
  // How texts for this brand should sound. Read by people and AI writers.
  voice: text
}, { _id: false, minimize: false });

const limitsSchema = new Schema({
  entries: { type: Number, min: 0, default: null },
  media: { type: Number, min: 0, default: null },
  users: { type: Number, min: 0, default: null },
  apiCalls: { type: Number, min: 0, default: null },
  emailPerMonth: { type: Number, min: 0, default: null },
  custom: { type: Map, of: Number, default: {} }
}, { _id: false, minimize: false });

const edgeGatewaySchema = new Schema({
  publicReadEnabled: { type: Boolean, default: true },
  allowLocalhost: { type: Boolean, default: true },
  allowedOrigins: [{ type: String, trim: true }]
}, { _id: false, minimize: false });

// Cloudflare Turnstile widget owned by the tenant; guards public form uploads.
const turnstileSchema = new Schema({
  siteKey: { type: String, trim: true },
  secretKey: { type: String, select: false }
}, { _id: false, minimize: false });

const contentMarkdownSchema = new Schema({
  enabled: { type: Boolean, default: false },
  enabledAt: { type: Date },
  disabledAt: { type: Date },
  // Set while published contents are being added to the queue page by page.
  scanRequestedAt: { type: Date },
  scanCursor: { type: Schema.Types.ObjectId },
  reconciledAt: { type: Date }
}, { _id: false, minimize: false });

const tenantSettingsSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, unique: true, index: true },
  smtp: { type: smtpSchema, default: () => ({}) },
  webhook: { type: webhookSchema, default: () => ({}) },
  branding: { type: brandingSchema, default: () => ({}) },
  limits: { type: limitsSchema, default: () => ({}) },
  edgeGateway: { type: edgeGatewaySchema, default: () => ({}) },
  contentMarkdown: { type: contentMarkdownSchema, default: () => ({}) },
  turnstile: { type: turnstileSchema, default: () => ({}) },
  features: { type: Map, of: Boolean, default: () => ({}) },
  metadata: { type: Map, of: Schema.Types.Mixed, default: () => ({}) }
}, {
  timestamps: true,
  minimize: false
});

tenantSettingsSchema.index({ tenantId: 1 }, { unique: true });

const TenantSettings = mongoose.model('TenantSettings', tenantSettingsSchema);

module.exports = TenantSettings;
