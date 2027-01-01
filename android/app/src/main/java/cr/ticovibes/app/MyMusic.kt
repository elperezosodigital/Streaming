package cr.ticovibes.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import cr.ticovibes.app.data.Api
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import cr.ticovibes.app.data.Playlist

/** Canciones que el usuario agregó a "Mi biblioteca". La comparten la app y la pantalla "Reproduciendo". */
object MyMusic {
    var songs by mutableStateOf<Set<String>>(emptySet())
    /** Ya se trajo del servidor para este usuario. */
    var loaded = false

    /** Playlists de este usuario (la que se tocó de último va primero). */
    var playlists by mutableStateOf<List<Playlist>>(emptyList())
    /** Playlists que otras personas comparten con la casa: cualquiera puede agregar canciones. */
    var shared by mutableStateOf<List<Playlist>>(emptyList())

    fun find(id: String): Playlist? = playlists.firstOrNull { it.id == id } ?: shared.firstOrNull { it.id == id }
    fun isMine(id: String) = playlists.any { it.id == id }

    /** Agregar o quitar canciones de "Mi biblioteca" (desde los menús ⋮). Devuelve false si el servidor no contestó. */
    suspend fun change(api: Api, add: List<String> = emptyList(), remove: List<String> = emptyList()): Boolean =
        runCatching { api.changeMyMusic(add, remove) }.onSuccess { songs = it }.isSuccess

    suspend fun reload(api: Api, valid: () -> Boolean = { true }) {
        try {
            val (mine, other) = api.allPlaylists()
            currentCoroutineContext().ensureActive()
            if (!valid()) return
            playlists = mine
            shared = other
            TicoApp.context?.let { Widgets.publishFavorites(it) }
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { }
    }
    /** Canciones esperando que se elija a qué playlist van (abre "Agregar a una playlist"). */
    var pick by mutableStateOf<List<String>?>(null)

    // Lo que se agrega a una playlist también entra a "Mi biblioteca" (lo hace el servidor; aquí se recarga).
    suspend fun createPlaylist(api: Api, name: String, add: List<String> = emptyList()): Playlist? {
        val p = runCatching { api.createPlaylist(name, add) }.getOrNull() ?: return null
        playlists = listOf(p) + playlists.filter { it.id != p.id }
        if (add.isNotEmpty()) runCatching { songs = api.myMusic() }
        return p
    }

    suspend fun changePlaylist(api: Api, id: String, name: String? = null, add: List<String> = emptyList(),
                               remove: List<String> = emptyList(), order: List<String>? = null, share: Boolean? = null): Boolean {
        val mine = isMine(id)
        // Se ve al instante; si el servidor no contesta, se vuelve a lo que tiene él.
        val edit = { list: List<Playlist> -> list.map { p ->
            if (p.id != id) p
            else {
                val l = (order ?: p.songs).filter { it !in remove }.toMutableList()
                add.forEach { if (it !in l) l.add(it) }
                p.copy(name = name ?: p.name, songs = l, shared = share ?: p.shared)
            }
        } }
        if (mine) playlists = edit(playlists) else shared = edit(shared)
        val r = runCatching { api.changePlaylist(id, if (mine) name else null, add, remove, order, if (mine) share else null) }
        r.onSuccess { p ->
            if (mine) playlists = listOf(p) + playlists.filter { it.id != p.id }
            else shared = shared.map { if (it.id == p.id) p else it }
            if (add.isNotEmpty()) runCatching { songs = api.myMusic() }
        }.onFailure { reload(api) }
        return r.isSuccess
    }

    suspend fun deletePlaylist(api: Api, id: String) {
        playlists = playlists.filter { it.id != id }
        runCatching { api.deletePlaylist(id) }
    }
}
