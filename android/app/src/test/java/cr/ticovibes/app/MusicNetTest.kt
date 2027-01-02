package cr.ticovibes.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MusicNetTest {
    @Test fun `un corte de red se reintenta por unos 10 minutos y luego se rinde`() {
        assertEquals(1000L, MusicNet.delayMs(1, null))
        assertEquals(5000L, MusicNet.delayMs(5, null))
        assertEquals(5000L, MusicNet.delayMs(MusicNet.MAX_TRIES, null))
        assertNull(MusicNet.delayMs(MusicNet.MAX_TRIES + 1, null))
        val total = (1..MusicNet.MAX_TRIES).sumOf { MusicNet.delayMs(it, null)!! }
        assertTrue(total in 9 * 60_000L..11 * 60_000L)
    }

    @Test fun `servidor reiniciandose se espera, cancion que no existe no`() {
        for (s in listOf(502, 503, 504, 522, 530, 429)) assertEquals("$s", 1000L, MusicNet.delayMs(1, s))
        for (s in listOf(401, 403, 404, 410, 415, 500)) assertNull("$s", MusicNet.delayMs(1, s))
        assertEquals(MusicNet.Kind.DENIED, MusicNet.kind(401))
        assertEquals(MusicNet.Kind.BROKEN, MusicNet.kind(500))
    }

    @Test fun `solo las canciones esperan, no la radio ni el karaoke`() {
        assertTrue(MusicNet.patient("http://s/stream/0123456789abcdef?direct=1"))
        assertFalse(MusicNet.patient("http://s/radio/0123456789ab"))
        assertFalse(MusicNet.patient("http://s/karaoke/0123456789abcdef/instrumental.m4a"))
    }

    @Test fun `tres minutos de FLAC de CD caben en un telefono normal`() {
        val cd = 1_411_000L / 8 * 180 // sin comprimir, el peor caso
        assertTrue(MusicNet.bufferBytes(256) >= cd)
        assertEquals(25 * 1024 * 1024, MusicNet.bufferBytes(128))
        assertEquals(13 * 1024 * 1024, MusicNet.bufferBytes(32))
    }
}
