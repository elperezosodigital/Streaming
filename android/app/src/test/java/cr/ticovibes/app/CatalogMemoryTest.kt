package cr.ticovibes.app

import cr.ticovibes.app.data.CatalogMemory
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.parseCatalogDetails
import cr.ticovibes.app.data.unresolved
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** El arranque liviano: lo que se pide por id, lo que se recuerda y su tope. */
class CatalogMemoryTest {
    private fun song(id: String) = MediaItem.fromJson(JSONObject().put("id", id).put("kind", "audio").put("category", "music").put("title", "Canción $id"))
    private fun episode(id: String, show: String, n: Int) = MediaItem.fromJson(JSONObject().put("id", id).put("kind", "video").put("category", "show")
        .put("title", "Episodio $n").put("showId", show).put("showName", "Serie").put("season", 1).put("episode", n))
    private fun movie(id: String, vararg versions: String) = JSONObject().put("id", id).put("kind", "video").put("category", "movie").put("title", "Peli $id")
        .apply { if (versions.isNotEmpty()) put("versions", JSONArray(versions.map { JSONObject().put("id", it).put("kind", "video").put("category", "movie").put("title", "Peli $it") })) }
    private fun home(memory: CatalogMemory? = CatalogMemory()) = Library.fromJson(JSONObject()
        .put("items", JSONArray().put(movie("m1")))
        .put("shows", JSONArray().put(JSONObject().put("id", "s1").put("name", "Serie").put("episodeCount", 2).put("mtime", 50))))
        .copy(catalogOnly = memory != null, memory = memory)

    @Test fun `solo pide lo que no conoce, una vez y con id valido`() {
        val lib = home()
        assertEquals(listOf("x"), lib.unresolved(listOf("m1", "x", "s1", "x", "no vale", "")))
        lib.memory!!.remember(listOf(song("x")), requested = listOf("x", "borrada"))
        assertEquals(emptyList<String>(), lib.unresolved(listOf("x", "borrada")))
        assertNotNull(lib.byId("x"))
        assertNull(lib.byId("borrada"))
        assertEquals("una biblioteca completa no pide nada", emptyList<String>(), home(null).unresolved(listOf("x")))
    }

    @Test fun `la memoria sobrevive a las copias de la biblioteca y avisa cada cambio`() {
        val lib = home()
        val copy = lib.copy(items = emptyList())
        val before = lib.revision
        copy.memory!!.remember(listOf(song("x")))
        assertTrue(lib.revision > before)
        assertNotNull(lib.byId("x"))
    }

    @Test fun `el resumen de una serie se completa con sus episodios en orden`() {
        val lib = home()
        assertTrue(lib.show("s1")!!.episodes.isEmpty())
        assertEquals(50L, lib.show("s1")!!.mtime)
        lib.memory!!.remember(lib.show("s1")!!.copy(episodes = listOf(episode("e1", "s1", 1), episode("e2", "s1", 2))))
        assertEquals(listOf("e1", "e2"), lib.show("s1")!!.episodes.map { it.id })
        assertEquals("s1", lib.byId("e2")!!.seriesKey)
    }

    @Test fun `tiene tope y suelta lo que menos se usa`() {
        val m = CatalogMemory(limit = 100, showLimit = 2)
        m.remember((1..100).map { song("a$it") })
        m.item("a1") // usada hace poco: se queda
        m.remember(listOf(song("nueva")))
        assertTrue(m.count <= 100)
        assertNotNull(m.item("a1"))
        assertNotNull(m.item("nueva"))
        assertNull(m.item("a2"))
        assertFalse("se puede volver a pedir", m.isSettled("a2"))
    }

    @Test fun `el id de otra version lleva al titulo principal`() {
        val (items, shows) = parseCatalogDetails(listOf("v4k", "s9"), JSONArray().put(movie("m2", "m2", "v4k"))
            .put(JSONObject().put("id", "s9").put("name", "Otra").put("episodeCount", 3)))
        assertEquals(3, shows.single().episodeCount)
        val lib = home()
        lib.memory!!.remember(items, shows, listOf("v4k", "s9"))
        assertEquals("m2", lib.byId("v4k")!!.id)
        assertEquals("Otra", lib.show("s9")!!.name)
        assertEquals(emptyList<String>(), lib.unresolved(listOf("v4k", "s9", "m2")))
    }

    @Test fun `una respuesta que no corresponde se rechaza`() {
        assertThrows(IllegalArgumentException::class.java) { parseCatalogDetails(listOf("a"), JSONArray().put(movie("b"))) }
        assertThrows(IllegalArgumentException::class.java) { parseCatalogDetails(listOf("a", "b"), JSONArray().put(movie("a")).put(movie("a"))) }
        assertThrows(IllegalArgumentException::class.java) { parseCatalogDetails(listOf("a"), JSONArray().put(movie("a")).put(movie("a"))) }
    }
}
