# TicoVibes en teles Samsung y LG

La app de tele es una sola página web pensada para el control remoto (flechas, OK y Atrás), con diseño
tipo Netflix: menú a la izquierda, portada grande y filas de carátulas. La sirve el propio server en
**`/tele/`**, así que cada actualización del server llega sola a todas las teles.

| Dónde | Qué es |
|---|---|
| `public/tele/` | La app (index.html, tele.js, tele.css). Sin dependencias y sin sintaxis nueva: anda en teles desde 2018. |
| `tv-apps/comun/index.html` | El lanzador: pide la dirección del server una vez, la guarda y abre `SERVER/tele/`. |
| `tv-apps/samsung/config.xml` | Envoltorio de Samsung (Tizen). |
| `tv-apps/lg/appinfo.json` | Envoltorio de LG (webOS). |
| `tv-apps/armar.sh` | Arma las dos carpetas; `lg` empaqueta el `.ipk`, `samsung PERFIL` el `.wgt` firmado. |

## Qué tiene

Inicio (portada, Continuar viendo, Mi lista, Top 10 de la casa, nuevas, géneros), Series, Películas,
Mi lista, En vivo (canales de TV y radio), Música (álbumes, playlists, Dolby Atmos, aleatorio),
Buscar y Perfil. Al ver video: ← → adelantan o atrasan 10 s, OK pausa, Calidad, Subtítulos y
Siguiente episodio. Las teclas de reproducción del control también funcionan.

**Video:** primero se manda el archivo original (las teles leen MKV, 4K, HDR y Dolby Vision); si la
tele no lo abre, o el audio es DTS/TrueHD (las teles no lo tocan en su navegador), el server lo
convierte (HLS o MP4). En «Calidad» se puede elegir a mano.

## Probar sin instalar nada

En el navegador de cualquier tele (Samsung Internet, el navegador de LG) se abre
`http://IP-DEL-SERVER:8080/tele/`. Sirve igual que la app, sin modo desarrollador.

## Samsung en tu tele (modo desarrollador)

1. En la tele: Apps → en el teclado del control escribir **1 2 3 4 5** → Developer mode **On** →
   poner la IP de la Mac → reiniciar la tele.
2. En la Mac: Tizen Studio con el «TV Extensions» y, en Certificate Manager, un perfil **Samsung**
   (se entra con la cuenta de Samsung y se agrega el DUID de la tele).
3. `./tv-apps/armar.sh samsung NOMBRE-DEL-PERFIL` y luego
   `sdb connect IP-DE-LA-TELE` + `tizen install -n tv-apps/build/TicoVibes.wgt -t NOMBRE-DE-LA-TELE`.

## Bajarla a distancia (sin cables ni modo desarrollador)

- **Samsung, beta con código:** en el Seller Office de Samsung se registra la app y se abre una
  prueba beta. Samsung da códigos de activación de un solo uso; cada persona, en su tele, abre
  Ajustes, marca **1 3 4 6 7 8** con el control, pone su código y la app se instala. Dura hasta 90 días
  (se puede alargar a 180), solo en teles de 2021 en adelante y en los países elegidos. Necesita la
  aprobación del encargado de contenidos de Samsung, pero no la revisión completa.
  Guía: https://developer.samsung.com/tv-seller-office/faq/beta-test.html
- **Samsung y LG, en la tienda:** publicar en la Samsung Apps TV Store (Seller Office) y en la LG
  Content Store (LG Seller Lounge, acepta vendedores individuales). Pasan una revisión y luego
  cualquiera la baja buscándola por nombre.
- LG no tiene beta por códigos: o modo desarrollador (vence cada 50 horas si no se renueva) o la tienda.

## Fuera de la casa

Las teles no pueden instalar Tailscale. Desde otra casa la tele llega solo por la dirección pública
(Cloudflare), que deja pasar **solo la música** y la radio. Películas y series se ven en la casa del
server; para verlas en otra casa haría falta abrir el video por internet, que hoy está cerrado a propósito.

## Vega (Fire TV nuevo)

El envoltorio de Vega abre `SERVER/tele/?app=vega` (salta el archivo original y va directo a MP4) y
puede llamar `window.ticoBack()`, que devuelve `false` cuando ya está en la pantalla principal.
