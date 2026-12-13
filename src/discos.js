// Salud de los discos (solo admin): espacio libre de cada disco que usa TicoVibes y la salud SMART de cada disco
// físico de la PC, con avisos por correo a los administradores cuando un disco se llena o reporta fallas.
//
// SOLO LEE. En Windows pregunta con Get-PhysicalDisk y Get-StorageReliabilityCounter (lo mismo que muestra
// Administración de discos), y si está smartctl (smartmontools) también le pregunta con «smartctl -a -n standby»,
// que lee los datos SMART sin despertar un disco dormido. Nunca lanza pruebas SMART (-t), nunca formatea,
// monta, desmonta ni escribe en un disco. Lo único que guarda es data\discos.json (qué avisos ya se mandaron).
//
// Nunca dice que un disco está «sano»: si el disco no reporta fallas dice eso, «sin fallas reportadas», y si
// Windows no da la salud (pasa con muchos discos por USB) lo dice claro en vez de suponer.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { JsonStore } = require('./store');

const GB = 2 ** 30;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// Límites. Espacio: «casi lleno» igual que la pantalla Recursos; «lleno» ya hace fallar escrituras y descargas.
const LOW = { bytes: 10 * GB, ratio: 0.05 };
const FULL = { bytes: 2 * GB };

