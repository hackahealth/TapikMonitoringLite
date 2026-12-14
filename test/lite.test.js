const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { crc16 } = require('../src/shared/modbus');
const { open } = require('../src/db');
const { Poller } = require('../src/poller');
const { createApp } = require('../src/app');
const maps = require('../src/maps');

// Fake Modbus TCP inverter: register n answers values[n] ?? n; records every function code.
function fakeInverter(values) {
  const codes = new Set();
  const server = net.createServer(sock => {
    let buf = Buffer.alloc(0);
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 12) {
        const f = buf.subarray(0, 12); buf = buf.subarray(12);
        const fc = f[7], addr = f.readUInt16BE(8), len = f.readUInt16BE(10);
        codes.add(fc);
        const data = Buffer.alloc(len * 2);
        for (let i = 0; i < len; i++) data.writeUInt16BE((values[addr + i] ?? (addr + i)) & 0xffff, i * 2);
        const pdu = Buffer.concat([Buffer.from([fc, data.length]), data]);
        const head = Buffer.alloc(7);
        head.writeUInt16BE(f.readUInt16BE(0), 0); head.writeUInt16BE(pdu.length + 1, 4); head[6] = f[6];
        sock.write(Buffer.concat([head, pdu]));
      }
    });
    sock.on('error', () => {});
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, codes })));
}

test('maps are inverter-only Modbus maps with readable registers', () => {
  const list = maps.list();
  assert.ok(list.length >= 10);
  for (const m of list) assert.match(m.protocol, /^modbus_(tcp|rtu)$/);
  assert.ok(maps.get('huawei_sun2000_ktl_m0_m1'));
  assert.equal(typeof crc16, 'function');
});

test('end to end: setup, add inverter, poll, record, history', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-'));
  const inv = await fakeInverter({ 32080: 0, 32081: 12345 }); // Huawei active power int32 ×0.001 = 12.345 kW
  const db = open(dir);
  const poller = new Poller(db, { pollMs: 100, recordMs: 300 });
  const app = createApp(db, poller);
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => { poller.stopAll(); srv.close(); inv.server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const call = async (p, method = 'GET', body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Lite': '1', Cookie: cookie }, body: body && JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() };
  };

  assert.equal((await call('/api/status')).body.setup_needed, true);
  assert.equal((await call('/api/devices')).status, 401);
  assert.equal((await call('/api/setup', 'POST', { password: 'short' })).status, 400);
  assert.equal((await call('/api/setup', 'POST', { password: 'password123' })).status, 200);
  assert.equal((await call('/api/setup', 'POST', { password: 'password123' })).status, 409);
  const noHeader = await fetch(base + '/api/devices', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' });
  assert.equal(noHeader.status, 403);
  assert.equal((await call('/api/devices', 'POST', { name: 'x', map_id: 'nope', host: '127.0.0.1' })).status, 400);

  const add = await call('/api/devices', 'POST', { name: 'INV-01', map_id: 'huawei_sun2000_ktl_m0_m1', host: '127.0.0.1', port: inv.port, unit_id: 1 });
  assert.equal(add.status, 201);
  await new Promise(r => setTimeout(r, 1200));
  const live = (await call('/api/live')).body;
  assert.equal(live.devices[0].status, 'online');
  assert.equal(live.devices[0].values.active_power_kw, 12.345);
  assert.equal(live.total_power_kw, 12.345);
  assert.deepEqual([...inv.codes].filter(c => ![3, 4].includes(c)), [], 'only read function codes');

  const h = (await call(`/api/devices/${add.body.id}/history?key=active_power_kw&from=${Date.now() - 60000}`)).body;
  assert.ok(h.points.length >= 1);
  assert.equal(h.points[0][1], 12.345);
  const csv = await call(`/api/devices/${add.body.id}/export.csv`);
  assert.match(csv.body, /active_power_kw/);

  assert.equal((await call(`/api/devices/${add.body.id}`, 'DELETE')).status, 400);
  await call('/api/logout', 'POST');
  assert.equal((await call('/api/login', 'POST', { password: 'wrong-pass' })).status, 401);
  assert.equal((await call('/api/login', 'POST', { password: 'password123' })).status, 200);
  assert.equal((await call(`/api/devices/${add.body.id}?confirm=1`, 'DELETE')).status, 200);

  const upd = await call('/api/update');
  assert.equal(upd.status, 200);
  assert.equal(upd.body.current, require('../package.json').version);
  assert.equal((await call('/api/update/apply', 'POST', { password: 'wrong-pass' })).status, 401);
  await call('/api/logout', 'POST');
  assert.equal((await call('/api/update')).status, 401);
});
