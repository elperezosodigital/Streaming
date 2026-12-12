// La skill de Alexa corre en el propio servidor: POST /alexa (por Cloudflare, https://tu-dominio/alexa).
// Amazon dejó de alojar skills gratis (Alexa-hosted se apaga en marzo de 2027); así ya no hace falta
// ni AWS ni pegar código en la consola: al actualizar TicoVibes se actualiza la skill.
//
// Seguridad: Amazon firma cada pedido. Se revisa como pide su documentación:
//   - SignatureCertChainUrl es https://s3.amazonaws.com/echo.api/… (puerto 443)
//   - el certificado está vigente, es para echo-api.amazon.com y lo firma una autoridad de confianza
//   - Signature-256 (RSA-SHA256) coincide con el cuerpo tal cual llegó
//   - la hora del pedido no tiene más de 150 segundos
//   - y, si está configurado, que el id de la skill sea el nuestro.
'use strict';

const crypto = require('crypto');
const https = require('https');
const tls = require('tls');

const certCache = new Map(); // url -> { certs, until }

function certUrlOk(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  const path = u.pathname.replace(/\/+/g, '/');
  return u.protocol === 'https:' && u.hostname.toLowerCase() === 's3.amazonaws.com' &&
    (u.port === '' || u.port === '443') && path.startsWith('/echo.api/') && !path.includes('/../');
}

function download(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 4000 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`certificado: HTTP ${res.statusCode}`)); return; }
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; if (text.length > 64000) req.destroy(new Error('certificado muy grande')); });
      res.on('end', () => resolve(text));
    });
    req.on('timeout', () => req.destroy(new Error('certificado: tiempo agotado')));
    req.on('error', reject);
  });
}

let roots = null;
function trustedRoots() {
  if (!roots) roots = tls.rootCertificates.map((pem) => { try { return new crypto.X509Certificate(pem); } catch { return null; } }).filter(Boolean);
  return roots;
}

// Revisa la cadena: cada certificado firmado por el siguiente, hasta llegar a una raíz de confianza
// (Amazon manda además un certificado cruzado viejo al final; basta con llegar a una raíz conocida).
function chainOk(certs, now = new Date()) {
  if (!certs.length) return false;
  const leaf = certs[0];
  if (!/DNS:echo-api\.amazon\.com(,|$)/.test(String(leaf.subjectAltName || ''))) return false;
  const rootsList = trustedRoots();
  for (let i = 0; i < certs.length; i++) {
    const c = certs[i];
    if (new Date(c.validFrom) > now || new Date(c.validTo) < now) return false;
    if (rootsList.some((r) => r.fingerprint256 === c.fingerprint256)) return i > 0;
    const root = rootsList.find((r) => c.checkIssued(r) && c.verify(r.publicKey));
    if (root) return true;
    const next = certs[i + 1];
    if (!next || !c.checkIssued(next) || !c.verify(next.publicKey)) return false;
  }
  return false;
}

async function leafFor(url, now) {
  const hit = certCache.get(url);
  if (hit && hit.until > Date.now()) return hit.leaf;
  const pem = await download(url);
  const certs = (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || []).map((p) => new crypto.X509Certificate(p));
  if (!chainOk(certs, now)) throw new Error('certificado inválido');
  certCache.set(url, { leaf: certs[0], until: Math.min(Date.now() + 6 * 3600e3, new Date(certs[0].validTo).getTime()) });
  return certs[0];
}

async function verify(req, raw, { now = new Date(), getLeaf = leafFor } = {}) {
  const certUrl = req.headers.signaturecertchainurl;
  const sig = req.headers['signature-256'];
  if (!certUrl || !sig) throw new Error('sin firma');
  if (!certUrlOk(certUrl)) throw new Error('dirección del certificado no es de Amazon');
  const leaf = await getLeaf(certUrl, now);
  const ok = crypto.createVerify('RSA-SHA256').update(raw).verify(leaf.publicKey, Buffer.from(String(sig), 'base64'));
  if (!ok) throw new Error('firma no coincide');
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { throw new Error('cuerpo no es JSON'); }
  const ts = Date.parse(body.request && body.request.timestamp);
  if (!ts || Math.abs(now.getTime() - ts) > 150 * 1000) throw new Error('pedido vencido');
  return body;
}

function appIdOf(body) {
  return (body.session && body.session.application && body.session.application.applicationId) ||
    (body.context && body.context.System && body.context.System.application && body.context.System.application.applicationId) || '';
}

// handler: la skill (alexa/lambda/index.js) ya armada con la dirección local y el token de voz.
function createAlexaEndpoint({ handler, skillIds = [], log = () => {}, verifyOpts }) {
  return async function route(req, res) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 128 * 1024) break; chunks.push(c); }
    const raw = Buffer.concat(chunks);
    let body;
    try {
      body = await verify(req, raw, verifyOpts);
      const appId = appIdOf(body);
      if (skillIds.length && !skillIds.includes(appId)) throw new Error('skill no autorizada');
    } catch (e) {
      log({ via: 'alexa', event: 'rechazado', error: e.message });
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Pedido de Alexa inválido' }));
      return;
    }
    const out = await handler(body);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(out));
  };
}

module.exports = { createAlexaEndpoint, verify, certUrlOk, chainOk };
