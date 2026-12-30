/**
 * The question pool now comes from data/bank-1000.json (500 Biology + 500 Chemistry); see bank-sync.js.
 * The server runs the same sync on every start, so `npm run seed` only re-runs it by hand.
 */
const db = require('./database');
require('./bank-sync')(db);
