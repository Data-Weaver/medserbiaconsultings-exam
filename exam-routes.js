/**
 * Exam (80 questions / 90 min) and study mode — server-driven so the question bank cannot be downloaded:
 *  - no request ever returns a correct answer before the student has committed to an answer for that question;
 *  - the exam is scored on the server from the answers recorded one by one (an answer cannot be changed);
 *  - study mode serves 10 questions per request and reveals the answer for the question just answered;
 *  - per-account limits (exams per day, study answers per day) and per-IP limits;
 *  - everything requires a signed-in account.
 */
'use strict';
const rateLimit = require('express-rate-limit');

const EXAM_MINUTES = 90;
const PER_CATEGORY = 40;
const GRACE_SECONDS = 60;
const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 ? n : d; };
const CATS = ['biology', 'chemistry'];
const LETTERS = ['A', 'B', 'C', 'D'];

module.exports = function mountExam(app, db, { requireUser, getClientIP, adminAuth }) {
  const MAX_PER_DAY = int(process.env.EXAM_MAX_PER_DAY, 1);          // exams per account per rolling 24 h
  const MAX_PER_IP_DAY = int(process.env.EXAM_MAX_PER_IP_DAY, 4);    // exams per IP address per rolling 24 h
  const STUDY_DAILY = int(process.env.STUDY_DAILY_LIMIT, 100);       // answers revealed per account per day

  // ---- schema additions (idempotent)
  const sessCols = db.prepare('PRAGMA table_info(exam_sessions)').all().map(c => c.name);
  if (!sessCols.includes('user_id')) db.exec('ALTER TABLE exam_sessions ADD COLUMN user_id INTEGER');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_exam_sessions_user ON exam_sessions(user_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_exam_answers_session ON exam_answers(session_id, question_id);
    CREATE INDEX IF NOT EXISTS idx_study_answers_email_q ON study_answers(email, question_id);
    CREATE TABLE IF NOT EXISTS study_daily (email TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (email, day));`);

  const byUser = (req) => 'u' + (req.user ? req.user.id : getClientIP(req));
  const mk = (windowMs, max) => rateLimit({ windowMs, max, keyGenerator: byUser, standardHeaders: true, legacyHeaders: false, validate: false, message: { error: 'too_many_requests' } });
  const answerLimiter = mk(60 * 1000, 60);
  const pageLimiter = mk(60 * 60 * 1000, 240);

  const publicQ = q => ({ id: q.id, category: q.category, question_text: q.question_text, option_a: q.option_a, option_b: q.option_b, option_c: q.option_c, option_d: q.option_d });
  const startedMs = s => new Date(String(s.started_at).replace(' ', 'T') + 'Z').getTime();
  const secondsLeft = s => Math.floor((startedMs(s) + (s.time_limit_minutes || EXAM_MINUTES) * 60 * 1000 - Date.now()) / 1000);
  const validPhone = p => /^[0-9+()\-.\s]{6,25}$/.test(String(p || '').trim());

  // ---- scoring + results
  function finishSession(sessionId) {
    const rows = db.prepare(`SELECT q.category, ea.is_correct FROM exam_answers ea JOIN questions q ON q.id = ea.question_id WHERE ea.session_id = ?`).all(sessionId);
    let total = 0, bio = 0, chem = 0;
    for (const r of rows) if (r.is_correct) { total++; if (r.category === 'biology') bio++; else chem++; }
    db.prepare("UPDATE exam_sessions SET score = ?, biology_score = ?, chemistry_score = ?, completed_at = CURRENT_TIMESTAMP, status = 'completed' WHERE id = ? AND status = 'in_progress'").run(total, bio, chem, sessionId);
    return db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(sessionId);
  }
  function resultsFor(sessionRow) {
    const details = db.prepare(`SELECT q.id, q.category, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.correct_answer,
      ea.selected_answer, ea.is_correct FROM exam_answers ea JOIN questions q ON ea.question_id = q.id WHERE ea.session_id = ? ORDER BY ea.id`).all(sessionRow.id);
    const total = details.length || 80;
    return {
      score: sessionRow.score || 0, total, biologyScore: sessionRow.biology_score || 0, chemistryScore: sessionRow.chemistry_score || 0,
      percentage: Math.round(((sessionRow.score || 0) / total) * 100), details
    };
  }
  function activePayload(s) {
    const rows = db.prepare(`SELECT q.id, q.category, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d, q.correct_answer,
      ea.selected_answer, ea.is_correct FROM exam_answers ea JOIN questions q ON q.id = ea.question_id WHERE ea.session_id = ? ORDER BY ea.id`).all(s.id);
    const answers = {};
    for (const r of rows) if (r.selected_answer) answers[r.id] = { selected: r.selected_answer, correct: r.correct_answer, isCorrect: !!r.is_correct };
    return { active: true, sessionId: s.id, questions: rows.map(publicQ), answers, secondsLeft: Math.max(0, secondsLeft(s)), timeLimitMinutes: s.time_limit_minutes || EXAM_MINUTES };
  }
  function limitsFor(user, ip) {
    const mine = db.prepare("SELECT COUNT(*) AS c, MIN(started_at) AS first FROM exam_sessions WHERE user_id = ? AND started_at > datetime('now', '-24 hours')").get(user.id);
    const byIp = db.prepare("SELECT COUNT(*) AS c FROM exam_sessions WHERE ip_address = ? AND started_at > datetime('now', '-24 hours')").get(ip).c;
    return { usedToday: mine.c, maxPerDay: MAX_PER_DAY, ipBlocked: byIp >= MAX_PER_IP_DAY, canStart: mine.c < MAX_PER_DAY && byIp < MAX_PER_IP_DAY, firstStartedAt: mine.first };
  }

  // ---- exam: resume / start / answer / submit
  app.get('/api/exam/resume', requireUser, (req, res) => {
    let s = db.prepare("SELECT * FROM exam_sessions WHERE user_id = ? AND status = 'in_progress' ORDER BY id DESC LIMIT 1").get(req.user.id);
    if (s && secondsLeft(s) < -GRACE_SECONDS) { finishSession(s.id); s = null; }       // time ran out while away: score what was answered
    if (s) return res.json(activePayload(s));
    res.json({ active: false, ...limitsFor(req.user, getClientIP(req)) });
  });

  app.post('/api/exam/start', requireUser, (req, res) => {
    const user = req.user, ip = getClientIP(req);
    const phone = String((req.body || {}).phone || '').trim();
    if (phone) {
      if (!validPhone(phone)) return res.status(400).json({ error: 'invalid_phone' });
      db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(phone, user.id);
      user.phone = phone;
    }
    if (!user.phone) return res.status(400).json({ error: 'phone_required' });

    let open = db.prepare("SELECT * FROM exam_sessions WHERE user_id = ? AND status = 'in_progress' ORDER BY id DESC LIMIT 1").get(user.id);
    if (open && secondsLeft(open) < -GRACE_SECONDS) { finishSession(open.id); open = null; }
    if (open) return res.json(activePayload(open));                                      // never start a second exam over a running one

    const lim = limitsFor(user, ip);
    if (!lim.canStart) return res.status(429).json({ error: lim.ipBlocked ? 'ip_limit' : 'daily_limit', ...lim });

    const bio = db.prepare("SELECT id FROM questions WHERE category = 'biology' AND active = 1 ORDER BY RANDOM() LIMIT ?").all(PER_CATEGORY);
    const chem = db.prepare("SELECT id FROM questions WHERE category = 'chemistry' AND active = 1 ORDER BY RANDOM() LIMIT ?").all(PER_CATEGORY);
    if (bio.length < PER_CATEGORY || chem.length < PER_CATEGORY) return res.status(503).json({ error: 'not_enough_questions' });
    const ids = [...bio, ...chem].map(q => q.id);
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }

    const sessionId = db.prepare('INSERT INTO exam_sessions (full_name, email, phone, ip_address, time_limit_minutes, user_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user.name || user.email, user.email, user.phone, ip, EXAM_MINUTES, user.id).lastInsertRowid;
    const ins = db.prepare('INSERT INTO exam_answers (session_id, question_id) VALUES (?, ?)');
    db.transaction(() => { for (const id of ids) ins.run(sessionId, id); })();
    res.json(activePayload(db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(sessionId)));
  });

  // one answer at a time: the server decides, records and locks it, then reveals the correct letter for THAT question only
  app.post('/api/exam/answer', requireUser, answerLimiter, (req, res) => {
    const { sessionId, questionId, selected } = req.body || {};
    if (!LETTERS.includes(selected)) return res.status(400).json({ error: 'bad_answer' });
    const s = db.prepare('SELECT * FROM exam_sessions WHERE id = ? AND user_id = ?').get(Number(sessionId), req.user.id);
    if (!s) return res.status(404).json({ error: 'session_not_found' });
    if (s.status !== 'in_progress') return res.status(409).json({ error: 'finished' });
    if (secondsLeft(s) < -GRACE_SECONDS) { finishSession(s.id); return res.status(409).json({ error: 'time_over' }); }
    const row = db.prepare(`SELECT ea.id, ea.selected_answer, ea.is_correct, q.correct_answer FROM exam_answers ea JOIN questions q ON q.id = ea.question_id
      WHERE ea.session_id = ? AND ea.question_id = ?`).get(s.id, Number(questionId));
    if (!row) return res.status(404).json({ error: 'question_not_in_exam' });
    if (row.selected_answer) return res.json({ isCorrect: !!row.is_correct, correct: row.correct_answer, selected: row.selected_answer, already: true });
    const isCorrect = row.correct_answer === selected ? 1 : 0;
    db.prepare('UPDATE exam_answers SET selected_answer = ?, is_correct = ? WHERE id = ? AND selected_answer IS NULL').run(selected, isCorrect, row.id);
    res.json({ isCorrect: !!isCorrect, correct: row.correct_answer, selected });
  });

  app.post('/api/exam/submit', requireUser, (req, res) => {
    const s0 = db.prepare('SELECT * FROM exam_sessions WHERE id = ? AND user_id = ?').get(Number((req.body || {}).sessionId), req.user.id);
    if (!s0) return res.status(404).json({ error: 'session_not_found' });
    const wasOpen = s0.status === 'in_progress';
    const s = wasOpen ? finishSession(s0.id) : s0;
    const results = resultsFor(s);
    res.json(results);
    if (wasOpen) notifyAdmin(s, results);
  });

  function notifyAdmin(s, r) {
    if (!(process.env.SMTP_USER && process.env.SMTP_PASS)) return;
    const esc = x => String(x == null ? '' : x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    try {
      const nodemailer = require('nodemailer');
      nodemailer.createTransport({ service: 'gmail', auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } }).sendMail({
        from: process.env.SMTP_USER, to: process.env.ADMIN_EMAIL || process.env.SMTP_USER,
        subject: `📝 Νέο τεστ: ${s.full_name} — ${r.percentage}%`,
        html: `<h2>Νέο τεστ ολοκληρώθηκε</h2><p><strong>Όνομα:</strong> ${esc(s.full_name)}</p><p><strong>Email:</strong> ${esc(s.email)}</p>
          <p><strong>Τηλέφωνο:</strong> ${esc(s.phone)}</p><p><strong>Βαθμός:</strong> ${r.score}/${r.total} (${r.percentage}%)</p>
          <p><strong>Βιολογία:</strong> ${r.biologyScore}/40</p><p><strong>Χημεία:</strong> ${r.chemistryScore}/40</p>
          <p><a href="https://exam.medserbiaconsultings.gr/admin.html">Δείτε τα αποτελέσματα</a></p>`
      }).catch(e => console.log('Email error:', e.message));
    } catch (e) { console.log('Email error:', e.message); }
  }

  // ---- study mode (replaces the old "download everything" endpoint)
  const today = () => new Date().toISOString().slice(0, 10);
  const usedToday = email => (db.prepare('SELECT n FROM study_daily WHERE email = ? AND day = ?').get(email, today()) || { n: 0 }).n;

  app.get('/api/study/meta', requireUser, (req, res) => {
    const out = { dailyLimit: STUDY_DAILY, usedToday: usedToday(req.user.email), categories: {} };
    for (const c of CATS) {
      const total = db.prepare('SELECT COUNT(*) AS n FROM questions WHERE category = ? AND active = 1').get(c).n;
      const a = db.prepare(`SELECT COUNT(DISTINCT s.question_id) AS answered, COUNT(DISTINCT CASE WHEN s.is_correct = 1 THEN s.question_id END) AS correct
        FROM study_answers s JOIN questions q ON q.id = s.question_id WHERE s.email = ? AND q.category = ? AND q.active = 1`).get(req.user.email, c);
      out.categories[c] = { total, answered: a.answered, correct: a.correct };
    }
    res.json(out);
  });

  app.get('/api/study/page', requireUser, pageLimiter, (req, res) => {
    const cat = CATS.includes(req.query.category) ? req.query.category : 'biology';
    const size = Math.min(10, Math.max(1, parseInt(req.query.size, 10) || 10));
    const page = Math.max(0, parseInt(req.query.page, 10) || 0);
    const total = db.prepare('SELECT COUNT(*) AS n FROM questions WHERE category = ? AND active = 1').get(cat).n;
    const rows = db.prepare('SELECT * FROM questions WHERE category = ? AND active = 1 ORDER BY id LIMIT ? OFFSET ?').all(cat, size, page * size);
    const ids = rows.map(r => r.id);
    const mine = new Map();
    if (ids.length) {
      for (const m of db.prepare(`SELECT question_id, selected_answer, is_correct FROM study_answers WHERE email = ? AND question_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(req.user.email, ...ids)) mine.set(m.question_id, m);
    }
    res.json({
      category: cat, page, size, total, pages: Math.ceil(total / size), dailyLimit: STUDY_DAILY, usedToday: usedToday(req.user.email),
      questions: rows.map(q => {
        const m = mine.get(q.id);
        return { ...publicQ(q), my: m ? { selected: m.selected_answer, isCorrect: !!m.is_correct, correct: q.correct_answer } : null };
      })
    });
  });

  app.post('/api/study/answer', requireUser, answerLimiter, (req, res) => {
    const { questionId, selected } = req.body || {};
    if (!LETTERS.includes(selected)) return res.status(400).json({ error: 'bad_answer' });
    const q = db.prepare('SELECT * FROM questions WHERE id = ? AND active = 1').get(Number(questionId));
    if (!q) return res.status(404).json({ error: 'question_not_found' });
    const email = req.user.email;
    const prev = db.prepare('SELECT selected_answer, is_correct FROM study_answers WHERE email = ? AND question_id = ? ORDER BY id LIMIT 1').get(email, q.id);
    if (prev) return res.json({ isCorrect: !!prev.is_correct, correct: q.correct_answer, selected: prev.selected_answer, already: true, remaining: Math.max(0, STUDY_DAILY - usedToday(email)) });
    const used = usedToday(email);
    if (used >= STUDY_DAILY) return res.status(429).json({ error: 'daily_limit', limit: STUDY_DAILY });
    const isCorrect = q.correct_answer === selected ? 1 : 0;
    db.transaction(() => {
      db.prepare('INSERT INTO study_answers (full_name, email, question_id, selected_answer, is_correct, category) VALUES (?, ?, ?, ?, ?, ?)')
        .run(req.user.name || email, email, q.id, selected, isCorrect, q.category);
      db.prepare('INSERT INTO study_daily (email, day, n) VALUES (?, ?, 1) ON CONFLICT(email, day) DO UPDATE SET n = n + 1').run(email, today());
    })();
    res.json({ isCorrect: !!isCorrect, correct: q.correct_answer, selected, remaining: Math.max(0, STUDY_DAILY - used - 1) });
  });

  // starting a category over deletes the history, but the daily counter is NOT reset (so it cannot be used to get around the limit)
  app.post('/api/study/reset', requireUser, (req, res) => {
    const cat = (req.body || {}).category;
    if (!CATS.includes(cat)) return res.status(400).json({ error: 'bad_category' });
    db.prepare('DELETE FROM study_answers WHERE email = ? AND question_id IN (SELECT id FROM questions WHERE category = ?)').run(req.user.email, cat);
    res.json({ ok: true });
  });

  // ---- admin: full question list (only with admin credentials)
  app.get('/api/admin/questions', adminAuth, (req, res) => {
    const questions = db.prepare('SELECT * FROM questions WHERE active = 1 ORDER BY category, id').all();
    res.json({
      questions, biologyCount: questions.filter(q => q.category === 'biology').length, chemistryCount: questions.filter(q => q.category === 'chemistry').length
    });
  });
};
