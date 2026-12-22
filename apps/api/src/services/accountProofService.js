const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { User, AuthMfaChallenge } = require('@contexthub/common');
const { mailService } = require('./mailService');
const authEmailThrottle = require('./authEmailThrottle');

// Yıkıcı işlemlerden önce kimlik kanıtı: şifre ya da e-postaya gönderilen tek
// kullanımlık kod. Kod yalnızca şifresini hiç belirlememiş (Google ile açılmış)
// hesaplar için vardır; şifresi olan hesapta şifre zorunluluğunu gevşetmez.
const PURPOSES = Object.freeze({
  'account-delete': { tr: 'hesabınızı silmek', en: 'delete your account' },
  'tenant-delete': { tr: 'varlığınızı silmek', en: 'delete your tenant' },
  'tenant-restore': { tr: 'varlığınızı geri almak', en: 'restore your tenant' },
  'email-change': { tr: 'hesabınızın e-posta adresini değiştirmek', en: 'change your account e-mail address' },
});
const ACTIONS = Object.freeze(Object.keys(PURPOSES));
// Yeni adrese giden kod; kimlik kanıtı olarak istenemez, yalnızca emailChangeService kullanır.
const CONFIRM_ADDRESS = 'email-change-confirm';
const REASONS = Object.freeze({ ...PURPOSES,
  [CONFIRM_ADDRESS]: { tr: 'bu adresi bir ContextHub hesabına bağlamak', en: 'link this address to a ContextHub account' } });
const MAX_ATTEMPTS = 5;
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const TOKEN_PATTERN = /^[a-zA-Z0-9_-]{43}$/;
const CODE_PATTERN = /^\d{6}$/;

// Hassas route'ların ortak gövde şeması: ya şifre ya da kod + challenge.
const proofBodyProperties = Object.freeze({
  currentPassword: { type: 'string', minLength: 1, maxLength: 1024 },
  challengeToken: { type: 'string', pattern: TOKEN_PATTERN.source },
  code: { type: 'string', pattern: '^[0-9]{6}$' },
});
const proofBodyAnyOf = Object.freeze([
  { required: ['currentPassword'] },
  { required: ['challengeToken', 'code'] },
]);

const unwrap = (result) => (
  result && Object.prototype.hasOwnProperty.call(result, 'value') ? result.value : result
);
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Anahtar, yalnızca istemcide bulunan rastgele token'dır; veritabanında sadece
// özeti durduğu için sızan bir kayıttan 6 haneli kod denenerek bulunamaz.
function codeDigest(token, email, code) {
  return crypto.createHmac('sha256', token).update(`account-proof:${email.toLowerCase()}:${code}`).digest('hex');
}

