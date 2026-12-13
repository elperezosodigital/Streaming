// Salud de los discos: leer lo que dicen Windows y smartctl, decidir qué está mal sin decir nunca «sano»,
// y mandar el aviso por correo una sola vez (salvo que empeore o pase una semana).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SaludDiscos, parseWindows, parseSmartctl, problemsOf, spaceProblems } = require('../src/discos');

const GB = 2 ** 30;

test('lee lo que devuelve PowerShell (un disco solo, sin letras, contadores vacíos)', () => {
  const one = parseWindows(JSON.stringify({ number: 0, name: 'Samsung SSD 970', serial: 'S1', media: 'SSD', bus: 'NVMe', health: 'Healthy',
    operational: 'OK', size: 500 * GB, letters: 'C:', temp: 38, wear: 3, hours: 1200, readErr: 0, writeErr: 0 }));
  assert.equal(one.length, 1);
  assert.deepEqual(one[0].letters, ['C:']);
  assert.deepEqual(one[0].windows.operational, ['OK']);
  const usb = parseWindows(JSON.stringify([{ number: 2, name: 'Samsung SSD 860 EVO', bus: 'USB', health: 'Healthy', operational: ['OK'], letters: ['d:'], temp: 0, wear: null }]));
  assert.deepEqual(usb[0].letters, ['D:']);
  assert.equal(usb[0].temp, null, '0 °C quiere decir que no lo reporta');
  assert.equal(parseWindows('esto no es json'), null);
});

test('lee smartctl: SATA con desgaste y sectores, NVMe, y disco dormido', () => {
  const sata = parseSmartctl(JSON.stringify({
    smart_status: { passed: true }, temperature: { current: 41 }, power_on_time: { hours: 9000 },
    ata_smart_attributes: { table: [
      { id: 5, name: 'Reallocated_Sector_Ct', value: 99, raw: { value: 3 } },
      { id: 177, name: 'Wear_Leveling_Count', value: 85, raw: { value: 120 } },
      { id: 187, name: 'Reported_Uncorrect', value: 100, raw: { value: 0 } },
      { id: 197, name: 'Current_Pending_Sector', value: 100, raw: { value: 0 } },
    ] },
  }));
  assert.equal(sata.passed, true);
  assert.equal(sata.reallocated, 3);
  assert.equal(sata.wear, 15);
  assert.equal(sata.uncorrectable, 0);
  const nvme = parseSmartctl(JSON.stringify({ smart_status: { passed: false },
    nvme_smart_health_information_log: { percentage_used: 92, media_errors: 4, critical_warning: 0, available_spare: 100, available_spare_threshold: 10 } }));
  assert.equal(nvme.passed, false);
  assert.equal(nvme.wear, 92);
  assert.equal(nvme.mediaErrors, 4);
  assert.equal(nvme.spareLow, false);
  assert.deepEqual(parseSmartctl(JSON.stringify({ smartctl: { exit_status: 2, messages: [{ string: 'Device is in STANDBY mode, exit(2)' }] } })), { standby: true });
});

test('problemas: lo grave es falla, lo dudoso es aviso, y sin datos no hay ni problema ni «sano»', () => {
  const base = { name: 'Disco', serial: 'X', letters: ['D:'], windows: { health: 'Healthy', operational: ['OK'] } };
  assert.deepEqual(problemsOf(base), []);
  const levels = (d) => Object.fromEntries(problemsOf(d).map((p) => [p.key.split(':').pop(), p.level]));
  assert.deepEqual(levels({ ...base, windows: { health: 'Unhealthy', operational: ['Predictive Failure'] } }), { windows: 'falla', estado: 'aviso' });
  assert.deepEqual(levels({ ...base, smart: { passed: false } }), { smart: 'falla' });
  assert.deepEqual(levels({ ...base, smart: { reallocated: 8, pending: 2 } }), { pendientes: 'falla', reasignados: 'aviso' });
  assert.deepEqual(levels({ ...base, readErr: 5 }), { errores: 'falla' });
  assert.deepEqual(levels({ ...base, wear: 82, temp: 72 }), { desgaste: 'aviso', temperatura: 'aviso' });
  assert.deepEqual(levels({ ...base, smart: { wear: 95 } }), { desgaste: 'falla' });
});

test('espacio: D: con 3,7 GB es casi lleno; con 1 GB es lleno', () => {
  const p = spaceProblems([
    { label: 'C:', total: 476 * GB, free: 64 * GB },
    { label: 'D:', total: 500 * GB, free: 3.7 * GB },
    { label: 'E:', total: 500 * GB, free: 1 * GB },
  ]);
  assert.deepEqual(p.map((x) => [x.key, x.level]), [['espacio:D:', 'aviso'], ['espacio:E:', 'falla']]);
  assert.match(p[0].text, /3,7 GB libres/);
});

