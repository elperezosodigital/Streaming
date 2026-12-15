package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.media3.common.MediaItem as ExoItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.RecRow
import cr.ticovibes.app.data.Route
import cr.ticovibes.app.data.Show
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Netflix 2/3: calificar (No es para mí · Me gusta · ¡Me encanta!), tráileres y filas «Porque viste…».
 * Igual que el iPhone (Descubrir.swift). Las calificaciones y recomendaciones viven aquí para todas las pantallas.
 */
object Descubrir {
    val ratings = mutableStateMapOf<String, Int>()
    var recs by mutableStateOf<List<RecRow>>(emptyList())
    private var loadedFor: String? = null

    suspend fun load(api: Api, force: Boolean = false) {
        if (Route.away) return
        val who = api.baseUrl + api.authHeader
        if (!force && loadedFor == who) return
        loadedFor = who
        runCatching { api.ratings() }.onSuccess { ratings.clear(); ratings.putAll(it) }
        runCatching { api.recommendations() }.onSuccess { recs = it }
    }

    suspend fun rate(api: Api, id: String, value: Int) {
        val next = if (ratings[id] == value) 0 else value
        if (next == 0) ratings.remove(id) else ratings[id] = next
        runCatching { api.rate(id, next) }.onSuccess { ratings.clear(); ratings.putAll(it) }
        runCatching { api.recommendations() }.onSuccess { recs = it }
    }
}

/** Filas del servidor para la lista de títulos que se ve (Inicio, Series o Películas). */
internal fun recRows(byKey: Map<String, Title>): List<Pair<String, List<Title>>> =
    // Sin repetidos (un título dos veces en la misma fila o dos filas con el mismo nombre hacen caer la lista).
    Descubrir.recs.map { r -> r.title to r.titles.mapNotNull { (type, id) -> byKey[(if (type == "show") "s:" else "m:") + id] }.distinctBy { it.key } }
        .filter { it.second.size >= 3 }.distinctBy { it.first }

/** Edad recomendada para mostrar junto al año: «Todo público», «13+». */
internal fun ageLabel(age: Int?): String? = age?.let { if (it == 0) "Todo público" else "$it+" }

