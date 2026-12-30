const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const db = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;

// Question pool = data/bank-1000.json (old questions are removed/deactivated) + free diagnostic test
require('./bank-sync')(db);

// Trust proxy (required for Render)
app.set('trust proxy', 1);

// Middleware
app.use(helmet({ contentSecurityPolicy: false }));
// (no CORS: the pages and the API are served from the same origin)
app.use(express.json());
app.use('/api/', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// Static files: ONLY the public/ folder. (Never serve the project root: it contains the database and data/bank-1000.json.)
const fs = require('fs');
const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir));

// Serve English version
app.get('/en', (req, res) => {
  res.sendFile(path.join(publicDir, 'index-en.html'));
});

// Rate limiting
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 100 });
app.use('/api/', limiter);
// failed admin attempts (wrong password on any admin endpoint) are limited per IP
app.use('/api/admin/', rateLimit({ windowMs: 15 * 60 * 1000, max: 30, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts.' } }));

// Helper: get client IP
function getClientIP(req) {
  return req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress;
}

// ============ PUBLIC API ============

// Free 15-question diagnostic test (public) + admin leads endpoints
const auth = require('./auth')(app, db, { getClientIP });
auth.adminRoutes(adminAuth);
require('./diagnostic')(app, db, { getClientIP, adminAuth });
require('./exam-routes')(app, db, { requireUser: auth.requireUser, getClientIP, adminAuth });

// ============ ADMIN API ============

// Study mode - get stats for admin
app.get('/api/admin/study-stats', adminAuth, (req, res) => {
  const users = db.prepare(`
    SELECT full_name, email, category,
      COUNT(*) as total,
      SUM(is_correct) as correct
    FROM study_answers
    GROUP BY full_name, email, category
    ORDER BY full_name, category
  `).all();
  const totalBio = db.prepare("SELECT COUNT(*) as c FROM questions WHERE category = 'biology' AND active = 1").get().c;
  const totalChem = db.prepare("SELECT COUNT(*) as c FROM questions WHERE category = 'chemistry' AND active = 1").get().c;
  res.json({ users, totalBio, totalChem });
});

// Study mode - get wrong answers for a user
app.get('/api/admin/study-wrong/:name', adminAuth, (req, res) => {
  const wrong = db.prepare(`
    SELECT sa.full_name, sa.email, sa.selected_answer, sa.category, q.question_text, q.correct_answer
    FROM study_answers sa JOIN questions q ON sa.question_id = q.id
    WHERE sa.full_name = ? AND sa.is_correct = 0
    ORDER BY sa.category, sa.id
  `).all(decodeURIComponent(req.params.name));
  res.json(wrong);
});

// Admin login
const adminLoginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts.' } });
const DEFAULT_ADMIN_MSG = 'Change the default admin password first: set ADMIN_USER and ADMIN_PASS environment variables.';
app.post('/api/admin/login', adminLoginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  if (password === 'admin123' && !process.env.ALLOW_DEFAULT_ADMIN) return res.status(403).json({ error: DEFAULT_ADMIN_MSG });
  const admin = db.prepare('SELECT * FROM admin_users WHERE username = ? AND password = ?').get(username, password);
  if (admin) {
    res.json({ success: true, token: Buffer.from(`${username}:${password}`).toString('base64') });
  } else {
    res.status(401).json({ error: 'Invalid credentials.' });
  }
});

// Admin middleware
function adminAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Basic ')) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const decoded = Buffer.from(auth.split(' ')[1], 'base64').toString();
    const [username, password] = decoded.split(':');
    if (password === 'admin123' && !process.env.ALLOW_DEFAULT_ADMIN) return res.status(403).json({ error: DEFAULT_ADMIN_MSG });
    const admin = db.prepare('SELECT * FROM admin_users WHERE username = ? AND password = ?').get(username, password);
    if (!admin) return res.status(401).json({ error: 'Unauthorized' });
    next();
  } catch {
    res.status(401).json({ error: 'Unauthorized' });
  }
}

// Get all sessions (admin)
app.get('/api/admin/sessions', adminAuth, (req, res) => {
  const sessions = db.prepare('SELECT * FROM exam_sessions ORDER BY started_at DESC').all();
  // Add unanswered count and test number per user
  const enriched = sessions.map(s => {
    const unanswered = db.prepare('SELECT COUNT(*) as c FROM exam_answers WHERE session_id = ? AND selected_answer IS NULL').get(s.id).c;
    const testNum = db.prepare('SELECT COUNT(*) as c FROM exam_sessions WHERE ip_address = ? AND id <= ?').get(s.ip_address, s.id).c;
    return { ...s, unanswered, testNumber: testNum };
  });
  res.json(enriched);
});

