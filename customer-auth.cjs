const crypto = require('node:crypto');
const brand = require('./brand.cjs');

const TTL = 5 * 60 * 1000;
const COOLDOWN = 60 * 1000;
const WINDOW = 60 * 60 * 1000;
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const emailAddress = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const validEmail = (email) => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
function failure(status, message, code) { return Object.assign(new Error(message), { status, code }); }

// Never log provider messages: SMTP errors can contain recipients or message content.
function diagnosticCode(error) {
  const allowed = ['database_unavailable', 'otp_secret_missing', 'otp_secret_short', 'smtp_not_configured',
    'EAUTH', 'ECONNECTION', 'ECONNREFUSED', 'ETIMEDOUT', 'ESOCKET', 'ETLS', 'EENVELOPE', 'EMESSAGE',
    'app/invalid-credential', 'auth/insufficient-permission', 'auth/internal-error', 'auth/network-request-failed'];
  if (allowed.includes(error?.code)) return error.code;
  const firestoreCodes = { 4: 'firestore_deadline_exceeded', 7: 'firestore_permission_denied', 14: 'firestore_unavailable', 16: 'firestore_unauthenticated' };
  return Object.hasOwn(firestoreCodes, error?.code) ? firestoreCodes[error.code] : 'internal_error';
}

