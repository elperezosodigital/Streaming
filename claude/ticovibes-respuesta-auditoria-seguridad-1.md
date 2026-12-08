# Respuesta a la auditoría de seguridad de TicoVibes n.º 1 (7-dic-2026)

Auditoría sobre `main` en 3386567. Esta respuesta va en la rama `claude/project-thread-mnw8zs`.
La próxima auditoría empieza verificando lo que dice aquí.

## Confirmada

### 1. `ticovibes/publico/perfil-sin-pin-tomado-desde-internet` (media): ARREGLADA

- `POST /api/login` por el puerto público a un perfil sin PIN (por `userId` o por `name`) da **403**
  «Este perfil necesita PIN para entrar desde fuera de casa» (`needsPin: true`). No se entrega token.
  (`src/server.js`, `handlePublic`, que ahora recibe `publicMode`.)
- Basic auth (`currentUser`) por el puerto público tampoco acepta perfiles sin PIN (era la misma puerta
  por otro lado: `checkCredentials` devuelve el usuario si no tiene hash).
- `PUT /api/me` con `pin`/`password` por el puerto público, para un perfil sin PIN, da **403**
  «Para ponerle PIN a tu perfil, entra desde la casa o por Tailscale». Aplica aunque traiga una sesión
  válida abierta en la casa.
- En la casa y por Tailscale (puerto 8080) todo sigue igual: un perfil sin PIN entra y puede ponerse uno.
- La web muestra el aviso en «¿Quién está viendo?» en vez de no hacer nada; iPhone ya muestra el texto
  de error que manda el server.
- Prueba fija por socket: `test/seguridad-publico.test.js` (pedidos HTTP crudos con `net`):
  - sin PIN, por el puerto público: login por id → 403, por nombre → 403, Basic → 401;
  - `PUT /api/me {pin}` por el puerto público con sesión de la casa → 403, y el perfil sigue sin PIN;
  - control: perfil con PIN por el puerto público → 200; mismo perfil sin PIN por el puerto de la casa → 200.
  - Contra el código anterior estas pruebas fallan (verificado con `git stash` de `src/`).
- **Pendiente (pregunta 1, decide Hernan):** por internet todavía se ven la lista de perfiles y las fotos
  (`GET /api/users` y `/api/users/:id/avatar` siguen en la lista del puerto público). Se cambia cuando
  elija A, B o C.
- Queda a propósito: un perfil sin PIN que ya tiene una sesión abierta (abierta en la casa) la puede usar
  por internet. El token es secreto de 48 hex y solo lo tiene su dueño.

## Por validar

### `ticovibes/github/llave-android-en-artefacto-publico`: FLUJO QUITADO, validación pendiente

- Se borró `.github/workflows/crear-llave-android.yml`. Ya no hay flujo que suba la llave como artefacto.
- Cómo hacer una llave nueva sin GitHub: `docs/llave-android.md` (en la Mac, con `keytool`, y pegarla en
  los secretos a mano).
- **Pendiente (pregunta 2, decide Hernan):** si la corrida del 5-dic existió, cambiar de llave o no.
  Nada se cambió en los secretos de GitHub.

## Mejoras opcionales

- **PIN de largo mínimo: HECHO.** 4 números para todos y 6 para administradores (`src/users.js`,
  `pinError`), al crear un usuario, al cambiar el propio PIN y cuando el administrador cambia uno. Los PIN
  que ya existen siguen entrando: solo se exige al poner o cambiar uno. Prueba en `test/seguridad-publico.test.js`.
- **Bloqueo por perfil: HECHO.** Además de 5 fallos por conexión, 10 fallos seguidos contra el mismo perfil
  (vengan de la IP que vengan) bloquean ese perfil 15 minutos. Cuenta también para Basic auth, que antes
  no tenía bloqueo. Las sesiones abiertas siguen funcionando. Prueba: 10 intentos por el puerto público con
  10 `CF-Connecting-IP` distintas → el siguiente da 429 aunque traiga el PIN correcto; otro perfil entra.
- **Bloqueo saltable en la casa/Tailscale: HECHO.** `clientKey` solo le cree a `CF-Connecting-IP` en el
  puerto público. En el 8080 se usa la dirección real de la conexión. Prueba: 5 fallos en el 8080 con
  cabeceras inventadas distintas → el sexto da 429.
- **Token en la dirección y sesiones de 180 días: NO HECHO** en este cambio (toca las tres apps).
- **`irm … | iex` desde `main`: NO HECHO.** Depende de la pregunta 3 (proteger `main`); nada se cambió en GitHub.

## Efecto en usuarios

- Un perfil sin PIN, fuera de casa (solo música), tiene que ponerse un PIN desde la casa o Tailscale.
- Los tests y la guía del server demo (`docs/app-store/README.md`) usan PIN de administrador de 6 números.

Pruebas: 83 de 83 (`npm test`).

## Seguimiento (8-dic-2026): respuestas de Hernan

- **Pregunta 1 → A, con usuario y contraseña.** Por el puerto público `GET /api/users` da 404 y `/api/setup`
  anuncia `loginForm: true`; la web y las apps muestran «Iniciar sesión» (usuario + contraseña). La foto de
  perfil por internet solo sale con sesión (cookie, Bearer o `?token=`). Usuario inexistente y contraseña mala
  dan el mismo 401 «Usuario o contraseña incorrectos». En la casa sigue «¿Quién está viendo?».
  Recuperar la contraseña por link: pendiente de cómo mandar el correo.
- **Pregunta 2 → sí. HECHO.** La corrida existió (5-dic 10:05 UTC, run 47507594346); su artefacto ya no aparece.
  Hernan hizo la llave nueva en la Mac (`docs/llave-android.md`), actualizó los secretos y reinstaló las apps.
- **Pregunta 3 → sí. HECHO.** `main` protegida (verificado por API el 8-dic): solo por pull request
  (0 aprobaciones, porque los PR salen con la cuenta de Hernan y él toca Merge), sin bypass para admins,
  sin force-push ni borrado.
- **Recuperar contraseña (8-dic, Hernan eligió Resend):** `POST /api/password/forgot` (misma respuesta exista o
  no el usuario; 1 correo/2 min por persona, 5 pedidos/hora por conexión) y `GET|POST /api/password/reset`
  (token de 32 bytes, se guarda solo su sha256, 30 min, un solo uso, cierra sesiones). El link usa
  `publicUrl`, nunca la cabecera Host. Clave de Resend en `data/mail.json`, nunca se devuelve.
  Cambiar el correo pide el PIN actual. Pruebas: `test/recuperar.test.js`. Guía: `docs/correo-resend.md`.
