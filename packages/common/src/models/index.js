const mongoose = require('mongoose');
const tenantPlugin = require('../plugins/tenantPlugin');

// Apply tenant enforcement globally (can be skipped per-schema with skipTenantEnforcement option)
mongoose.plugin(tenantPlugin);

// Model dosyalarını import edelim
const Tenant = require('./Tenant');
const Account = require('./Account');
const BillingAccount = require('./BillingAccount');
const BillingCheckoutSession = require('./BillingCheckoutSession');
const BillingPlanChange = require('./BillingPlanChange');
const BillingSubscription = require('./BillingSubscription');
const BillingEvent = require('./BillingEvent');
const BillingInvoice = require('./BillingInvoice');
const PlanPrice = require('./PlanPrice');
const QuotaAlert = require('./QuotaAlert');
const SubscriptionPlan = require('./SubscriptionPlan');
const ApiUsage = require('./ApiUsage');
const Domain = require('./Domain');
const User = require('./User');
const AuthMfaChallenge = require('./AuthMfaChallenge');
const Membership = require('./Membership');
const ContentType = require('./ContentType');
const Entry = require('./Entry');
const EntryRevision = require('./EntryRevision');
const Taxonomy = require('./Taxonomy');
const Term = require('./Term');
const Tag = require('./Tag');
const Navigation = require('./Navigation');
const Media = require('./Media');
const Category = require('./Category');
const FormDefinition = require('./FormDefinition');
const FormResponse = require('./FormResponse');
const FormVersion = require('./FormVersion');
const FormUpload = require('./FormUpload');
const Event = require('./Event');
const DailyAgg = require('./DailyAgg');
const ApiToken = require('./ApiToken');
const Product = require('./Product');
const CollectionType = require('./CollectionType');
const CollectionEntry = require('./CollectionEntry');
const Template = require('./Template');
const Content = require('./Content');
const ContentVersion = require('./ContentVersion');
const ContentMarkdown = require('./ContentMarkdown');
const ContentMarkdownWorker = require('./ContentMarkdownWorker');
const TenantTextFile = require('./TenantTextFile');
const CustomFieldDefinition = require('./CustomFieldDefinition');
const ContentCustomFieldIndex = require('./ContentCustomFieldIndex');
const TenantSettings = require('./TenantSettings');
const FeatureFlagDefinition = require('./FeatureFlagDefinition');
const Gallery = require('./Gallery');
const PlacementDefinition = require('./PlacementDefinition');
const PlacementEvent = require('./PlacementEvent');
const Menu = require('./Menu');
const Role = require('./Role');
const Webhook = require('./Webhook');
const WebhookOutbox = require('./WebhookOutbox');
const RevokedToken = require('./RevokedToken');
const ActivityLog = require('./ActivityLog');
const DomainEvent = require('./DomainEvent');
const DomainEventCounter = require('./DomainEventCounter');
const DomainEventCursor = require('./DomainEventCursor');
const DomainEventDeadLetter = require('./DomainEventDeadLetter');
const ExtensionTenantSetting = require('./ExtensionTenantSetting');
const ExtensionTenantSecret = require('./ExtensionTenantSecret');

module.exports = {
  Tenant,
  Account,
  BillingAccount,
  BillingCheckoutSession,
  BillingPlanChange,
  BillingSubscription,
  BillingEvent,
  BillingInvoice,
  PlanPrice,
  QuotaAlert,
  SubscriptionPlan,
  ApiUsage,
  Domain,
  User,
  AuthMfaChallenge,
  Membership,
  ContentType,
  Entry,
  EntryRevision,
  Taxonomy,
  Term,
  Tag,
  Navigation,
  Media,
  Category,
  FormDefinition,
  FormResponse,
  FormVersion,
  FormUpload,
  Event,
  DailyAgg,
  ApiToken,
  Product,
  CollectionType,
  CollectionEntry,
  Template,
  Content,
  ContentVersion,
  ContentMarkdown,
  ContentMarkdownWorker,
  TenantTextFile,
  CustomFieldDefinition,
  ContentCustomFieldIndex,
  TenantSettings,
  FeatureFlagDefinition,
  Gallery,
  PlacementDefinition,
  PlacementEvent,
  Menu,
  Role,
  Webhook,
  WebhookOutbox,
  RevokedToken,
  ActivityLog,
  DomainEvent,
  DomainEventCounter,
  DomainEventCursor,
  DomainEventDeadLetter,
  ExtensionTenantSetting,
  ExtensionTenantSecret,
  mongoose
};
