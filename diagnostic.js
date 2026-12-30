/**
 * Free 15-question diagnostic test (8 Biology + 7 Chemistry, English).
 *  - no access code; the visitor leaves name/email/phone (lead) and gets the result immediately
 *  - correct answers never leave the server; options are shuffled per session and scored server-side
 *  - result messages follow the client's spec: below 9/15 → targeted preparation (Complete Success),
 *    9/15 and above → congratulations + practice on the 550+ questions of Complete Success
 */
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const PASS_MARK = 9;                 // 9/15 = 60%
const LETTERS = ['A', 'B', 'C', 'D'];
const SITE = (process.env.SITE_URL || 'https://medserbiaconsultings.gr').replace(/\/$/, '');

const MESSAGES = {
  el: {
    low: {
      title: 'Χρειάζεστε στοχευμένη προετοιμασία',
      text: score => `Με αποτέλεσμα ${score}/15, χρειάζεστε στοχευμένη προετοιμασία στην αγγλική ορολογία και στην ύλη των σερβικών πανεπιστημίων. Σας προτείνουμε το πακέτο Complete Success.`
    },
    good: {
      title: 'Συγχαρητήρια για το πολύ καλό επίπεδο!',
      text: score => `Με αποτέλεσμα ${score}/15 έχετε πολύ καλό επίπεδο. Για να εξασφαλίσετε την επιτυχία σας σε όλα τα κεφάλαια της ύλης, απαιτείται εξάσκηση στις 550+ ερωτήσεις του πακέτου Complete Success.`
    },
    cta: { label: 'Ζητήστε πληροφορίες για το πακέτο Complete Success', url: `${SITE}/#contact` }
  },
  en: {
    low: {
      title: 'You need targeted preparation',
      text: score => `With a score of ${score}/15, you need targeted preparation in English terminology and in the syllabus of the Serbian universities. We recommend the Complete Success package.`
    },
    good: {
      title: 'Congratulations on a very good level!',
      text: score => `With a score of ${score}/15 you have a very good level. To secure success in every chapter of the syllabus, you need to practise on the 550+ questions of the Complete Success package.`
    },
    cta: { label: 'Ask about the Complete Success package', url: `${SITE}/en/#contact` }
  }
};

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const csvCell = v => { const s = String(v == null ? '' : v); return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

module.exports = function mountDiagnostic(app, db, { getClientIP, adminAuth }) {
  const startLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many attempts. Please try again later.' }
  });

  // ---- start: create a session and return the 15 questions (without answers)
  app.post('/api/diagnostic/start', startLimiter, (req, res) => {
    const b = req.body || {};
    const fullName = String(b.fullName || '').trim();
    const email = String(b.email || '').trim();
    const phone = String(b.phone || '').trim();
    const lang = b.lang === 'en' ? 'en' : 'el';
    if (fullName.length < 2 || fullName.length > 120) return res.status(400).json({ error: 'invalid_name' });
    if (email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: 'invalid_email' });
    if (phone.length > 40) return res.status(400).json({ error: 'invalid_phone' });
    if (b.consent !== true) return res.status(400).json({ error: 'consent_required' });

    const rows = db.prepare('SELECT * FROM diagnostic_questions ORDER BY position').all();
    if (rows.length !== 15) return res.status(500).json({ error: 'test_unavailable' });

    const payload = [];
    const questions = rows.map(q => {
      const original = [['A', q.option_a], ['B', q.option_b], ['C', q.option_c], ['D', q.option_d]];
      const order = shuffled(original);                       // displayed position i shows original option order[i]
      payload.push({ id: q.id, order: order.map(o => o[0]) });
      const options = {};
      order.forEach((o, i) => { options[LETTERS[i]] = o[1]; });
      return { id: q.id, category: q.category, question_text: q.question_text, options };
    });

    const token = crypto.randomBytes(16).toString('hex');
    const info = db.prepare(`INSERT INTO diagnostic_sessions (token, full_name, email, phone, lang, ip_address, consent, payload)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)`).run(token, fullName, email, phone || null, lang, getClientIP(req), JSON.stringify(payload));
    res.json({ sessionId: info.lastInsertRowid, token, total: questions.length, questions });
  });

  // ---- submit: score on the server and return the message
  app.post('/api/diagnostic/submit', (req, res) => {
    const { sessionId, token, answers } = req.body || {};
    if (!sessionId || !token || typeof answers !== 'object' || answers === null) return res.status(400).json({ error: 'bad_request' });
    const session = db.prepare('SELECT * FROM diagnostic_sessions WHERE id = ? AND token = ?').get(Number(sessionId), String(token));
    if (!session) return res.status(404).json({ error: 'session_not_found' });
    if (session.status === 'completed') return res.status(400).json({ error: 'already_submitted' });

    const payload = JSON.parse(session.payload);
    const key = db.prepare('SELECT id, category, correct_answer FROM diagnostic_questions').all();
    const byId = new Map(key.map(k => [k.id, k]));
    let bio = 0, chem = 0, bioTotal = 0, chemTotal = 0;
    for (const p of payload) {
      const q = byId.get(p.id);
      if (!q) continue;
      if (q.category === 'biology') bioTotal++; else chemTotal++;
      const picked = answers[p.id];
      const idx = LETTERS.indexOf(picked);
      if (idx === -1) continue;
      if (p.order[idx] === q.correct_answer) { if (q.category === 'biology') bio++; else chem++; }
    }
    const score = bio + chem;
    const level = score >= PASS_MARK ? 'good' : 'low';
    db.prepare(`UPDATE diagnostic_sessions SET score = ?, biology_score = ?, chemistry_score = ?, level = ?, status = 'completed',
      completed_at = CURRENT_TIMESTAMP WHERE id = ?`).run(score, bio, chem, level, session.id);

    const m = MESSAGES[session.lang] || MESSAGES.el;
    res.json({
      score, total: payload.length, biologyScore: bio, biologyTotal: bioTotal, chemistryScore: chem, chemistryTotal: chemTotal,
      percentage: Math.round((score / payload.length) * 100), level,
      message: { title: m[level].title, text: m[level].text(score) }, cta: m.cta
    });

    if (process.env.SMTP_USER && process.env.SMTP_PASS) {
      try {
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
        transporter.sendMail({
          from: process.env.SMTP_USER,
          to: process.env.ADMIN_EMAIL || process.env.SMTP_USER,
          subject: `Νέο διαγνωστικό τεστ: ${session.full_name} — ${score}/15`,
          html: `<h2>Ολοκληρώθηκε δωρεάν διαγνωστικό τεστ</h2>
            <p><strong>Όνομα:</strong> ${esc(session.full_name)}</p>
            <p><strong>Email:</strong> ${esc(session.email)}</p>
            <p><strong>Τηλέφωνο:</strong> ${esc(session.phone || '-')}</p>
            <p><strong>Βαθμός:</strong> ${score}/15 (${level === 'good' ? '≥ 9/15' : '< 9/15'})</p>
            <p><strong>Βιολογία:</strong> ${bio}/${bioTotal} &nbsp; <strong>Χημεία:</strong> ${chem}/${chemTotal}</p>
            <p><strong>Γλώσσα:</strong> ${esc(session.lang)}</p>`
        }).catch(e => console.log('Email error:', e.message));
      } catch (e) { console.log('Email error:', e.message); }
    }
  });

  // ---- admin: leads of the free diagnostic test
  app.get('/api/admin/diagnostic-sessions', adminAuth, (req, res) => {
    const rows = db.prepare(`SELECT id, full_name, email, phone, lang, ip_address, score, biology_score, chemistry_score, total_questions,
      level, status, started_at, completed_at FROM diagnostic_sessions ORDER BY id DESC`).all();
    res.json(rows);
  });

  app.get('/api/admin/diagnostic-export.csv', adminAuth, (req, res) => {
    const rows = db.prepare(`SELECT id, full_name, email, phone, lang, score, biology_score, chemistry_score, level, status, started_at, completed_at
      FROM diagnostic_sessions ORDER BY id`).all();
    const head = ['id', 'full_name', 'email', 'phone', 'lang', 'score', 'biology_score', 'chemistry_score', 'level', 'status', 'started_at', 'completed_at'];
    const csv = '\ufeff' + [head.join(',')].concat(rows.map(r => head.map(h => csvCell(r[h])).join(','))).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="diagnostic-leads.csv"');
    res.send(csv);
  });
};
