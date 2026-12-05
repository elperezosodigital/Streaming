# TicoVibes desde fuera de casa

Dos caminos, cada uno para lo suyo:

```
 Música, Alexa, Siri ──▶ https://ticovibes.hernanshic.com   (Cloudflare Tunnel, público)
                         Solo: página, entrar con tu usuario/PIN, música, voz con token,
                         y /apps para bajar la app de Android/Fire TV (/tv = atajo del APK).
                         Nada de películas, series ni administración.

 Películas y series  ──▶ https://mi-pc.tu-red.ts.net        (Tailscale, privado)
 (y todo lo demás)       Solo tus equipos con Tailscale encendido. En casa no hace falta.
```

| Puerto en la PC | Qué atiende                                  | Quién llega                         |
|-----------------|----------------------------------------------|-------------------------------------|
| 8080            | TicoVibes completo                           | La casa (red local) y Tailscale     |
| 8081            | Solo música, login y voz (lista cerrada)     | Cloudflare Tunnel (internet)        |

Por qué así: el video pesa mucho y Cloudflare no quiere que sus túneles gratis se usen
para video; además tu colección queda privada. La música es liviana y entra bien en sus reglas.

Ninguno de los dos abre puertos en tu router.

---

## Parte 1: música, Alexa y Siri con Cloudflare

Necesitas: el dominio `hernanshic.com` en tu cuenta de Cloudflare (ya lo tienes) y TicoVibes
instalado en la PC (`scripts\windows\instalar.ps1`).

### Un solo comando (el script crea el túnel por ti)

En la PC de TicoVibes, PowerShell **como administrador**:

```powershell
powershell -ExecutionPolicy Bypass -File C:\TicoVibes\scripts\windows\cloudflare.ps1
```

La primera vez se abre Cloudflare en el navegador: entra con tu cuenta, elige **hernanshic.com**
y toca **Authorize**. No hay que copiar tokens ni entrar al panel. El script:

1. Instala `cloudflared`.
2. Crea el túnel `ticovibes` y el registro DNS `ticovibes.hernanshic.com`.
3. Lo deja arrancando con Windows (tarea programada "TicoVibes Cloudflare"). Las llaves del túnel
   quedan en `C:\ProgramData\TicoVibes\cloudflared`, que solo pueden leer los administradores.
4. Ajusta `config.json`, reinicia TicoVibes y prueba que:
   - `https://ticovibes.hernanshic.com` abre TicoVibes (solo la pestaña Música).
   - `https://ticovibes.hernanshic.com/api/libraries` da 404 (la administración no sale a internet).

Se puede volver a ejecutar cuando quieras: reusa el túnel que ya existe.

Si lo prefieres a mano, en `config.json`:

```json
{
  "voiceToken": "UN-TOKEN-LARGO-Y-SECRETO",
  "publicPort": 8081,
  "publicUrl": "https://ticovibes.hernanshic.com",
  "privateUrl": "https://mi-pc.tu-red.ts.net"
}
```

Para crear un token: `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`.
El `voiceToken` va en la skill de Alexa y en los Atajos; no lo compartas.

### Seguridad de la parte pública

- Lista cerrada: cualquier ruta que no sea música, login o voz responde 404, **aunque entres como administrador**.
  El primer administrador solo se puede crear desde la casa.
- Ponle **PIN a todos los usuarios** (en Perfil). 5 PIN equivocados seguidos bloquean esa IP 15 minutos.
- La voz exige el `voiceToken`; los enlaces de canciones que da vencen en 6 horas.
- Para apagar todo lo público al instante: `Stop-ScheduledTask 'TicoVibes Cloudflare'` y `Disable-ScheduledTask 'TicoVibes Cloudflare'`
  (para volver: `Enable-ScheduledTask` y `Start-ScheduledTask` con el mismo nombre).

---

## Parte 2: películas y series con Tailscale

1. Instala Tailscale en la PC (https://tailscale.com/download/windows) e inicia sesión.
2. Instala Tailscale con **la misma cuenta** en cada aparato donde quieras ver video fuera de casa:
   iPhone/iPad/Mac (App Store), Android (Google Play), Fire TV (Amazon Appstore).
3. En https://login.tailscale.com/admin/dns activa **MagicDNS** y **HTTPS Certificates**.
4. En la PC, PowerShell como administrador:

   ```powershell
   tailscale serve --bg --https=443 http://127.0.0.1:8080
   ```

   Ahora `https://mi-pc.tu-red.ts.net` (el nombre sale en la consola de Tailscale) abre TicoVibes
   completo, solo para tus equipos. Pon esa dirección en `privateUrl` de `config.json`.

5. Si antes habías encendido Funnel (versión anterior de esta guía), apágalo:

   ```powershell
   tailscale funnel --bg --https=8443 off
   ```

En las apps (Fire TV, Android, iPhone) usa la IP de la casa cuando estés en casa y la dirección
`.ts.net` cuando estés fuera. Si solo necesitas música fuera, usa `https://ticovibes.hernanshic.com`
y no hace falta Tailscale.

---

## Si algo no funciona

- La PC tiene que estar encendida y sin suspensión (Configuración → Sistema → Inicio/apagado y suspensión).
- `Get-ScheduledTask 'TicoVibes Cloudflare'` debe decir *Running*; el registro está en
  `C:\ProgramData\TicoVibes\cloudflared\cloudflared.log`. En Cloudflare (Networking → Tunnels) debe verse **Healthy**.
- Si el dominio abre TicoVibes con Películas y Series, algo apunta al 8080: vuelve a ejecutar el script.
