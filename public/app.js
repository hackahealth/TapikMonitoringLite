/* TAPIK Lite dashboard. No inline scripts (strict CSP): all handlers are attached here. */
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 1) => typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('fa-IR', { maximumFractionDigits: d }) : '—';
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const STATUS = { online: 'آنلاین', partial: 'ناقص', offline: 'قطع', error: 'خطا', disabled: 'غیرفعال', starting: 'در حال اتصال' };

let MAPS = [];
let DEVICES = [];
let chart = null;
let liveTimer = null;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Lite': '1' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (res.status === 401 && !opts.auth) { showAuth(false); throw new Error(data?.message || 'دوباره وارد شوید.'); }
  if (!res.ok) throw new Error(data?.message || `خطای ${res.status}`);
  return data;
}

/* ---------- auth ---------- */
let setupMode = false;
function showAuth(setup) {
  setupMode = setup;
  clearInterval(liveTimer);
  $('main').classList.add('hidden');
  $('auth').classList.remove('hidden');
  $('authHint').textContent = setup ? 'اولین اجرا: یک رمز (دست‌کم ۸ نویسه) برای این برنامه تعیین کنید.' : 'رمز برنامه را وارد کنید.';
  $('authBtn').textContent = setup ? 'تعیین رمز' : 'ورود';
  $('authPw').autocomplete = setup ? 'new-password' : 'current-password';
  $('authPw').focus();
}
$('authForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('authErr').textContent = '';
  try {
    await api(setupMode ? '/api/setup' : '/api/login', { method: 'POST', body: { password: $('authPw').value }, auth: true });
    $('authPw').value = '';
    start();
  } catch (err) { $('authErr').textContent = err.message; }
});
$('logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST', auth: true }).catch(() => {}); showAuth(false); });

/* ---------- tabs ---------- */
document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('active', x === b));
  for (const t of ['dash', 'devices', 'settings']) $('tab-' + t).classList.toggle('hidden', t !== b.dataset.tab);
  if (b.dataset.tab === 'devices') loadDevices();
}));

/* ---------- live ---------- */
async function refreshLive() {
  let d;
  try { d = await api('/api/live'); } catch { return; }
  $('kTotal').textContent = fmt(d.total_power_kw, 2) + ' kW';
  $('kToday').textContent = fmt(d.today_energy_kwh, 1) + ' kWh';
  const on = d.devices.filter(x => x.status === 'online' || x.status === 'partial').length;
  $('kOnline').textContent = `${fmt(on, 0)} از ${fmt(d.devices.filter(x => x.enabled).length, 0)}`;
  const body = $('liveTable').querySelector('tbody');
  body.innerHTML = d.devices.length ? d.devices.map(x => {
    const v = x.values || {};
    return `<tr title="${esc(x.error || '')}">
      <td>${esc(x.name)}</td>
      <td><span class="badge b-${esc(x.status)}">${esc(STATUS[x.status] || x.status)}</span></td>
      <td>${fmt(v.active_power_kw, 2)}</td><td>${fmt(v.input_power_kw, 2)}</td>
      <td>${fmt(v.daily_energy_kwh, 1)}</td><td>${fmt(v.total_energy_kwh, 0)}</td>
      <td>${fmt(v.frequency, 2)}</td><td>${fmt(v.temperature_c, 1)}</td>
      <td>${x.ts ? new Date(x.ts).toLocaleTimeString('fa-IR') : '—'}</td></tr>`;
  }).join('') : '<tr><td colspan="9" class="muted">هنوز اینورتری اضافه نشده است؛ از زبانه «اینورترها» شروع کنید.</td></tr>';
}

