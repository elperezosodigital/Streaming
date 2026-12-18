// Cuentas y seguridad en la web: la página de bienvenida de una invitación (con la guía para instalar la app,
// Tailscale y cómo entrar), entrar con una llave de acceso, y en el perfil la verificación en dos pasos
// (código QR para la app autenticadora y códigos de respaldo) y las llaves de acceso de cada aparato.
'use strict';

const b64uToBuf = (s) => { const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer; };
const bufToB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const postJSON = async (u, body) => {
  const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'No se pudo'), { data: d, status: r.status });
  return d;
};
function brandBig() {
  return el('div', { class: 'brand-big' }, el('img', { src: themeLogo(document.documentElement.dataset.theme), alt: '' }),
    el('h2', {}, 'Tico', el('span', { class: 'vibes', style: 'color:var(--accent)' }, 'Vibes')));
}

// ---------- Invitación: #/invitacion/<enlace> ----------
async function showInvitation(token) {
  const box = $('#login');
  box.hidden = false;
  box.classList.remove('pin-mode');
  box.replaceChildren();
  const goHome = () => { history.replaceState(null, '', '#/explorar'); load(); };
  const info = await fetch(`/api/invitacion?token=${encodeURIComponent(token)}`);
  const data = await info.json().catch(() => ({}));
  if (!info.ok) {
    box.append(brandBig(), el('div', { class: 'login-box' }, el('strong', {}, 'Esta invitación ya no sirve'),
      el('span', { class: 'card-sub' }, data.error || 'Pídele otra a quien te invitó.'),
      el('button', { class: 'primary', onclick: goHome }, 'Ir a iniciar sesión')));
    return;
  }
  if (data.theme) applyTheme(data.theme);
  const name = el('input', { type: 'text', placeholder: 'Tu nombre', maxlength: 30, autocomplete: 'name' });
  const email = el('input', { type: 'email', placeholder: data.kids ? 'Correo (opcional)' : 'Tu correo', autocomplete: 'email', autocapitalize: 'off', style: 'letter-spacing:0' });
  const pin = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', placeholder: 'Tu PIN (4 números o más)' });
  const pin2 = el('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', placeholder: 'Repite el PIN' });
  const err = el('p', { class: 'error', role: 'alert' });
  const btn = el('button', { class: 'primary', type: 'submit' }, 'Hacer mi cuenta');
  const form = el('form', { class: 'login-box' },
    el('strong', {}, '¡Pura vida! Te invitaron a TicoVibes'),
    el('span', { class: 'card-sub' }, `Películas, series y música de la familia.${data.kids ? ` Tu perfil es infantil (hasta ${data.kids} años).` : ''} ` +
      `Esta invitación vence el ${new Date(data.expires).toLocaleDateString('es-CR', { day: 'numeric', month: 'long' })}.`),
    name, email, pin, pin2, err, btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (!/^\d{4,}$/.test(pin.value)) { err.textContent = 'El PIN es de 4 números o más (solo números, así sirve en la tele)'; return; }
    if (pin.value !== pin2.value) { err.textContent = 'Los PIN no coinciden'; return; }
    btn.disabled = true;
    try {
      await postJSON('/api/invitacion', { token, name: name.value.trim(), email: email.value.trim(), pin: pin.value, device: navigator.userAgent.slice(0, 60) });
      history.replaceState(null, '', '#/explorar');
      showWelcomeGuide(box, name.value.trim());
    } catch (x) { err.textContent = x.message; } finally { btn.disabled = false; }
  });
  box.append(brandBig(), form);
  setTimeout(() => name.focus(), 0);
}

