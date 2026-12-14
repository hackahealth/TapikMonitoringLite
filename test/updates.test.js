const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { open } = require('../src/db');
const updates = require('../src/updates');

// Minimal stored (method 0) zip writer.
function makeZip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), n = Buffer.from(name), crc = zlib.crc32(data);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(0x800, 6);
    l.writeUInt32LE(crc, 14); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(l, n, data); centrals.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, e]);
}

function fakeGithub(state) {
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    const u = req.url;
    if (u === '/repos/o/lite/releases/latest') {
      if (!state.release) return send(404, { message: 'Not Found' });
      const r = state.release;
      return send(200, { tag_name: r.tag, name: r.tag, body: 'Changes', html_url: 'https://github.com/o/lite/releases/' + r.tag, draft: false,
        published_at: '2026-12-12T00:00:00Z',
        assets: [
          r.zip && { name: `tapik-lite-${r.tag.slice(1)}.zip`, size: r.zip.length, digest: r.digest, browser_download_url: `${base}/dl/zip` },
          r.sums && { name: 'SHA256SUMS', size: r.sums.length, browser_download_url: `${base}/dl/sums` },
        ].filter(Boolean) });
    }
    if (u === '/repos/o/lite') return send(200, { default_branch: 'main' });
    if (u.startsWith('/repos/o/lite/contents/package.json')) return send(200, JSON.stringify({ version: state.branchVersion }), 'text/plain');
    if (u === '/repos/o/lite/commits/main') return send(200, { sha: 'abcdef1234567', commit: { committer: { date: '2026-12-12T00:00:00Z' } } });
    if (u.startsWith('/repos/o/lite/zipball/')) { res.writeHead(302, { Location: `${base}/storage/src` }); return res.end(); }
    if (u === '/storage/src') return send(200, state.source, 'application/octet-stream');
    if (u === '/dl/zip') { res.writeHead(302, { Location: `${base}/storage/zip` }); return res.end(); }
    if (u === '/storage/zip') return send(200, state.release.zip, 'application/octet-stream');
    if (u === '/dl/sums') return send(200, state.release.sums, 'text/plain');
    send(404, { message: 'Not Found' });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

function fakeInstall() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-root-'));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'tapik-lite', version: '1.0.0', dependencies: { express: '^4.21.2' } }));
  fs.writeFileSync(path.join(root, 'src/index.js'), '// old');
  fs.writeFileSync(path.join(root, 'data/lite.db-keep'), 'customer data');
  return root;
}

test('version comparison', () => {
  assert.equal(updates.cmpVersion('9.0.1', '1.0.0'), 1);
  assert.equal(updates.cmpVersion('v1.2.0', '1.10.0'), -1);
  assert.equal(updates.cmpVersion('1.1.0-beta.2', '1.1.0'), -1);
  assert.equal(updates.cmpVersion('1.1.0', '1.1.0'), 0);
});

