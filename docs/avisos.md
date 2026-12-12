# Avisos al celular

TicoVibes le avisa a cada persona, en su iPhone o su Android:

- **Ya llegó lo que pediste**: cuando un pedido pasa a «Agregado» (solo, al escanear, o marcado a mano por el administrador).
- **Episodio nuevo**: cuando el escaneo encuentra un episodio que no estaba, de una serie que esa persona sigue
  (vio algún episodio o le dio «me gusta»). Los perfiles infantiles solo reciben lo que les toca.

Cada quien los prende o apaga en su perfil → **Avisos**, y ahí ve los últimos y puede mandarse uno de prueba.

## Cómo llegan

| | Cómo | Qué hace falta |
|---|---|---|
| Android | La app revisa el buzón del servidor cada ~15 min (WorkManager) y al abrirla | Nada |
| iPhone | Al momento, por Apple (APNs) | La llave de Apple en ⚙ Bibliotecas → **Avisos al celular** |
| iPhone sin llave | iOS deja que la app revise el buzón unas veces al día y al abrirla | Nada |

## Llave de Apple (una sola vez, la crea el dueño de la cuenta de desarrollador)

1. developer.apple.com → Certificates, IDs & Profiles → **Keys** → **+**.
2. Nombre «TicoVibes avisos», marcar **Apple Push Notifications service (APNs)** → Configure → Environment
   **Sandbox & Production** → Continue → Register → **Download** (el `.p8` se baja una sola vez).
3. En la web de TicoVibes, ⚙ Bibliotecas → **Avisos al celular**: Key ID (sale junto a la llave), Team ID
   (arriba a la derecha en developer.apple.com), identificador `com.elperezosodigital.ticovibes.app` y el contenido
   del `.p8` (abrirlo con un editor de texto). Guardar y tocar **Mandarme un aviso de prueba**.

La llave se guarda en `data/apns.json` del servidor, nunca en el repositorio.

## Servidor

`src/avisos.js`: buzón por usuario (`data/avisos.json`, últimos 50), episodios ya vistos por serie+temporada+número
(renombrar un archivo no cuenta como nuevo; la primera vez o más de 150 de golpe se anotan sin avisar).
Rutas: `GET/PUT /api/me/avisos`, `POST/DELETE /api/me/avisos/device`, `POST /api/me/avisos/prueba`, `GET/PUT /api/admin/apns`.
