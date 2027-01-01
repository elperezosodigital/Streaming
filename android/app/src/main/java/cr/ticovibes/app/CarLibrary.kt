package cr.ticovibes.app

import cr.ticovibes.app.data.startLibrary
import cr.ticovibes.app.data.songs
import cr.ticovibes.app.data.resolve
import cr.ticovibes.app.data.catalogTracks
import cr.ticovibes.app.data.catalogSongs
import cr.ticovibes.app.data.catalogPage
import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.ui.albumTitle
import cr.ticovibes.app.ui.artistName
import cr.ticovibes.app.ui.radioMediaItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.IOException

/**
 * Lo que se ve en Android Auto (la pantalla del carro): Para ti, Playlists, Álbumes, Radio y Lo último.
 * Funciona aunque la app esté cerrada: si la biblioteca no está cargada, el servicio la pide al servidor.
 * Al tocar una canción suena toda la lista (playlist, álbum o mezcla) desde ahí.
 */
@OptIn(UnstableApi::class)
class CarLibrary(private val app: Context) : MediaLibrarySession.Callback {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var lib: Library? = null
    private var mixes: List<Api.Mix> = emptyList()

    private val api get() = Prefs(app).api()

    private suspend fun library(): Library {
        RemoteControl.library?.let { lib = it; return it }
        lib?.let { return it }
        return api.startLibrary().also { lib = it; if (RemoteControl.library == null) RemoteControl.library = it }
    }

    private fun <T> future(block: suspend () -> T): ListenableFuture<T> {
        val f = SettableFuture.create<T>()
        scope.launch { runCatching { block() }.onSuccess { f.set(it) }.onFailure { f.setException(it) } }
        return f
    }

    private fun folder(id: String, title: String, sub: String? = null, art: String? = null, type: Int = MediaMetadata.MEDIA_TYPE_FOLDER_MIXED) =
        MediaItem.Builder().setMediaId(id).setMediaMetadata(
            MediaMetadata.Builder().setTitle(title).setSubtitle(sub).setIsBrowsable(true).setIsPlayable(false).setMediaType(type)
                .apply { art?.let { setArtworkUri(Uri.parse(api.withToken(it))) } }.build(),
        ).build()

    /** Canción dentro de una lista: el id lleva la lista para que al tocarla suene la lista entera. */
    private fun song(parent: String, s: cr.ticovibes.app.data.MediaItem): MediaItem {
        val m = PlayerActivity.musicItem(app, s)
        return m.buildUpon().setMediaId("$parent|${s.id}").setMediaMetadata(
            m.mediaMetadata.buildUpon().setTitle(s.title).setArtist(s.artistName()).setAlbumTitle(s.album)
                .setIsBrowsable(false).setIsPlayable(true).setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                .apply { api.posterUrl(s)?.let { setArtworkUri(Uri.parse(api.withToken(it))) } }.build(),
        ).build()
    }

    override fun onGetLibraryRoot(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, params: LibraryParams?) =
        Futures.immediateFuture(LibraryResult.ofItem(folder(ROOT, "TicoVibes"), params))

    override fun onGetItem(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, mediaId: String) =
        future { LibraryResult.ofItem(children(mediaId.substringBefore('|')).firstOrNull { it.mediaId == mediaId } ?: folder(mediaId, mediaId), null) }