/* ---------- history ---------- */
function fillHistorySelectors() {
  const sel = $('hDev');
  const keep = sel.value;
  sel.innerHTML = DEVICES.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('');
  if (DEVICES.some(d => String(d.id) === keep)) sel.value = keep;
  fillKeys();
}
function fillKeys() {
  const d = DEVICES.find(x => String(x.id) === $('hDev').value);
  const m = d && MAPS.find(x => x.id === d.map_id);
  const keep = $('hKey').value || 'active_power_kw';
  $('hKey').innerHTML = (m ? m.keys : []).map(k => `<option value="${esc(k.key)}">${esc(k.name)}${k.unit ? ' (' + esc(k.unit) + ')' : ''}</option>`).join('');
  if (m && m.keys.some(k => k.key === keep)) $('hKey').value = keep;
  loadHistory();
}
async function loadHistory() {
  const id = $('hDev').value, key = $('hKey').value;
  if (!id || !key) return;
  const to = Date.now(), from = to - Number($('hRange').value) * 86400000;
  const h = await api(`/api/devices/${id}/history?key=${encodeURIComponent(key)}&from=${from}&to=${to}`).catch(() => null);
  if (!h) return;
  $('hEmpty').classList.toggle('hidden', h.points.length > 0);
  const long = Number($('hRange').value) > 1;
  const labels = h.points.map(p => new Date(p[0]).toLocaleString('fa-IR', long ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' }));
  const data = h.points.map(p => p[1]);
  if (chart) chart.destroy();
  chart = new Chart($('chart'), {
    type: 'line',
    data: { labels, datasets: [{ label: $('hKey').selectedOptions[0]?.textContent || key, data, borderColor: css('--accent'), backgroundColor: css('--accent') + '33', fill: true, pointRadius: 0, borderWidth: 1.5, tension: 0.2 }] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      plugins: { legend: { labels: { color: css('--text') } } },
      scales: { x: { ticks: { color: css('--muted'), maxTicksLimit: 10 }, grid: { color: css('--line') } },
        y: { ticks: { color: css('--muted') }, grid: { color: css('--line') } } },
    },
  });
}
$('hDev').addEventListener('change', fillKeys);
$('hKey').addEventListener('change', loadHistory);
$('hRange').addEventListener('change', loadHistory);
$('hCsv').addEventListener('click', () => {
  const id = $('hDev').value;
  if (!id) return;
  const to = Date.now(), from = to - Number($('hRange').value) * 86400000;
  window.location.href = `/api/devices/${id}/export.csv?from=${from}&to=${to}`;
});

/* ---------- devices ---------- */
async function loadDevices() {
  DEVICES = await api('/api/devices');
  const live = await api('/api/live').catch(() => ({ devices: [] }));
  const st = new Map(live.devices.map(d => [d.id, d]));
  $('devTable').querySelector('tbody').innerHTML = DEVICES.length ? DEVICES.map(d => {
    const s = st.get(d.id) || {};
    return `<tr><td>${esc(d.name)}</td><td>${esc(MAPS.find(m => m.id === d.map_id)?.name || d.map_id)}</td>
      <td dir="ltr">${esc(d.host)}:${esc(d.port)} ${d.framing === 'rtu' ? '(RTU)' : ''}</td><td>${esc(d.unit_id)}</td>
      <td><span class="badge b-${esc(s.status || 'starting')}" title="${esc(s.error || '')}">${esc(STATUS[s.status] || '—')}</span></td>
      <td><button class="ghost" data-edit="${d.id}">ویرایش</button> <button class="danger" data-del="${d.id}">حذف</button></td></tr>`;
  }).join('') : '<tr><td colspan="6" class="muted">فهرست خالی است.</td></tr>';
  fillHistorySelectors();
}
$('devTable').addEventListener('click', async e => {
  const edit = e.target.closest('[data-edit]');
  const del = e.target.closest('[data-del]');
  if (edit) {
    const d = DEVICES.find(x => String(x.id) === edit.dataset.edit);
    $('fId').value = d.id; $('fName').value = d.name; $('fMap').value = d.map_id; $('fHost').value = d.host;
    $('fPort').value = d.port; $('fUnit').value = d.unit_id; $('fFraming').value = d.framing;
    $('fRated').value = d.rated_kw ?? ''; $('fEnabled').checked = !!d.enabled;
    $('fTitle').textContent = 'ویرایش اینورتر'; $('fCancel').classList.remove('hidden'); mapNote();
    $('fName').focus();
  } else if (del) {
    const d = DEVICES.find(x => String(x.id) === del.dataset.del);
    if (!confirm(`«${d.name}» و همه سابقه‌اش حذف شود؟ برای توقف موقت، آن را غیرفعال کنید.`)) return;
    try { await api(`/api/devices/${d.id}?confirm=1`, { method: 'DELETE' }); loadDevices(); } catch (err) { alert(err.message); }
  }
});
function resetForm() {
  $('devForm').reset(); $('fId').value = ''; $('fTitle').textContent = 'افزودن اینورتر';
  $('fCancel').classList.add('hidden'); $('fErr').textContent = ''; mapNote();
}
function mapNote() {
  const m = MAPS.find(x => x.id === $('fMap').value);
  $('fNote').textContent = m ? m.notes : '';
  if (m && !$('fId').value) $('fFraming').value = m.protocol === 'modbus_rtu' ? 'rtu' : 'tcp';
}
$('fMap').addEventListener('change', mapNote);
$('fCancel').addEventListener('click', resetForm);
$('devForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('fErr').textContent = '';
  const body = {
    name: $('fName').value, map_id: $('fMap').value, host: $('fHost').value,
    port: Number($('fPort').value), unit_id: Number($('fUnit').value), framing: $('fFraming').value,
    rated_kw: $('fRated').value, enabled: $('fEnabled').checked,
  };
  const id = $('fId').value;
  try {
    await api(id ? `/api/devices/${id}` : '/api/devices', { method: id ? 'PUT' : 'POST', body });
    resetForm(); loadDevices();
  } catch (err) { $('fErr').textContent = err.message; }
});

/* ---------- settings ---------- */
$('pwForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    await api('/api/password', { method: 'POST', body: { current: $('pwCur').value, password: $('pwNew').value } });
    $('pwMsg').textContent = 'رمز عوض شد.'; $('pwForm').reset();
  } catch (err) { $('pwMsg').textContent = err.message; }
});

