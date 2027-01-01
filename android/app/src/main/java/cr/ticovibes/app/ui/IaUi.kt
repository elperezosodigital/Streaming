package cr.ticovibes.app.ui

import kotlinx.coroutines.ensureActive
import cr.ticovibes.app.data.resolve
import cr.ticovibes.app.data.item
import cr.ticovibes.app.data.songs
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.MyMusic
import cr.ticovibes.app.PlayerActivity
import cr.ticovibes.app.RemoteControl
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/*
 * Inteligencia artificial en el celular, la tablet y Fire TV (docs/inteligencia-artificial.md).
 * Igual que IaViews.swift del iPhone:
 * - Buscar por lo que trata una película («la del robot que se enamora») y por frases dichas (abre en ese minuto).
 * - «Más como esto» en el detalle de una película o serie.
 * - Canciones parecidas por sonido, radio de una canción y camino entre dos canciones (menú ⋮ de una canción).
 * - Playlist por descripción, con una razón por canción.
 * El reproductor de video tiene lo suyo en IaPlayer.kt (Lo que pasó antes, reparto al pausar y ajustar subtítulos).
 */

/** «parecidas», «radio» o «camino», para la canción elegida en el menú ⋮. */
data class SoundPick(val kind: String, val song: MediaItem)

object Ia {
    /** Abre SoundDialog (lo pone MainActivity, igual que MyMusic.pick). */
    var sound by mutableStateOf<SoundPick?>(null)
    /** Abre la ventana de «Playlist por descripción». */
    var describe by mutableStateOf(false)
}

