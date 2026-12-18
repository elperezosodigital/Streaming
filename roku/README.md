# TicoVibes para Roku

Canal de Roku (BrightScript + SceneGraph) con el mismo diseño tipo Netflix de la app de Fire TV:
barra arriba (Inicio · Series · Películas · Mi lista · Música · En vivo · Buscar · Perfil), portada con
el título enfocado y filas de pósters.

## Qué hace

- **Entrar** con la dirección del servidor, el correo y el PIN (igual que las demás apps). Guarda las
  otras direcciones del servidor (casa, Tailscale, internet) y se cambia sola a la que conteste.
- **Inicio**: Continuar viendo, Agregado recientemente, Películas nuevas, Series con capítulos nuevos,
  Las mejor calificadas y filas por género.
- **Series / Películas**: lo nuevo, géneros y todo de la A a la Z.
- **Ficha**: fondo, datos, lema, reparto; Reproducir / Continuar; en series, temporadas y capítulos.
- **Reproductor**: original si la tele lo lee (MKV/MP4 con H.264 o HEVC y audio AAC/AC3/E-AC3);
  si no, la versión convertida (HLS) del servidor. Guarda el minuto cada 10 s, «Omitir intro»,
  «Siguiente capítulo», subtítulos del servidor (los forzados en español se ponen solos).
- **Mi lista** (guardada en la tele, por persona).
- **Música**: álbumes y artistas, Reproducir / Aleatorio, pantalla de Reproduciendo
  (▶❚❚, ◀◀ anterior, ▶▶ siguiente). Con música sonando, ✱ abre Reproduciendo.
- **En vivo**: canales de TV con señal propia (los de YouTube no se pueden en Roku) y radio.
- **Buscar** y **Perfil** (calidad del video, recargar, cerrar sesión, cambiar de servidor).

## Probar en tu Roku (modo desarrollador)

1. En el control: Inicio ×3, Arriba ×2, Derecha, Izquierda, Derecha, Izquierda, Derecha.
   Acepta, pon una contraseña y el Roku se reinicia.
2. Baja `TicoVibes-roku.zip` de la última corrida de **App Roku (TicoVibes)** en GitHub Actions.
3. En la computadora abre `http://<IP del Roku>` (usuario `rokudev`), **Upload** el .zip e **Install**.

## Instalar a distancia (sin modo desarrollador)

Roku ya no tiene canales privados: se usa un **canal beta** desde developer.roku.com
(cuenta de desarrollador gratis). Hasta **20 personas** a la vez; dura **120 días** desde que se crea
y luego hay que crear otro con código nuevo. Cada persona entra a my.roku.com → «Agregar un canal
con un código», pone el código y lo acepta; en el Roku: Configuración → Sistema → Actualización del
sistema → Buscar ahora.

Para que no venza, se publica en la tienda de Roku (revisión de Roku).

## Ojo con el video fuera de casa

Roku no puede instalar Tailscale. Desde otra casa el Roku solo llega a la dirección de internet
(Cloudflare), que por diseño solo deja pasar música, radio y TV en vivo; las películas y series
se esconden solas.

## Revisar el código

```
npx brighterscript --rootDir roku --createPackage false
```
