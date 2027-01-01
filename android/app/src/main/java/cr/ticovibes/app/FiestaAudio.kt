package cr.ticovibes.app

import java.nio.ByteBuffer
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

// La voz de la fiesta, del celular a la tele por el Wi-Fi de la casa, sin pasar por el servidor (UDP).
// Aquí está solo la cuenta (paquetes, colchón, reloj y medición del retraso), sin nada de Android, para poder
// probarla aparte (FiestaAudioTest). El iPhone manda los mismos paquetes: ios/TicoVibes/Core/FiestaMic.swift.
// Si se cambia el formato de un paquete, hay que cambiarlo en los dos.

/**
 * Paquetes (números en big-endian). Todos empiezan con «TV», el tipo, la versión y los 8 bytes de la llave de quien canta.
 *  0 HOLA    celular → tele: «¿me oye?». La tele contesta con un ESTADO.
 *  1 VOZ     celular → tele: número (4), hora del celular en que se grabó en µs (8), 10 ms de voz y los 10 ms anteriores
 *            (así un paquete perdido no se nota). Voz: 24 kHz, mono, 16 bits.
 *  2 ESTADO  tele → celular, 10 veces por segundo: hora de la tele (8), hora del celular (8) y punto de la canción que la guía
 *            debe llevar a esa hora (8), banderas (1), retraso de la voz en ms o -1 (2), canción (16 letras).
 *  3 RELOJ   celular → tele: hora de la tele que venía en el ESTADO (8), cuándo llegó (8) y cuándo se contesta (8).
 *  4 ORDEN   celular → tele: 1 = medir el retraso (1).
 */
object FiestaNet {
    const val RATE = 24000
    const val FRAME = 240 // 10 ms
    const val HEAD = 12
    const val HELLO = 0
    const val VOICE = 1
    const val STATUS = 2
    const val CLOCK = 3
    const val ORDER = 4
    const val VOICE_SIZE = HEAD + 12 + FRAME * 4
    const val STATUS_SIZE = HEAD + 24 + 1 + 2 + 16

    const val PLAYING = 1
    const val INSTRUMENTAL = 2
    const val MEASURED = 4
    const val MEASURING = 8
    /** Ya se conoce la diferencia entre los dos relojes: la guía se puede poner en su punto. */
    const val CLOCK_OK = 16
    const val FAILED = 32

    fun key(hex: String): ByteArray? =
        if (hex.length != 16 || hex.any { it !in '0'..'9' && it !in 'a'..'f' }) null
        else ByteArray(8) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    fun head(b: ByteBuffer, type: Int, key: ByteArray): ByteBuffer {
        b.clear()
        b.put('T'.code.toByte()).put('V'.code.toByte()).put(type.toByte()).put(1).put(key)
        return b
    }

    /** El tipo del paquete, o -1 si no es nuestro o la llave no es la de quien canta. */
    fun type(d: ByteArray, len: Int, key: ByteArray): Int {
        if (len < HEAD || d[0] != 'T'.code.toByte() || d[1] != 'V'.code.toByte() || d[3] != 1.toByte()) return -1
        for (i in 0 until 8) if (d[4 + i] != key[i]) return -1
        return d[2].toInt()
    }

    class Status(val tvAt: Long, val phoneAt: Long, val guideUs: Long, val flags: Int, val lagMs: Int, val song: String?) {
        fun has(f: Int) = flags and f != 0
    }

    fun writeStatus(b: ByteBuffer, key: ByteArray, s: Status): Int {
        head(b, STATUS, key).putLong(s.tvAt).putLong(s.phoneAt).putLong(s.guideUs).put(s.flags.toByte()).putShort(s.lagMs.toShort())
        val id = (s.song ?: "").toByteArray(Charsets.US_ASCII)
        for (i in 0 until 16) b.put(if (i < id.size) id[i] else 0)
        return b.position()
    }

    fun readStatus(d: ByteArray, len: Int): Status? {
        if (len < STATUS_SIZE) return null
        val b = ByteBuffer.wrap(d, HEAD, len - HEAD)
        val tv = b.long; val ph = b.long; val g = b.long; val f = b.get().toInt() and 0xff; val lag = b.short.toInt()
        val id = ByteArray(16); b.get(id)
        return Status(tv, ph, g, f, lag, if (id[0].toInt() == 0) null else String(id, Charsets.US_ASCII))
    }
}

