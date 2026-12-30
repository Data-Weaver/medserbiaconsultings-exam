/**
 * One place for all outgoing e-mail (sign-in links, new-test and new-diagnostic notifications).
 *
 * Environment:
 *   SMTP_USER + SMTP_PASS              Gmail (smtp.gmail.com:465) with an app password, or
 *   SMTP_HOST + SMTP_PORT + SMTP_USER + SMTP_PASS   any SMTP service (e.g. smtp2go / Brevo on port 2525)
 *   MAIL_FROM   "MEDSERBIA CONSULTINGS <noreply@medserbiaconsultings.gr>"  (must be a sender the service has verified)
 *   ADMIN_EMAIL where the notifications go (defaults to SMTP_USER when that is an address)
 *
 * IPv4 is forced (many hosts, e.g. Render, have no IPv6 route: "connect ENETUNREACH 2607:…"), and the timeouts are short so a
 * blocked port fails fast instead of hanging.
 */
'use strict';
const outbox = [];                       // filled instead of sending when MAIL_TRANSPORT=memory (tests)
let cached;                              // undefined = not looked at yet

function getMailer() {
  const e = process.env;
  if (e.MAIL_TRANSPORT === 'memory') return { sendMail: async m => { outbox.push(m); return {}; }, from: e.MAIL_FROM || 'test@localhost' };
  if (cached !== undefined) return cached;
  if (!e.SMTP_USER || !e.SMTP_PASS) { cached = null; return cached; }
  const nodemailer = require('nodemailer');
  const host = e.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(e.SMTP_PORT || (e.SMTP_HOST ? 587 : 465));
  const tr = nodemailer.createTransport({
    host, port, secure: port === 465, auth: { user: e.SMTP_USER, pass: e.SMTP_PASS },
    family: 4, connectionTimeout: 12000, greetingTimeout: 12000, socketTimeout: 30000
  });
  cached = { sendMail: m => tr.sendMail(m), from: e.MAIL_FROM || e.SMTP_USER };
  return cached;
}

function adminAddress() {
  const e = process.env;
  return e.ADMIN_EMAIL || (/@/.test(e.SMTP_USER || '') ? e.SMTP_USER : '');
}

module.exports = { getMailer, adminAddress, outbox };