test('avisos por correo: una vez, otra si empeora, a cada admin con correo; sin correo no se anota', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-discos-'));
  const sent = [];
  const mail = { configured: false, send: async (m) => { sent.push(m); } };
  const users = { list: () => [{ admin: true, email: 'hernan@correo.cr' }, { admin: true }, { admin: false, email: 'hijo@correo.cr' }] };
  let disks = [{ number: 1, name: 'Samsung SSD 860 EVO', serial: 'S2', bus: 'USB', letters: ['D:'], windows: { health: 'Healthy', operational: ['OK'] } }];
  const s = new SaludDiscos({ dataDir: dir, mail, users, publicUrl: 'https://tv.example', reader: async () => ({ disks }) });
  const vols = [{ label: 'D:', total: 500 * GB, free: 3.7 * GB, uses: ['Series'] }];

  let r = await s.check(vols);
  assert.equal(sent.length, 0, 'sin Resend no se manda nada');
  assert.equal(r.problems.length, 1);
  assert.equal(r.disks[0].known, true);

  mail.configured = true;
  await s.check(vols);
  assert.equal(sent.length, 1, 'al configurar el correo sale el aviso que estaba pendiente');
  assert.equal(sent[0].to, 'hernan@correo.cr');
  assert.match(sent[0].text, /Disco D: · Casi lleno/);
  assert.match(sent[0].text, /https:\/\/tv\.example\/#\/recursos/);

  await s.check(vols);
  assert.equal(sent.length, 1, 'lo mismo no se repite');

  disks = [{ ...disks[0], smart: { passed: true, pending: 4 } }];
  await s.check(vols);
  assert.equal(sent.length, 2, 'una falla nueva sí se avisa');
  assert.match(sent[1].subject, /problema/);
  assert.match(sent[1].text, /4 sectores dudosos/);
  assert.match(sent[1].text, /Sigue igual que antes:\n.*Disco D: · Casi lleno/);

  disks = [{ ...disks[0], smart: { passed: true, pending: 9 } }];
  await s.check(vols);
  assert.equal(sent.length, 3, 'si empeora, se avisa otra vez');

  // Una semana después, recuerda lo que sigue igual.
  const st = s.state.get('alerts');
  for (const k of Object.keys(st)) st[k].sentAt -= 8 * 24 * 3600 * 1000;
  await s.check(vols);
  assert.equal(sent.length, 4);

  // Un disco del que Windows no sabe nada: ni problema ni «sano».
  disks = [{ number: 3, name: 'Estuche USB', bus: 'USB', letters: [], windows: { health: '', operational: [] } }];
  r = await s.check([]);
  assert.equal(r.disks[0].known, false);
  assert.equal(r.problems.length, 0);
  assert.equal(new SaludDiscos({ dataDir: dir, reader: async () => ({ disks: [] }) }).state.get('alerts')['espacio:D:'].active, false, 'se guarda');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('servidor: Recursos trae la salud y «Revisar ahora» la actualiza (solo admin)', async () => {
  const { spawn } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-discos-srv-'));
  const fake = path.join(root, 'discos.json');
  fs.writeFileSync(fake, JSON.stringify([{ number: 0, name: 'Disco de prueba', serial: 'P1', bus: 'SATA', health: 'Warning', operational: ['OK'], letters: [] }]));
  const PORT = 25000 + Math.floor(Math.random() * 900);
  const base = `http://127.0.0.1:${PORT}`;
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', CONFIG: '/nonexistent', PASSWORD: '', TICOVIBES_DISCOS_PRUEBA: fake,
      DATA_DIR: path.join(root, 'data'), FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    let out = '';
    await new Promise((resolve) => server.stdout.on('data', (d) => { out += d; if (out.includes('listo')) resolve(); }));
    const call = (method, p, token, body) => fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const admin = (await (await call('POST', '/api/setup', null, { name: 'Hernan', pin: '246810' })).json()).token;
    const hijo = (await (await call('POST', '/api/admin/users', admin, { name: 'Hijo', pin: '1357' })).json());
    const hijoTok = (await (await call('POST', '/api/login', null, { userId: hijo.id, pin: '1357' })).json()).token;
    assert.ok(hijoTok);
    assert.equal((await call('POST', '/api/admin/discos/revisar', hijoTok)).status, 403);
    const r = await (await call('POST', '/api/admin/discos/revisar', admin)).json();
    assert.equal(r.disks[0].name, 'Disco de prueba');
    assert.equal(r.problems[0].level, 'aviso');
    assert.equal(r.mail.configured, false);
    const rec = await (await call('GET', '/api/admin/recursos', admin)).json();
    assert.equal(rec.salud.problems.length, 1);
  } finally {
    const e = new Promise((res) => server.once('exit', res)); server.kill(); await e;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('disco sin letra: se adivina la unidad por el tamaño solo si hay una que calce', () => {
  const { guessLetter } = require('../src/discos');
  const mac = { letters: [], size: 4000787030016 }; // 860 EVO 4TB
  const vols = [{ label: 'C:', total: 255 * GB }, { label: 'D:', total: 931 * GB }, { label: 'T:', total: 3726 * GB }];
  assert.equal(guessLetter(mac, vols, new Set(['C:', 'D:'])), 'T:');
  assert.equal(guessLetter(mac, vols, new Set(['C:', 'D:', 'T:'])), null, 'T: ya es de otro disco');
  assert.equal(guessLetter({ letters: [], size: 2000 * GB }, vols, new Set(['C:', 'D:'])), null, 'ninguna calza');
  assert.equal(guessLetter({ letters: ['D:'], size: 931 * GB }, vols, new Set()), null);
});
