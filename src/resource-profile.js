// Perfil explícito: no supone RAM, modelo de CPU ni GPU por el nombre comercial.
'use strict';
const { boundedNumber, gate } = require('./work-limit');
const fs = require('node:fs');
const path = require('node:path');
function resolveProfile(env = process.env, config = {}) {
  const compact = String(env.TICOVIBES_PROFILE || config.resourceProfile || '').toLowerCase() === 'm920x';
  const live = boundedNumber(env.TICOVIBES_MAX_LIVE_TRANSCODES, compact ? 2 : 4);
  const hls = boundedNumber(env.TICOVIBES_MAX_HLS_JOBS, compact ? 2 : 3);
  return Object.freeze({
    name: compact ? 'm920x' : 'default',
    probes: boundedNumber(env.TICOVIBES_PROBE_CONCURRENCY, compact ? 2 : 3),
    live, hls,
    total: boundedNumber(env.TICOVIBES_MAX_PLAYBACK_TRANSCODES, compact ? 3 : Math.min(32, live + hls)),
    softwareThreads: compact ? boundedNumber(env.TICOVIBES_SOFTWARE_THREADS, 2, 16) : null,
    preferQsv: compact
  });
}
function playbackBudget(profile) {
  const shared = gate(profile.total);
  const direct = gate(profile.live);
  function enter(kind) {
    const local = kind === 'live' ? direct.enter() : () => {};
    if (!local) return null;
    const global = shared.enter();
    if (!global) { local(); return null; }
    return () => { global(); local(); };
  }
  return { enter, status: () => ({ shared: shared.status(), live: direct.status() }) };
}
// El router importa los módulos antes de crear su configuración. Leer solo el perfil aquí
// permite activarlo también en servicios Windows sin cambiar las variables de entorno.
function profileConfig() {
  try { return JSON.parse(fs.readFileSync(process.env.CONFIG || path.join(__dirname, '..', 'config.json'), 'utf8').replace(/^\uFEFF/, '')); }
  catch { return {}; }
}
const profile = resolveProfile(process.env, profileConfig());
const budget = playbackBudget(profile);
module.exports = { resolveProfile, playbackBudget, profile, budget };