// Guía corta después de hacer la cuenta: la app, Tailscale y cómo entrar.
async function showWelcomeGuide(box, who) {
  const g = await fetch('/api/bienvenida').then((r) => r.json()).catch(() => ({}));
  const step = (n, title, ...body) => el('div', { class: 'guide-step' }, el('strong', {}, `${n}. ${title}`), ...body);
  const link = (href, text) => el('a', { href, target: '_blank', rel: 'noopener' }, text);
  const home = (g.lanUrls || [])[0];
  box.replaceChildren(brandBig(), el('div', { class: 'login-box guide' },
    el('strong', {}, `¡Listo${who ? `, ${who}` : ''}! Tu cuenta quedó hecha`),
    el('span', { class: 'card-sub' }, 'Ya puedes ver desde esta página. Para tenerlo en el celular o la tele, sigue estos pasos:'),
    step(1, 'Instala la app',
      el('p', { class: 'card-sub' }, 'En Android y Fire TV bájala desde ', link('/apps', 'la página de las apps'), '. En la tele Fire TV, en la app Downloader escribe la dirección de la casa con /tv al final.'),
      el('p', { class: 'card-sub' }, 'En iPhone: pídele al administrador la invitación de TestFlight. En la compu sirve esta misma página.')),
    step(2, 'Instala Tailscale (para ver fuera de casa)',
      el('p', { class: 'card-sub' }, 'Las películas y series fuera de la casa van por Tailscale, una red privada gratis. Bájalo de ', link('https://tailscale.com/download', 'tailscale.com/download'),
        ' y avísale al administrador para que te agregue a la red de la casa. La música sí se oye por internet sin Tailscale.')),
    step(3, 'Entra con tu correo y tu PIN',
      el('p', { class: 'card-sub' }, 'En la app escribe la dirección del servidor y después tu correo y tu PIN. La app cambia sola entre la casa y Tailscale.'),
      el('ul', { class: 'card-sub' },
        home ? el('li', {}, 'En la casa (Wi-Fi): ', el('code', {}, home)) : null,
        g.privateUrl ? el('li', {}, 'Fuera de casa con Tailscale: ', el('code', {}, g.privateUrl)) : null,
        g.publicUrl ? el('li', {}, 'Por internet (solo música): ', el('code', {}, g.publicUrl)) : null)),
    el('button', { class: 'primary', onclick: () => { box.hidden = true; load(); } }, 'Empezar a ver')));
}

// ---------- Entrar con una llave de acceso ----------
async function loginWithPasskey(err) {
  err.textContent = '';
  try {
    const o = await postJSON('/api/llaves/opciones');
    const cred = await navigator.credentials.get({ publicKey: { challenge: b64uToBuf(o.challenge), rpId: o.rpId, userVerification: o.userVerification, timeout: o.timeout, allowCredentials: [] } });
    if (!cred) return;
    const r = cred.response;
    const d = await postJSON('/api/llaves/entrar', { id: cred.id, clientDataJSON: bufToB64u(r.clientDataJSON), authenticatorData: bufToB64u(r.authenticatorData),
      signature: bufToB64u(r.signature), userHandle: r.userHandle ? bufToB64u(r.userHandle) : null, device: navigator.userAgent.slice(0, 60) });
    if (d.user && d.user.theme) applyTheme(d.user.theme);
    $('#login').hidden = true;
    load();
  } catch (x) {
    err.textContent = x.name === 'NotAllowedError' ? 'Se canceló o este aparato no tiene una llave de TicoVibes.' : x.message;
  }
}

