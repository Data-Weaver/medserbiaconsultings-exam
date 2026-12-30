/**
 * Question data sync. Runs on every server start (and from seed.js).
 *
 *  - data/bank-1000.json     → THE question pool (500 Biology + 500 Chemistry). Missing questions are added
 *                              (matched by category + question_text, so re-runs add nothing).
 *  - any other question that is not in the bank is removed from the pool:
 *      · deleted when no exam/study history points to it,
 *      · otherwise kept but flagged active = 0, so old results and reports still open correctly.
 *    Set BANK_PRUNE=off to keep old questions active.
 *  - data/diagnostic-15.json → `diagnostic_questions` (free 15-question diagnostic test, separate from the pool).
 */
const fs = require('fs');
const path = require('path');

function loadJson(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', name), 'utf8'));
}

function ensureTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS diagnostic_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    position INTEGER NOT NULL UNIQUE,
    category TEXT NOT NULL,
    question_text TEXT NOT NULL,
    option_a TEXT NOT NULL, option_b TEXT NOT NULL, option_c TEXT NOT NULL, option_d TEXT NOT NULL,
    correct_answer TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS diagnostic_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    lang TEXT DEFAULT 'el',
    ip_address TEXT,
    consent INTEGER DEFAULT 0,
    payload TEXT NOT NULL,
    score INTEGER,
    biology_score INTEGER,
    chemistry_score INTEGER,
    total_questions INTEGER DEFAULT 15,
    level TEXT,
    status TEXT DEFAULT 'in_progress',
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME
  )`);
  const cols = db.prepare('PRAGMA table_info(questions)').all().map(c => c.name);
  if (!cols.includes('active')) db.exec('ALTER TABLE questions ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
  db.exec('CREATE INDEX IF NOT EXISTS idx_questions_cat_active ON questions(category, active)');
}

function syncDiagnostic(db) {
  const rows = loadJson('diagnostic-15.json');
  const upsert = db.prepare(`INSERT INTO diagnostic_questions
    (position, category, question_text, option_a, option_b, option_c, option_d, correct_answer)
    VALUES (@position, @category, @question_text, @option_a, @option_b, @option_c, @option_d, @correct_answer)
    ON CONFLICT(position) DO UPDATE SET category = excluded.category, question_text = excluded.question_text,
      option_a = excluded.option_a, option_b = excluded.option_b, option_c = excluded.option_c,
      option_d = excluded.option_d, correct_answer = excluded.correct_answer`);
  db.transaction(() => { for (const r of rows) upsert.run(r); })();
  return rows.length;
}

function syncBank(db) {
  const rows = loadJson('bank-1000.json');
  const find = db.prepare('SELECT id, active FROM questions WHERE category = ? AND question_text = ?');
  const insert = db.prepare(`INSERT INTO questions (category, question_text, option_a, option_b, option_c, option_d, correct_answer, active)
    VALUES (@category, @question_text, @option_a, @option_b, @option_c, @option_d, @correct_answer, 1)`);
  const reactivate = db.prepare('UPDATE questions SET active = 1 WHERE id = ?');
  let added = 0;
  const keep = new Set();
  db.transaction(() => {
    for (const r of rows) {
      const ex = find.get(r.category, r.question_text);
      if (ex) { keep.add(ex.id); if (!ex.active) reactivate.run(ex.id); continue; }
      keep.add(insert.run(r).lastInsertRowid);
      added++;
    }
  })();

  let removed = 0, deactivated = 0;
  if (process.env.BANK_PRUNE !== 'off') {
    const used = db.prepare(`SELECT 1 FROM exam_answers WHERE question_id = ? LIMIT 1`);
    const usedStudy = db.prepare(`SELECT 1 FROM study_answers WHERE question_id = ? LIMIT 1`);
    const del = db.prepare('DELETE FROM questions WHERE id = ?');
    const off = db.prepare('UPDATE questions SET active = 0 WHERE id = ?');
    db.transaction(() => {
      for (const q of db.prepare('SELECT id, active FROM questions').all()) {
        if (keep.has(q.id)) continue;
        if (used.get(q.id) || usedStudy.get(q.id)) { if (q.active) { off.run(q.id); deactivated++; } }
        else { del.run(q.id); removed++; }
      }
    })();
  }
  return { total: rows.length, added, removed, deactivated };
}

module.exports = function syncQuestionData(db) {
  ensureTables(db);
  const diag = syncDiagnostic(db);
  const r = syncBank(db);
  const c = db.prepare('SELECT category, COUNT(*) AS n FROM questions WHERE active = 1 GROUP BY category').all().map(x => `${x.category}=${x.n}`).join(' ');
  console.log(`[bank-sync] diagnostic: ${diag} | bank ${r.total}: +${r.added} added, ${r.removed} old removed, ${r.deactivated} old deactivated | active pool: ${c}`);
};
