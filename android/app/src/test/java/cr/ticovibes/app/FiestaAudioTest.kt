package cr.ticovibes.app

import org.junit.Assert.*
import org.junit.Test
import java.nio.ByteBuffer
import java.util.Random
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/** La voz de la fiesta: paquetes, colchón contra el Wi-Fi malo, reloj y medición del retraso. */
class FiestaAudioTest {
    private val key = FiestaNet.key("0123456789abcdef")!!

    @Test fun paquetes() {
        assertNull(FiestaNet.key("corta"))
        val b = ByteBuffer.allocate(200)
        val n = FiestaNet.writeStatus(b, key, FiestaNet.Status(123, -5, 61_000_000, FiestaNet.PLAYING or FiestaNet.MEASURED, 243, "a000000000000001"))
        assertEquals(FiestaNet.STATUS_SIZE, n)
        assertEquals(FiestaNet.STATUS, FiestaNet.type(b.array(), n, key))
        assertEquals("otra llave", -1, FiestaNet.type(b.array(), n, FiestaNet.key("ffffffffffffffff")!!))
        val s = FiestaNet.readStatus(b.array(), n)!!
        assertEquals(listOf(123L, -5L, 61_000_000L), listOf(s.tvAt, s.phoneAt, s.guideUs))
        assertTrue(s.has(FiestaNet.PLAYING) && s.has(FiestaNet.MEASURED) && !s.has(FiestaNet.MEASURING))
        assertEquals(243, s.lagMs); assertEquals("a000000000000001", s.song)
        assertNull(FiestaNet.readStatus(b.array(), 20))
        assertTrue("cabe en un paquete de Wi-Fi", FiestaNet.VOICE_SIZE < 1400)
    }

    /**
     * 30 s de un tono por un Wi-Fi con [jitter] ms de variación y [loss] de paquetes perdidos; el celular graba un poquito más
     * rápido que lo que la tele toca. Devuelve (atraso promedio del colchón en ms, peor corte de la forma de onda, cortes).
     */
    private fun wifi(jitter: Double, loss: Double, drift: Double = 1.0002, slow: Boolean = false): Triple<Double, Double, Int> {
        val r = Random(7)
        val buf = VoiceBuffer().apply { setSlow(slow) }
        val w = 2 * PI * 440 / FiestaNet.RATE
        fun frame(seq: Int) = ShortArray(FiestaNet.FRAME) { (sin(w * (seq * 240 + it)) * 12000).toInt().toShort() }
        class P(val seq: Int, val at: Double, val cap: Double)
        val q = ArrayList<P>()
        for (s in 0 until 3000) {
            val cap = s * 10.0 / drift
            if (r.nextDouble() >= loss) q += P(s, cap + 10 + 3 + abs(r.nextGaussian()) * jitter, cap)
        }
        q.sortBy { it.at }
        var i = 0; var sum = 0.0; var cnt = 0; var worst = 0.0; var prev = 0f
        val out = FloatArray(480)
        for (k in 0 until 2990) {
            val now = k * 10.0
            while (i < q.size && q[i].at <= now) {
                val p = q[i++]
                buf.push(p.seq, frame(p.seq), 0, (p.cap * 1000).toLong() + 1)
                if (p.seq > 0) buf.push(p.seq - 1, frame(p.seq - 1), 0, ((p.cap - 10) * 1000).toLong() + 1)
            }
            val at = buf.pull(out)
            for (v in out) { if (k > 1000) worst = maxOf(worst, abs(v - prev).toDouble()); prev = v }
            if (at > 0 && k > 1500) { sum += now - at / 1000.0; cnt++ }
        }
        return Triple(sum / cnt, worst, buf.gaps)
    }

    @Test fun wifiBueno() {
        val (ms, jump, gaps) = wifi(1.0, 0.005)
        println("wifi bueno: $ms ms, salto $jump, cortes $gaps")
        assertTrue("$ms ms", ms < 40)
        assertTrue("sin chasquidos: $jump", jump < 0.06)
        assertTrue("$gaps cortes", gaps <= 4)
    }

    @Test fun wifiMalo() {
        val (ms, _, gaps) = wifi(8.0, 0.03)
        println("wifi malo: $ms ms, cortes $gaps")
        assertTrue("$ms ms", ms < 90)
        assertTrue("$gaps cortes", gaps < 20)
    }

