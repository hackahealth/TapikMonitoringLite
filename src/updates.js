/**
 * Update check and one-click update from the public GitHub repository.
 *
 * Check: latest release of LITE_UPDATE_REPO (default hackahealth/TapikMonitoringLite);
 * without a release, package.json on the default branch. No token, no account.
 * Apply: from a release asset tapik-lite-<version>.zip whose SHA-256 matches the digest
 * GitHub reports for the asset or the release's SHA256SUMS file; a release without that
 * asset is installed from its source archive (zipball of the tag, over HTTPS from the
 * GitHub API), so a plain tag + release is enough to publish an update. Only program
 * files are written (never data/ or node_modules/); replaced files are backed up to
 * DATA_DIR/update-backup/<time>/ and the process exits with code 75 so start.sh /
 * START.bat start the new version.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getSetting, setSetting } = require('./db');
const zip = require('./shared/zipReader');

const ROOT = path.join(__dirname, '..');
const REPO = () => process.env.LITE_UPDATE_REPO || 'hackahealth/TapikMonitoringLite';
const API = () => (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
const MAX_ZIP = 50 * 1024 * 1024;
const ALLOWED = /^(src\/|public\/|test\/|package\.json$|package-lock\.json$|README[^/]*\.md$|LICENSE$|start\.sh$|START\.bat$)/;

function currentVersion(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
}

function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v || '').trim());
  return m ? { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] } : null;
}
function cmpVersion(a, b) {
  const p = parse(a), q = parse(b);
  if (!p || !q) return p ? 1 : q ? -1 : 0;
  for (let i = 0; i < 3; i++) if (p.core[i] !== q.core[i]) return p.core[i] < q.core[i] ? -1 : 1;
  if (!p.pre.length || !q.pre.length) return p.pre.length === q.pre.length ? 0 : (p.pre.length ? -1 : 1);
  for (let i = 0; i < Math.max(p.pre.length, q.pre.length); i++) {
    const x = p.pre[i], y = q.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny && +x !== +y) return +x < +y ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

async function gh(p, { raw = false } = {}) {
  const r = await fetch(API() + p, {
    headers: { Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'User-Agent': 'tapik-lite', 'X-GitHub-Api-Version': '2022-11-28' },
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub پاسخ ${r.status} داد${r.status === 403 ? ' (سقف درخواست بی‌توکن؛ یک ساعت دیگر دوباره بررسی کنید)' : ''}.`);
  return raw ? r.text() : r.json();
}

const assetOf = (rel, re) => (rel?.assets || []).find(a => re.test(a.name));

function readState(db) {
  try { return JSON.parse(getSetting(db, 'update_state') || 'null'); } catch { return null; }
}

/** Ask GitHub now; the result (or the error) is stored and returned. */
async function check(db) {
  const current = currentVersion();
  const state = { checked_at: Date.now(), current, repo: REPO() };
  try {
    const rel = await gh(`/repos/${REPO()}/releases/latest`);
    if (rel && !rel.draft) {
      const z = assetOf(rel, /^tapik-lite-.*\.zip$/);
      Object.assign(state, {
        source: 'release', latest: String(rel.tag_name || '').replace(/^v/, ''), tag: rel.tag_name,
        name: rel.name || rel.tag_name, notes: String(rel.body || '').slice(0, 4000), url: rel.html_url,
        published_at: rel.published_at, asset: z ? { name: z.name, size: z.size } : null,
        install_from: z ? 'asset' : 'source',
      });
    } else {
      const repo = await gh(`/repos/${REPO()}`);
      const branch = repo?.default_branch || 'main';
      const pkg = await gh(`/repos/${REPO()}/contents/package.json?ref=${encodeURIComponent(branch)}`, { raw: true });
      const head = await gh(`/repos/${REPO()}/commits/${encodeURIComponent(branch)}`);
      Object.assign(state, {
        source: 'branch', branch, latest: pkg ? JSON.parse(pkg).version : null,
        commit: head?.sha ? head.sha.slice(0, 7) : null, commit_date: head?.commit?.committer?.date || null,
        url: `https://github.com/${REPO()}`, asset: null,
      });
    }
    state.available = !!state.latest && cmpVersion(state.latest, current) > 0;
    state.one_click = state.available && state.source === 'release';
  } catch (e) {
    state.error = e.message || String(e);
    const prev = readState(db);
    if (prev?.latest) Object.assign(state, { latest: prev.latest, source: prev.source, tag: prev.tag, url: prev.url, asset: prev.asset, notes: prev.notes,
      available: cmpVersion(prev.latest, current) > 0, one_click: prev.source === 'release' && cmpVersion(prev.latest, current) > 0 });
  }
  setSetting(db, 'update_state', JSON.stringify(state));
  return state;
}

function status(db) {
  const s = readState(db);
  const current = currentVersion();
  if (!s) return { current, repo: REPO(), checked_at: null, available: false };
  // The program may have been replaced since the last check.
  const available = !!s.latest && cmpVersion(s.latest, current) > 0;
  return { ...s, current, available, one_click: available && s.source === 'release',
    auto_check: process.env.LITE_UPDATE_CHECK !== '0' };
}