test('check: branch without release, then release; apply verifies hash and writes only program files', async t => {
  const state = { release: null, branchVersion: '9.9.9' };
  const gh = await fakeGithub(state);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-db-'));
  const db = open(dir);
  const root = fakeInstall();
  process.env.GITHUB_API_URL = `http://127.0.0.1:${gh.address().port}`;
  process.env.LITE_UPDATE_REPO = 'o/lite';
  t.after(() => { gh.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true });
    delete process.env.GITHUB_API_URL; delete process.env.LITE_UPDATE_REPO; });

  let s = await updates.check(db);
  assert.equal(s.source, 'branch');
  assert.equal(s.latest, '9.9.9');
  assert.equal(s.available, true);
  assert.equal(s.one_click, false);
  await assert.rejects(updates.apply(db, { dataDir: path.join(root, 'data'), root }), /Release/);

  const zipBuf = makeZip({
    'tapik-lite-9.0.1/package.json': JSON.stringify({ name: 'tapik-lite', version: '9.0.1', dependencies: { express: '^4.21.2', extra: '1' } }),
    'tapik-lite-9.0.1/src/index.js': '// new',
    'tapik-lite-9.0.1/public/app.js': '// ui',
    'tapik-lite-9.0.1/data/lite.db-keep': 'overwritten?',
    'tapik-lite-9.0.1/node_modules/x/index.js': 'no',
  });
  const sha = crypto.createHash('sha256').update(zipBuf).digest('hex');

  // Wrong digest: refused, nothing written.
  state.release = { tag: 'v9.0.1', zip: zipBuf, digest: 'sha256:' + '0'.repeat(64) };
  s = await updates.check(db);
  assert.equal(s.source, 'release');
  assert.equal(s.one_click, true);
  await assert.rejects(updates.apply(db, { dataDir: path.join(root, 'data'), root }), /هش/);
  assert.equal(fs.readFileSync(path.join(root, 'src/index.js'), 'utf8'), '// old');

  // Asset without any hash: refused.
  state.release = { tag: 'v9.0.1', zip: zipBuf };
  await assert.rejects(updates.apply(db, { dataDir: path.join(root, 'data'), root }), /SHA256SUMS/);

  // SHA256SUMS only: installed.
  state.release = { tag: 'v9.0.1', zip: zipBuf, sums: `${sha}  tapik-lite-9.0.1.zip\n` };
  const r = await updates.apply(db, { dataDir: path.join(root, 'data'), root });
  assert.equal(r.version, '9.0.1');
  assert.equal(r.deps_changed, true);
  assert.equal(fs.readFileSync(path.join(root, 'src/index.js'), 'utf8'), '// new');
  assert.equal(fs.readFileSync(path.join(root, 'public/app.js'), 'utf8'), '// ui');
  assert.equal(fs.readFileSync(path.join(root, 'data/lite.db-keep'), 'utf8'), 'customer data');
  assert.ok(!fs.existsSync(path.join(root, 'node_modules')));
  assert.ok(fs.existsSync(path.join(root, '.update-npm')));
  const backups = fs.readdirSync(path.join(root, 'data/update-backup'));
  assert.equal(fs.readFileSync(path.join(root, 'data/update-backup', backups[0], 'src/index.js'), 'utf8'), '// old');

  // Same version again: refused.
  await assert.rejects(updates.apply(db, { dataDir: path.join(root, 'data'), root }), /نسخه/);
});

test('release without asset installs from the tag source archive', async t => {
  const src = makeZip({
    'o-lite-abc1234/package.json': JSON.stringify({ name: 'tapik-lite', version: '9.0.3-alpha', dependencies: { express: '^4.21.2' } }),
    'o-lite-abc1234/src/index.js': '// from source',
    'o-lite-abc1234/data/x': 'no',
  });
  const state = { release: { tag: 'v9.0.3-alpha' }, source: src };
  const gh = await fakeGithub(state);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-db-'));
  const db = open(dir);
  const root = fakeInstall();
  process.env.GITHUB_API_URL = `http://127.0.0.1:${gh.address().port}`;
  process.env.LITE_UPDATE_REPO = 'o/lite';
  t.after(() => { gh.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true });
    delete process.env.GITHUB_API_URL; delete process.env.LITE_UPDATE_REPO; });
  const s = await updates.check(db);
  assert.equal(s.one_click, true);
  assert.equal(s.install_from, 'source');
  const r = await updates.apply(db, { dataDir: path.join(root, 'data'), root });
  assert.equal(r.version, '9.0.3-alpha');
  assert.equal(r.source, 'source');
  assert.equal(fs.readFileSync(path.join(root, 'src/index.js'), 'utf8'), '// from source');
  assert.equal(fs.readFileSync(path.join(root, 'data/lite.db-keep'), 'utf8'), 'customer data');
});

test('unsafe paths in the zip are refused', () => {
  const z = makeZip({ 'package.json': '{"version":"2.0.0"}', 'src/index.js': '', '../evil.js': 'x' });
  assert.throws(() => updates.programFiles(z), /ناامن/);
});