@Composable
fun RateButtons(id: String, api: Api, compact: Boolean = false, tint: Color = Color.Unspecified) {
    if (Route.away) return
    val scope = rememberCoroutineScope()
    val v = Descubrir.ratings[id] ?: 0
    val opts = listOf(
        Triple(-1, if (v == -1) Icons.Filled.ThumbDown else Icons.Outlined.ThumbDown, "No es para mí"),
        Triple(1, if (v == 1) Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp, "Me gusta"),
        Triple(2, Icons.Filled.Favorite, "¡Me encanta!"),
    )
    Row(horizontalArrangement = Arrangement.spacedBy(if (compact) 4.dp else 8.dp)) {
        opts.forEach { (value, icon, label) ->
            val on = v == value
            val c = if (on) CR.Rojo else if (tint != Color.Unspecified) tint else LocalContentColor.current
            Column(
                Modifier.clip(RoundedCornerShape(8.dp)).tvFocusable(RoundedCornerShape(8.dp)) { scope.launch { Descubrir.rate(api, id, value) } }
                    .semantics { contentDescription = label; selected = on }
                    .padding(horizontal = if (compact) 8.dp else 10.dp, vertical = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(if (value == 2 && !on) Icons.Filled.FavoriteBorder else icon, null, tint = c, modifier = Modifier.size(22.dp))
                if (!compact) Text(label, fontSize = 11.sp, color = c, maxLines = 1)
            }
        }
    }
}

/** Lo que hace falta para mostrar un tráiler: propio (archivo junto a la película) o de YouTube. */
data class TrailerRef(val id: String, val name: String, val local: Boolean, val youtube: String?) {
    companion object {
        fun of(m: MediaItem): TrailerRef? = if (m.trailerExt == null && m.trailerKey == null) null else TrailerRef(m.id, m.title, m.trailerExt != null, m.trailerKey)
        fun of(s: Show): TrailerRef? = s.trailerKey?.let { TrailerRef(s.id, s.name, false, it) }
        fun of(t: Title): TrailerRef? = t.movie?.let { of(it) } ?: t.show?.let { of(it) }
    }
}

/** Abre el tráiler a pantalla completa dentro de TicoVibes: el propio con ExoPlayer, el de YouTube con su reproductor incrustado. */
@Composable
fun rememberTrailerOpener(api: Api): (TrailerRef) -> Unit {
    val ctx = LocalContext.current
    var showing by remember { mutableStateOf<TrailerRef?>(null) }
    showing?.let { t ->
        Dialog(onDismissRequest = { showing = null }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Box(Modifier.fillMaxSize().background(Color.Black)) {
                TrailerVideo(api.trailerUrl(t.id), muted = false, controls = true, onEnd = { showing = null }, modifier = Modifier.fillMaxSize())
                IconButton({ showing = null }, Modifier.align(Alignment.TopEnd).padding(12.dp)) { Icon(Icons.Filled.Close, "Cerrar", tint = Color.White) }
            }
        }
    }
    return { t ->
        if (t.local) showing = t
        else t.youtube?.let { k ->
            // Dentro de TicoVibes, con el reproductor de YouTube incrustado (igual que el video en vivo de la radio).
            ctx.startActivity(cr.ticovibes.app.RadioVideoActivity.intent(ctx,
                "https://www.youtube.com/embed/${ytId(k)}?autoplay=1&playsinline=1&rel=0&modestbranding=1"))
        }
    }
}

/** Video del tráiler con ExoPlayer (se suelta al salir de la pantalla). */
@Composable
fun TrailerVideo(url: String, muted: Boolean, controls: Boolean, onEnd: () -> Unit, modifier: Modifier = Modifier, zoom: Float = 1f) {
    val ctx = LocalContext.current
    val player = remember(url) {
        ExoPlayer.Builder(ctx).build().apply {
            setMediaItem(ExoItem.fromUri(url))
            volume = if (muted) 0f else 1f
            playWhenReady = true
            prepare()
        }
    }
    LaunchedEffect(muted) { player.volume = if (muted) 0f else 1f }
    DisposableEffect(player) {
        val l = object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED) onEnd() }
            override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                cr.ticovibes.app.Diag.log("tráiler", "archivo no se pudo reproducir: ${error.errorCodeName} ${error.message}"); onEnd()
            }
        }
        player.addListener(l)
        onDispose { player.removeListener(l); player.release() }
    }
    // Sin controles (portada): sin subtítulos del tráiler, que tapaban la descripción.
    LaunchedEffect(player, controls) {
        if (!controls) player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(androidx.media3.common.C.TRACK_TYPE_TEXT, true).build()
    }
    AndroidView({ c ->
        if (controls) PlayerView(c).apply {
            this.player = player
            useController = true
            resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
            isFocusable = true
        } else android.view.TextureView(c).also { tv ->
            // Portada: TextureView simple con la escala calculada a mano (cubre todo el recuadro, centrado,
            // agrandado [zoom]). Con PlayerView el video salía corrido y se veía solo la mitad en el Fire TV.
            tv.isFocusable = false
            fun fit() {
                val vs = player.videoSize
                val w = tv.width.toFloat(); val h = tv.height.toFloat()
                if (vs.width == 0 || vs.height == 0 || w == 0f || h == 0f) return
                val vw = vs.width * vs.pixelWidthHeightRatio; val vh = vs.height.toFloat()
                val sc = maxOf(w / vw, h / vh) * zoom
                tv.setTransform(android.graphics.Matrix().apply { setScale(vw * sc / w, vh * sc / h, w / 2f, h / 2f) })
            }
            tv.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> fit() }
            player.addListener(object : Player.Listener {
                override fun onVideoSizeChanged(videoSize: androidx.media3.common.VideoSize) { fit() }
            })
            player.setVideoTextureView(tv)
        }
    }, modifier)
}

/**
 * En la portada el tráiler propio se reproduce solo y sin sonido después de 3 segundos (como Netflix).
 * Al terminar vuelve la imagen. Botón para el sonido arriba a la derecha.
 */
