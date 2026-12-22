const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { Schema } = mongoose;

const userSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant' },
  email: { type: String, required: true, unique: true, trim: true, lowercase: true },
  googleSubject: { type: String },
  googleLinkVersion: { type: Number, default: 0 },
  password: { type: String, required: true },
  // Kullanıcı bir şifre belirledi mi? Google ile açılan hesapta rastgele şifre
  // saklandığı için false olur. Alan yoksa (eski hesap) durum bilinmiyordur.
  passwordSet: { type: Boolean },
  firstName: { type: String },
  lastName: { type: String },
  name: { type: String },
  status: {
    type: String,
    default: 'active',
    enum: ['active', 'inactive', 'suspended', 'pending', 'deletion_pending', 'deleted'],
    index: true,
  },
  platformRole: {
    type: String,
    enum: ['none', 'support', 'admin'],
    default: 'none',
    index: true,
  },
  isEmailVerified: { type: Boolean, default: false },
  emailVerifiedAt: { type: Date },
  // Profilden son adres değişikliği; emailVerifiedAt daha eskiyse yeni adres kanıtlanmamıştır.
  emailChangedAt: { type: Date },
  emailVerificationToken: { type: String },
  emailVerificationTokenExpiresAt: { type: Date },
  lastLoginAt: { type: Date },
  resetPasswordToken: { type: String },
  resetPasswordExpiresAt: { type: Date },
  mustChangePassword: { type: Boolean, default: false },
  // Arayüz ve bildirim dili tercihi. null = tercih belirtilmemiş; istemci
  // tarayıcı diline göre karar verir (bkz. apps/admin/src/lib/localePreference.js).
  language: { type: String, enum: ['tr', 'en', null], default: null },
  tokenVersion: { type: Number, default: 0 },
  mfa: {
    methods: { type: [{ type: String, enum: ['totp', 'email'] }], default: [] },
    totpSecret: { type: String, select: false },
    totpLastStep: { type: Number, default: -1, select: false },
    recoveryCodeHashes: { type: [String], default: undefined, select: false },
    enrolledAt: { type: Date },
    reminderAfter: { type: Date },
  },
  deletionRequestedAt: { type: Date, default: null },
  deletedAt: { type: Date, default: null, index: true },
  deletionRequestId: { type: String, default: null, trim: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' }
}, {
  skipTenantEnforcement: true
});

// Pre-save middleware to hash password and update updatedAt
userSchema.pre('save', async function(next) {
  // Hash password if it's modified
  if (this.isModified('password')) {
    // Yeni kayıtta açıkça verilen false korunur; sonraki her yazma kullanıcının şifresidir.
    if (!this.isNew || this.passwordSet === undefined) this.passwordSet = true;
    this.password = await bcrypt.hash(this.password, 12);
  }
  
  // Keep derived name in sync when first/last name values exist
  if (this.isModified('firstName') || this.isModified('lastName')) {
    const parts = [this.firstName, this.lastName].filter(Boolean);
    if (parts.length) {
      this.name = parts.join(' ').trim();
    }
  }
  
  this.updatedAt = new Date();
  next();
});

// Pre-findOneAndUpdate middleware to update updatedAt field
userSchema.pre('findOneAndUpdate', function(next) {
  this.set({ updatedAt: new Date() });
  next();
});

// Method to compare password
userSchema.methods.comparePassword = async function(candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

// Remove password from JSON output
userSchema.methods.toJSON = function() {
  const user = this.toObject();
  delete user.password;
  if (user.mfa) {
    delete user.mfa.totpSecret;
    delete user.mfa.totpLastStep;
    delete user.mfa.recoveryCodeHashes;
  }
  return user;
};

userSchema.index({ googleSubject: 1 }, { unique: true, partialFilterExpression: { googleSubject: { $type: 'string' } } });

// Index
userSchema.index({ email: 1 }, { unique: true });
userSchema.index(
  { deletionRequestId: 1 },
  {
    unique: true,
    partialFilterExpression: { deletionRequestId: { $type: 'string' } },
  }
);

// Reset and verification tokens are looked up by the SHA-256 hash stored here.
// Partial so the many users without an outstanding token are not indexed.
userSchema.index(
  { resetPasswordToken: 1 },
  { partialFilterExpression: { resetPasswordToken: { $type: 'string' } } }
);
userSchema.index(
  { emailVerificationToken: 1 },
  { partialFilterExpression: { emailVerificationToken: { $type: 'string' } } }
);

const User = mongoose.model('User', userSchema);

module.exports = User;
