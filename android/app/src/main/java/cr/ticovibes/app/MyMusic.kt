package cr.ticovibes.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Playlist

/** Canciones que el usuario agregó a "Mi biblioteca". La comparten la app y la pantalla "Reproduciendo". */
object MyMusic {
    var songs by mutableStateOf<Set<String>>(emptySet())
    /** Ya se trajo del servidor para este usuario. */
    var loaded = false

    /** Playlists de este usuario (la que se tocó de último va primero). */
    var playlists by mutableStateOf<List<Playlist>>(emptyList())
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
                               remove: List<String> = emptyList(), order: List<String>? = null): Boolean {
        // Se ve al instante; si el servidor no contesta, se vuelve a lo que tiene él.
        playlists = playlists.map { p ->
            if (p.id != id) p
            else {
                val list = (order ?: p.songs).filter { it !in remove }.toMutableList()
                add.forEach { if (it !in list) list.add(it) }
                p.copy(name = name ?: p.name, songs = list)
            }
        }
        val r = runCatching { api.changePlaylist(id, name, add, remove, order) }
        r.onSuccess { p ->
            playlists = listOf(p) + playlists.filter { it.id != p.id }
            if (add.isNotEmpty()) runCatching { songs = api.myMusic() }
        }.onFailure { runCatching { playlists = api.playlists() } }
        return r.isSuccess
    }

    suspend fun deletePlaylist(api: Api, id: String) {
        playlists = playlists.filter { it.id != id }
        runCatching { api.deletePlaylist(id) }
    }
}
