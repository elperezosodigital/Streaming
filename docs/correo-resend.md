# Correo para recuperar contraseñas (Resend)

TicoVibes manda el link de «¿Olvidaste tu contraseña?» con [Resend](https://resend.com).
El plan gratis alcanza de sobra (3.000 correos al mes, 100 al día).

## Una sola vez

1. Crea la cuenta en resend.com.
2. **Domains → Add Domain**. Usa un subdominio para no tocar el correo que ya tenga `hernanshic.com`:
   `correo.hernanshic.com`.
3. Resend muestra unos registros DNS (MX, TXT/SPF y DKIM). Agrégalos en Cloudflare → hernanshic.com → DNS
   tal cual (los TXT y MX van **sin** nube naranja: «DNS only»). Si Resend ofrece configurarlo solo con
   Cloudflare, también sirve. Espera a que el dominio diga **Verified**.
4. **API Keys → Create API Key**: permiso «Sending access» y solo ese dominio. Copia la clave (`re_…`).
   Se muestra una sola vez.
5. En TicoVibes, en la casa: **⚙ Bibliotecas → Correo (recuperar contraseñas)**
   - Clave de API de Resend: pega la clave.
   - Remitente: `TicoVibes <no-responder@correo.hernanshic.com>`
   - Guardar, y **Mandarme una prueba** (antes pon tu correo en tu Perfil).

La clave se guarda en `C:\TicoVibes\data\mail.json` (no en el repositorio) y nunca se le devuelve al navegador.

## Cada persona

Pone su correo en **Perfil → Correo para recuperar la contraseña**, o el administrador lo pone en
**⚙ Bibliotecas → Usuarios → Correo**.

## Cómo funciona

- «¿Olvidaste tu contraseña?» (en la pantalla de iniciar sesión de fuera de casa; en las apps abre la página web).
- Se escribe el usuario o el correo. La respuesta es siempre la misma, exista o no, para no revelar quién
  tiene cuenta. Máximo 1 correo cada 2 minutos por persona y 5 pedidos por hora por conexión.
- El link va a `publicUrl` (nunca a la dirección que mande el navegador), sirve una vez y vence en 30 minutos.
- Al poner la contraseña nueva se cierran las sesiones abiertas de esa persona.
- Cambiar el correo pide el PIN actual; un perfil sin PIN no puede poner correo desde internet.