/* ---------- updates from GitHub ---------- */
const fmtTime = t => t ? new Date(t).toLocaleString('fa-IR') : '—';
function renderUpdate(u) {
  const lines = [`نسخه نصب‌شده: ${u.current}`];
  if (u.latest) lines.push(`آخرین نسخه در GitHub: ${u.latest}` + (u.source === 'branch' ? ` (شاخه ${u.branch}${u.commit ? '، ' + u.commit : ''}؛ هنوز Release نیست)` : ''));
  lines.push(`آخرین بررسی: ${fmtTime(u.checked_at)}` + (u.auto_check === false ? ' (بررسی خودکار خاموش)' : ''));
  if (u.error) lines.push(`خطای آخرین بررسی: ${u.error}`);
  if (u.available && !u.one_click) lines.push('نسخه تازه هست ولی فایل نصب یک‌کلیکی ندارد؛ از صفحه GitHub دستی به‌روز کنید.');
  if (!u.available && u.latest) lines.push('همین نسخه آخرین است.');
  $('updInfo').textContent = lines.join('\n');
  $('updInfo').style.whiteSpace = 'pre-line';
  $('updNotes').textContent = u.available && u.notes ? u.notes : '';
  $('updNotes').classList.toggle('hidden', !(u.available && u.notes));
  $('updForm').classList.toggle('hidden', !u.one_click);
  const b = $('updBanner');
  if (u.available) {
    b.innerHTML = `<span>نسخه تازه TAPIK Lite (${esc(u.latest)}) در GitHub منتشر شده است.</span>
      <span><button type="button" class="ghost" id="updGo">مشاهده</button>${u.url ? ` <a href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">GitHub</a>` : ''}</span>`;
    b.classList.remove('hidden');
    $('updGo').addEventListener('click', () => document.querySelector('[data-tab="settings"]').click());
  } else b.classList.add('hidden');
}
async function loadUpdate() { try { renderUpdate(await api('/api/update')); } catch { /* ignore */ } }
$('updCheck').addEventListener('click', async () => {
  $('updMsg').textContent = 'در حال بررسی…';
  try { const u = await api('/api/update/check', { method: 'POST' }); renderUpdate(u); $('updMsg').textContent = u.error ? '' : 'بررسی شد.'; }
  catch (err) { $('updMsg').textContent = err.message; }
});
$('updForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!confirm('نسخه تازه دریافت، با هش منتشرشده سنجیده و نصب می‌شود و برنامه دوباره راه می‌افتد. ادامه؟')) return;
  $('updApply').disabled = true; $('updMsg').textContent = 'در حال دریافت و نصب…';
  try {
    const r = await api('/api/update/apply', { method: 'POST', body: { password: $('updPw').value } });
    $('updMsg').textContent = `نسخه ${r.version} نصب شد؛ برنامه دوباره راه می‌افتد. چند ثانیه دیگر صفحه تازه می‌شود.`;
    setTimeout(() => location.reload(), 8000);
  } catch (err) { $('updMsg').textContent = err.message; }
  finally { $('updApply').disabled = false; $('updPw').value = ''; }
});

/* ---------- start ---------- */
async function start() {
  $('auth').classList.add('hidden');
  $('main').classList.remove('hidden');
  MAPS = await api('/api/maps');
  $('fMap').innerHTML = MAPS.map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  mapNote();
  await loadDevices();
  refreshLive();
  clearInterval(liveTimer);
  liveTimer = setInterval(refreshLive, 5000);
  loadUpdate();
  setInterval(loadUpdate, 30 * 60000);
}
(async () => {
  const s = await api('/api/status', { auth: true });
  $('ver').textContent = `v${s.version} · TAPIK ${s.upstream}`;
  if (s.setup_needed) showAuth(true); else if (!s.logged_in) showAuth(false); else start();
})();
