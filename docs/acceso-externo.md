# Ver TicoVibes desde fuera de casa (Tailscale)

TicoVibes **nunca** queda abierto a internet. Usamos [Tailscale](https://tailscale.com),
una red privada gratuita entre tus equipos:

```
                      ┌──────────── Tu red privada Tailscale (cifrada) ────────────┐
 iPhone, Mac, Android │  https://mi-pc.tu-red.ts.net        → TicoVibes completo   │
 Fire TV, tablets ────┤  (solo tus equipos con Tailscale encendido lo ven)          │
                      └─────────────────────────────────────────────────────────────┘

 Alexa (nube de Amazon) ──▶ https://mi-pc.tu-red.ts.net:8443  (Tailscale Funnel, público)
 Siri sin VPN ──────────▶   solo /api/voice/* con token y enlaces firmados que vencen.
                            Nada más: ni la biblioteca, ni el panel, ni las carpetas.
```

- **Puerto 8080** (TicoVibes completo): solo dentro de tu red Tailscale, con HTTPS.
- **Puerto 8081** (solo voz): es lo único que Funnel publica. Sin el token no responde
  nada, y los enlaces de video que da vencen en 6 horas.

## 1. Instalar Tailscale

1. En la PC con Windows: descarga Tailscale desde https://tailscale.com/download/windows
   e inicia sesión (con Google, Microsoft o Apple). Esa cuenta es la "dueña" de tu red.
2. En cada equipo, instala Tailscale e inicia sesión **con la misma cuenta**:
   - iPhone / iPad / Mac: App Store, "Tailscale".
   - Android: Google Play, "Tailscale".
   - Fire TV: Amazon Appstore, "Tailscale".
3. En la consola de Tailscale (https://login.tailscale.com/admin/dns) activa
   **MagicDNS** y **HTTPS Certificates**.

## 2. Configurar TicoVibes

En `config.json` del servidor agrega:

```json
{
  "port": 8080,
  "password": "una-contraseña-para-la-familia",
  "voiceToken": "PEGA-AQUI-UN-TOKEN-LARGO",
  "voicePort": 8081,
  "publicUrl": "https://mi-pc.tu-red.ts.net:8443"
}
```

- Para crear el token, en PowerShell: `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`.
  Es como una contraseña: no lo compartas. Si se filtra, cámbialo aquí, en la skill y en los Atajos.
- `publicUrl`: el nombre de tu PC sale en la consola de Tailscale (Machines). Termina en `.ts.net`.
- Reinicia TicoVibes (`npm start`). Debe decir `Voz (Siri/Alexa) en http://127.0.0.1:8081`.

## 3. Encender HTTPS y Funnel

En PowerShell **como administrador**:

```powershell
# TicoVibes completo, solo para tus equipos con Tailscale, con HTTPS
tailscale serve --bg --https=443 http://127.0.0.1:8080

# Solo la voz, pública en internet (para Alexa y Siri sin VPN)
tailscale funnel --bg --https=8443 http://127.0.0.1:8081

# Ver qué está publicado
tailscale funnel status
```

La primera vez que uses `funnel`, Tailscale abre una página para autorizarlo en tu red: acepta.
Con `--bg` queda encendido aunque reinicies la PC.

Para apagar el acceso público en cualquier momento:

```powershell
tailscale funnel --bg --https=8443 off
```

## 4. Probar

- Desde el iPhone **con datos móviles** y Tailscale encendido, abre `https://mi-pc.tu-red.ts.net`.
  Debe pedir la contraseña y mostrar TicoVibes. Con HTTPS ya puedes "Añadir a pantalla de inicio" como app.
- Con Tailscale **apagado**, `https://mi-pc.tu-red.ts.net` no debe abrir (es privado).
- La voz, desde cualquier lado (cambia el token):

  ```
  curl -H "Authorization: Bearer TU-TOKEN" "https://mi-pc.tu-red.ts.net:8443/api/voice/search?q=shrek"
  ```

## Qué queda expuesto y qué no

| Desde internet                         | Respuesta                                  |
|----------------------------------------|--------------------------------------------|
| `https://mi-pc…ts.net:8443/`           | 404, no hay sitio                          |
| `/api/library`, `/api/fs`, bibliotecas | 404, no existen en el puerto de voz        |
| `/api/voice/*` sin token               | 401                                        |
| `/s/…` con firma alterada o vencida    | 403                                        |

Si la PC está apagada o dormida, nada funciona desde fuera. En Windows conviene
desactivar la suspensión (Configuración → Sistema → Inicio/apagado y suspensión).
