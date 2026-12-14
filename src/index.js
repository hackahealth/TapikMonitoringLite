/** TAPIK Lite entry point. Environment: PORT, HOST, DATA_DIR, POLL_S, RECORD_S, RETENTION_DAYS,
 *  LITE_UPDATE_CHECK=0 (no automatic update check), LITE_UPDATE_HOURS (12). */
const path = require('path');
const { open } = require('./db');
const { Poller } = require('./poller');
const { createApp } = require('./app');
const updates = require('./updates');

const PORT = Number(process.env.PORT) || 9190;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const RETENTION_DAYS = Number(process.env.RETENTION_DAYS) || 730;

const db = open(DATA_DIR);
const poller = new Poller(db, {
  pollMs: Math.max(1, Number(process.env.POLL_S) || 5) * 1000,
  recordMs: Math.max(0, Number(process.env.RECORD_S ?? 60)) * 1000,
});
const app = createApp(db, poller, { dataDir: DATA_DIR, onRestart: () => {
  console.log('به‌روزرسانی نصب شد؛ اجرای دوباره با نسخه تازه (کد خروج ۷۵).');
  poller.stopAll(); server.close(); db.close(); process.exit(75);
} });
updates.startAutoCheck(db);

function purge() {
  const r = db.prepare('DELETE FROM readings WHERE ts < ?').run(Date.now() - RETENTION_DAYS * 86400000);
  if (r.changes) console.log(`${r.changes} خوانش قدیمی‌تر از ${RETENTION_DAYS} روز پاک شد`);
}
purge();
setInterval(purge, 6 * 3600 * 1000).unref();

const server = app.listen(PORT, HOST, () => {
  console.log(`TAPIK Lite روی http://localhost:${PORT} آماده است (داده: ${DATA_DIR})`);
  poller.sync();
});
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `پورت ${PORT} گرفته است؛ با PORT=… پورت دیگری بدهید.` : e.message);
  process.exit(3);
});
function stop() { poller.stopAll(); server.close(); db.close(); process.exit(0); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