/** De 48 kHz a 24 o 16 kHz con un filtro corto (menos de medio milisegundo de retraso). */
class Decimator(private val factor: Int) {
    private val taps = FloatArray(factor * 16 + 1).also { h ->
        val m = (h.size - 1) / 2.0
        val fc = 0.45 / factor
        var sum = 0.0
        val v = DoubleArray(h.size) { i ->
            val x = i - m
            val sinc = if (x == 0.0) 2 * fc else sin(2 * PI * fc * x) / (PI * x)
            (sinc * (0.54 - 0.46 * cos(2 * PI * i / (h.size - 1)))).also { sum += it }
        }
        for (i in h.indices) h[i] = (v[i] / sum).toFloat()
    }
    private val hist = FloatArray(taps.size)
    private var at = 0
    private var phase = 0

    /** Devuelve cuántas muestras escribió en [out] a partir de [outAt]. */
    fun run(input: ShortArray, n: Int, out: ShortArray, outAt: Int): Int {
        var w = outAt
        for (i in 0 until n) {
            hist[at] = input[i].toFloat()
            at = (at + 1) % hist.size
            if (++phase == factor) {
                phase = 0
                var acc = 0f
                var k = at
                for (t in taps) { acc += t * hist[k]; k++; if (k == hist.size) k = 0 }
                out[w++] = acc.toInt().coerceIn(-32768, 32767).toShort()
            }
        }
        return w - outAt
    }
}

/**
 * El colchón de la voz en la tele: recibe pedacitos de 10 ms y entrega audio seguido a 48 kHz con el menor atraso que
 * el Wi-Fi permita. Si la voz se va acumulando, la acelera un 0,6 % (no se oye); si se vacía, deja un poquito más de margen.
 */
class VoiceBuffer {
    private val n = 256
    private val frames = Array(n) { ShortArray(FiestaNet.FRAME) }
    private val seqs = IntArray(n) { -1 }
    private val captured = LongArray(n)
    private var newest = -1
    private var rd = 0.0          // por dónde va la lectura, en muestras de 24 kHz
    private var started = false
    private var target = 120      // margen mínimo que se busca (muestras): 5 ms
    private var floorNow = Int.MAX_VALUE
    private var pulls = 0
    private var clean = 0
    private var speed = 1.0
    private var fade = 0f
    private var last = 0f
    private var slow = false
    /** Veces que se quedó sin voz (para el registro). */
    var gaps = 0; private set

    /** Por el servidor (HTTP) la voz llega a saltos: hace falta un margen mucho mayor. */
    @Synchronized fun setSlow(on: Boolean) { if (slow != on) { slow = on; reset() } }

    @Synchronized fun reset() {
        seqs.fill(-1); newest = -1; started = false; fade = 0f; speed = 1.0
        target = if (slow) 3600 else 120
        floorNow = Int.MAX_VALUE; pulls = 0; clean = 0
    }

    /** [capturedAt]: hora de la tele (µs) en que se grabó, 0 = no se sabe. */
    @Synchronized fun push(seq: Int, pcm: ShortArray, from: Int, capturedAt: Long) {
        if (seq < 0) return
        if (newest >= 0 && (seq > newest + n / 2 || seq < newest - n / 2)) reset() // empezó de nuevo
        if (seq <= newest - n || (started && (seq + 1) * FiestaNet.FRAME < rd)) return // llegó tarde
        val i = seq % n
        if (seqs[i] == seq) { if (captured[i] == 0L) captured[i] = capturedAt; return }
        System.arraycopy(pcm, from, frames[i], 0, FiestaNet.FRAME)
        seqs[i] = seq
        captured[i] = capturedAt
        if (seq > newest) newest = seq
    }

    private fun sample(i: Long): Float {
        if (i < 0) return 0f
        val seq = (i / FiestaNet.FRAME).toInt()
        val off = (i % FiestaNet.FRAME).toInt()
        val k = seq % n
        if (seqs[k] == seq) return frames[k][off].toFloat()
        // Se perdió (y tampoco vino en el siguiente paquete): se repite el pedacito anterior, más bajito.
        if (seq > 0) { val p = (seq - 1) % n; if (seqs[p] == seq - 1) return frames[p][off] * 0.5f }
        return 0f
    }