function createCustomerAuth({ database, auth, sendMail, secret, timestamp, orderResponse, now = Date.now, logError = console.error, log = console.log }) {
  const emailId = (email) => hash(email).slice(0, 12);
  const diagnostic = (event, email, detail = '') => log(`[Customer Auth] ${event} emailId=${emailId(email)}${detail ? ` ${detail}` : ''}`);
  const digest = (otpSecret, email, challenge, code) => crypto.createHmac('sha256', otpSecret).update(`${email}\0${challenge}\0${code}`).digest('hex');
  function ready() {
    const otpSecret = secret();
    const code = !database ? 'database_unavailable' : !otpSecret ? 'otp_secret_missing' : Buffer.byteLength(otpSecret) < 32 ? 'otp_secret_short' : null;
    log(`[Customer Auth] otp-secret configured=${Boolean(otpSecret)} validLength=${!code || code === 'database_unavailable'}`);
    if (code) throw failure(503, 'Sign in is temporarily unavailable. Please try again later.', code);
    return otpSecret;
  }
  async function sendCode(emailValue, ip) {
    const email = emailAddress(emailValue);
    diagnostic('send-code received', email);
    if (!validEmail(email)) throw failure(400, 'Enter a valid email address.');
    const otpSecret = ready();
    const time = now();
    let code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const challenge = crypto.randomUUID();
    const ref = database.collection('customerOtp').doc(hash(email));
    const ipRef = database.collection('customerAuthLimits').doc(hash(ip || 'unknown'));
    await database.runTransaction(async (tx) => {
      const [snapshot, ipSnapshot] = await Promise.all([tx.get(ref), tx.get(ipRef)]);
      const previous = snapshot.data() || {};
      const address = ipSnapshot.data() || {};
      const emailCount = time - (previous.windowStart || 0) < WINDOW ? previous.sentCount || 0 : 0;
      const ipCount = time - (address.windowStart || 0) < WINDOW ? address.count || 0 : 0;
      if (time < (previous.nextSendAt || 0) || emailCount >= 5 || ipCount >= 20) {
        throw failure(429, 'Please wait before requesting another code. Try again in an hour if the limit persists.');
      }
      // A resend must not accidentally issue the same six digits as the active code.
      while (previous.digest && digest(otpSecret, email, previous.challenge, code) === previous.digest) {
        code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      }
      tx.set(ref, { challenge, digest: digest(otpSecret, email, challenge, code), expiresAt: time + TTL,
        nextSendAt: time + COOLDOWN, attempts: 0, consumed: false,
        sentCount: emailCount + 1, windowStart: emailCount ? previous.windowStart : time });
      tx.set(ipRef, { count: ipCount + 1, windowStart: ipCount ? address.windowStart : time });
    });
    diagnostic('otp-record written', email);
    try {
      await sendMail({ to: email, subject: `Your ${brand.name} verification code`,
        text: `Your ${brand.name} verification code is ${code}. It expires in five minutes. Do not share this code. If you did not request it, ignore this email.` });
    } catch (error) {
      logError(`[Customer Auth] send-code email delivery failed: ${diagnosticCode(error)}`);
      // An ambiguous SMTP failure must not leave a usable challenge behind.
      await database.runTransaction(async (tx) => {
        const snapshot = await tx.get(ref);
        if (snapshot.data()?.challenge === challenge) tx.update(ref, { consumed: true, digest: '' });
      });
      throw failure(503, 'We could not send your code. Please wait a minute and try again.');
    }
    return { success: true, cooldownSeconds: 60 };
  }
  async function verifyCode(emailValue, code) {
    const email = emailAddress(emailValue);
    diagnostic('verify-code received', email);
    const otpSecret = ready();
    const rejected = (reason = 'otp_incorrect') => failure(400, 'Code is incorrect or expired. Request a new code if needed.', reason);
    if (!validEmail(email) || typeof code !== 'string' || !/^\d{6}$/.test(code)) throw rejected();
    const ref = database.collection('customerOtp').doc(hash(email));
    const result = await database.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      const record = snapshot.data();
      if (!record) return 'otp_missing';
      if (record.expiresAt <= now()) return 'otp_expired';
      if (record.consumed || record.attempts >= 5) return 'otp_incorrect';
      if (typeof record.challenge !== 'string' || !/^[a-f\d]{64}$/i.test(record.digest || '')) return 'otp_record_invalid';
      const matches = crypto.timingSafeEqual(Buffer.from(record.digest, 'hex'), Buffer.from(digest(otpSecret, email, record.challenge, code), 'hex'));
      tx.update(ref, { attempts: record.attempts + 1, ...(matches ? { consumed: true, digest: '' } : {}) });
      return matches ? 'otp_matched' : 'otp_incorrect';
    });
    const recordState = result === 'otp_missing' ? 'not_found' : 'found';
    const expiry = result === 'otp_expired' ? 'failed' : result === 'otp_missing' ? 'not_checked' : 'passed';
    const comparison = result === 'otp_matched' ? 'passed' : result === 'otp_incorrect' ? 'failed' : 'not_checked';
    diagnostic('verify-code record', email, `record=${recordState} result=${result} expiry=${expiry} comparison=${comparison}`);
    if (result !== 'otp_matched') throw rejected(result === 'otp_record_invalid' ? 'otp_incorrect' : result);
    let user;
    try { user = await auth().getUserByEmail(email); } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
      try { user = await auth().createUser({ email, emailVerified: true }); } catch (creationError) {
        if (creationError.code !== 'auth/email-already-exists') throw creationError;
        user = await auth().getUserByEmail(email);
      }
    }
    // Customer OTP must never become an alternate entry to privileged accounts.
    if (user.disabled || user.customClaims?.admin || user.providerData?.some((p) => p.providerId === 'password')) throw rejected();
    if (!user.emailVerified) user = await auth().updateUser(user.uid, { emailVerified: true });
    return { success: true, token: await auth().createCustomToken(user.uid) };
  }
  async function identity(req, optional = false) {
    const authorization = req.get('authorization');
    if (!authorization && optional) return null;
    const match = authorization?.match(/^Bearer (\S+)$/i);
    if (!match) throw failure(401, 'Please sign in to continue.');
    try {
      const token = await auth().verifyIdToken(match[1], true);
      if (!token.email_verified || !token.email) throw new Error('unverified');
      return token;
    } catch { throw failure(401, 'Your session has expired. Please sign in again.'); }
  }
  async function profile(identity, patch) {
    const user = await auth().getUser(identity.uid);
    if (!user.emailVerified || user.disabled) throw failure(401, 'Please sign in again.');
    if (patch && (Object.keys(patch).some((key) => !['displayName', 'phoneNumber'].includes(key))
      || typeof patch.displayName !== 'string' || patch.displayName.trim().length > 100
      || typeof patch.phoneNumber !== 'string' || !/^[+\d ()-]{0,25}$/.test(patch.phoneNumber))) {
      throw failure(400, 'Enter a name up to 100 characters and a valid phone number.');
    }
    const ref = database.collection('users').doc(user.uid);
    await database.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      const old = snapshot.data() || {};
      tx.set(ref, { uid: user.uid, email: user.email, emailVerified: true,
        displayName: patch ? patch.displayName.trim() : old.displayName ?? user.displayName ?? '',
        phoneNumber: patch ? patch.phoneNumber.trim() : old.phoneNumber ?? user.phoneNumber ?? '',
        photoURL: old.photoURL || user.photoURL || '',
        provider: user.providerData?.map((p) => p.providerId).join(',') || 'email-otp',
        createdAt: old.createdAt || timestamp(), updatedAt: timestamp() }, { merge: true });
    });
    const result = (await ref.get()).data();
    return { ...result, createdAt: result.createdAt?.toDate?.().toISOString() || result.createdAt,
      updatedAt: result.updatedAt?.toDate?.().toISOString() || result.updatedAt };
  }
  async function orders(identity, id) {
    if (id) {
      if (!/^[A-Za-z0-9_-]{1,150}$/.test(id)) throw failure(404, 'Order not found.');
      const snapshot = await database.collection('orders').doc(id).get();
      const order = snapshot.data();
      if (!order || order.customerUid !== identity.uid || order.status !== 'paid') throw failure(404, 'Order not found.');
      return orderResponse(id, order);
    }
    const snapshot = await database.collection('orders').where('customerUid', '==', identity.uid).get();
    return snapshot.docs.filter((doc) => doc.data().status === 'paid')
      .map((doc) => orderResponse(doc.id, doc.data()))
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  }
  const route = (handler) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { return res.json(await handler(req)); } catch (error) {
      const category = diagnosticCode(error);
      const status = error.status || (category === 'internal_error' ? 500 : 503);
      if (status >= 500) logError(`[Customer Auth] ${req.route.path} failed: ${category}`);
      const publicCode = ['otp_missing', 'otp_expired', 'otp_incorrect'].includes(error.code) ? error.code
        : status >= 500 ? 'otp_unavailable' : error.status === 429 ? 'rate_limited' : 'invalid_request';
      return res.status(status).json({ success: false, code: publicCode, message: error.status ? error.message : 'Account service is temporarily unavailable. Please try again.' });
    }
  };
  function register(app) {
    app.post('/api/customer/send-code', route((req) => sendCode(req.body?.email, req.ip)));
    app.post('/api/customer/verify-code', route((req) => verifyCode(req.body?.email, req.body?.code)));
    app.get('/api/customer/profile', route(async (req) => ({ profile: await profile(await identity(req)) })));
    app.patch('/api/customer/profile', route(async (req) => ({ profile: await profile(await identity(req), req.body) })));
    app.get('/api/customer/orders', route(async (req) => ({ orders: await orders(await identity(req)) })));
    app.get('/api/customer/orders/:id', route(async (req) => ({ order: await orders(await identity(req), req.params.id) })));
  }
  return { sendCode, verifyCode, identity, profile, orders, register };
}
module.exports = { createCustomerAuth };
