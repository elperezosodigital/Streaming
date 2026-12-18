// Idea 16: mejorar la imagen de videos viejos (SD o 720p) con un escalador. NO se generan imágenes ni video nuevos.
//
// El admin elige qué videos (⚙ Bibliotecas → Inteligencia artificial → Mejorar imagen) y la PC los prepara de
// noche, en pedazos (5 min, o 1 min con Real-ESRGAN), para poder seguir la noche siguiente donde quedó y soltar
// la PC si alguien se pone a ver algo. El resultado se guarda como la versión «Mejorada» (data/mejoradas/<id>.mp4)
// y las apps la ofrecen al elegir la calidad. El original no se toca.
//
// Escaladores:
//   - Real-ESRGAN (realesrgan-ncnn-vulkan, por línea de comandos) si está instalado: usa la GPU Intel por Vulkan.
//     Es lento en una Intel UHD (puede tardar varias noches por película), pero se ve mucho mejor.
//   - Si no: ffmpeg con limpieza de ruido (nlmeans) y un escalador clásico de calidad (lanczos).
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { JsonStore } = require('./store');
const { TrabajoNocturno, run, lowPriority } = require('./ia-servicios');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

function ff(args, { cwd } = {}) {
  return new Promise((resolve) => {
    const child = spawn(FFMPEG, ['-hide_banner', '-v', 'error', '-nostdin', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, cwd });
    lowPriority(child);
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => resolve({ ok: false, err: e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, err }));
  });
}

// ¿Es de baja resolución? (SD o 720p)
function bajaResolucion(it) {
  if (!it || it.kind !== 'video') return false;
  const h = Number(it.height) || 0; const w = Number(it.width) || 0;
  return (h > 0 && h <= 720) || (!h && w > 0 && w <= 1280);
}

class Mejorar extends TrabajoNocturno {
  constructor({ dataDir, ia, fondo }) {
    super({ nombre: 'mejorar', titulo: 'Mejorar la imagen', ia, fondo });
    this.dir = path.join(dataDir, 'mejoradas');
    this.store = new JsonStore(path.join(dataDir, 'mejoradas.json'));
    this.ffmpeg = true;
    this.segundos = { ffmpeg: 300, realesrgan: 60 };
  }

  puede() { return this.ia.on('mejorar') && this.ffmpeg; }
  jobs() { return this.store.get('jobs') || {}; }
  setJob(id, data) {
    const all = this.jobs();
    if (data == null) delete all[id]; else all[id] = { ...(all[id] || {}), ...data };
    this.store.set('jobs', all);
    this.store.saveNow();
  }

  pendientes() {
    return Object.entries(this.jobs()).filter(([id, j]) => (j.estado === 'cola' || j.estado === 'haciendo') && this.lib.items.get(id)).map(([id]) => id);
  }

  // El admin pide preparar estos videos.
  pedir(ids, lib = this.lib) {
    let n = 0;
    for (const id of ids) {
      const it = lib && lib.items.get(id);
      if (!it || it.kind !== 'video') continue;
      const j = this.jobs()[id];
      if (j && (j.estado === 'lista' || j.estado === 'cola' || j.estado === 'haciendo') && j.size === it.size && j.mtime === it.mtime) continue;
      this.setJob(id, { estado: 'cola', pedida: Date.now(), size: it.size, mtime: it.mtime, hechos: 0, total: 0, error: null });
      n++;
    }
    if (n) this.start(lib);
    return n;
  }

  quitar(id) {
    this.setJob(id, null);
    fs.rm(path.join(this.dir, id), { recursive: true, force: true }, () => {});
    fs.rm(path.join(this.dir, `${id}.mp4`), { force: true }, () => {});
    this.queue = this.queue.filter((x) => x !== id);
  }

  // Ruta de la versión mejorada lista (o null).
  lista(item) {
    const j = item && this.jobs()[item.id];
    if (!j || j.estado !== 'lista' || j.size !== item.size || j.mtime !== item.mtime) return null;
    const f = path.join(this.dir, `${item.id}.mp4`);
    return fs.existsSync(f) ? f : null;
  }

  async motor() {
    const modo = this.ia.cfg().escalador.modo;
    if (modo === 'ffmpeg') return 'ffmpeg';
    const tools = await this.ia.detect();
    if (tools.realesrgan) return 'realesrgan';
    if (modo === 'realesrgan') throw new Error('Real-ESRGAN no está instalado (scripts\\windows\\instalar-ia.ps1)');
    return 'ffmpeg';
  }

  async info(file) {
    const r = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate,height:format=duration', '-of', 'json', file], { timeout: 60000 });
    try {
      const d = JSON.parse(r.out);
      const [a, b] = String((d.streams[0] || {}).r_frame_rate || '24/1').split('/').map(Number);
      return { fps: a && b ? a / b : 24, fpsText: (d.streams[0] || {}).r_frame_rate || '24', duracion: Number(d.format && d.format.duration) || 0 };
    } catch { return { fps: 24, fpsText: '24', duracion: 0 }; }
  }