// Get session details (admin)
app.get('/api/admin/sessions/:id', adminAuth, (req, res) => {
  const session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Not found' });
  const answers = db.prepare(`
    SELECT q.category, q.question_text, q.correct_answer, ea.selected_answer, ea.is_correct
    FROM exam_answers ea JOIN questions q ON ea.question_id = q.id
    WHERE ea.session_id = ?
  `).all(req.params.id);
  res.json({ session, answers });
});

// Export CSV (admin)
// Export Excel (admin)
app.get('/api/admin/export-csv', adminAuth, async (req, res) => {
  const ExcelJS = require('exceljs');
  const sessions = db.prepare('SELECT * FROM exam_sessions WHERE status = ? ORDER BY ip_address, id').all('completed');

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Αποτελέσματα');

  // Header row
  sheet.columns = [
    { header: 'Ονοματεπώνυμο', key: 'name', width: 25 },
    { header: 'Email', key: 'email', width: 28 },
    { header: 'Τηλέφωνο', key: 'phone', width: 15 },
    { header: 'Τεστ #', key: 'testNum', width: 8 },
    { header: 'Βαθμός', key: 'score', width: 10 },
    { header: 'Βιολογία', key: 'bio', width: 10 },
    { header: 'Χημεία', key: 'chem', width: 10 },
    { header: 'Αναπάντητες', key: 'unanswered', width: 12 },
    { header: 'Ποσοστό', key: 'pct', width: 10 },
    { header: 'Ημερομηνία', key: 'date', width: 18 },
  ];

  // Style header
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  sheet.getRow(1).alignment = { horizontal: 'center' };

  const ipCount = {};
  for (const s of sessions) {
    ipCount[s.ip_address] = (ipCount[s.ip_address] || 0) + 1;
    const unanswered = db.prepare('SELECT COUNT(*) as c FROM exam_answers WHERE session_id = ? AND selected_answer IS NULL').get(s.id).c;
    const pct = Math.round((s.score / 80) * 100);

    const row = sheet.addRow({
      name: s.full_name,
      email: s.email,
      phone: s.phone,
      testNum: ipCount[s.ip_address],
      score: s.score + '/80',
      bio: s.biology_score + '/40',
      chem: s.chemistry_score + '/40',
      unanswered: unanswered,
      pct: pct + '%',
      date: s.completed_at ? new Date(s.completed_at).toLocaleDateString('el-GR') : ''
    });

    // Color the percentage
    const pctCell = row.getCell('pct');
    if (pct >= 70) pctCell.font = { bold: true, color: { argb: 'FF4CAF50' } };
    else if (pct >= 50) pctCell.font = { bold: true, color: { argb: 'FFFF9800' } };
    else pctCell.font = { bold: true, color: { argb: 'FFEF5350' } };

    if (unanswered > 0) row.getCell('unanswered').font = { bold: true, color: { argb: 'FFEF5350' } };
  }

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename=exam-results.xlsx');
  await workbook.xlsx.write(res);
  res.end();
});

// Update settings (admin)
app.put('/api/admin/settings', adminAuth, (req, res) => {
  const { defaultTimeLimit } = req.body;
  if (defaultTimeLimit) db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(String(defaultTimeLimit), 'default_time_limit');
  res.json({ success: true });
});

// Get settings (admin)
app.get('/api/admin/settings', adminAuth, (req, res) => {
  const settings = db.prepare('SELECT * FROM settings').all();
  const obj = {};
  settings.forEach(s => obj[s.key] = s.value);
  res.json(obj);
});

// Get stats (admin)
app.get('/api/admin/stats', adminAuth, (req, res) => {
  const total = db.prepare('SELECT COUNT(*) as count FROM exam_sessions WHERE status = ?').get('completed');
  const avg = db.prepare('SELECT AVG(score) as avg_score FROM exam_sessions WHERE status = ?').get('completed');
  const avgBio = db.prepare('SELECT AVG(biology_score) as avg FROM exam_sessions WHERE status = ?').get('completed');
  const avgChem = db.prepare('SELECT AVG(chemistry_score) as avg FROM exam_sessions WHERE status = ?').get('completed');
  res.json({
    totalExams: total.count,
    averageScore: Math.round(((avg.avg_score || 0) / 80) * 100),
    averageBiology: Math.round(avgBio.avg || 0),
    averageChemistry: Math.round(avgChem.avg || 0)
  });
});

// Delete session (admin)
app.delete('/api/admin/sessions/:id', adminAuth, (req, res) => {
  db.prepare('DELETE FROM exam_answers WHERE session_id = ?').run(req.params.id);
  db.prepare('DELETE FROM exam_sessions WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Exam platform running on http://localhost:${PORT}`);
  });
}
module.exports = app;
