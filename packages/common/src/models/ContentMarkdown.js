const mongoose = require('mongoose');
const { Schema } = mongoose;

// One row per content whose Markdown file is (or will be) in public storage.
// It is both the work queue and the only record of which object belongs to which
// content, so a row is deleted only after storage confirmed the file is gone.
const contentMarkdownSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
  contentId: { type: Schema.Types.ObjectId, ref: 'Content', required: true },
  key: { type: String },
  status: { type: String, enum: ['pending', 'ready', 'failed', 'removing'], default: 'pending', required: true },
  // Raised on every new request, so work that started earlier cannot close a newer one.
  revision: { type: Number, default: 1 },
  priority: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  attempts: { type: Number, default: 0 },
  lockedUntil: { type: Date, default: null },
  lockToken: { type: String, default: null },
  hash: { type: String, default: '' },
  bytes: { type: Number, default: 0 },
  writtenAt: { type: Date, default: null },
  contentUpdatedAt: { type: Date, default: null },
  errorCode: { type: String, default: '' },
  unknownTypes: { type: [String], default: [] },
}, { timestamps: true });

contentMarkdownSchema.index({ tenantId: 1, contentId: 1 }, { unique: true });
contentMarkdownSchema.index({ tenantId: 1, status: 1 });
contentMarkdownSchema.index({ status: 1, priority: -1, nextAttemptAt: 1 });

module.exports = mongoose.model('ContentMarkdown', contentMarkdownSchema);
