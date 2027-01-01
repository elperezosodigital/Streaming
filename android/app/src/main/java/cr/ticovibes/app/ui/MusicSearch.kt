package cr.ticovibes.app.ui

import cr.ticovibes.app.data.songs
import cr.ticovibes.app.data.catalogDetails
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.MusicService
import cr.ticovibes.app.MyMusic
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Playlist
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

// Buscador de Música igual en todas partes (Música, Playlists, Artistas, Álbumes, Canciones), como el de
// Apple Music: «TicoVibes | Mi biblioteca», filtros «Mejores resultados · Artistas · Álbumes · Canciones ·
// Playlists», filas con carátula y el botón ⋮ con las mismas opciones de Apple Music. Pedido de Hernan,
// 2026-12-13. El iPhone hace lo mismo en UI/MusicSearch.swift.

enum class SearchKind(val label: String) { Top("Mejores resultados"), Artistas("Artistas"), Albumes("Álbumes"), Canciones("Canciones"), Playlists("Playlists") }

/** Un resultado del buscador. */
sealed class SearchHit(val key: String) {
    class Artist(val name: String) : SearchHit("ar:$name")
    class Album(val folder: String, val tracks: List<MediaItem>) : SearchHit("al:$folder")
    class Song(val item: MediaItem) : SearchHit("so:${item.id}")
    class Pl(val p: Playlist) : SearchHit("pl:${p.id}")
}

class SearchMatches(
    val artists: List<String>,
    val albums: List<Map.Entry<String, List<MediaItem>>>,
    val songs: List<MediaItem>,
    val playlists: List<Playlist>,
    val top: List<SearchHit>,
) {
    val isEmpty get() = artists.isEmpty() && albums.isEmpty() && songs.isEmpty() && playlists.isEmpty()
}

/** Para buscar sin importar mayúsculas ni tildes ("beele" encuentra "Beéle"). */
fun plainText(s: String?): String =
    java.text.Normalizer.normalize(s ?: "", java.text.Normalizer.Form.NFD).replace(Regex("\\p{Mn}+"), "").lowercase()

/** 3 = igual, 2 = empieza igual, 1 = una palabra empieza igual, 0 = lo contiene, null = no coincide. */
private fun score(text: String?, q: String): Int? {
    val t = plainText(text)
    return when {
        t == q -> 3
        t.startsWith(q) -> 2
        t.contains(" $q") || t.contains("($q") -> 1
        t.contains(q) -> 0
        else -> null
    }
}

/** Lo que coincide: lo que empieza igual va antes que lo que solo lo contiene, como en Apple Music. */
fun searchMatches(library: Library, playlists: List<Playlist>, query: String): SearchMatches {
    val q = plainText(query.trim())
    fun best(main: String?, vararg others: String?): Int? = score(main, q) ?: if (others.any { score(it, q) != null }) -1 else null
    val ar = library.music.map { it.artistName() }.distinct().mapNotNull { n -> score(n, q)?.let { n to it } }
        .sortedWith(compareByDescending<Pair<String, Int>> { it.second }.thenBy { it.first.lowercase() })
    val al = library.albums.entries.mapNotNull { e -> best(albumTitle(e.key, e.value), e.value.first().artistName())?.let { e to it } }
        .sortedWith(compareByDescending<Pair<Map.Entry<String, List<MediaItem>>, Int>> { it.second }.thenByDescending { it.first.value.first().year ?: 0 })
    val so = library.music.mapNotNull { s -> best(s.title, s.artistName(), s.album)?.let { s to it } }
        .sortedWith(compareByDescending<Pair<MediaItem, Int>> { it.second }.thenBy { it.first.title.lowercase() })
    val pl = playlists.distinctBy { it.id }.mapNotNull { p -> score(p.name, q)?.let { p to it } }.sortedByDescending { it.second }

    // Mejores resultados: lo que más se parece primero; a igual parecido, artista, álbum, canción, playlist.
    val mix = ar.take(3).map { Triple<SearchHit, Int, Int>(SearchHit.Artist(it.first), it.second, 0) } +
        al.take(4).map { Triple<SearchHit, Int, Int>(SearchHit.Album(it.first.key, it.first.value), it.second, 1) } +
        so.take(8).map { Triple<SearchHit, Int, Int>(SearchHit.Song(it.first), it.second, 2) } +
        pl.take(3).map { Triple<SearchHit, Int, Int>(SearchHit.Pl(it.first), it.second, 3) }
    val top = mix.sortedWith(compareByDescending<Triple<SearchHit, Int, Int>> { it.second }.thenBy { it.third }).take(16).map { it.first }
    return SearchMatches(ar.take(50).map { it.first }, al.take(80).map { it.first }, so.take(200).map { it.first }, pl.map { it.first }, top)
}