async function download(url, maxBytes) {
  const r = await fetch(url, { headers: { Accept: 'application/octet-stream', 'User-Agent': 'tapik-lite' }, redirect: 'follow', signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`دریافت فایل از GitHub ناموفق بود (${r.status}).`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('فایل بسته بزرگ‌تر از حد مجاز است.');
  return buf;
}

/** Strip one common top folder (GitHub-style zips) and keep only program files. */
function programFiles(buf) {
  if (!zip.isZip(buf)) throw new Error('فایل دریافت‌شده zip نیست.');
  const all = zip.readAll(buf);
  const names = Object.keys(all).filter(n => !n.endsWith('/'));
  const tops = new Set(names.map(n => n.split('/')[0]));
  const strip = tops.size === 1 && names.every(n => n.includes('/')) ? [...tops][0] + '/' : '';
  const out = {};
  for (const n of names) {
    const rel = n.slice(strip.length).replace(/\\/g, '/');
    if (!rel || rel.startsWith('/') || rel.split('/').some(p => p === '..' || p === '')) throw new Error(`مسیر ناامن در بسته: ${n}`);
    if (ALLOWED.test(rel)) out[rel] = all[n];
  }
  if (!out['package.json'] || !out['src/index.js']) throw new Error('بسته کامل نیست (package.json یا src/index.js ندارد).');
  return out;
}

let applying = false;
/**
 * Download, verify and install the latest release. Returns { ok, version, restart }.
 * The caller exits with code 75 after answering the browser.
 */
async function apply(db, { dataDir, root = ROOT }) {
  if (applying) throw Object.assign(new Error('به‌روزرسانی در حال انجام است.'), { status: 409 });
  applying = true;
  try {
    const rel = await gh(`/repos/${REPO()}/releases/latest`);
    if (!rel) throw Object.assign(new Error('در مخزن هنوز نسخه منتشرشده (Release) نیست؛ فقط بررسی شاخه ممکن است.'), { status: 404 });
    const version = String(rel.tag_name || '').replace(/^v/, '');
    if (cmpVersion(version, currentVersion(root)) <= 0) throw Object.assign(new Error('همین نسخه یا تازه‌تر نصب است.'), { status: 409 });
    const z = assetOf(rel, /^tapik-lite-.*\.zip$/);
    let buf, sha, from;
    if (z) {
      buf = await download(z.browser_download_url, MAX_ZIP);
      sha = crypto.createHash('sha256').update(buf).digest('hex');
      let expected = /^sha256:([0-9a-f]{64})$/i.exec(z.digest || '')?.[1]?.toLowerCase() || null;
      const sums = assetOf(rel, /^SHA256SUMS(\.txt)?$/);
      if (sums) {
        const text = (await download(sums.browser_download_url, 1024 * 1024)).toString('utf8');
        const line = text.split(/\r?\n/).map(l => l.trim().split(/\s+\*?/)).find(p => p[1] === z.name);
        if (line) {
          if (expected && expected !== line[0].toLowerCase()) throw new Error('هش SHA256SUMS با هش GitHub یکی نیست؛ نصب نشد.');
          expected = line[0].toLowerCase();
        }
      }
      if (!expected) throw new Error('برای این فایل هش SHA-256 (digest یا SHA256SUMS) منتشر نشده است؛ نصب نشد.');
      if (expected !== sha) throw new Error('هش فایل دریافت‌شده با هش منتشرشده یکی نیست؛ نصب نشد.');
      from = 'asset';
    } else {
      // No packaged asset: the source archive of the release tag, straight from the GitHub API.
      buf = await download(`${API()}/repos/${REPO()}/zipball/${encodeURIComponent(rel.tag_name)}`, MAX_ZIP);
      sha = crypto.createHash('sha256').update(buf).digest('hex');
      from = 'source';
    }

    const files = programFiles(buf);
    const newPkg = JSON.parse(files['package.json'].toString('utf8'));
    if (cmpVersion(newPkg.version, currentVersion(root)) <= 0) throw new Error('نسخه داخل بسته از نسخه نصب‌شده تازه‌تر نیست.');
    const oldPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

    const backup = path.join(dataDir, 'update-backup', new Date().toISOString().replace(/[:.]/g, '-'));
    const written = [];
    try {
      for (const [rel, data] of Object.entries(files)) {
        const dest = path.join(root, rel);
        if (fs.existsSync(dest)) {
          fs.mkdirSync(path.dirname(path.join(backup, rel)), { recursive: true });
          fs.copyFileSync(dest, path.join(backup, rel));
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = dest + '.tapik-new';
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, dest);
        written.push(rel);
        if (rel === 'start.sh') fs.chmodSync(dest, 0o755);
      }
    } catch (e) {
      for (const rel of written) {
        const b = path.join(backup, rel);
        if (fs.existsSync(b)) fs.copyFileSync(b, path.join(root, rel)); else fs.rmSync(path.join(root, rel), { force: true });
      }
      throw new Error(`نوشتن فایل‌ها ناموفق بود و نسخه قبلی برگردانده شد: ${e.message}`);
    }
    const depsChanged = JSON.stringify(oldPkg.dependencies || {}) !== JSON.stringify(newPkg.dependencies || {});
    if (depsChanged) fs.writeFileSync(path.join(root, '.update-npm'), String(Date.now()));
    const history = JSON.parse(getSetting(db, 'update_history') || '[]');
    history.unshift({ at: Date.now(), from: oldPkg.version, to: newPkg.version, sha256: sha, source: from, files: written.length, backup });
    setSetting(db, 'update_history', JSON.stringify(history.slice(0, 20)));
    return { ok: true, version: newPkg.version, source: from, files: written.length, deps_changed: depsChanged, restart: true };
  } finally {
    applying = false;
  }
}

function startAutoCheck(db) {
  if (process.env.LITE_UPDATE_CHECK === '0') return null;
  const hours = Math.max(1, Number(process.env.LITE_UPDATE_HOURS) || 12);
  const run = () => check(db).catch(() => {});
  const first = setTimeout(run, 60000); first.unref();
  const t = setInterval(run, hours * 3600000); t.unref();
  return t;
}

module.exports = { check, status, apply, startAutoCheck, cmpVersion, programFiles, currentVersion };