@Composable
fun HeroTrailer(t: Title, api: Api, modifier: Modifier = Modifier, muteAlign: Alignment = Alignment.TopEnd,
                zoom: Float = 1f, muteButton: Boolean = true, youtube: Boolean = true, probar: Boolean = false,
                onDone: () -> Unit = {}) {
    val ref = remember(t.key) { TrailerRef.of(t) } ?: return
    if (Route.away) return
    var playing by remember(t.key) { mutableStateOf(false) }
    var muted by remember(t.key) { mutableStateOf(true) }
    LaunchedEffect(t.key) {
        delay(3000); playing = true
        // El de YouTube se quita a los 2,5 minutos (no avisa cuándo termina).
        if (!ref.local) { delay(150_000); playing = false; onDone() }
    }
    if (!playing) return
    if (!ref.local) {
        if (!youtube) return
        val yt = ref.youtube ?: return
        LaunchedEffect(yt) { cr.ticovibes.app.Diag.log("tráiler", "YouTube $yt de «${ref.name}» · WebView ${cr.ticovibes.app.Diag.webViewVersion()}") }
        if (!probar) { YouTubeMuted(yt, modifier, zoom); return }
        // Tele: la prueba de 4 formas mostró que con transform (escala o translate) el Fire TV deja el video negro,
        // congelado o corrido. Se usa la forma sin transformación; si a los 10 s no arranca, queda la imagen.
        LaunchedEffect(Unit) { registrarDecodificadores() }
        // Pantalla exacta y con sonido (como Netflix); si a los 10 s no arranca, sin sonido; si tampoco, la imagen.
        var intento by remember(t.key) { mutableStateOf(0) }
        if (intento >= 2) return
        key(intento) { YouTubeMuted(yt, modifier, 1f, 5 + intento, api.baseUrl, onFalla = { intento++ },
            onFin = { playing = false; onDone() }) }
        return
    }
    LaunchedEffect(ref.id) { cr.ticovibes.app.Diag.log("tráiler", "archivo de «${ref.name}»") }
    Box(modifier.clipToBounds()) {
        TrailerVideo(api.trailerUrl(ref.id), muted, controls = false, onEnd = { playing = false; onDone() },
            modifier = Modifier.fillMaxSize(), zoom = zoom)
        if (!muteButton) return@Box
        val pad = if (muteAlign == Alignment.TopEnd) Modifier.padding(12.dp) else Modifier.padding(end = 40.dp, bottom = 32.dp)
        Box(Modifier.align(muteAlign).then(pad).size(38.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.45f))
            .tvFocusable(CircleShape) { muted = !muted }, contentAlignment = Alignment.Center) {
            Icon(if (muted) Icons.AutoMirrored.Filled.VolumeOff else Icons.AutoMirrored.Filled.VolumeUp, if (muted) "Activar sonido" else "Silenciar", tint = Color.White, modifier = Modifier.size(20.dp))
        }
    }
}

private fun ytId(k: String) = k.filter { it.isLetterOrDigit() || it == '-' || it == '_' }

/** Prueba de formas de cargar YouTube de fondo en la tele (pedido de Hernan, tráiler negro en Fire TV). */
private object YtPrueba {
    val nombres = listOf("ahora", "anoche", "propuesta 640x360", "propuesta + dirección real", "sin transformación", "pantalla exacta con sonido", "pantalla exacta sin sonido")
    var codecsVistos = false
}

/** Una vez por arranque: qué video puede decodificar este aparato (H.264, VP9, AV1) y hasta qué tamaño. */
private fun registrarDecodificadores() {
    if (YtPrueba.codecsVistos) return
    YtPrueba.codecsVistos = true
    try {
        val todos = android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).codecInfos
        for ((mime, nombre) in listOf("video/avc" to "H.264", "video/x-vnd.on2.vp9" to "VP9", "video/av01" to "AV1")) {
            val ds = todos.filter { !it.isEncoder && it.supportedTypes.any { t -> t.equals(mime, true) } }
            if (ds.isEmpty()) { cr.ticovibes.app.Diag.log("tráiler", "decodificador $nombre: ninguno"); continue }
            for (d in ds) {
                val vc = d.getCapabilitiesForType(mime).videoCapabilities ?: continue
                cr.ticovibes.app.Diag.log("tráiler", "decodificador $nombre ${d.name}: hasta ${vc.supportedWidths.upper}x${vc.supportedHeights.upper}, " +
                    "1440p ${vc.isSizeSupported(2560, 1440)}, 4K ${vc.isSizeSupported(3840, 2160)}")
            }
        }
    } catch (e: Throwable) { cr.ticovibes.app.Diag.log("tráiler", "no pude leer los decodificadores: ${e.message}") }
}

