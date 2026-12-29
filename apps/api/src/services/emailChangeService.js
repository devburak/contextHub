const { User, AuthMfaChallenge, ActivityLog } = require('@contexthub/common');
const accountProofService = require('./accountProofService');
const authEmailThrottle = require('./authEmailThrottle');
const { mailService } = require('./mailService');

function fail(message, code, statusCode = 400, retryAfterSeconds) {
  const error = new Error(message);
  Object.assign(error, { code, statusCode });
  if (retryAfterSeconds) error.retryAfterSeconds = retryAfterSeconds;
  throw error;
}

const normalize = (email) => String(email || '').trim().toLowerCase();
const confirmScope = (email) => ({ purpose: accountProofService.CONFIRM_ADDRESS, targetId: email });

async function loadUser(userId) {
  const user = await User.findById(userId);
  if (!user || user.status !== 'active') fail('Aktif kullanıcı bulunamadı', 'UserNotFound', 404);
  return user;
}

/** 1. adım: hesabın sahibi olduğunu kanıtlar ve yeni adrese kod gönderir. Adres henüz değişmez. */
async function requestChange(userId, payload = {}) {
  const user = await loadUser(userId);
  const newEmail = normalize(payload.newEmail);
  const proof = await accountProofService.verify(user, payload, { action: 'email-change' });
  if (!newEmail || newEmail === user.email) {
    fail('Yeni adres mevcut adresinizden farklı olmalı', 'EmailChangeSameAddress');
  }
  if (await User.exists({ email: newEmail })) {
    fail('Bu e-posta adresi kullanılıyor', 'EmailAlreadyInUse', 409);
  }
  // Adres başına sınır farklı adresler denenerek aşılabilir; kullanıcı başına da sayılır.
  const quota = await authEmailThrottle.consume('email-change-user', String(user._id));
  if (!quota.allowed) fail('Çok fazla kod istendi', 'AccountProofResendLimited', 429, quota.retryAfterSeconds);

  const challenge = await accountProofService.issueCode(user, confirmScope(newEmail), newEmail);
  // Posta gönderilemezse kullanıcının kanıt kodu yanmasın diye gönderimden sonra tüketilir.
  await proof.consume();
  return challenge;
}

/** 2. adım: yeni adresteki kodu doğrular, adresi değiştirir ve eski oturumları kapatır. */
async function confirmChange(userId, payload = {}, request = null) {
  const user = await loadUser(userId);
  const newEmail = normalize(payload.newEmail);
  const oldEmail = user.email;
  const code = await accountProofService.checkCode(user, confirmScope(newEmail), newEmail, payload);
  await code.consume();

  const now = new Date();
  const version = user.tokenVersion || 0;
  let updated;
  try {
    updated = await User.findOneAndUpdate(
      { _id: user._id, status: 'active', email: oldEmail,
        ...(version === 0 ? { $or: [{ tokenVersion: 0 }, { tokenVersion: { $exists: false } }] } : { tokenVersion: version }) },
      {
        $set: {
          email: newEmail,
          isEmailVerified: true,
          emailVerifiedAt: now,
          emailVerificationToken: null,
          emailVerificationTokenExpiresAt: null,
          resetPasswordToken: null,
          resetPasswordExpiresAt: null,
        },
        $inc: { tokenVersion: 1 },
      },
      { new: true }
    );
  } catch (error) {
    if (error.code === 11000) fail('Bu e-posta adresi kullanılıyor', 'EmailAlreadyInUse', 409);
    throw error;
  }
  if (!updated) fail('Hesap bu sırada değişti; yeniden deneyin', 'AccountProofCodeExpired', 409);

  const followUps = await Promise.allSettled([
    AuthMfaChallenge.collection.deleteMany({ userId: user._id }),
    ActivityLog.create({
      user: user._id,
      action: 'user.email.change',
      description: 'User changed their e-mail address',
      metadata: { ipAddress: request?.ip || null },
    }),
    mailService.sendMail({
      to: oldEmail,
      subject: 'ContextHub e-posta adresiniz değişti / Your e-mail address was changed',
      text: 'ContextHub hesabınızın e-posta adresi değiştirildi ve bu adres artık hesaba bağlı değil. Bu işlemi siz yapmadıysanız hemen support@ctxhub.net adresine yazın.\n\nThe e-mail address of your ContextHub account was changed and this address is no longer linked to it. If this was not you, contact support@ctxhub.net immediately.',
      html: '<p>ContextHub hesabınızın e-posta adresi değiştirildi ve bu adres artık hesaba bağlı değil. Bu işlemi siz yapmadıysanız hemen support@ctxhub.net adresine yazın.</p><p>The e-mail address of your ContextHub account was changed and this address is no longer linked to it. If this was not you, contact support@ctxhub.net immediately.</p>',
    }),
  ]);
  for (const result of followUps) {
    if (result.status === 'rejected') console.error('[EmailChangeService] Follow-up failed:', result.reason?.message);
  }
  return updated;
}

module.exports = { requestChange, confirmChange };