    /**
     * Llena [out] (48 kHz, de -1 a 1). Devuelve la hora (µs de la tele) en que se grabó lo primero que entrega;
     * 0 = no se sabe o no hay voz.
     */
    @Synchronized fun pull(out: FloatArray): Long {
        val need = out.size / 2 + 8
        val end = (newest + 1L) * FiestaNet.FRAME
        if (!started) {
            if (newest < 0) { out.fill(0f); return 0 }
            val want = need + target
            val have = end - firstSeq() * FiestaNet.FRAME
            if (have < want) { out.fill(0f); return 0 }
            rd = (end - want).toDouble()
            started = true
        }
        var depth = (end - rd).toInt()
        if (depth > need + target + FiestaNet.RATE / 8) { // se atascó y llegó todo junto: se brinca lo viejo
            rd = (end - need - target).toDouble()
            depth = need + target
            fade = 0f
        }
        if (depth < need) { // no ha llegado: silencio suave, sin adelantar la lectura
            if (fade > 0f) { gaps++; target = min(target + 120, if (slow) 9600 else 1440) }
            for (i in out.indices) { last *= 0.97f; out[i] = last }
            fade = 0f; clean = 0; speed = 1.0; floorNow = Int.MAX_VALUE; pulls = 0
            if (!slow && depth < -FiestaNet.RATE) started = false
            return 0
        }
        val seq = (rd.toLong() / FiestaNet.FRAME).toInt()
        val at = if (seqs[seq % n] == seq && captured[seq % n] != 0L)
            captured[seq % n] + ((rd - seq.toLong() * FiestaNet.FRAME) * 1_000_000 / FiestaNet.RATE).toLong() else 0L
        val step = 0.5 * speed
        for (i in out.indices) {
            val p = rd + i * step
            val k = p.toLong()
            val f = (p - k).toFloat()
            val a = sample(k - 1); val b = sample(k); val c = sample(k + 1); val d = sample(k + 2)
            val v = b + 0.5f * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))
            if (fade < 1f) fade = min(1f, fade + 1f / 240)
            out[i] = v / 32768f * fade
        }
        last = out[out.size - 1]
        rd += out.size * step
        // Cada medio segundo: ¿cuánto sobró en el peor momento? Eso es atraso que se puede quitar.
        floorNow = min(floorNow, depth - need)
        if (++pulls >= 50) {
            speed = if (floorNow > target + 60) 1.006 else if (floorNow < target / 2) 0.996 else 1.0
            floorNow = Int.MAX_VALUE; pulls = 0
            if (++clean >= 40 && !slow && target > 120) { target -= 60; clean = 0 } // 20 s sin cortes
        }
        return at
    }

    private fun firstSeq(): Long {
        var s = newest
        while (s > 0 && newest - s < n - 1 && seqs[(s - 1) % n] == s - 1) s--
        return s.toLong()
    }
}

/** La diferencia entre el reloj del celular y el de la tele (celular − tele, µs), con la ida y vuelta más corta. */
class ClockSync {
    private val off = LongArray(40)
    private val rtt = LongArray(40)
    private var n = 0
    @Volatile var offset = 0L; private set
    @Volatile var ready = false; private set
    @Volatile var bestRtt = 0L; private set

    @Synchronized fun add(t1: Long, p2: Long, p3: Long, t4: Long) {
        val r = (t4 - t1) - (p3 - p2)
        if (r < 0 || r > 1_000_000) return
        off[n % off.size] = ((p2 - t1) + (p3 - t4)) / 2
        rtt[n % rtt.size] = r
        n++
        var b = 0
        for (i in 1 until min(n, off.size)) if (rtt[i] < rtt[b]) b = i
        offset = off[b]; bestRtt = rtt[b]
        ready = n >= 5
    }
    @Synchronized fun reset() { n = 0; ready = false }
}

/** Solo deja pasar la voz cuando alguien canta de cerca: así lo que el micrófono oye del parlante no da vueltas (eco, pitido). */
class Gate {
    private var floor = 0.004f
    private var hold = 0
    private var gain = 0f

