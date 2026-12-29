const mongoose = require('mongoose');
const { Schema } = mongoose;

// A text a tenant's front end (or a person in the panel) writes for AI agents.
// The text lives here; storage only holds a public copy while it is published.
const tenantTextFileSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
  name: { type: String, enum: ['llms.txt', 'llms-full.txt'], required: true },
  content: { type: String, default: '' },
  bytes: { type: Number, default: 0 },
  // Raised when the text changes. Writers send it back so nobody overwrites blindly.
  version: { type: Number, default: 0 },
  source: { type: String, enum: ['panel', 'api'], default: 'panel' },
  contentUpdatedAt: { type: Date, default: null },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  published: { type: Boolean, default: false },
  // Raised on every change that affects the public copy.
  revision: { type: Number, default: 0 },
  key: { type: String, default: '' },
  syncPending: { type: Boolean, default: false },
  nextSyncAt: { type: Date, default: null },
  syncAttempts: { type: Number, default: 0 },
}, { timestamps: true });

tenantTextFileSchema.index({ tenantId: 1, name: 1 }, { unique: true });
tenantTextFileSchema.index({ syncPending: 1, nextSyncAt: 1 });

module.exports = mongoose.model('TenantTextFile', tenantTextFileSchema);