function equalDigest(left, right) {
  const a = Buffer.from(String(left || ''), 'hex');
  const b = Buffer.from(String(right || ''), 'hex');
  return a.length === 32 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function fail(message, code, statusCode = 400, retryAfterSeconds) {
  const error = new Error(message);
  Object.assign(error, { code, statusCode });
  if (retryAfterSeconds) error.retryAfterSeconds = retryAfterSeconds;
  throw error;
}

function maskEmail(email) {
  const [local, domain] = String(email).split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

/**
 * passwordSet: false → şifre hiç belirlenmedi, true → belirlendi,
 * undefined → alan eklenmeden önce açılmış hesap (Google bağlıysa bilinemez).
 */
function methodsFor(user) {
  const codeAllowed = Boolean(user.googleSubject) && user.passwordSet !== true && Boolean(user.isEmailVerified);
  if (!codeAllowed) return ['password'];
  return user.passwordSet === false ? ['email_code'] : ['password', 'email_code'];
}

class AccountProofService {
  constructor({ userModel = User, collection = () => AuthMfaChallenge.collection,
    mailer = mailService, throttle = authEmailThrottle, now = () => Date.now() } = {}) {
    Object.assign(this, { userModel, collection, mailer, throttle, now });
  }

  async activeUser(userId) {
    const user = await this.userModel.findById(userId);
    if (!user || user.status !== 'active') fail('Aktif kullanıcı bulunamadı', 'UserNotFound', 404);
    return user;
  }

  async options(userId) {
    const user = await this.activeUser(userId);
    return { methods: methodsFor(user), maskedEmail: maskEmail(user.email) };
  }

  scope(action, tenantId) {
    if (!ACTIONS.includes(action) || (action.startsWith('tenant-') && !tenantId)) {
      fail('Geçersiz doğrulama işlemi', 'AccountProofMethodUnavailable');
    }
    return { purpose: action, targetId: action.startsWith('tenant-') ? String(tenantId) : null };
  }

  async sendCode(userId, { action, tenantId } = {}) {
    const scope = this.scope(action, tenantId);
    const user = await this.activeUser(userId);
    if (!methodsFor(user).includes('email_code')) {
      fail('Bu hesap için e-posta kodu kullanılamaz', 'AccountProofMethodUnavailable');
    }
    return this.issueCode(user, scope, user.email);
  }

  async issueCode(user, scope, recipient) {
    const now = this.now();
    const recent = await this.collection().findOne({
      userId: user._id, ...scope, emailSentAt: { $gt: new Date(now - RESEND_MS) },
    });
    if (recent) {
      fail('Yeni kod istemeden önce bekleyin', 'AccountProofResendLimited', 429,
        Math.max(1, Math.ceil((recent.emailSentAt.getTime() + RESEND_MS - now) / 1000)));
    }
    const quota = await this.throttle.consume(`account-proof-${scope.purpose}`, recipient);
    if (!quota.allowed) {
      fail('Çok fazla kod istendi', 'AccountProofResendLimited', 429, quota.retryAfterSeconds);
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const code = crypto.randomInt(0, 1000000).toString().padStart(6, '0');
    const expiresAt = new Date(now + CODE_TTL_MS);
    // Yeni kod eskisini geçersiz kılar.
    await this.collection().deleteMany({ userId: user._id, ...scope });
    await this.collection().insertOne({
      _id: hashToken(token), userId: user._id, ...scope, tokenVersion: user.tokenVersion || 0,
      attempts: 0, emailCodeHash: codeDigest(token, recipient, code),
      createdAt: new Date(now), emailSentAt: new Date(now), expiresAt,
    });

    let sent = false;
    try {
      const reason = REASONS[scope.purpose];
      sent = await this.mailer.sendMail({
        to: recipient,
        subject: 'ContextHub onay kodunuz / confirmation code',
        text: `ContextHub: ${code}\n\nBu kod ${reason.tr} için istendi ve 10 dakika geçerlidir. Siz istemediyseniz kodu kimseyle paylaşmayın ve hesabınızın güvenliğini kontrol edin.\n\nThis code was requested to ${reason.en} and expires in 10 minutes. If you did not request it, do not share it and review your account security.`,
        html: `<p>ContextHub</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>Bu kod ${reason.tr} için istendi ve 10 dakika geçerlidir. Siz istemediyseniz kodu kimseyle paylaşmayın ve hesabınızın güvenliğini kontrol edin.</p><p>This code was requested to ${reason.en} and expires in 10 minutes. If you did not request it, do not share it and review your account security.</p>`,
      });
    } catch (error) {
      console.error('[AccountProofService] Code e-mail failed:', error.message);
    }
    if (!sent) {
      await this.collection().deleteOne({ _id: hashToken(token) });
      fail('Kod e-postası gönderilemedi', 'AccountProofEmailUnavailable', 503);
    }
    return { challengeToken: token, maskedEmail: maskEmail(recipient), expiresAt,
      retryAfterSeconds: RESEND_MS / 1000 };
  }

  /**
   * Kanıtı doğrular ve `consume` döner. Çağıran, diğer ön koşullar da geçtikten
   * sonra ilk yazmadan hemen önce `consume` etmelidir; böylece kod bir kez
   * kullanılır ama yanlış yazılmış bir onay metni yüzünden boşa gitmez.
   */
  async verify(user, { currentPassword, challengeToken, code } = {}, { action, tenantId } = {}) {
    const available = methodsFor(user);
    if (!challengeToken && !code) {
      if (!available.includes('password')) {
        fail('Bu hesapta şifre yok; e-posta kodu kullanın', 'AccountProofMethodUnavailable');
      }
      if (!currentPassword || !await bcrypt.compare(currentPassword, user.password)) {
        fail('Şifre hatalı', 'InvalidPassword', 401);
      }
      return { method: 'password', consume: async () => {} };
    }

    const scope = this.scope(action, tenantId);
    if (!available.includes('email_code')) {
      fail('Bu hesap için e-posta kodu kullanılamaz', 'AccountProofMethodUnavailable');
    }
    return { method: 'email_code', ...await this.checkCode(user, scope, user.email, { challengeToken, code }) };
  }

  async checkCode(user, scope, recipient, { challengeToken, code } = {}) {
    if (!TOKEN_PATTERN.test(String(challengeToken || '')) || !CODE_PATTERN.test(String(code || ''))) {
      fail('Kod hatalı', 'AccountProofCodeInvalid');
    }
    const live = () => ({ _id: hashToken(challengeToken), userId: user._id, ...scope,
      tokenVersion: user.tokenVersion || 0, expiresAt: { $gt: new Date(this.now()) } });
    // Deneme hakkı karşılaştırmadan önce atomik düşülür; paralel istekler sınırı aşamaz.
    const record = unwrap(await this.collection().findOneAndUpdate(
      { ...live(), attempts: { $lt: MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    ));
    if (!record) fail('Kodun süresi doldu veya deneme hakkı bitti', 'AccountProofCodeExpired');
    if (!equalDigest(record.emailCodeHash, codeDigest(challengeToken, recipient, code))) {
      fail('Kod hatalı', 'AccountProofCodeInvalid');
    }
    return {
      consume: async () => {
        const used = unwrap(await this.collection().findOneAndDelete(live()));
        if (!used) fail('Kod daha önce kullanıldı', 'AccountProofCodeExpired');
      },
    };
  }
}

module.exports = new AccountProofService();
Object.assign(module.exports, { AccountProofService, ACTIONS, CONFIRM_ADDRESS, methodsFor, proofBodyProperties, proofBodyAnyOf });