// ---------- Leer la salud en Windows ----------
// Un solo PowerShell con cmdlets de solo lectura. Devuelve cada disco físico con sus letras.
const PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
foreach ($d in Get-PhysicalDisk) {
  $r = $d | Get-StorageReliabilityCounter
  $letters = @(Get-Partition -DiskNumber $d.DeviceId | Where-Object { "$($_.DriveLetter)" -match '^[A-Za-z]$' } | ForEach-Object { "$($_.DriveLetter):" })
  $out += [pscustomobject]@{
    number = [int]$d.DeviceId; name = "$($d.FriendlyName)".Trim(); serial = "$($d.SerialNumber)".Trim()
    media = "$($d.MediaType)"; bus = "$($d.BusType)"; health = "$($d.HealthStatus)"
    operational = @($d.OperationalStatus | ForEach-Object { "$_" }); size = [int64]$d.Size; letters = $letters
    temp = $r.Temperature; tempMax = $r.TemperatureMax; wear = $r.Wear; hours = $r.PowerOnHours
    readErr = $r.ReadErrorsUncorrected; writeErr = $r.WriteErrorsUncorrected
  }
}
ConvertTo-Json -Depth 4 -Compress -InputObject @($out)
`;

function run(cmd, args, timeout = 60000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      // smartctl usa el código de salida como banderas (p. ej. 4 = algún dato no se pudo leer): igual trae JSON.
      resolve(stdout ? String(stdout) : err ? null : '');
    });
  });
}

const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

// Lo que devuelve el PowerShell de arriba, ya limpio.
function parseWindows(text) {
  let list;
  try { list = JSON.parse(String(text || '').trim() || '[]'); } catch { return null; }
  if (!Array.isArray(list)) list = [list];
  return list.filter((d) => d && d.number !== undefined).map((d) => ({
    number: Number(d.number),
    name: d.name || `Disco ${d.number}`,
    serial: d.serial || '',
    media: d.media && d.media !== 'Unspecified' ? d.media : '',
    bus: d.bus || '',
    size: num(d.size),
    letters: (Array.isArray(d.letters) ? d.letters : d.letters ? [d.letters] : []).map((l) => String(l).toUpperCase()),
    windows: {
      health: d.health || '',
      operational: (Array.isArray(d.operational) ? d.operational : d.operational ? [d.operational] : []).map(String),
    },
    temp: num(d.temp) || null, // 0 = no lo reporta
    tempMax: num(d.tempMax) || null,
    wear: num(d.wear),
    hours: num(d.hours),
    readErr: num(d.readErr),
    writeErr: num(d.writeErr),
  }));
}

// Lo que importa del JSON de «smartctl -a -j».
function parseSmartctl(text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  if (!j.smart_status && !j.ata_smart_attributes && !j.nvme_smart_health_information_log) {
    const standby = (j.smartctl && j.smartctl.exit_status === 2) || /standby|sleep/i.test(JSON.stringify((j.smartctl || {}).messages || []));
    return standby ? { standby: true } : null;
  }
  const s = { passed: j.smart_status ? j.smart_status.passed !== false : null };
  if (j.temperature && num(j.temperature.current)) s.temp = num(j.temperature.current);
  if (j.power_on_time && num(j.power_on_time.hours) !== null) s.hours = num(j.power_on_time.hours);
  const nv = j.nvme_smart_health_information_log;
  if (nv) {
    s.wear = num(nv.percentage_used);
    s.mediaErrors = num(nv.media_errors);
    s.criticalWarning = num(nv.critical_warning);
    if (num(nv.available_spare) !== null && num(nv.available_spare_threshold) !== null) {
      s.spareLow = nv.available_spare <= nv.available_spare_threshold;
    }
  }
  const table = (j.ata_smart_attributes && j.ata_smart_attributes.table) || [];
  const raw = (id) => { const a = table.find((x) => x.id === id); return a && a.raw ? num(a.raw.value) : null; };
  const value = (id) => { const a = table.find((x) => x.id === id); return a ? num(a.value) : null; };
  if (table.length) {
    s.reallocated = raw(5);
    s.pending = raw(197);
    s.uncorrectable = Math.max(raw(187) || 0, raw(198) || 0) || (raw(187) === null && raw(198) === null ? null : 0);
    // Desgaste de SSD SATA: Samsung (177) y otras marcas (231, 233) dan la vida que queda de 100 a 0.
    const life = value(177) ?? value(231) ?? value(233);
    if (life !== null && life <= 100) s.wear = 100 - life;
    const failing = table.filter((a) => a.when_failed && a.when_failed !== '' && a.when_failed !== '-').map((a) => a.name);
    if (failing.length) s.failingAttrs = failing;
  }
  return s;
}

// Busca smartctl: config.smartctl, data\bin\smartctl.exe o la carpeta donde lo deja el instalador de smartmontools.
function findSmartctl(dataDir, configured) {
  const exe = process.platform === 'win32' ? 'smartctl.exe' : 'smartctl';
  const tries = [configured, path.join(dataDir, 'bin', exe)];
  if (process.platform === 'win32') {
    tries.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'smartmontools', 'bin', exe));
  }
  for (const t of tries) if (t && fs.existsSync(t)) return t;
  return null;
}

async function readWindows({ dataDir, smartctl }) {
  const encoded = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]);
  const list = parseWindows(out);
  if (!list) return { disks: [], error: 'Windows no respondió sobre los discos.' };
  const tool = findSmartctl(dataDir, smartctl);
  if (tool) {
    for (const d of list) {
      // /dev/pdN = PhysicalDriveN (el mismo número que da Get-PhysicalDisk). -n standby: no despierta un disco dormido.
      let s = parseSmartctl(await run(tool, ['-a', '-j', '-n', 'standby', `/dev/pd${d.number}`], 30000));
      // Muchos estuches USB solo dejan leer SMART si se les habla como SATA.
      if (!s && /usb/i.test(d.bus)) s = parseSmartctl(await run(tool, ['-a', '-j', '-n', 'standby', '-d', 'sat', `/dev/pd${d.number}`], 30000));
      if (s) d.smart = s;
    }
  }
  return { disks: list, smartctl: !!tool };
}

// ---------- Qué está mal ----------
// Cada problema: { key, level: 'falla'|'aviso', text, value? }. 'falla' = rojo, hay que actuar ya.
function problemsOf(d) {
  const out = [];
  const id = d.serial || d.name;
  const add = (code, level, text, value) => out.push({ key: `salud:${id}:${code}`, level, text, value });
  const w = d.windows || {};
  if (/unhealthy/i.test(w.health)) add('windows', 'falla', 'Windows lo marca como dañado (Unhealthy).');
  else if (/warning/i.test(w.health)) add('windows', 'aviso', 'Windows le pone una advertencia (Warning).');
  const badOp = (w.operational || []).filter((o) => o && !/^(OK|Online)$/i.test(o));
  if (badOp.length) add('estado', 'aviso', `Windows dice que su estado es: ${badOp.join(', ')}.`);
  const s = d.smart || {};
  if (s.passed === false) add('smart', 'falla', 'El propio disco avisa por SMART que puede fallar pronto.');
  if (s.failingAttrs && s.failingAttrs.length) add('atributos', 'falla', `SMART marca como fallados: ${s.failingAttrs.join(', ')}.`);
  if (s.criticalWarning) add('nvme', 'falla', 'El disco NVMe reporta una advertencia crítica.');
  if (s.spareLow) add('repuesto', 'falla', 'Al SSD casi no le quedan celdas de repuesto.');
  if (s.pending > 0) add('pendientes', 'falla', `${s.pending} sectores dudosos que el disco no pudo leer.`, s.pending);
  const uncorrected = Math.max(s.uncorrectable || 0, s.mediaErrors || 0, d.readErr || 0, d.writeErr || 0);
  if (uncorrected > 0) add('errores', 'falla', `${uncorrected} errores de lectura o escritura que el disco no pudo corregir.`, uncorrected);
  if (s.reallocated > 0) add('reasignados', 'aviso', `${s.reallocated} sectores dañados ya reemplazados por el disco.`, s.reallocated);
  const wear = s.wear ?? d.wear;
  if (wear >= 90) add('desgaste', 'falla', `Gastado al ${wear} % de su vida útil.`, wear);
  else if (wear >= 80) add('desgaste', 'aviso', `Gastado al ${wear} % de su vida útil.`, wear);
  const temp = s.temp ?? d.temp;
  if (temp >= 70) add('temperatura', 'aviso', `Está muy caliente: ${temp} °C.`, temp);
  return out;
}

function hasData(d) {
  const s = d.smart || {};
  return !!((d.windows && d.windows.health && !/unknown/i.test(d.windows.health)) || s.passed !== undefined && s.passed !== null
    || d.temp || d.wear !== null && d.wear !== undefined || d.readErr !== null && d.readErr !== undefined);
}

function spaceProblems(volumes) {
  const out = [];
  for (const v of volumes) {
    if (!v.total) continue;
    const key = `espacio:${String(v.label).toUpperCase()}`;
    const free = `${(v.free / GB).toFixed(1).replace('.', ',')} GB libres de ${Math.round(v.total / GB)} GB`;
    if (v.free < FULL.bytes) {
      out.push({ key, level: 'falla', disk: `Disco ${v.label}`, text: `Lleno: ${free}. Las descargas y las copias nuevas ahí van a fallar.`, value: -v.free });
    } else if (v.free < LOW.bytes || v.free / v.total < LOW.ratio) {
      out.push({ key, level: 'aviso', disk: `Disco ${v.label}`, text: `Casi lleno: ${free}.`, value: -v.free });
    }
  }
  return out;
}

// Un disco sin letra en Windows (p. ej. el SSD Mac que monta Hashido) se empareja con una unidad que TicoVibes usa
// y que ningún disco tiene como suya, si el tamaño coincide (la unidad mide entre el 97 % y el 100 % del disco).
// Es una suposición: la pantalla dice «probablemente».
function guessLetter(d, volumes, lettered) {
  if ((d.letters || []).length || !d.size) return null;
  const fits = volumes.filter((v) => /^[A-Z]:$/i.test(v.label) && !lettered.has(String(v.label).toUpperCase())
    && v.total <= d.size && v.total >= d.size * 0.97);
  return fits.length === 1 ? String(fits[0].label).toUpperCase() : null;
}

// ---------- El vigilante ----------
class SaludDiscos {
  constructor({ dataDir, mail, users, publicUrl, smartctl, reader } = {}) {
    this.dataDir = dataDir;
    this.mail = mail;
    this.users = users;
    this.publicUrl = publicUrl || '';
    this.smartctl = smartctl || '';
    this.state = new JsonStore(path.join(dataDir, 'discos.json'));
    // Quién lee la salud: en Windows, PowerShell (+ smartctl). En otros sistemas no hay nada (las pruebas lo cambian).
    // TICOVIBES_DISCOS_PRUEBA: archivo JSON con discos inventados, solo para las pruebas automáticas.
    const fake = process.env.TICOVIBES_DISCOS_PRUEBA;
    if (!reader && fake) reader = async () => ({ disks: parseWindows(fs.readFileSync(fake, 'utf8')) || [] });
    this.reader = reader || (process.platform === 'win32' ? () => readWindows({ dataDir, smartctl: this.smartctl }) : async () => ({ disks: [], unsupported: true }));
    this.last = null;
    this.checking = null;
  }

  recipients() {
    return (this.users ? this.users.list() : []).filter((u) => u.admin && u.email).map((u) => u.email);
  }

  // volumes = recursos.disks(...): [{ label, total, free, uses }]
  check(volumes) {
    if (this.checking) return this.checking;
    this.checking = this._check(volumes).finally(() => { this.checking = null; });
    return this.checking;
  }

  async _check(volumes) {
    let health;
    try { health = await this.reader(); } catch (err) { health = { disks: [], error: err.message }; }
    const vols = volumes || [];
    const lettered = new Set((health.disks || []).flatMap((d) => d.letters || []));
    const disks = (health.disks || []).map((d) => {
      const problems = problemsOf(d);
      return { ...d, guess: guessLetter(d, vols, lettered), problems, known: hasData(d) || problems.length > 0 };
    });
    const space = spaceProblems(volumes || []);
    const where = (d) => (d.letters.length ? ` (${d.letters.join(' ')})` : d.guess ? ` (probablemente ${d.guess})` : '');
    const problems = [...space, ...disks.flatMap((d) => d.problems.map((p) => ({ ...p, disk: `${d.name}${where(d)}` })))];
    this.last = {
      at: Date.now(), disks, space, problems,
      smartctl: !!health.smartctl, unsupported: !!health.unsupported, error: health.error || null,
    };
    await this.alert(problems);
    return this.last;
  }

  // Manda un correo solo con lo nuevo o lo que empeoró; recuerda una vez por semana lo que sigue igual.
  async alert(problems) {
    const now = Date.now();
    const sent = this.state.get('alerts') || {};
    const rank = { aviso: 1, falla: 2 };
    const news = [];
    for (const p of problems) {
      const prev = sent[p.key];
      const worse = prev && (rank[p.level] > rank[prev.level] || (p.value !== undefined && prev.value !== undefined && p.value > prev.value && !p.key.startsWith('espacio:')));
      const due = !prev || worse || (now - prev.sentAt > 7 * DAY) || (!prev.active && now - prev.sentAt > DAY);
      if (due) news.push(p);
    }
    const current = new Set(problems.map((p) => p.key));
    for (const k of Object.keys(sent)) {
      if (!current.has(k)) {
        sent[k].active = false;
        if (now - sent[k].sentAt > 30 * DAY) delete sent[k];
      }
    }
    const to = this.recipients();
    let mailed = false;
    if (news.length && this.mail && this.mail.configured && to.length) {
      try {
        await this.sendMail(to, news, problems);
        mailed = true;
      } catch (err) {
        console.error('[discos] No pude mandar el aviso por correo:', err.message);
      }
    }
    for (const p of problems) {
      const prev = sent[p.key];
      if (news.includes(p) && mailed) sent[p.key] = { level: p.level, value: p.value, active: true, sentAt: now };
      else if (prev) prev.active = true;
      // Si no se pudo mandar (sin correo o Resend falló), no se anota: la próxima revisión lo intenta otra vez.
    }
    if (mailed) this.state.set('lastMailAt', now);
    this.state.set('alerts', sent);
    this.state.saveNow();
    if (news.length) {
      console.log(`[discos] ${news.map((p) => p.text).join(' | ')}${mailed ? ` (aviso mandado a ${to.length} correo${to.length > 1 ? 's' : ''})` : ''}`);
    }
    return { news, mailed };
  }

  async sendMail(to, news, all) {
    const fallas = news.filter((p) => p.level === 'falla');
    const subject = fallas.length
      ? `TicoVibes: ${fallas.length === 1 ? 'un disco tiene un problema' : `${fallas.length} problemas con los discos`}`
      : `TicoVibes: aviso de los discos`;
    const line = (p) => `${p.level === 'falla' ? '🔴' : '🟡'} ${p.disk} · ${p.text}`;
    const others = all.filter((p) => !news.includes(p));
    const link = this.publicUrl ? `${this.publicUrl.replace(/\/+$/, '')}/#/recursos` : '';
    const text = [
      'Hola. TicoVibes revisó los discos del server y encontró esto:',
      '',
      ...news.map(line),
      ...(others.length ? ['', 'Sigue igual que antes:', ...others.map(line)] : []),
      '',
      fallas.some((p) => p.key.startsWith('salud:'))
        ? 'Si un disco reporta fallas, lo más seguro es copiar ya lo que tiene a otro disco. TicoVibes no tocó nada: solo leyó el estado.'
        : 'TicoVibes no tocó nada: solo leyó el estado de los discos.',
      link ? `Detalles en ⚙ Bibliotecas → Recursos del server: ${link}` : 'Detalles en ⚙ Bibliotecas → Recursos del server.',
    ].join('\n');
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">${text.split('\n').map((l) => (l ? `<div>${esc(l)}</div>` : '<br>')).join('')}</div>`;
    for (const addr of to) await this.mail.send({ to: addr, subject, text, html });
  }

  status() {
    const mail = { configured: !!(this.mail && this.mail.configured), recipients: this.recipients().length, lastSentAt: this.state.get('lastMailAt') || null };
    return this.last ? { ...this.last, mail } : { at: null, disks: [], space: [], problems: [], mail };
  }
}

module.exports = { SaludDiscos, guessLetter, parseWindows, parseSmartctl, problemsOf, spaceProblems, PS_SCRIPT };
