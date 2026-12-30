/**
 * Sign-in for the exam platform: Google, Microsoft (Outlook/Hotmail/Live/work), Apple, and a one-time e-mail link
 * for every other address. Anyone with an account may sign in — there are no access codes.
 *
 * Providers are switched on by environment variables (see readme.md):
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
 *   MS_CLIENT_ID / MS_CLIENT_SECRET
 *   APPLE_CLIENT_ID (Services ID) / APPLE_TEAM_ID / APPLE_KEY_ID / APPLE_PRIVATE_KEY
 *   SMTP_USER + SMTP_PASS (Gmail app password) or SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS  → e-mail link
 *   BASE_URL (e.g. https://exam.medserbiaconsultings.gr)
 *
 * The authorization-code flow runs on the server (state + nonce + PKCE, single-use state bound to the browser by a
 * cookie); the ID token is verified against the provider's published keys. Sessions are random tokens stored hashed
 * in SQLite and sent in an httpOnly cookie.
 */
'use strict';
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { SignJWT, jwtVerify, createRemoteJWKSet, decodeJwt, importPKCS8 } = require('jose');

const COOKIE = 'msc_sid';
const BIND_COOKIE = 'msc_oauth';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 14);
const STATE_TTL_MIN = 15;
const MAGIC_TTL_MIN = 15;
const outbox = [];                        // used when MAIL_TRANSPORT=memory (tests)

