const mongoose = require('mongoose');
const { Schema } = mongoose;

const apiTokenSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
  name: { type: String, required: true },
  hash: { type: String, required: true },
  role: {
    type: String,
    enum: ['viewer', 'author', 'editor', 'admin', 'owner'],
    default: 'viewer',
    required: true
  },
  scopes: {
    type: [{ type: String }],
    default: ['read']
  },
  permissions: {
    type: [{ type: String }],
    default: []
  },
  // false: the token may prepare drafts but not change what visitors see.
  // Tokens created before this field exists keep publishing.
  canPublish: { type: Boolean, default: true },
  expiresAt: { type: Date },
  lastUsedAt: { type: Date },
  lastAuditAt: { type: Date },
  revokedAt: { type: Date, default: null, index: true },
  revokedReason: { type: String, default: '', trim: true, maxlength: 200 },
  createdAt: { type: Date, default: Date.now },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' }
});

// Index
apiTokenSchema.index({ hash: 1 }, { unique: true });
apiTokenSchema.index({ tenantId: 1, hash: 1 });
apiTokenSchema.index({ tenantId: 1, scopes: 1 });
apiTokenSchema.index({ tenantId: 1, permissions: 1 });
apiTokenSchema.index({ tenantId: 1, revokedAt: 1 });

const ApiToken = mongoose.model('ApiToken', apiTokenSchema);

module.exports = ApiToken;