  async hacer(id) {
    const item = this.lib.items.get(id);
    if (!item) return;
    const motor = await this.motor();
    const { fpsText, duracion: probed } = await this.info(item.file);
    const D = item.duration || probed;
    if (!(D > 0)) throw new Error('No se sabe cuánto dura el video');
    const L = this.segundos[motor];
    const total = Math.ceil(D / L);
    const work = path.join(this.dir, id);
    fs.mkdirSync(work, { recursive: true });
    const alto = this.ia.cfg().escalador.alto || 1080;
    this.setJob(id, { estado: 'haciendo', motor, total, empezada: this.jobs()[id].empezada || Date.now() });
    // Limpia el entrelazado de los DVD y la tele vieja (solo si el cuadro viene entrelazado).
    const limpiar = 'bwdif=mode=send_frame:deint=interlaced';
    for (let k = 0; k < total; k++) {
      const seg = path.join(work, `seg-${String(k).padStart(4, '0')}.mp4`);
      if (fs.existsSync(seg) && fs.statSync(seg).size > 1000) continue; // ya estaba de otra noche
      await this.pausaSiOcupado();
      const tmp = `${seg}.part.mp4`;
      const enc = ['-c:v', 'libx264', '-preset', 'slow', '-crf', '19', '-pix_fmt', 'yuv420p', '-an', '-sn'];
      if (motor === 'ffmpeg') {
        const r = await ff(['-ss', String(k * L), '-i', item.file, '-t', String(L), '-map', '0:v:0',
          '-vf', `${limpiar},nlmeans=s=1.5:p=5:r=9,scale=-2:${alto}:flags=lanczos`, ...enc, tmp]);
        if (!r.ok) throw new Error(`ffmpeg falló en el pedazo ${k + 1}: ${r.err.trim().slice(-200)}`);
      } else {
        const inDir = path.join(work, 'in'); const outDir = path.join(work, 'out');
        fs.rmSync(inDir, { recursive: true, force: true }); fs.rmSync(outDir, { recursive: true, force: true });
        fs.mkdirSync(inDir, { recursive: true }); fs.mkdirSync(outDir, { recursive: true });
        let r = await ff(['-ss', String(k * L), '-i', item.file, '-t', String(L), '-map', '0:v:0', '-vf', limpiar, path.join(inDir, '%06d.png')]);
        if (!r.ok) throw new Error(`ffmpeg no pudo sacar los cuadros del pedazo ${k + 1}`);
        const tools = await this.ia.detect();
        const modelo = this.ia.cfg().escalador.modelo || 'realesr-animevideov3';
        const rr = await new Promise((resolve) => {
          // Los modelos van en la carpeta «models» junto al programa (así lo deja scripts\windows\instalar-ia.ps1).
          const modelos = path.join(path.dirname(tools.realesrgan), 'models');
          const extra = fs.existsSync(modelos) ? ['-m', modelos] : [];
          const c = spawn(tools.realesrgan, ['-i', inDir, '-o', outDir, '-n', modelo, '-s', '2', '-f', 'png', ...extra], { stdio: 'ignore', windowsHide: true });
          lowPriority(c);
          c.on('error', () => resolve(false));
          c.on('close', (code) => resolve(code === 0));
        });
        if (!rr) throw new Error(`Real-ESRGAN falló en el pedazo ${k + 1}`);
        r = await ff(['-framerate', fpsText, '-i', path.join(outDir, '%06d.png'), '-vf', `scale=-2:${alto}:flags=lanczos`, ...enc, tmp]);
        fs.rmSync(inDir, { recursive: true, force: true }); fs.rmSync(outDir, { recursive: true, force: true });
        if (!r.ok) throw new Error(`ffmpeg no pudo armar el pedazo ${k + 1}`);
      }
      fs.renameSync(tmp, seg);
      this.setJob(id, { hechos: k + 1 });
    }
    // Se juntan los pedazos con el audio original (en AAC, para que se vea en todas las apps).
    const segs = fs.readdirSync(work).filter((f) => /^seg-\d{4}\.mp4$/.test(f)).sort();
    const listFile = path.join(work, 'lista.txt');
    fs.writeFileSync(listFile, segs.map((f) => `file '${f}'`).join('\n'));
    const out = path.join(this.dir, `${id}.mp4`);
    const part = `${out}.part.mp4`;
    const r = await ff(['-f', 'concat', '-safe', '0', '-i', listFile, '-i', item.file, '-map', '0:v:0', '-map', '1:a:0?',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-movflags', '+faststart', '-shortest', part], { cwd: work });
    if (!r.ok) throw new Error(`No se pudo juntar la versión mejorada: ${r.err.trim().slice(-200)}`);
    fs.renameSync(part, out);
    fs.rmSync(work, { recursive: true, force: true });
    this.setJob(id, { estado: 'lista', terminada: Date.now(), bytes: fs.statSync(out).size, error: null });
    console.log(`[mejorar] Lista: ${item.title} (${motor})`);
  }

  // Si falla un video, queda marcado con el error (no se reintenta solo cada noche).
  fallo(id, err) { if (!/Se apagó/.test(err.message)) this.setJob(id, { estado: 'error', error: err.message }); }

  // Para la web: lo pedido y su avance, más los videos de baja resolución que se podrían mejorar.
  resumen(lib = this.lib) {
    const jobs = this.jobs();
    const label = (it) => it.showId ? `${it.showName || ''} T${it.season}E${it.episode ?? '?'}` : `${it.title}${it.year ? ` (${it.year})` : ''}`;
    const pedidas = Object.entries(jobs).map(([id, j]) => {
      const it = lib && lib.items.get(id);
      return it ? { id, titulo: label(it), estado: j.estado, hechos: j.hechos || 0, total: j.total || 0, motor: j.motor || null, error: j.error || null, bytes: j.bytes || null } : null;
    }).filter(Boolean);
    const candidatos = lib ? [...lib.items.values()].filter((it) => bajaResolucion(it) && !jobs[it.id])
      .map((it) => ({ id: it.id, titulo: label(it), alto: it.height || null })).sort((a, b) => a.titulo.localeCompare(b.titulo, 'es')).slice(0, 500) : [];
    return { pedidas, candidatos };
  }
}

module.exports = { Mejorar, bajaResolucion };