const rand = n => crypto.randomBytes(n).toString('base64url');
const sha256hex = s => crypto.createHash('sha256').update(s).digest('hex');
const sha256b64u = s => crypto.createHash('sha256').update(s).digest('base64url');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function safeNext(next) {
  if (typeof next !== 'string') return '/';
  if (!/^\/[A-Za-z0-9._~\/\-]*(\?[A-Za-z0-9._~=&%\-]*)?$/.test(next) || next.startsWith('//')) return '/';
  return next;
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function ov(prefix, key, fallback) { return process.env[`${prefix}_${key}`] || fallback; }

function providerTable() {
  const e = process.env;
  const t = {};
  if (e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET) {
    t.google = {
      id: 'google', label: 'Google', clientId: e.GOOGLE_CLIENT_ID, clientSecret: async () => e.GOOGLE_CLIENT_SECRET,
      authUrl: ov('GOOGLE', 'AUTH_URL', 'https://accounts.google.com/o/oauth2/v2/auth'),
      tokenUrl: ov('GOOGLE', 'TOKEN_URL', 'https://oauth2.googleapis.com/token'),
      jwksUrl: ov('GOOGLE', 'JWKS_URL', 'https://www.googleapis.com/oauth2/v3/certs'),
      issuer: () => (e.GOOGLE_ISSUER ? [e.GOOGLE_ISSUER] : ['https://accounts.google.com', 'accounts.google.com']),
      scope: 'openid email profile', pkce: true, extra: { prompt: 'select_account' }
    };
  }
  if (e.MS_CLIENT_ID && e.MS_CLIENT_SECRET) {
    t.microsoft = {
      id: 'microsoft', label: 'Microsoft', clientId: e.MS_CLIENT_ID, clientSecret: async () => e.MS_CLIENT_SECRET,
      authUrl: ov('MS', 'AUTH_URL', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'),
      tokenUrl: ov('MS', 'TOKEN_URL', 'https://login.microsoftonline.com/common/oauth2/v2.0/token'),
      jwksUrl: ov('MS', 'JWKS_URL', 'https://login.microsoftonline.com/common/discovery/v2.0/keys'),
      // the issuer contains the tenant of the signed-in account, so it is derived from the token itself
      issuer: payload => [e.MS_ISSUER || `https://login.microsoftonline.com/${payload.tid}/v2.0`],
      scope: 'openid email profile', pkce: true, extra: { prompt: 'select_account' }
    };
  }
  if (e.APPLE_CLIENT_ID && e.APPLE_TEAM_ID && e.APPLE_KEY_ID && e.APPLE_PRIVATE_KEY) {
    t.apple = {
      id: 'apple', label: 'Apple', clientId: e.APPLE_CLIENT_ID,
      clientSecret: async () => {
        const key = await importPKCS8(e.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n'), 'ES256');
        return new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: e.APPLE_KEY_ID })
          .setIssuer(e.APPLE_TEAM_ID).setSubject(e.APPLE_CLIENT_ID).setAudience('https://appleid.apple.com')
          .setIssuedAt().setExpirationTime('10m').sign(key);
      },
      authUrl: ov('APPLE', 'AUTH_URL', 'https://appleid.apple.com/auth/authorize'),
      tokenUrl: ov('APPLE', 'TOKEN_URL', 'https://appleid.apple.com/auth/token'),
      jwksUrl: ov('APPLE', 'JWKS_URL', 'https://appleid.apple.com/auth/keys'),
      issuer: () => [e.APPLE_ISSUER || 'https://appleid.apple.com'],
      scope: 'name email', pkce: false, extra: { response_mode: 'form_post' }
    };
  }
  return t;
}

let _mailer;                                                // created once (undefined = not yet looked at)
function mailerFor() {
  const e = process.env;
  if (e.MAIL_TRANSPORT === 'memory') return { sendMail: async m => { outbox.push(m); return {}; }, from: 'test@localhost' };
  if (_mailer !== undefined) return _mailer;
  const nodemailer = require('nodemailer');
  if (e.SMTP_HOST && e.SMTP_USER && e.SMTP_PASS) {
    const tr = nodemailer.createTransport({ host: e.SMTP_HOST, port: Number(e.SMTP_PORT || 587), secure: Number(e.SMTP_PORT) === 465, auth: { user: e.SMTP_USER, pass: e.SMTP_PASS } });
    _mailer = { sendMail: m => tr.sendMail(m), from: e.MAIL_FROM || e.SMTP_USER };
  } else if (e.SMTP_USER && e.SMTP_PASS) {
    const tr = nodemailer.createTransport({ service: 'gmail', auth: { user: e.SMTP_USER, pass: e.SMTP_PASS } });
    _mailer = { sendMail: m => tr.sendMail(m), from: e.MAIL_FROM || e.SMTP_USER };
  } else {
    _mailer = null;
  }
  return _mailer;
}

const T = {
  el: {
    mailSubject: 'Σύνδεση στην πλατφόρμα εξετάσεων MEDSERBIA CONSULTINGS',
    mailBody: link => `Πατήστε τον παρακάτω σύνδεσμο για να συνδεθείτε (ισχύει για ${MAGIC_TTL_MIN} λεπτά και χρησιμοποιείται μία φορά):\n\n${link}\n\nΑν δεν ζητήσατε εσείς σύνδεση, αγνοήστε αυτό το μήνυμα.`,
    contTitle: 'Σύνδεση', contText: 'Πατήστε για να ολοκληρωθεί η σύνδεσή σας.', contBtn: 'Συνέχεια', badTitle: 'Ο σύνδεσμος δεν ισχύει', badText: 'Ο σύνδεσμος έχει λήξει ή έχει ήδη χρησιμοποιηθεί. Ζητήστε νέο από τη σελίδα σύνδεσης.', back: 'Επιστροφή'
  },
  en: {
    mailSubject: 'Sign in to the MEDSERBIA CONSULTINGS exam platform',
    mailBody: link => `Click the link below to sign in (valid for ${MAGIC_TTL_MIN} minutes, single use):\n\n${link}\n\nIf you did not request this, you can ignore this message.`,
    contTitle: 'Sign in', contText: 'Click to complete your sign-in.', contBtn: 'Continue', badTitle: 'This link is not valid', badText: 'The link has expired or was already used. Please request a new one from the sign-in page.', back: 'Back'
  }
};

module.exports = function mountAuth(app, db, { getClientIP }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT,
      phone TEXT,
      provider TEXT,
      provider_sub TEXT,
      blocked INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_login DATETIME
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      ip TEXT, ua TEXT
    );
    CREATE TABLE IF NOT EXISTS auth_states (
      state TEXT PRIMARY KEY, provider TEXT NOT NULL, nonce TEXT NOT NULL, verifier TEXT NOT NULL, bind TEXT NOT NULL,
      next TEXT, lang TEXT, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS email_tokens (
      token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, next TEXT, lang TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
    );
  `);

  const now = () => Math.floor(Date.now() / 1000);
  const baseUrl = req => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const isSecure = req => baseUrl(req).startsWith('https://');
  const jwksCache = new Map();
  const jwksFor = url => { if (!jwksCache.has(url)) jwksCache.set(url, createRemoteJWKSet(new URL(url))); return jwksCache.get(url); };

  function setCookie(req, res, name, value, maxAgeSec, sameSite) {
    const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', `SameSite=${sameSite || 'Lax'}`, `Max-Age=${maxAgeSec}`];
    if (isSecure(req)) parts.push('Secure');
    const prev = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', (Array.isArray(prev) ? prev : prev ? [prev] : []).concat(parts.join('; ')));
  }
  function clearCookie(req, res, name) { setCookie(req, res, name, '', 0); }

  // ---- sessions
  function createSession(req, res, userId) {
    const token = rand(32);
    const t = now();
    db.prepare('INSERT INTO auth_sessions (id, user_id, created_at, expires_at, last_seen, ip, ua) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(sha256hex(token), userId, t, t + SESSION_DAYS * 86400, t, getClientIP(req), String(req.headers['user-agent'] || '').slice(0, 200));
    db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(t);
    setCookie(req, res, COOKIE, token, SESSION_DAYS * 86400, 'Lax');
  }
  function sessionUser(req) {
    const token = parseCookies(req)[COOKIE];
    if (!token) return null;
    const row = db.prepare(`SELECT u.*, s.id AS sid, s.last_seen FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > ?`).get(sha256hex(token), now());
    if (!row || row.blocked) return null;
    if (now() - row.last_seen > 300) db.prepare('UPDATE auth_sessions SET last_seen = ? WHERE id = ?').run(now(), row.sid);
    return row;
  }
  function requireUser(req, res, next) {
    const u = sessionUser(req);
    if (!u) return res.status(401).json({ error: 'login_required' });
    req.user = u;
    next();
  }
  function upsertUser({ email, name, provider, sub }) {
    email = email.toLowerCase().trim();
    let u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!u) {
      const id = db.prepare('INSERT INTO users (email, name, provider, provider_sub, last_login) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)')
        .run(email, name || email.split('@')[0], provider, sub || null).lastInsertRowid;
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    }
    db.prepare('UPDATE users SET provider = ?, provider_sub = COALESCE(?, provider_sub), name = COALESCE(NULLIF(name, \'\'), ?), last_login = CURRENT_TIMESTAMP WHERE id = ?')
      .run(provider, sub || null, name || null, u.id);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
  }

  // ---- same-origin guard for state-changing API calls (the cookie is also SameSite=Lax)
  function sameOriginGuard(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.get('origin');
    if (origin) {
      try { if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'bad_origin' }); }
      catch (e) { return res.status(403).json({ error: 'bad_origin' }); }
    }
    next();
  }
  app.use('/api/', sameOriginGuard);

  const startLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 40, standardHeaders: true, legacyHeaders: false });
  const emailLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 6, standardHeaders: true, legacyHeaders: false, message: { error: 'too_many_requests' } });

  // ---- public info for the login screen
  app.get('/api/auth/providers', (req, res) => {
    res.json({ providers: Object.values(providerTable()).map(p => ({ id: p.id, label: p.label })), email: !!mailerFor() });
  });

  // ---- OAuth / OIDC authorization-code flow
  app.get('/auth/:provider/start', startLimiter, (req, res) => {
    const p = providerTable()[req.params.provider];
    if (!p) return res.status(404).send('Unknown or disabled provider');
    const state = rand(24), nonce = rand(16), verifier = rand(32), bind = rand(16);
    db.prepare('DELETE FROM auth_states WHERE created_at < ?').run(now() - STATE_TTL_MIN * 60);
    db.prepare('INSERT INTO auth_states (state, provider, nonce, verifier, bind, next, lang, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(state, p.id, nonce, verifier, bind, safeNext(req.query.next), req.query.lang === 'en' ? 'en' : 'el', now());
    setCookie(req, res, BIND_COOKIE, bind, STATE_TTL_MIN * 60, isSecure(req) ? 'None' : 'Lax');   // None: Apple posts back cross-site
    const q = new URLSearchParams({ client_id: p.clientId, redirect_uri: `${baseUrl(req)}/auth/${p.id}/callback`, response_type: 'code', scope: p.scope, state, nonce, ...p.extra });
    if (p.pkce) { q.set('code_challenge', sha256b64u(verifier)); q.set('code_challenge_method', 'S256'); }
    res.redirect(`${p.authUrl}?${q.toString()}`);
  });

  async function oauthCallback(req, res, params) {
    const fail = (code, lang) => res.redirect(`${lang === 'en' ? '/index-en.html' : '/'}?login_error=${code}`);
    const row = params.state ? db.prepare('SELECT * FROM auth_states WHERE state = ?').get(String(params.state)) : null;
    if (!row || row.provider !== req.params.provider || row.created_at < now() - STATE_TTL_MIN * 60) return fail('state');
    db.prepare('DELETE FROM auth_states WHERE state = ?').run(row.state);                       // single use
    clearCookie(req, res, BIND_COOKIE);
    if (parseCookies(req)[BIND_COOKIE] !== row.bind) return fail('state', row.lang);
    if (params.error) return fail('denied', row.lang);
    const p = providerTable()[row.provider];
    if (!p || !params.code) return fail('provider', row.lang);

    try {
      const body = new URLSearchParams({ grant_type: 'authorization_code', code: String(params.code), redirect_uri: `${baseUrl(req)}/auth/${p.id}/callback`, client_id: p.clientId, client_secret: await p.clientSecret() });
      if (p.pkce) body.set('code_verifier', row.verifier);
      const tr = await fetch(p.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body });
      const tok = await tr.json().catch(() => ({}));
      if (!tr.ok || !tok.id_token) { console.log('[auth] token exchange failed', p.id, tr.status, tok.error || ''); return fail('token', row.lang); }

      const unverified = decodeJwt(tok.id_token);
      const { payload } = await jwtVerify(tok.id_token, jwksFor(p.jwksUrl), { audience: p.clientId, issuer: p.issuer(unverified), clockTolerance: 30 });
      if (payload.nonce !== row.nonce) return fail('nonce', row.lang);
      // Work/school (Entra) tenants can put any address in the "email" claim without proving they own it.
      // Only personal Microsoft accounts (Outlook/Hotmail/Live) are accepted, unless MS_ALLOW_WORK=1.
      if (p.id === 'microsoft' && !process.env.MS_ALLOW_WORK && payload.tid !== (process.env.MS_CONSUMER_TID || '9188040d-6c67-4c5b-b112-36a304b66dad')) return fail('workacct', row.lang);

      let email = payload.email || (typeof payload.preferred_username === 'string' && payload.preferred_username.includes('@') ? payload.preferred_username : '');
      if (!EMAIL_RE.test(email || '')) return fail('noemail', row.lang);
      if (payload.email_verified === false || payload.email_verified === 'false') return fail('unverified', row.lang);
      let name = payload.name || [payload.given_name, payload.family_name].filter(Boolean).join(' ');
      if (!name && p.id === 'apple' && params.user) { try { const u = JSON.parse(params.user); name = [u.name && u.name.firstName, u.name && u.name.lastName].filter(Boolean).join(' '); } catch (e) { /* ignore */ } }
      const user = upsertUser({ email, name, provider: p.id, sub: payload.sub });
      if (user.blocked) return fail('blocked', row.lang);
      createSession(req, res, user.id);
      return res.redirect(safeNext(row.next));
    } catch (e) {
      console.log('[auth] callback error', p.id, e.code || e.message);
      return fail('verify', row.lang);
    }
  }
  app.get('/auth/:provider/callback', (req, res) => oauthCallback(req, res, req.query));
  app.post('/auth/:provider/callback', express_urlencoded(), (req, res) => oauthCallback(req, res, req.body || {}));

  // ---- one-time e-mail link (works for every address)
  app.post('/api/auth/email/request', emailLimiter, async (req, res) => {
    const mailer = mailerFor();
    if (!mailer) return res.status(503).json({ error: 'email_unavailable' });
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const lang = (req.body || {}).lang === 'en' ? 'en' : 'el';
    if (!EMAIL_RE.test(email) || email.length > 160) return res.status(400).json({ error: 'invalid_email' });
    const recent = db.prepare('SELECT COUNT(*) AS c FROM email_tokens WHERE email = ? AND created_at > ?').get(email, now() - 3600).c;
    if (recent < 3) {
      const token = rand(32);
      db.prepare('INSERT INTO email_tokens (token_hash, email, next, lang, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(sha256hex(token), email, safeNext((req.body || {}).next), lang, now(), now() + MAGIC_TTL_MIN * 60);
      const link = `${baseUrl(req)}/auth/email/verify?token=${token}`;
      try { await mailer.sendMail({ from: mailer.from, to: email, subject: T[lang].mailSubject, text: T[lang].mailBody(link) }); }
      catch (e) { console.log('[auth] mail error', e.message); return res.status(502).json({ error: 'email_failed' }); }
    }
    res.json({ ok: true });                                               // same answer whether or not an e-mail was sent
  });

  const page = (lang, title, text, formHtml) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;background:#f0f4f8;display:grid;place-items:center;min-height:100vh;margin:0}.c{background:#fff;border-radius:16px;padding:2rem;max-width:420px;box-shadow:0 4px 20px rgba(0,0,0,.08);text-align:center}h1{color:#1e3a5f;font-size:1.4rem}p{color:#64748b}button,a.b{display:inline-block;background:#fbbf24;color:#0f2744;border:0;border-radius:999px;padding:.8rem 1.6rem;font-weight:800;font-size:1rem;cursor:pointer;text-decoration:none}</style></head>
<body><div class="c"><h1>${esc(title)}</h1><p>${esc(text)}</p>${formHtml}</div></body></html>`;

  app.get('/auth/email/verify', (req, res) => {              // GET only shows a button: mail scanners that prefetch links cannot use up the token
    const token = String(req.query.token || '');
    const row = db.prepare('SELECT * FROM email_tokens WHERE token_hash = ? AND used = 0 AND expires_at > ?').get(sha256hex(token), now());
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
    if (!row) return res.status(400).send(page('el', T.el.badTitle + ' / ' + T.en.badTitle, T.el.badText + ' ' + T.en.badText, '<a class="b" href="/">' + T.el.back + '</a>'));
    const t = T[row.lang] || T.el;
    res.send(page(row.lang, t.contTitle, t.contText, `<form method="POST" action="/auth/email/verify"><input type="hidden" name="token" value="${esc(token)}"><button type="submit">${esc(t.contBtn)}</button></form>`));
  });
  app.post('/auth/email/verify', express_urlencoded(), (req, res) => {
    const token = String((req.body || {}).token || '');
    const row = db.prepare('SELECT * FROM email_tokens WHERE token_hash = ? AND used = 0 AND expires_at > ?').get(sha256hex(token), now());
    if (!row) return res.status(400).send(page('el', T.el.badTitle + ' / ' + T.en.badTitle, T.el.badText + ' ' + T.en.badText, '<a class="b" href="/">' + T.el.back + '</a>'));
    db.prepare('UPDATE email_tokens SET used = 1 WHERE token_hash = ?').run(row.token_hash);
    const user = upsertUser({ email: row.email, name: '', provider: 'email', sub: null });
    if (user.blocked) return res.redirect('/?login_error=blocked');
    createSession(req, res, user.id);
    res.redirect(safeNext(row.next));
  });

  // ---- who am I / profile / logout
  const publicUser = u => ({ id: u.id, email: u.email, name: u.name, phone: u.phone || '', provider: u.provider, needsPhone: !u.phone });
  app.get('/api/me', (req, res) => {
    const u = sessionUser(req);
    res.set('Cache-Control', 'no-store');
    if (!u) return res.status(401).json({ error: 'login_required' });
    res.json({ user: publicUser(u) });
  });
  app.post('/api/me/profile', requireUser, (req, res) => {
    const name = String((req.body || {}).name || '').trim();
    const phone = String((req.body || {}).phone || '').trim();
    if (name && (name.length < 2 || name.length > 120)) return res.status(400).json({ error: 'invalid_name' });
    if (phone && !/^[0-9+()\-.\s]{6,25}$/.test(phone)) return res.status(400).json({ error: 'invalid_phone' });
    db.prepare('UPDATE users SET name = COALESCE(NULLIF(?, \'\'), name), phone = COALESCE(NULLIF(?, \'\'), phone) WHERE id = ?').run(name, phone, req.user.id);
    res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
  });
  app.post('/api/auth/logout', (req, res) => {
    const token = parseCookies(req)[COOKIE];
    if (token) db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(sha256hex(token));
    clearCookie(req, res, COOKIE);
    res.json({ ok: true });
  });

  // ---- admin: users
  const adminRoutes = adminAuth => {
    app.get('/api/admin/users', adminAuth, (req, res) => {
      res.json(db.prepare(`SELECT u.id, u.email, u.name, u.phone, u.provider, u.blocked, u.created_at, u.last_login,
        (SELECT COUNT(*) FROM exam_sessions e WHERE e.user_id = u.id) AS exams,
        (SELECT COUNT(*) FROM study_answers s WHERE s.email = u.email) AS study_answers
        FROM users u ORDER BY u.id DESC LIMIT 2000`).all());
    });
    app.post('/api/admin/users/:id/block', adminAuth, (req, res) => {
      const blocked = (req.body || {}).blocked ? 1 : 0;
      db.prepare('UPDATE users SET blocked = ? WHERE id = ?').run(blocked, Number(req.params.id));
      if (blocked) db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(Number(req.params.id));
      res.json({ ok: true });
    });
  };

  return { requireUser, sessionUser, adminRoutes };
};
module.exports.outbox = outbox;

function express_urlencoded() { return require('express').urlencoded({ extended: false, limit: '20kb' }); }