    override fun onGetChildren(
        session: MediaLibrarySession, browser: MediaSession.ControllerInfo, parentId: String, page: Int, pageSize: Int, params: LibraryParams?,
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = future {
        val all = children(parentId)
        val from = (page * pageSize).coerceAtMost(all.size)
        LibraryResult.ofItemList(all.subList(from, (from + pageSize).coerceAtMost(all.size)), params)
    }

    /** Sin señal en el carro queda lo descargado en el celular (igual que en CarPlay). Un 401 o un error del servidor no cuenta. */
    private suspend fun <T> orDownloads(online: suspend (Library) -> T, offline: (Library) -> T): T =
        try { online(library()) } catch (_: IOException) { offline(downloads()) }

    private fun downloads(): Library {
        Downloads.init(app) // con la app cerrada, el carro arranca solo este servicio
        return Downloads.offlineLibrary(Prefs(app).userId)
    }

    private suspend fun songsOf(parent: String): List<cr.ticovibes.app.data.MediaItem> = orDownloads({ songsOf(parent, it) }) { l ->
        when {
            parent.startsWith("mix:") -> mixes.firstOrNull { it.id == parent.removePrefix("mix:") }?.songs.orEmpty().mapNotNull { l.byId(it) }
            parent.startsWith("pl:") -> MyMusic.find(parent.removePrefix("pl:"))?.songs.orEmpty().mapNotNull { l.byId(it) }
            parent.startsWith("album:") -> l.albums[parent.removePrefix("album:")].orEmpty()
            parent == RECENT -> l.music
            else -> emptyList()
        }.filter { it.isAudio }
    }

    private suspend fun songsOf(parent: String, l: Library): List<cr.ticovibes.app.data.MediaItem> {
        // Carpeta que se abrió sin señal (su id es la ruta del álbum, no el del catálogo por páginas).
        if (l.catalogOnly && parent.startsWith("album:") && !parent.startsWith("album:album_"))
            return downloads().albums[parent.removePrefix("album:")].orEmpty()
        return when {
            parent.startsWith("mix:") -> mixes.firstOrNull { it.id == parent.removePrefix("mix:") }?.songs.orEmpty().let { api.songs(l, it) }
            parent.startsWith("pl:") -> {
                if (MyMusic.playlists.isEmpty() && MyMusic.shared.isEmpty()) MyMusic.reload(api)
                MyMusic.find(parent.removePrefix("pl:"))?.songs.orEmpty().let { api.songs(l, it) }
            }
            parent.startsWith("album:album_") -> api.catalogTracks(parent.removePrefix("album:"))
            parent.startsWith("album:") -> l.albums[parent.removePrefix("album:")].orEmpty()
            parent == RECENT && l.catalogOnly -> api.catalogSongs("music", 100, sort = "recent")
            parent == RECENT -> l.music.sortedByDescending { it.mtime }.take(100)
            parent.startsWith(SEARCH) -> searchSongs(parent.removePrefix(SEARCH))
            else -> emptyList()
        }.filter { it.isAudio }
    }

    /** Los álbumes de Mi biblioteca; si no tiene, todos. Con tope: una lista más larga no se usa manejando. */
    private suspend fun albumRows(): List<org.json.JSONObject> {
        for (mine in listOf(true, false)) {
            val out = mutableListOf<org.json.JSONObject>()
            var offset = 0
            var snapshot: String? = null
            while (out.size < 1200) {
                val p = api.catalogPage("albums", offset, snapshot, limit = 120, mine = mine)
                out += p.rows
                offset = p.nextOffset ?: break
                snapshot = p.snapshot
            }
            if (out.isNotEmpty()) return out
        }
        return emptyList()
    }

    private fun albumFolders(albums: Collection<Map.Entry<String, List<cr.ticovibes.app.data.MediaItem>>>) =
        albums.sortedBy { albumTitle(it.key, it.value).lowercase() }
            .map { (f, t) -> folder("album:$f", albumTitle(f, t), t.first().artistName(), api.posterUrl(t.first()), MediaMetadata.MEDIA_TYPE_ALBUM) }

    private val rootFolders get() = listOf(
        folder(MIXES, "Para ti", type = MediaMetadata.MEDIA_TYPE_FOLDER_PLAYLISTS),
        folder(PLAYLISTS, "Playlists", type = MediaMetadata.MEDIA_TYPE_FOLDER_PLAYLISTS),
        folder(ALBUMS, "Álbumes", type = MediaMetadata.MEDIA_TYPE_FOLDER_ALBUMS),
        folder(RADIO, "Radio", type = MediaMetadata.MEDIA_TYPE_FOLDER_RADIO_STATIONS),
    )

    private suspend fun children(parentId: String): List<MediaItem> = when (parentId) {
        ROOT -> rootFolders
        MIXES, PLAYLISTS, ALBUMS -> orDownloads({ children(parentId, it) }) { l ->
            when (parentId) {
                ALBUMS -> albumFolders(l.albums.entries)
                PLAYLISTS -> (MyMusic.playlists + MyMusic.shared).filter { p -> p.songs.any { l.byId(it) != null } }.map { p ->
                    folder("pl:" + p.id, p.name, p.ownerName?.let { "De $it" }, type = MediaMetadata.MEDIA_TYPE_PLAYLIST)
                }
                else -> emptyList()
            }
        }
        RADIO -> {
            val mine = runCatching { api.myRadio() }.getOrNull()
            (mine?.favorites.orEmpty() + mine?.recent.orEmpty()).distinctBy { it.id }
                .ifEmpty { runCatching { api.radio() }.getOrDefault(emptyList()) }
                .map { radioMediaItem(api, it) }
        }
        else -> songsOf(parentId).map { song(parentId, it) }
    }

    private suspend fun children(parentId: String, l: Library): List<MediaItem> {
        return when {
            parentId == MIXES -> {
                mixes = runCatching { api.mixes() }.getOrDefault(mixes)
                runCatching { api.resolve(l, mixes.mapNotNull { it.cover.firstOrNull() }) } // sin la carátula la lista igual sirve
                listOf(folder(RECENT, "Agregado recientemente")) +
                    mixes.map { m -> folder("mix:" + m.id, m.name, m.subtitle, m.cover.firstOrNull()?.let { l.byId(it) }?.let { api.posterUrl(it) }, MediaMetadata.MEDIA_TYPE_PLAYLIST) }
            }
            parentId == PLAYLISTS -> {
                MyMusic.reload(api)
                runCatching { api.resolve(l, (MyMusic.playlists + MyMusic.shared).mapNotNull { it.songs.firstOrNull() }) }
                (MyMusic.playlists + MyMusic.shared).map { p ->
                    val first = p.songs.firstNotNullOfOrNull { l.byId(it) }
                    folder("pl:" + p.id, p.name, p.ownerName?.let { "De $it" }, first?.let { api.posterUrl(it) }, MediaMetadata.MEDIA_TYPE_PLAYLIST)
                }
            }
            parentId == ALBUMS && l.catalogOnly -> albumRows().map { a ->
                folder("album:" + a.getString("id"), a.getString("title"), a.optString("artist"), api.absolute("/art/" + a.getString("coverId")), MediaMetadata.MEDIA_TYPE_ALBUM)
            }
            parentId == ALBUMS -> {
                // Primero los de Mi biblioteca; si no tiene, todos.
                val mine = MyMusic.songs.ifEmpty { runCatching { api.myMusic() }.getOrDefault(emptySet()).also { MyMusic.songs = it } }
                albumFolders(l.albums.filter { (_, t) -> mine.isEmpty() || t.any { it.id in mine } }.entries)
            }
            else -> emptyList()
        }
    }

    // Play en los audífonos (o en el carro) sin nada en la fila: vuelve la última música donde iba.
    override fun onPlaybackResumption(
        mediaSession: MediaSession, controller: MediaSession.ControllerInfo,
    ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
        MusicService.refreshAuth(app)
        val last = LastQueue.load(app) ?: return Futures.immediateFailedFuture(IllegalStateException("Sin música guardada"))
        return Futures.immediateFuture(last)
    }

    /** Al tocar una canción en el carro suena su lista entera desde ahí (o la emisora). */
    override fun onSetMediaItems(
        mediaSession: MediaSession, controller: MediaSession.ControllerInfo, mediaItems: MutableList<MediaItem>, startIndex: Int, startPositionMs: Long,
    ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> = future {
        val one = mediaItems.singleOrNull()
        val id = one?.mediaId.orEmpty()
        if (one != null && '|' in id) {
            val parent = id.substringBefore('|')
            val songs = songsOf(parent)
            val i = songs.indexOfFirst { it.id == id.substringAfter('|') }.coerceAtLeast(0)
            MusicService.endlessPool = null
            MediaSession.MediaItemsWithStartPosition(songs.map { PlayerActivity.musicItem(app, it) }, i, 0L)
        } else if (one != null && id.startsWith("radio:")) {
            val stations = children(RADIO)
            val i = stations.indexOfFirst { it.mediaId == id }.coerceAtLeast(0)
            MediaSession.MediaItemsWithStartPosition(stations, i, 0L)
        } else {
            MediaSession.MediaItemsWithStartPosition(resolve(mediaItems), startIndex, startPositionMs)
        }
    }

    override fun onAddMediaItems(mediaSession: MediaSession, controller: MediaSession.ControllerInfo, mediaItems: MutableList<MediaItem>) =
        future { resolve(mediaItems) }

    /** Los que llegan sin dirección (solo el id) se arman con la biblioteca. */
    private suspend fun resolve(items: List<MediaItem>): List<MediaItem> {
        val l = library()
        api.resolve(l, items.filter { it.localConfiguration == null }.map { it.mediaId.substringAfter('|') })
        return items.map { m ->
            if (m.localConfiguration != null) m
            else l.byId(m.mediaId.substringAfter('|'))?.let { PlayerActivity.musicItem(app, it) } ?: m
        }
    }

    // Búsqueda por voz en el carro ("Ok Google, pon Shakira en TicoVibes").
    override fun onSearch(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, query: String, params: LibraryParams?) =
        future {
            session.notifySearchResultChanged(browser, query, search(query).size, params)
            LibraryResult.ofVoid()
        }

    override fun onGetSearchResult(
        session: MediaLibrarySession, browser: MediaSession.ControllerInfo, query: String, page: Int, pageSize: Int, params: LibraryParams?,
    ) = future {
        val all = search(query)
        val from = (page * pageSize).coerceAtMost(all.size)
        LibraryResult.ofItemList(all.subList(from, (from + pageSize).coerceAtMost(all.size)), params)
    }

    private suspend fun searchSongs(q: String): List<cr.ticovibes.app.data.MediaItem> {
        val words = q.lowercase().split(' ').filter { it.isNotBlank() }
        if (words.isEmpty()) return emptyList()
        val l = library()
        if (l.catalogOnly) return searchRemote(l, q)
        return l.music.filter { s ->
            val text = "${s.title} ${s.artistName()} ${s.album ?: ""}".lowercase()
            words.all { it in text }
        }.take(50)
    }

    /** «Pon Shakira»: el servidor busca la frase en título, artista y álbum; si no hay nada, por la palabra más larga. */
    private suspend fun searchRemote(l: Library, q: String): List<cr.ticovibes.app.data.MediaItem> {
        val words = q.lowercase().split(' ').filter { it.isNotBlank() }
        val whole = api.catalogSongs("music", 50, q = q.trim())
        val songs = whole.ifEmpty {
            if (words.size < 2) emptyList()
            else api.catalogSongs("music", 600, q = words.maxBy { it.length }).filter { s ->
                val text = "${s.title} ${s.artistName()} ${s.album ?: ""}".lowercase()
                words.all { it in text }
            }.take(50)
        }
        l.memory?.remember(songs)
        return songs
    }

    private suspend fun search(q: String): List<MediaItem> = searchSongs(q).map { song(SEARCH + q, it) }

    companion object {
        const val ROOT = "root"
        const val MIXES = "mixes"
        const val PLAYLISTS = "playlists"
        const val ALBUMS = "albums"
        const val RADIO = "radio"
        const val RECENT = "recent"
        const val SEARCH = "search:"
    }
}