/**
 * Tráiler de YouTube sin sonido ni controles, llenando el recuadro. No toma el foco del control.
 * [forma]: 0 = como ahora (reproductor grande, órdenes cada segundo), 1 = como anoche (versión 274),
 * 2 = propuesta (reproductor de 640x360 agrandado con CSS, para que YouTube mande 720p), 3 = la propuesta
 * con la dirección real del servidor como origen de la página. [onFalla] se llama si a los 10 s no arrancó.
 */
@android.annotation.SuppressLint("SetJavaScriptEnabled")
@Composable
private fun YouTubeMuted(key: String, modifier: Modifier, zoom: Float = 1f, forma: Int = 0, baseReal: String? = null,
                         onFalla: (() -> Unit)? = null, onFin: (() -> Unit)? = null) {
    val etiqueta = YtPrueba.nombres[forma]
    fun log(s: String) = cr.ticovibes.app.Diag.log("tráiler", if (onFalla != null) "[$etiqueta] $s" else s)
    val id = ytId(key)
    // Avisos del reproductor de YouTube al registro: listo, estado (1 = reproduciendo), calidad y errores.
    val oyente = """
        var lastState=null,q=null,aq=0;
        window.addEventListener('message',function(e){try{var d=JSON.parse(e.data);
          if(d.event==='onReady')console.log('TV YouTube listo');
          else if(d.event==='onError')console.log('TV YouTube error '+d.info);
          else if(d.event==='onStateChange'&&d.info!==lastState){lastState=d.info;console.log('TV YouTube estado '+d.info)}
          else if(d.event==='infoDelivery'&&d.info){var i=d.info;
            if(i.playerState!=null&&i.playerState!==lastState){lastState=i.playerState;console.log('TV YouTube estado '+lastState)}
            if(i.playbackQuality&&i.playbackQuality!==q){q=i.playbackQuality;console.log('TV YouTube calidad '+q)}
            if(!aq&&i.availableQualityLevels&&i.availableQualityLevels.length){aq=1;console.log('TV YouTube calidades posibles '+i.availableQualityLevels.join(','))}
          }
        }catch(x){}});
        f.addEventListener('load',function(){console.log('TV iframe cargado');try{f.contentWindow.postMessage(JSON.stringify({event:'listening',id:1,channel:'widget'}),'*')}catch(x){}});
        setTimeout(function(){if(lastState===null)console.log('TV YouTube sin respuesta a los 15 s')},15000);
    """
    val html = remember(key, zoom, forma) {
        when (forma) {
            // Como anoche (versión 274): tamaño con vh/vw, sin órdenes. Solo se agregó enablejsapi para saber si arranca.
            1 -> """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
                <style>html,body{margin:0;height:100%;background:#000;overflow:hidden}
                iframe{border:0;position:absolute;top:50%;left:50%;width:max(100vw,177.78vh);height:max(100vh,56.25vw);transform:translate(-50%,-50%)}</style>
                </head><body><iframe id="f" src="https://www.youtube.com/embed/$id?autoplay=1&mute=1&controls=0&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&enablejsapi=1"
                allow="autoplay; encrypted-media"></iframe>
                <script>var f=document.getElementById('f');function setSize(a,b){}
                console.log('TV tamaño vista '+window.innerWidth+'x'+window.innerHeight+' video '+f.offsetWidth+'x'+f.offsetHeight);
                $oyente</script></body></html>"""
            // Sin transformación (prueba de Hernan 2026-12-15: con transform el video salía negro o congelado, y con
            // translate salía corrido a la mitad). El tamaño y la posición se ponen en píxeles; lo que sobra queda fuera.
            4 -> """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
                <style>html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}
                iframe{border:0;position:absolute;left:0;top:0;pointer-events:none}</style>
                </head><body><iframe id="f" src="https://www.youtube.com/embed/$id?autoplay=1&mute=1&controls=0&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&cc_load_policy=0&enablejsapi=1&disablekb=1&fs=0"
                allow="autoplay; encrypted-media"></iframe>
                <script>var f=document.getElementById('f');
                var NW=0,NH=0,LW=0,LH=0;function setSize(a,b){NW=a;NH=b;fit()}
                function fit(){var W=NW||window.innerWidth,H=NH||window.innerHeight,w=W,h=W*9/16;if(h<H){h=H;w=H*16/9}
                  w=Math.round(w*$zoom);h=Math.round(h*$zoom);if(w===LW&&h===LH)return;LW=w;LH=h;
                  f.style.width=w+'px';f.style.height=h+'px';f.style.left=Math.round((W-w)/2)+'px';f.style.top=Math.round((H-h)/2)+'px';
                  console.log('TV tamaño vista '+W+'x'+H+' video '+w+'x'+h+' corrido '+Math.round((W-w)/2)+','+Math.round((H-h)/2))}
                window.addEventListener('resize',fit);fit();
                $oyente
                var hecho=0;window.addEventListener('message',function(e){try{var d=JSON.parse(e.data);
                  var st=d.event==='onStateChange'?d.info:(d.event==='infoDelivery'&&d.info?d.info.playerState:null);
                  if(st===1&&!hecho){hecho=1;
                    f.contentWindow.postMessage(JSON.stringify({event:'command',func:'mute',args:[]}),'*');
                    f.contentWindow.postMessage(JSON.stringify({event:'command',func:'unloadModule',args:['captions']}),'*')}
                }catch(x){}});
                </script></body></html>"""
            // Pantalla exacta (android-298 mostró que con left/top negativos el video sale corrido arriba e izquierda):
            // el iframe mide lo mismo que la vista, sin corrimiento ni transform. 5 = con sonido, 6 = sin sonido.
            5, 6 -> """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
                <style>html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}
                iframe{border:0;position:absolute;left:0;top:0;pointer-events:none}</style>
                </head><body><iframe id="f" src="https://www.youtube.com/embed/$id?autoplay=1${if (forma == 6) "&mute=1" else ""}&controls=0&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&cc_load_policy=0&enablejsapi=1&disablekb=1&fs=0"
                allow="autoplay; encrypted-media"></iframe>
                <script>var f=document.getElementById('f');
                var NW=0,NH=0,LW=0,LH=0;function setSize(a,b){NW=a;NH=b;fit()}
                function fit(){var w=Math.round(NW||window.innerWidth),h=Math.round(NH||window.innerHeight);if(w===LW&&h===LH)return;LW=w;LH=h;
                  f.style.width=w+'px';f.style.height=h+'px';console.log('TV tamaño vista y video '+w+'x'+h)}
                window.addEventListener('resize',fit);fit();
                $oyente
                var hecho=0;window.addEventListener('message',function(e){try{var d=JSON.parse(e.data);
                  var st=d.event==='onStateChange'?d.info:(d.event==='infoDelivery'&&d.info?d.info.playerState:null);
                  if(st===1&&!hecho){hecho=1;
                    f.contentWindow.postMessage(JSON.stringify({event:'command',func:'unloadModule',args:['captions']}),'*')}
                }catch(x){}});
                </script></body></html>"""
            // Propuesta: reproductor chico (640x360) y agrandado con CSS; silenciar y quitar subtítulos una sola vez, ya reproduciendo.
            2, 3 -> """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
                <style>html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}
                iframe{border:0;position:absolute;top:50%;left:50%;width:640px;height:360px;pointer-events:none;transform-origin:50% 50%}</style>
                </head><body><iframe id="f" src="https://www.youtube.com/embed/$id?autoplay=1&mute=1&controls=0&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&cc_load_policy=0&enablejsapi=1&disablekb=1&fs=0"
                allow="autoplay; encrypted-media"></iframe>
                <script>var f=document.getElementById('f');
                var NW=0,NH=0;function setSize(a,b){NW=a;NH=b;fit()}
                function fit(){var W=NW||window.innerWidth,H=NH||window.innerHeight,s=Math.max(W/640,H/360)*$zoom;
                  f.style.transform='translate(-50%,-50%) scale('+s+')';
                  console.log('TV tamaño vista '+W+'x'+H+' reproductor 640x360 agrandado '+s.toFixed(2)+' veces')}
                window.addEventListener('resize',fit);fit();
                $oyente
                var hecho=0;window.addEventListener('message',function(e){try{var d=JSON.parse(e.data);
                  var st=d.event==='onStateChange'?d.info:(d.event==='infoDelivery'&&d.info?d.info.playerState:null);
                  if(st===1&&!hecho){hecho=1;
                    f.contentWindow.postMessage(JSON.stringify({event:'command',func:'mute',args:[]}),'*');
                    f.contentWindow.postMessage(JSON.stringify({event:'command',func:'unloadModule',args:['captions']}),'*')}
                }catch(x){}});
                </script></body></html>"""
            // Como ahora (versiones 276 a 294): reproductor del tamaño de la pantalla × zoom, órdenes cada segundo.
            else -> """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
                <style>html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}
                #w{position:absolute;top:0;left:0;right:0;bottom:0;overflow:hidden}
                iframe{border:0;position:absolute;top:50%;left:50%;pointer-events:none;transform:translate(-50%,-50%) scale($zoom)}</style>
                </head><body><div id="w"><iframe id="f" src="https://www.youtube.com/embed/$id?autoplay=1&mute=1&controls=0&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&cc_load_policy=0&hl=es&enablejsapi=1&disablekb=1&fs=0"
                allow="autoplay; encrypted-media"></iframe></div>
                <script>
                var f=document.getElementById('f');
                var NW=0,NH=0;function setSize(a,b){NW=a;NH=b;fit()}
                function fit(){var W=NW||window.innerWidth,H=NH||window.innerHeight,w=W,h=W*9/16;if(h<H){h=H;w=H*16/9}f.style.width=w+'px';f.style.height=h+'px';
                  console.log('TV tamaño vista '+W+'x'+H+' (innerWidth '+window.innerWidth+'x'+window.innerHeight+') video '+Math.round(w)+'x'+Math.round(h))}
                $oyente
                window.addEventListener('resize',fit);fit();
                var n=0,t=setInterval(function(){fit();try{
                  f.contentWindow.postMessage(JSON.stringify({event:'command',func:'unloadModule',args:['captions']}),'*');
                  f.contentWindow.postMessage(JSON.stringify({event:'command',func:'mute',args:[]}),'*');
                }catch(e){} if(++n>30)clearInterval(t)},1000);
                </script></body></html>"""
        }
    }
    val base = if (forma == 3 && baseReal != null) baseReal.trimEnd('/') + "/" else "https://ticovibes.app/"
    var arranco by remember(key, forma) { mutableStateOf(false) }
    // Si se abre otra pantalla (el reproductor) o la app queda atrás, la página se pausa para que no siga sonando.
    val vista = remember { arrayOfNulls<android.webkit.WebView>(1) }
    @Suppress("DEPRECATION") val ciclo = androidx.compose.ui.platform.LocalLifecycleOwner.current.lifecycle
    DisposableEffect(ciclo) {
        val o = androidx.lifecycle.LifecycleEventObserver { _, e ->
            if (e == androidx.lifecycle.Lifecycle.Event.ON_PAUSE) vista[0]?.onPause()
            if (e == androidx.lifecycle.Lifecycle.Event.ON_RESUME) vista[0]?.onResume()
        }
        ciclo.addObserver(o); onDispose { ciclo.removeObserver(o) }
    }
    if (onFalla != null) LaunchedEffect(key, forma) {
        log("probando, origen $base")
        delay(10_000)
        if (!arranco) { log("NO arrancó en 10 s"); onFalla() }
    }
    AndroidView({ c ->
        android.webkit.WebView(c).apply {
            vista[0] = this
            setBackgroundColor(android.graphics.Color.BLACK)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            // Mensajes de la página al registro de fallas (solo los nuestros, que empiezan con «TV »).
            webChromeClient = object : android.webkit.WebChromeClient() {
                override fun onConsoleMessage(m: android.webkit.ConsoleMessage?): Boolean {
                    val t = m?.message() ?: return true
                    if (t.startsWith("TV ")) {
                        log(t.removePrefix("TV "))
                        if (t == "TV YouTube estado 1" && !arranco) { arranco = true; log("SÍ arrancó") }
                        // Al terminar, quitarlo antes de que YouTube muestre su pantalla final (con el botón de repetir).
                        if (t == "TV YouTube estado 0") onFin?.invoke()
                    } else if (m.messageLevel() == android.webkit.ConsoleMessage.MessageLevel.ERROR) log("JS: $t")
                    return true
                }
            }
            var pedidos = 0
            webViewClient = object : android.webkit.WebViewClient() {
                @Deprecated("Deprecated in Java")
                override fun shouldOverrideUrlLoading(view: android.webkit.WebView?, url: String?): Boolean = true
                // Qué formato de video le pide YouTube a sus servidores (itag y tipo). No se bloquea nada.
                override fun shouldInterceptRequest(view: android.webkit.WebView?, req: android.webkit.WebResourceRequest?): android.webkit.WebResourceResponse? {
                    val u = req?.url
                    if (u != null && u.host?.contains("googlevideo") == true && u.path?.contains("videoplayback") == true && pedidos < 6) {
                        pedidos++
                        log("pide video itag=${u.getQueryParameter("itag")} tipo=${u.getQueryParameter("mime")} tamaño=${u.getQueryParameter("clen")}")
                    }
                    return null
                }
                override fun onPageFinished(view: android.webkit.WebView?, url: String?) { view?.let { pushSize(it); log("página lista, vista ${it.width}x${it.height} px") } }
                @android.annotation.TargetApi(23)
                override fun onReceivedError(view: android.webkit.WebView?, req: android.webkit.WebResourceRequest?, err: android.webkit.WebResourceError?) {
                    log("error de red ${err?.errorCode} ${err?.description} en ${req?.url?.host}${req?.url?.path?.take(60)}")
                }
                @android.annotation.TargetApi(23)
                override fun onReceivedHttpError(view: android.webkit.WebView?, req: android.webkit.WebResourceRequest?, res: android.webkit.WebResourceResponse?) {
                    if (req?.isForMainFrame == true || req?.url?.host?.contains("youtube") == true || req?.url?.host?.contains("googlevideo") == true)
                        log("HTTP ${res?.statusCode} en ${req?.url?.host}${req?.url?.path?.take(60)}")
                }
                // Si el proceso de la página se cae (pasa en algunas teles), que no se lleve la app entera.
                @android.annotation.TargetApi(26)
                override fun onRenderProcessGone(view: android.webkit.WebView?, detail: android.webkit.RenderProcessGoneDetail?): Boolean {
                    log("se cayó el proceso de la WebView (choque: ${detail?.didCrash()})")
                    (view?.parent as? android.view.ViewGroup)?.removeView(view); view?.destroy(); return true
                }
            }
            isFocusable = false
            isFocusableInTouchMode = false
            isClickable = false
            // Tamaño real de la vista al JavaScript (en algunas teles innerHeight sale en 0).
            addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ -> pushSize(v as android.webkit.WebView) }
            loadDataWithBaseURL(base, html, "text/html", "utf-8", null)
        }
    }, modifier, onRelease = { it.loadUrl("about:blank"); it.destroy() })
    // Capa encima que no consume nada: así el toque no llega al video y lo recibe la portada.
    Box(modifier.pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } })
}

private fun pushSize(w: android.webkit.WebView) {
    if (w.width <= 0 || w.height <= 0) return
    val d = w.resources.displayMetrics.density
    w.evaluateJavascript("if(window.setSize)setSize(${w.width / d},${w.height / d})", null)
}

/** Ícono del botón de tráiler. */
internal val TrailerIcon: ImageVector get() = Icons.Filled.Movie