    fun run(x: FloatArray) {
        var e = 0f
        for (v in x) e += v * v
        val rms = sqrt(e / x.size)
        floor = if (rms < floor) floor + (rms - floor) * 0.2f else min(floor * 1.003f + 1e-7f, 0.04f)
        if (rms > max(0.012f, floor * 2.5f)) hold = 30 else if (hold > 0) hold-- // 300 ms entre palabras
        val want = if (hold > 0) 1f else 0f
        val step = if (want > gain) 1f / 96 else 1f / 2400 // abre en 2 ms, cierra en 50
        for (i in x.indices) {
            gain = if (want > gain) min(want, gain + step) else max(want, gain - step)
            x[i] *= gain
        }
    }
}

/** El tono con que se mide el retraso: la tele lo toca, el micrófono del celular lo oye y se busca en lo que llegó. */
object Chirp {
    const val MS = 80

    fun make(rate: Int): FloatArray {
        val n = rate * MS / 1000
        val f0 = 1000.0; val f1 = 6000.0; val t = MS / 1000.0
        return FloatArray(n) { i ->
            val x = i.toDouble() / rate
            (sin(2 * PI * (f0 * x + (f1 - f0) * x * x / (2 * t))) * 0.5 * (1 - cos(2 * PI * i / (n - 1)))).toFloat()
        }
    }

    /** Busca el tono en [rec] empezando entre [from] y [to]. null = no se oyó claro. Todo a 24 kHz. */
    fun find(rec: FloatArray, from: Int, to: Int, tone: FloatArray): Int? {
        val m = tone.size
        val last = min(to, rec.size - m)
        if (from < 0 || last <= from) return null
        var eTone = 0.0
        for (v in tone) eTone += v * v
        var e = 0.0
        for (i in from until from + m) e += rec[i] * rec[i]
        var best = 0.0; var at = -1
        for (s in from..last) {
            var c = 0f
            for (i in 0 until m) c += rec[s + i] * tone[i]
            val score = if (e > 1e-7) abs(c) / sqrt(e * eTone) else 0.0
            if (score > best) { best = score; at = s }
            if (s + m < rec.size) e += rec[s + m] * rec[s + m] - rec[s] * rec[s]
        }
        return if (best > 0.3) at else null
    }

    /** De varios retrasos medidos, el del medio; null si no se parecen entre sí (se oyó otra cosa). */
    fun agree(list: List<Double>, tolerance: Double = 25.0): Double? {
        if (list.size < 2) return null
        val mid = list.sorted()[list.size / 2]
        val near = list.filter { abs(it - mid) <= tolerance }
        return if (near.size >= 2) near.average() else null
    }

    /** Un .wav con tonos en los segundos [at], para medir también el reproductor de la música. */
    fun wav(rate: Int, seconds: Double, at: List<Double>): ByteArray {
        val n = (rate * seconds).toInt()
        val pcm = ShortArray(n)
        val tone = make(rate)
        for (s in at) { val o = (s * rate).toInt(); for (i in tone.indices) if (o + i < n) pcm[o + i] = (tone[i] * 0.7f * 32767).toInt().toShort() }
        val b = ByteBuffer.allocate(44 + n * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray()).putInt(36 + n * 2).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
            .putInt(rate).putInt(rate * 2).putShort(2).putShort(16).put("data".toByteArray()).putInt(n * 2)
        for (v in pcm) b.putShort(v)
        return b.array()
    }
}

/**
 * Los tres retrasos que importan (ms) y las cuentas con ellos:
 *  [voiceOut] desde que la tele escribe la voz hasta que se oye en el parlante (Bluetooth: 150 a 300).
 *  [musicLate] cuánto después de lo que dice el reproductor se oye de verdad la música.
 *  camino (se mide todo el tiempo) desde que se canta hasta que la tele escribe la voz.
 */
data class Delays(val voiceOut: Double, val musicLate: Double) {
    /** Cuánto después de cantar se oye la voz en el parlante. */
    fun lag(path: Double) = voiceOut + path
    /** La guía de los audífonos va adelantada justo ese retraso: quien canta con ella sale a tiempo en el parlante. */
    fun guide(playerMs: Double, path: Double) = playerMs - musicLate + lag(path)
    /** Por dónde va la música que se está oyendo (para la letra). */
    fun heard(playerMs: Double) = playerMs - musicLate
}
