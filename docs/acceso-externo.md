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

### 1. Crear el túnel en Cloudflare (5 minutos, en el navegador)

1. Entra a https://dash.cloudflare.com → **Networking** → **Tunnels** → **Create a tunnel**.
2. Nombre: `ticovibes`. Toca **Create Tunnel**.
3. Elige **Windows**. Cloudflare muestra un comando que termina en un token largo.
   **Cópialo**, pero no lo ejecutes todavía ni lo pegues en ningún chat: es la llave del túnel.
4. En la pestaña **Routes** → **Add route** → **Published application**:
   - Subdomain: `ticovibes`
   - Domain: `hernanshic.com`
   - Service URL: `http://127.0.0.1:8081`  ← importante: **8081**, no 8080.
   Toca **Add route**.

### 2. Conectar la PC (script)

En la PC, PowerShell **como administrador**:

```powershell
cd C:\TicoVibes
powershell -ExecutionPolicy Bypass -File scripts\windows\cloudflare.ps1
```

Te pide el comando del paso 1.3: pégalo (no se ve en pantalla) y Enter. El script instala
`cloudflared` como servicio de Windows, ajusta `config.json`, reinicia TicoVibes y prueba que:

- `https://ticovibes.hernanshic.com` abre TicoVibes (solo la pestaña Música).
- `https://ticovibes.hernanshic.com/api/libraries` da 404 (la administración no sale a internet).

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
- Para apagar todo lo público al instante: `Stop-Service cloudflared` (y `Start-Service cloudflared` para volver).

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
- `Get-Service cloudflared` debe decir *Running*. En Cloudflare, el túnel debe verse **Healthy**.
- Si el dominio abre TicoVibes con Películas y Series, la ruta apunta al 8080: cámbiala a `http://127.0.0.1:8081`.