    @Test fun colchonVuelveDespuesDeUnAtasco() {
        val buf = VoiceBuffer()
        val f = ShortArray(240) { 1000 }
        val out = FloatArray(480)
        var s = 0
        repeat(200) { buf.push(s, f, 0, s * 10_000L + 1); s++; buf.pull(out) }
        repeat(50) { buf.pull(out) } // medio segundo sin nada
        repeat(50) { buf.push(s, f, 0, s * 10_000L + 1); s++ } // y llega todo junto
        buf.push(s, f, 0, s * 10_000L + 1); s++
        val at = buf.pull(out)
        assertTrue("no se queda atrasado", s * 10_000L - at < 200_000)
        // Otro cantante: los números empiezan de cero.
        buf.reset(); assertEquals(0L, buf.pull(out))
        repeat(10) { buf.push(it, f, 0, 1); buf.pull(out) }
        assertTrue(out.any { it > 0.01f })
    }

    @Test fun reloj() {
        val r = Random(3)
        val c = ClockSync()
        val off = 987_654_321L
        var t = 0L
        repeat(60) {
            t += 100_000
            val go = 2000 + (r.nextDouble() * 9000).toLong(); val back = 2000 + (r.nextDouble() * 9000).toLong()
            c.add(t, t + go + off, t + go + off + 300, t + go + 300 + back)
        }
        assertTrue(c.ready)
        assertTrue("${c.offset - off} µs", abs(c.offset - off) < 2500)
    }

    /** Toda la medición: la tele toca los tonos, el parlante Bluetooth los atrasa, el cuarto mete eco y ruido, y se encuentra el retraso. */
    @Test fun medirElRetraso() {
        val r = Random(5)
        val rate = FiestaNet.RATE
        val tone = Chirp.make(rate)
        val voiceOut = 220.0; val path = 38.0
        val rec = FloatArray(rate * 4) { (r.nextGaussian() * 0.01).toFloat() }
        val starts = listOf(0.3, 1.3, 2.3).map { (it * rate).toInt() }
        for (s in starts) for (i in tone.indices) {
            val at = s + ((voiceOut + path) * rate / 1000).toInt() + i
            rec[at] += tone[i] * 0.08f
            rec[at + 700] += tone[i] * 0.05f // rebote en la pared
            rec[at + 1900] += tone[i] * 0.03f
        }
        val lags = starts.mapNotNull { s -> Chirp.find(rec, s, s + rate * 9 / 10, tone)?.let { (it - s) * 1000.0 / rate } }
        val lag = Chirp.agree(lags)!!
        assertEquals(voiceOut + path, lag, 1.0)
        // Solo ruido: no inventa un número.
        val noise = FloatArray(rate * 2) { (r.nextGaussian() * 0.05).toFloat() }
        assertNull(Chirp.find(noise, 0, rate, tone))
        assertNull(Chirp.agree(listOf(100.0, 400.0, 700.0)))
        // Y la cuenta de la guía: quien canta con ella sale en el parlante justo con la música.
        for (musicLate in listOf(0.0, 180.0)) {
            val d = Delays(voiceOut, musicLate)
            val player = 60_000.0
            val inEars = d.guide(player, path)                // lo que oye en los audífonos ahora
            val speakerThen = d.heard(player + d.lag(path))   // lo que suena en el parlante cuando sale esa voz
            assertEquals(inEars, speakerThen, 0.001)
        }
    }

    @Test fun bajarA24() {
        val d = Decimator(2)
        val x = ShortArray(4800) { (sin(2 * PI * 1000 * it / 48000) * 10000).toInt().toShort() }
        val out = ShortArray(2400)
        assertEquals(2400, d.run(x, 4800, out, 0))
        assertTrue(out.drop(200).maxOf { it.toInt() } in 9800..10200)
        val hi = ShortArray(4800) { (sin(2 * PI * 17000 * it / 48000) * 10000).toInt().toShort() } // se quita, no se convierte en otro sonido
        Decimator(2).run(hi, 4800, out, 0)
        assertTrue(out.drop(200).maxOf { abs(it.toInt()) } < 200)
    }

    @Test fun puerta() {
        val g = Gate()
        val quiet = { FloatArray(480) { (sin(it * 0.3) * 0.006).toFloat() } }
        var x = quiet(); repeat(100) { x = quiet(); g.run(x) }
        assertTrue("el parlante de fondo no pasa", x.all { abs(it) < 1e-4f })
        val loud = FloatArray(480) { (sin(it * 0.3) * 0.2).toFloat() }
        g.run(loud)
        assertTrue("la voz pasa de una vez", abs(loud.takeLast(100).max()) > 0.15f)
    }
}