/** Abre el reproductor en un segundo dado (frase encontrada). Las series llevan sus episodios para seguir con el siguiente. */
suspend fun playVideoAt(ctx: Context, api: Api, item: MediaItem, seconds: Long) {
    val queue = try { loadQueue(api, RemoteControl.library, item) }
        catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (_: Exception) { listOf(item) }
    val i = queue.indexOfFirst { it.id == item.id }.coerceAtLeast(0)
    ctx.startActivity(PlayerActivity.intent(ctx, queue, i, false)
        .putExtra(PlayerActivity.EXTRA_START_SECONDS, seconds.coerceAtLeast(1))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

/** «12:34» o «1:02:03». */
fun minuteLabel(t: Long): String {
    val h = t / 3600; val m = (t % 3600) / 60; val s = t % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

/** Lo que encuentra la IA para lo escrito en el buscador de películas y series. */
class IaFound(val titles: List<Title>, val mode: String, val frases: List<Api.FraseHit>)

/** Busca (con una pausa corta mientras se escribe) por significado y por frases. null mientras no hay nada. */
@Composable
fun rememberIaSearch(q: String, api: Api, lib: Library?): IaFound? {
    var found by remember { mutableStateOf<IaFound?>(null) }
    val text = q.trim()
    LaunchedEffect(text, api.baseUrl) {
        found = null
        if (text.length < 3 || lib == null || cr.ticovibes.app.data.Route.away) return@LaunchedEffect
        delay(450)
        val meaning = runCatching { api.significado(text) }.getOrNull()
        val frases = runCatching { api.frases(text) }.getOrNull().orEmpty()
        runCatching { api.resolve(lib, (meaning?.results.orEmpty()).map { it.id }) }
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        found = IaFound(meaning?.results.orEmpty().mapNotNull { titleOf(it, lib) }, meaning?.mode ?: "palabras", frases.take(20))
    }
    return found
}

internal fun titleOf(h: Api.TitleHit, lib: Library): Title? =
    lib.title((if (h.type == "show") "s:" else "m:") + h.id)

private fun meaningTitle(mode: String) = if (mode == "ia") "Por lo que trata (con IA)" else "Por lo que trata"

/** Celular y tablet: las dos filas debajo de lo que coincide por nombre. */
@Composable
fun IaSearchSection(found: IaFound?, api: Api, nav: Nav, skip: Set<String> = emptySet()) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val f = found ?: return
    val titles = f.titles.filter { it.key !in skip }
    Column(Modifier.fillMaxWidth()) {
        if (titles.isNotEmpty()) {
            SectionTitle(meaningTitle(f.mode))
            LazyRow {
                items(titles, key = { "ia" + it.key }) { t -> MediaCard(t.name, t.year?.toString(), t.poster(api), api, width = 120.dp) { t.open(nav) } }
            }
        }
        if (f.frases.isNotEmpty()) {
            SectionTitle("Frases dichas")
            f.frases.forEach { h -> FraseRow(h) { openFrase(ctx, api, scope, h) } }
        }
    }
}

fun openFrase(ctx: Context, api: Api, scope: kotlinx.coroutines.CoroutineScope, h: Api.FraseHit) {
    scope.launchOrSay(ctx) {
        val item = api.item(RemoteControl.library, h.id) ?: return@launchOrSay
        if (sameSession(ctx, api)) playVideoAt(ctx, api, item, h.t - 3)
    }
}

@Composable
fun FraseRow(h: Api.FraseHit, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Row(modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick).padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.FormatQuote, null, tint = CR.Rojo, modifier = Modifier.size(26.dp))
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text("«${h.line}»", fontStyle = FontStyle.Italic, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Text(listOf(h.title, h.sub).filter { it.isNotBlank() }.joinToString(" · ") + " · min ${minuteLabel(h.t)}",
                style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Icon(Icons.Filled.PlayArrow, "Ver desde ahí", tint = CR.Texto2)
    }
}

/** «Más como esto» en el detalle de una película o serie (id de la película o de la serie). */
@Composable
fun MoreLikeThis(id: String, api: Api, nav: Nav) {
    val lib = RemoteControl.library ?: return
    var list by remember(id) { mutableStateOf<List<Title>>(emptyList()) }
    LaunchedEffect(id, api.baseUrl) {
        if (cr.ticovibes.app.data.Route.away) return@LaunchedEffect
        val hits = runCatching { api.parecidos(id) }.getOrNull()?.results.orEmpty()
        runCatching { api.resolve(lib, hits.map { it.id }) }
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        list = hits.mapNotNull { titleOf(it, lib) }
    }
    if (list.isEmpty()) return
    Column(Modifier.fillMaxWidth()) {
        SectionTitle("Más como esto")
        LazyRow {
            items(list, key = { "p" + it.key }) { t -> MediaCard(t.name, t.year?.toString(), t.poster(api), api, width = 120.dp) { t.open(nav) } }
        }
    }
}

// ---------- Música: parecidas, radio y camino ----------

private fun modeText(l: Api.SoundList): String = when (l.mode) {
    "sonido" -> "Por cómo suenan (el server escuchó cada canción)."
    "audiomuse" -> "Por cómo suenan (AudioMuse-AI)."
    "ia" -> "Armada con IA."
    else -> "Por artista, género y época: el sonido de estas canciones todavía no se ha analizado."
}

private fun songsOf(l: Api.SoundList): List<MediaItem> {
    val lib = RemoteControl.library ?: return emptyList()
    return l.songs.mapNotNull { s -> lib.byId(s.id)?.takeIf { it.isAudio } }
}

/** Ventana de «Canciones parecidas», «Radio» o «Camino hacia otra canción». */
@Composable
fun SoundDialog(pick: SoundPick, api: Api, nav: Nav) {
    val close = { Ia.sound = null }
    var target by remember(pick) { mutableStateOf<MediaItem?>(null) }
    var result by remember(pick) { mutableStateOf<Api.SoundList?>(null) }
    var error by remember(pick) { mutableStateOf<String?>(null) }
    var q by remember(pick) { mutableStateOf("") }
    val needsTarget = pick.kind == "camino" && target == null
    LaunchedEffect(pick, target) {
        if (needsTarget) return@LaunchedEffect
        result = null; error = null
        runCatching {
            when (pick.kind) {
                "radio" -> api.songRadio(pick.song.id)
                "camino" -> api.songPath(pick.song.id, target!!.id)
                else -> api.similarSongs(pick.song.id)
            }.also { api.songs(RemoteControl.library, it.songs.map { s -> s.id }) } // las que falten, antes de mostrarla
        }.onSuccess { result = it }.onFailure { error = it.message ?: "No se pudo" }
    }
    val title = when (pick.kind) {
        "radio" -> "Radio de «${pick.song.title}»"
        "camino" -> if (target == null) "Camino desde «${pick.song.title}» hasta…" else "De «${pick.song.title}» a «${target!!.title}»"
        else -> "Parecidas a «${pick.song.title}»"
    }
    AlertDialog(
        onDismissRequest = close,
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(Modifier.heightIn(max = 480.dp)) {
                when {
                    needsTarget -> {
                        OutlinedTextField(q, { q = it }, singleLine = true, label = { Text("¿Hasta qué canción?") }, keyboardActions = closeKeyboard(),
                            modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                        val n = q.trim().lowercase()
                        val lib = RemoteControl.library
                        val remote = rememberSongHits(api, lib, q, 30)
                        val found = if (n.length < 2 || lib == null) emptyList()
                            else if (lib.catalogOnly) remote.filter { it.id != pick.song.id }
                            else lib.music.filter { it.id != pick.song.id && (it.title.lowercase().contains(n) || it.artistName().lowercase().contains(n)) }.take(30)
                        LazyColumn {
                            items(found, key = { it.id }) { s -> SoundRow(s.title, s.artistName(), null) { target = s } }
                        }
                    }
                    error != null -> Text(error!!, color = CR.Texto2)
                    result == null -> Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                    else -> {
                        val r = result!!
                        val songs = songsOf(r)
                        Text(listOfNotNull(modeText(r), r.note).joinToString(" "), style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                        Spacer(Modifier.height(10.dp))
                        if (songs.isEmpty()) Text("No encontré canciones para esto.", color = CR.Texto2)
                        else {
                            TvButton("Reproducir todo", Icons.Filled.PlayArrow, modifier = Modifier.fillMaxWidth()) { close(); nav.play(songs, 0, false) }
                            Spacer(Modifier.height(8.dp))
                            LazyColumn {
                                itemsIndexed(r.songs, key = { i, s -> "$i${s.id}" }) { _, s ->
                                    SoundRow(s.title, s.artist, s.why) {
                                        val i = songs.indexOfFirst { it.id == s.id }
                                        if (i >= 0) { close(); nav.play(songs, i, false) }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(close) { Text("Cerrar") } },
    )
}

@Composable
private fun SoundRow(title: String, artist: String, why: String?, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick).padding(horizontal = 8.dp, vertical = 7.dp)) {
        Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold)
        if (artist.isNotBlank()) Text(artist, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (!why.isNullOrBlank()) Text(why, style = MaterialTheme.typography.bodySmall, color = CR.Dorado, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

// ---------- Playlist por descripción ----------

private val describeExamples = listOf("música para cocinar un domingo", "algo tranquilo para estudiar", "fiesta de los 80")

@Composable
fun DescribePlaylistDialog(api: Api, nav: Nav) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val close = { Ia.describe = false }
    var text by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<Api.SoundList?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val make: () -> Unit = {
        if (text.isNotBlank() && !busy) {
            busy = true; error = null; result = null
            scope.launch {
                runCatching { api.describePlaylist(text.trim(), false) }.onSuccess { result = it }.onFailure { error = it.message ?: "No se pudo armar" }
                busy = false
            }
        }
    }
    AlertDialog(
        onDismissRequest = { if (!busy) close() },
        containerColor = CR.AzulPanel,
        shape = RoundedCornerShape(8.dp),
        title = { Text(result?.name ?: "Playlist por descripción") },
        text = {
            Column(Modifier.heightIn(max = 520.dp)) {
                val r = result
                if (r == null) {
                    Text("Escriba lo que quiere escuchar y TicoVibes arma la lista con su música, con el porqué de cada canción.",
                        style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(text, { text = it }, label = { Text("¿Qué quiere escuchar?") }, placeholder = { Text(describeExamples[0]) },
                        keyboardActions = closeKeyboard(), modifier = Modifier.fillMaxWidth().tvTypeOnClick())
                    Spacer(Modifier.height(6.dp))
                    describeExamples.forEach { ex ->
                        Text("«$ex»", color = CR.Rojo, modifier = Modifier.fillMaxWidth()
                            .tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { text = ex }.padding(horizontal = 6.dp, vertical = 6.dp))
                    }
                    if (busy) Box(Modifier.fillMaxWidth().padding(16.dp), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                    error?.let { Text(it, color = CR.Texto2) }
                } else {
                    val songs = songsOf(r)
                    Text(listOfNotNull(if (r.mode == "ia") "Armada con IA." else "Armada con las etiquetas, géneros y el sonido de su música.", r.note)
                        .distinct().joinToString(" "), style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                    Spacer(Modifier.height(10.dp))
                    if (songs.isEmpty()) Text("No encontré canciones para esto. Pruebe con otras palabras.", color = CR.Texto2)
                    else {
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            TvButton("Reproducir", Icons.Filled.PlayArrow, modifier = Modifier.weight(1f)) { close(); nav.play(songs, 0, false) }
                            TvButton("Guardar", Icons.Filled.LibraryAdd, primary = false, modifier = Modifier.weight(1f)) {
                                scope.launch {
                                    val p = MyMusic.createPlaylist(api, r.name ?: text.trim(), songs.map { it.id })
                                    Toast.makeText(ctx, if (p != null) "Guardada en sus playlists" else "No se pudo guardar", Toast.LENGTH_SHORT).show()
                                    if (p != null) close()
                                }
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                        LazyColumn {
                            itemsIndexed(r.songs, key = { i, s -> "$i${s.id}" }) { _, s ->
                                SoundRow(s.title, s.artist, s.why) {
                                    val i = songs.indexOfFirst { it.id == s.id }
                                    if (i >= 0) { close(); nav.play(songs, i, false) }
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            if (result == null) TextButton(make, enabled = text.isNotBlank() && !busy) { Text("Armar") }
            else TextButton({ result = null }) { Text("Otra") }
        },
        dismissButton = { if (!busy) TextButton(close) { Text("Cerrar") } },
    )
}

/** Fila «Playlist por descripción…» en la pestaña Playlists (junto a Nueva e Importar). */
@Composable
fun DescribePlaylistRow(onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick).padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(60.dp).background(CR.AzulPanel, RoundedCornerShape(6.dp)), Alignment.Center) {
            Icon(Icons.Filled.AutoAwesome, null, tint = CR.Rojo, modifier = Modifier.size(28.dp))
        }
        Spacer(Modifier.width(14.dp))
        Column {
            Text("Playlist por descripción…", color = CR.Rojo, fontWeight = FontWeight.SemiBold)
            Text("«música para cocinar un domingo»", style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
        }
    }
}