/**
 * Lo que se ve al escribir en un buscador de Música: «TicoVibes | Mi biblioteca», filtros y resultados.
 * [startMine]: en las secciones (Artistas, Álbumes…) empieza en Mi biblioteca; en Música, en TicoVibes.
 */
@Composable
fun MusicSearchArea(library: Library, myLib: Library, api: Api, nav: Nav, q: String, startMine: Boolean) {
    if (library.catalogOnly) { RemoteMusicSearch(library, api, nav, q, startMine) { }; return }
    var mine by rememberSaveable { mutableStateOf(startMine) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(horizontal = 6.dp, vertical = 4.dp)) {
            UnderlineTab("TicoVibes", !mine) { mine = false }
            UnderlineTab("Mi biblioteca", mine) { mine = true }
        }
        MusicSearchResults(if (mine) myLib else library, api, nav, q)
    }
}

/** Filtros del buscador: rectángulos con esquinas suaves (sin forma de pastilla). */
@Composable
internal fun SearchKindRow(kinds: List<SearchKind>, shown: SearchKind, onPick: (SearchKind) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 6.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        kinds.forEach { k ->
            val on = k == shown
            Box(Modifier.clip(RoundedCornerShape(8.dp)).background(if (on) CR.Rojo else CR.AzulPanel)
                .tvFocusable(RoundedCornerShape(8.dp), grow = 1.04f) { onPick(k) }
                .padding(horizontal = 12.dp, vertical = 7.dp)) {
                Text(k.label, color = if (on) CR.OnAcento else CR.Blanco, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
fun MusicSearchResults(library: Library, api: Api, nav: Nav, q: String) {
    val pls = MyMusic.playlists + MyMusic.shared
    val m = remember(library, q, pls) { searchMatches(library, pls, q) }
    var kind by rememberSaveable { mutableStateOf(SearchKind.Top) }
    val kinds = SearchKind.entries.filter {
        when (it) {
            SearchKind.Top -> true
            SearchKind.Artistas -> m.artists.isNotEmpty()
            SearchKind.Albumes -> m.albums.isNotEmpty()
            SearchKind.Canciones -> m.songs.isNotEmpty()
            SearchKind.Playlists -> m.playlists.isNotEmpty()
        }
    }
    val shown = if (kind in kinds) kind else SearchKind.Top
    val hits: List<SearchHit> = when (shown) {
        SearchKind.Top -> m.top
        SearchKind.Artistas -> m.artists.map { SearchHit.Artist(it) }
        SearchKind.Albumes -> m.albums.map { SearchHit.Album(it.key, it.value) }
        SearchKind.Canciones -> m.songs.map { SearchHit.Song(it) }
        SearchKind.Playlists -> m.playlists.map { SearchHit.Pl(it) }
    }
    if (m.isEmpty) {
        Text("Nada coincide con “${q.trim()}”.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            SearchKindRow(kinds, shown) { kind = it }
        }
        items(hits, key = { it.key }) { hit -> SearchHitRow(hit, shown == SearchKind.Top, m.songs, library, api, nav) }
    }
}

/** Una fila de resultado: carátula (redonda si es artista), nombre, qué es y el botón ⋮. */
@Composable
fun SearchHitRow(hit: SearchHit, showKind: Boolean, songs: List<MediaItem>, library: Library, api: Api, nav: Nav) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val withSongs = rememberWithSongs(api, library)
    val open: () -> Unit = {
        when (hit) {
            is SearchHit.Artist -> nav.openArtist(hit.name)
            is SearchHit.Album -> nav.openAlbum(hit.folder)
            is SearchHit.Pl -> nav.openPlaylist(hit.p.id)
            is SearchHit.Song -> {
                val list = if (songs.any { it.id == hit.item.id }) songs else listOf(hit.item)
                nav.play(list, list.indexOfFirst { it.id == hit.item.id }.coerceAtLeast(0), false)
            }
        }
    }
    val title = when (hit) {
        is SearchHit.Artist -> hit.name
        is SearchHit.Album -> albumTitle(hit.folder, hit.tracks)
        is SearchHit.Song -> hit.item.title
        is SearchHit.Pl -> hit.p.name
    }
    val sub = when (hit) {
        is SearchHit.Artist -> listOf("Artista")
        is SearchHit.Album -> listOf(if (showKind) "Álbum" else null, hit.tracks.first().artistName(),
            if (showKind) null else hit.tracks.first().year?.toString())
        is SearchHit.Song -> listOf(if (showKind) "Canción" else null, hit.item.artistName())
        is SearchHit.Pl -> listOf(if (showKind) "Playlist" else null, hit.p.ownerName?.let { "De $it" }, songCount(if (library.catalogOnly) hit.p.songs.size else library.songsOf(hit.p).size))
    }.filterNotNull().joinToString(" · ")
    val atmos = when (hit) { is SearchHit.Album -> hit.tracks.any { it.atmos }; is SearchHit.Song -> hit.item.atmos; else -> false }
    Column {
        Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = open)
            .padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            when (hit) {
                is SearchHit.Artist -> {
                    val first = library.music.firstOrNull { it.artistName() == hit.name }
                    if (first != null) Poster(hit.name, api.posterUrl(first), api, Modifier.size(56.dp).clip(CircleShape), Icons.Filled.Person)
                    else Box(Modifier.size(56.dp).clip(CircleShape).background(colorFor(hit.name)), Alignment.Center) {
                        Text(hit.name.take(1).uppercase(), fontWeight = FontWeight.Bold)
                    }
                }
                is SearchHit.Album -> Poster(title, api.posterUrl(hit.tracks.first()), api, Modifier.size(56.dp).clip(RoundedCornerShape(6.dp)), Icons.Filled.Album)
                is SearchHit.Song -> Poster(hit.item.album ?: hit.item.folder, api.posterUrl(hit.item), api, Modifier.size(56.dp).clip(RoundedCornerShape(6.dp)), Icons.Filled.MusicNote)
                is SearchHit.Pl -> PlaylistCover(hit.p, library, api, 56.dp)
            }
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (atmos) { AtmosBadge(); Spacer(Modifier.width(6.dp)) }
                    Text(sub, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            when (hit) {
                is SearchHit.Artist -> Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2)
                is SearchHit.Song -> { DownloadIcon(hit.item, nav); MoreMenuButton(songActions(ctx, hit.item, nav, scope)) }
                is SearchHit.Album -> MoreMenuButton(albumActions(ctx, hit.folder, hit.tracks, nav, scope))
                is SearchHit.Pl -> MoreMenuButton(playlistActions(ctx, hit.p.songs, library.songsOf(hit.p), withSongs, nav))
            }
        }
        HorizontalDivider(Modifier.padding(start = 78.dp), color = CR.AzulPanel)
    }
}

// MARK: Menús ⋮ (los mismos de Apple Music). Un null en la lista es una raya separadora.

/** Botón ⋮ con su menú. */
@Composable
fun MoreMenuButton(actions: List<SongAction?>) {
    var open by remember { mutableStateOf(false) }
    Box {
        Box(Modifier.tvFocusable(RoundedCornerShape(6.dp)) { open = true }.padding(8.dp)) {
            Icon(Icons.Filled.MoreVert, "Más opciones", tint = CR.Texto2, modifier = Modifier.size(22.dp))
        }
        DropdownMenu(open, { open = false }, Modifier.background(CR.AzulPanel)) {
            actions.forEachIndexed { i, a ->
                if (a == null) { if (i > 0 && i < actions.size - 1) HorizontalDivider(color = CR.Texto2.copy(alpha = 0.3f)) }
                else DropdownMenuItem(text = { Text(a.label) }, leadingIcon = { Icon(a.icon, null) }, onClick = { open = false; a.run() })
            }
        }
    }
}

private fun share(ctx: Context, vararg parts: String) {
    val text = parts.joinToString(" — ") + " · en TicoVibes"
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    ctx.startActivity(Intent.createChooser(send, "Compartir").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

private fun changeMine(ctx: Context, scope: CoroutineScope, add: List<String>, remove: List<String>) {
    scope.launch {
        val ok = MyMusic.change(Prefs(ctx).api(), add, remove)
        val msg = when { !ok -> "No se pudo cambiar su biblioteca"; add.isNotEmpty() -> "Agregado a su biblioteca"; else -> "Quitado de su biblioteca" }
        Toast.makeText(ctx, msg, Toast.LENGTH_SHORT).show()
    }
}

private fun pendingDownloads(items: List<MediaItem>) =
    items.filter { t -> cr.ticovibes.app.Downloads.list.none { it.id == t.id && it.state != "error" } }

/** «Ir al álbum»: con el arranque liviano el álbum se abre por su id del catálogo, que da el servidor. */
private fun openAlbumOf(ctx: Context, t: MediaItem, nav: Nav, scope: CoroutineScope) {
    val lib = cr.ticovibes.app.RemoteControl.library
    if (lib?.catalogOnly != true) { nav.openAlbum(t.folder); return }
    t.catalogAlbum?.let { nav.openAlbum(it); return }
    scope.launchOrSay(ctx) { Prefs(ctx).api().catalogDetails(listOf(t.id)).firstOrNull()?.catalogAlbum?.let { nav.openAlbum(it) } }
}

/** Menú de una canción. «Ir al álbum» e «Ir al artista» salen solo donde se puede abrir otra pantalla. */
fun songActions(ctx: Context, t: MediaItem, nav: Nav?, scope: CoroutineScope): List<SongAction?> {
    val inMine = t.id in MyMusic.songs
    val dl = if (nav != null && !Device.isTv) pendingDownloads(listOf(t)) else emptyList()
    return listOfNotNull(
        if (inMine) SongAction("Quitar de mi biblioteca", Icons.Filled.RemoveCircleOutline) { changeMine(ctx, scope, emptyList(), listOf(t.id)) }
        else SongAction("Agregar a mi biblioteca", Icons.Filled.Add) { changeMine(ctx, scope, listOf(t.id), emptyList()) },
        if (dl.isNotEmpty()) SongAction("Descargar", Icons.Filled.Download) { nav?.download(dl) } else null,
        SongAction("Agregar a una playlist…", Icons.Filled.LibraryAdd) { MyMusic.pick = listOf(t.id) },
    ) + listOf(
        null,
        SongAction("Reproducir después", Icons.AutoMirrored.Filled.QueueMusic) { MusicService.playNext(ctx, t) },
        SongAction("Reproducir al final", Icons.AutoMirrored.Filled.PlaylistPlay) { MusicService.addToQueue(ctx, t) },
        null,
    ) + listOfNotNull(
        nav?.let { n -> SongAction("Ir al álbum", Icons.Filled.Album) { openAlbumOf(ctx, t, n, scope) } },
        nav?.let { n -> SongAction("Ir al artista", Icons.Filled.Person) { n.openArtist(t.artistName()) } },
        SongAction("Crear estación", Icons.Filled.Radio) { startStation(ctx, t, nav, scope) },
        // Por cómo suena (IaUi.kt): las parecidas, una radio que va cambiando poco a poco y el camino hasta otra canción.
        // Abren SoundDialog, que necesita poder abrir el reproductor (nav).
        nav?.let { SongAction("Canciones parecidas", Icons.Filled.GraphicEq) { Ia.sound = SoundPick("parecidas", t) } },
        nav?.let { SongAction("Radio de esta canción", Icons.Filled.Waves) { Ia.sound = SoundPick("radio", t) } },
        nav?.let { SongAction("Camino hacia otra canción…", Icons.Filled.Timeline) { Ia.sound = SoundPick("camino", t) } },
        SongAction("Compartir canción", Icons.Filled.Share) { share(ctx, t.title, t.artistName()) },
    )
}

/** Menú de un álbum. */
fun albumActions(ctx: Context, folder: String, tracks: List<MediaItem>, nav: Nav, scope: CoroutineScope): List<SongAction?> {
    val ids = tracks.map { it.id }
    val inMine = ids.isNotEmpty() && ids.all { it in MyMusic.songs }
    val dl = if (!Device.isTv) pendingDownloads(tracks) else emptyList()
    val artist = tracks.first().artistName()
    return listOf<SongAction?>(
        SongAction("Reproducir", Icons.Filled.PlayArrow) { nav.play(tracks, 0, false) },
        SongAction("Aleatorio", Icons.Filled.Shuffle) { nav.play(tracks.shuffled(), 0, false) },
        null,
    ) + listOfNotNull(
        if (inMine) SongAction("Quitar de mi biblioteca", Icons.Filled.RemoveCircleOutline) { changeMine(ctx, scope, emptyList(), ids) }
        else SongAction("Agregar a mi biblioteca", Icons.Filled.Add) { changeMine(ctx, scope, ids, emptyList()) },
        if (dl.isNotEmpty()) SongAction("Descargar álbum", Icons.Filled.Download) { nav.download(dl) } else null,
        SongAction("Agregar a una playlist…", Icons.Filled.LibraryAdd) { MyMusic.pick = ids },
    ) + listOf(
        null,
        SongAction("Reproducir después", Icons.AutoMirrored.Filled.QueueMusic) { MusicService.playNext(ctx, tracks) },
        SongAction("Reproducir al final", Icons.AutoMirrored.Filled.PlaylistPlay) { MusicService.addToQueue(ctx, tracks) },
        null,
        SongAction("Ir al artista", Icons.Filled.Person) { nav.openArtist(artist) },
        SongAction("Compartir álbum", Icons.Filled.Share) { share(ctx, albumTitle(folder, tracks), artist) },
    )
}

/** Menú de una playlist. */
fun playlistActions(ctx: Context, ids: List<String>, known: List<MediaItem>, withSongs: (List<String>, (List<MediaItem>) -> Unit) -> Unit, nav: Nav): List<SongAction?> {
    // Con el arranque liviano puede faltar alguna: el botón sale igual y las pide al tocarlo.
    val canDownload = !Device.isTv && (known.size < ids.size || pendingDownloads(known).isNotEmpty())
    return listOf<SongAction?>(
        SongAction("Reproducir", Icons.Filled.PlayArrow) { withSongs(ids) { nav.play(it, 0, false) } },
        SongAction("Aleatorio", Icons.Filled.Shuffle) { withSongs(ids) { nav.play(it.shuffled(), 0, false) } },
        null,
    ) + listOfNotNull(
        if (canDownload) SongAction("Descargar", Icons.Filled.Download) { withSongs(ids) { nav.download(pendingDownloads(it)) } } else null,
        SongAction("Reproducir después", Icons.AutoMirrored.Filled.QueueMusic) { withSongs(ids) { MusicService.playNext(ctx, it) } },
        SongAction("Reproducir al final", Icons.AutoMirrored.Filled.PlaylistPlay) { withSongs(ids) { MusicService.addToQueue(ctx, it) } },
    )
}

/** «Crear estación»: suena la canción y detrás canciones parecidas de TicoVibes (las mismas del autoplay). */
private fun startStation(ctx: Context, t: MediaItem, nav: Nav?, scope: CoroutineScope) {
    scope.launch {
        val lib = cr.ticovibes.app.RemoteControl.library
        val ids = runCatching { Prefs(ctx).api().autoplay(listOf(t.id), listOf(t.id)) }.getOrNull().orEmpty()
        val more = runCatching { Prefs(ctx).api().songs(lib, ids) }.getOrNull().orEmpty().filter { it.id != t.id }
        val list = listOf(t) + more
        if (nav != null) nav.play(list, 0, false)
        else ctx.startActivity(cr.ticovibes.app.PlayerActivity.intent(ctx, list, 0, false).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}