// ---------- Perfil: verificación en dos pasos y llaves de acceso ----------
function codesList(codes) {
  return el('div', {}, el('p', { class: 'card-sub' }, 'Guarda estos códigos de respaldo en un lugar seguro (foto, papel). Cada uno sirve una vez si pierdes el celular:'),
    el('pre', { class: 'backup-codes' }, codes.join('\n')));
}
function securityBox() {
  const box = el('div');
  const draw = async () => {
    const d = await fetch('/api/me/seguridad').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!d) return;
    const msg = el('p', { class: 'error', role: 'alert' });
    const askPin = (text) => (d.hasPin ? prompt(text || 'Escribe tu PIN para confirmar:') : '');
    const two = el('div');
    if (d.dosPasos) {
      two.append(el('p', { class: 'card-sub' }, `✓ Encendida. Al entrar desde fuera de casa (internet o Tailscale) se pide el código de tu app. Te quedan ${d.respaldos} códigos de respaldo.`),
        el('div', { class: 'toolbar' },
          el('button', { onclick: async () => {
            const pin = askPin(); if (pin === null) return;
            try { const r = await postJSON('/api/me/dospasos/respaldo', { pin }); two.append(codesList(r.codes)); } catch (x) { msg.textContent = x.message; }
          } }, 'Códigos de respaldo nuevos'),
          el('button', { onclick: async () => {
            const pin = askPin('Para apagar la verificación en dos pasos, escribe tu PIN:'); if (pin === null) return;
            try { await postJSON('/api/me/dospasos/apagar', { pin }); draw(); } catch (x) { msg.textContent = x.message; }
          } }, 'Apagar')));
    } else {
      two.append(el('p', { class: 'card-sub' }, 'Apagada. Si la enciendes, al entrar desde fuera de casa (internet o Tailscale) además del PIN se pide un código de una app autenticadora (Google Authenticator, Microsoft Authenticator, la app Contraseñas del iPhone…). En la Wi-Fi de la casa no se pide.'),
        el('button', { onclick: async () => {
          const pin = askPin(); if (pin === null) return;
          try {
            const r = await postJSON('/api/me/dospasos/empezar', { pin });
            const code = el('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: 'Código de 6 números' });
            const qr = el('div', { class: 'qr-box' });
            qr.innerHTML = QR.svg(r.uri, 5);
            two.replaceChildren(
              el('p', { class: 'card-sub' }, '1. En la app autenticadora toca «Agregar» y escanea este código (o escribe la clave a mano):'),
              qr, el('p', {}, el('code', { class: 'secret' }, r.secret.replace(/(.{4})/g, '$1 ').trim())),
              el('p', { class: 'card-sub' }, '2. Escribe el código de 6 números que te muestra la app:'),
              el('div', { class: 'toolbar' }, code, el('button', { class: 'primary', onclick: async () => {
                try {
                  const a = await postJSON('/api/me/dospasos/activar', { code: code.value.trim() });
                  two.replaceChildren(el('p', { class: 'card-sub' }, '✓ ¡Listo! La verificación en dos pasos quedó encendida.'), codesList(a.codes),
                    el('button', { onclick: draw }, 'Ya los guardé'));
                } catch (x) { msg.textContent = x.message; }
              } }, 'Encender')));
          } catch (x) { msg.textContent = x.message; }
        } }, 'Encender la verificación en dos pasos'));
    }
    const can = window.PublicKeyCredential && window.isSecureContext;
    const keys = el('div', {},
      d.llaves.length ? el('div', { class: 'ctl-list' }, ...d.llaves.map((k) => el('div', { class: 'ctl-row' },
        el('div', {}, el('strong', {}, k.name), el('div', { class: 'card-sub' }, `Creada ${fmtWhen(k.createdAt)} · usada ${fmtWhen(k.lastUsed)}`)),
        el('button', { onclick: async () => {
          if (!confirm(`¿Borrar la llave «${k.name}»?`)) return;
          await fetch(`/api/me/llaves/${encodeURIComponent(k.id)}`, { method: 'DELETE' }).catch(() => {}); draw();
        } }, 'Borrar')))) : el('p', { class: 'card-sub' }, 'Todavía no tienes llaves de acceso.'),
      can ? el('button', { onclick: async () => {
        const pin = askPin(); if (pin === null) return;
        try {
          const o = await postJSON('/api/me/llaves/opciones', { pin });
          const cred = await navigator.credentials.create({ publicKey: { ...o, challenge: b64uToBuf(o.challenge), user: { ...o.user, id: b64uToBuf(o.user.id) },
            excludeCredentials: o.excludeCredentials.map((c) => ({ ...c, id: b64uToBuf(c.id) })) } });
          if (!cred) return;
          const name = prompt('Nombre para esta llave (por ejemplo «Mi compu» o «Celular de Ana»):', deviceLabel()) || '';
          await postJSON('/api/me/llaves', { id: cred.id, clientDataJSON: bufToB64u(cred.response.clientDataJSON),
            attestationObject: bufToB64u(cred.response.attestationObject), name });
          draw();
        } catch (x) { msg.textContent = x.name === 'NotAllowedError' ? 'Se canceló.' : x.message; }
      } }, '🔑 Crear una llave de acceso en este aparato')
        : el('p', { class: 'card-sub' }, 'Las llaves de acceso solo se pueden crear entrando por https (la dirección de Tailscale o la de internet), no por la dirección de la casa.'));
    box.replaceChildren(
      el('h2', { class: 'row-title' }, 'Verificación en dos pasos'), two,
      el('h2', { class: 'row-title' }, 'Llaves de acceso'),
      el('p', { class: 'card-sub' }, 'Con una llave de acceso entras a la página web con la huella, la cara o el PIN de tu aparato, sin escribir el correo ni el PIN de TicoVibes.'),
      keys, msg);
  };
  draw();
  return box;
}
function deviceLabel() {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Compu Windows' : 'Este aparato';
}
