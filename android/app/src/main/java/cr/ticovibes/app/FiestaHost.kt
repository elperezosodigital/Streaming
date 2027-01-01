package cr.ticovibes.app

import cr.ticovibes.app.data.resolve
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.FiestaDirect
import cr.ticovibes.app.data.FiestaState
import cr.ticovibes.app.data.fiestaDirect
import cr.ticovibes.app.data.fiestaEnd
import cr.ticovibes.app.data.fiestaMicRead
import cr.ticovibes.app.data.fiestaNext
import cr.ticovibes.app.data.fiestaWait
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.nio.ByteBuffer

/**
 * La tele (Fire TV) como pantalla de la fiesta: toca la música sin voz, lleva la letra y mezcla la voz que llega directa
 * del celular de quien canta. También mide cuánto tarda el parlante, para poner la letra y la guía de los audífonos en su punto.
 */
@OptIn(UnstableApi::class)
object FiestaHost {
    var state by mutableStateOf<FiestaState?>(null); private set
    var playing by mutableStateOf(false); private set
    /** La canción que suena va sin la voz del cantante. */
    var instrumental by mutableStateOf(false); private set
    var karaoke by mutableStateOf<Api.KaraokeStatus?>(null); private set
    /** Volumen de la voz de quien canta: 1 = como llega. */
    var micVolume by mutableFloatStateOf(1.5f); private set
    /** Cuánto después de cantar sale la voz por el parlante (ms). null = no hay nadie cantando directo. */
    var lagMs by mutableStateOf<Int?>(null); private set
    /** Por dónde sale el sonido de la tele: el nombre del parlante Bluetooth, o null si es la tele o un cable. */
    var speaker by mutableStateOf<String?>(null); private set
    var measured by mutableStateOf(false); private set
    var measuring by mutableStateOf(false); private set
    var measureError by mutableStateOf<String?>(null); private set
    /** La voz llega directa por el Wi-Fi (si no, por el servidor). */
    var direct by mutableStateOf(false); private set
    /** Ajuste a mano de la letra (ms). */
    var lyricsAdjust by mutableIntStateOf(0); private set

    private val main = Handler(Looper.getMainLooper())
    private var run: Run? = null

    val active get() = run != null

    fun start(ctx: Context, api: Api, first: FiestaState) {
        stop()
        MusicService.pause()
        state = first
        run = Run(ctx.applicationContext, api, first).also { it.begin() }
    }
    fun stop() {
        run?.close(); run = null
        state = null; playing = false; instrumental = false; karaoke = null; lagMs = null; direct = false; measuring = false; measureError = null
    }
    suspend fun end() { val r = run ?: return; val c = state?.code; stop(); if (c != null) runCatching { r.api.fiestaEnd(c) } }
    fun playPause() { run?.player?.let { if (it.isPlaying) it.pause() else it.play() } }
    fun pause() { run?.player?.pause() }
    fun next() { run?.next() }
    fun measure() { run?.measure() }
    fun setMic(v: Float) { micVolume = v.coerceIn(0f, 4f); run?.let { it.sp.edit().putFloat("fiestaMic", micVolume).apply() } }
    fun setLyrics(v: Int) { lyricsAdjust = v.coerceIn(-1000, 1000); run?.let { it.sp.edit().putInt("fiestaLetra", lyricsAdjust).apply() } }
    /** Por dónde va la música que se está oyendo en el parlante (ms): con esto corre la letra. */
    fun heardMs(): Long = run?.let { (it.delays.heard(it.player.currentPosition.toDouble()) + lyricsAdjust).toLong().coerceAtLeast(0) } ?: 0L

    /** La canción con su voz. Las de Dolby Atmos van en su copia estéreo: con Atmos la tele no deja mezclar la voz de quien canta. */
    fun songUrl(api: Api, id: String) = "${api.baseUrl}/stream/$id" + if (RemoteControl.library?.byId(id)?.atmos == true) "?stereo=1" else ""

    private class Run(val app: Context, val api: Api, first: FiestaState) {
        val sp = app.getSharedPreferences("ticovibes", Context.MODE_PRIVATE)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        private val code = first.code
        private val http = DefaultHttpDataSource.Factory().setUserAgent("TicoVibes-Android").setAllowCrossProtocolRedirects(true).setDefaultRequestProperties(api.headers)
        val player: ExoPlayer = ExoPlayer.Builder(app)
            .setMediaSourceFactory(DefaultMediaSourceFactory(DefaultDataSource.Factory(app, http)))
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
            .build()
        private val voice = Voice(app, this)
        private var loaded: String? = null
        private var songJob: Job? = null
        private var wifi: WifiManager.WifiLock? = null
        @Volatile var delays = Delays(60.0, 0.0)
        private var output: String? = null

        fun begin() {
            micVolume = sp.getFloat("fiestaMic", 1.5f); lyricsAdjust = sp.getInt("fiestaLetra", 0)
            player.addListener(object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) { if (!measuring) playing = isPlaying }
                override fun onPlaybackStateChanged(s: Int) { if (s == Player.STATE_ENDED && !measuring) next() }
                override fun onPlayerError(error: PlaybackException) { if (!measuring) failed() }
            })
            @Suppress("DEPRECATION")
            runCatching {
                wifi = (app.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                    .createWifiLock(if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF, "fiesta")
                    .apply { setReferenceCounted(false); acquire() }
            }
            voice.open()
            scope.launch {
                // Decirles a los celulares por dónde mandar la voz directa.
                while (true) {
                    val ok = runCatching { api.fiestaDirect(code, voice.address()) }.isSuccess
                    if (ok) break
                    delay(3000)
                }
            }
            scope.launch {
                update(state ?: return@launch)
                while (true) {
                    val v = try { api.fiestaWait(code, state?.version ?: -1) } catch (e: CancellationException) { throw e } catch (_: Exception) { delay(3000); continue }
                    update(v)
                    if (v.ended) break
                }
            }
            scope.launch { while (true) { watch(); delay(250) } }
            scope.launch { serverVoice() }
        }

        fun close() {
            scope.cancel()
            voice.close()
            player.release()
            runCatching { wifi?.release() }
            CoroutineScope(Dispatchers.IO).launch { runCatching { api.fiestaDirect(code, null) } }
        }

        private fun update(v: FiestaState) {
            if (v.ended) { val end = v; stop(); state = end; return }
            state = v
            voice.singer(if (v.singer != null) v.micKey else null)
            if (v.current != loaded) load(v.current)
        }

        // ---------- La canción ----------
        private fun load(id: String?, from: Long = 0, go: Boolean = true) {
            loaded = id
            if (measuring) return // measure() la pone al terminar
            songJob?.cancel()
            instrumental = false; karaoke = null
            player.stop(); player.clearMediaItems()
            if (id == null) return
            songJob = scope.launch {
                var k = runCatching { api.karaokeStatus(id) }.getOrNull()
                karaoke = k
                instrumental = k?.state == "ready"
                // songUrl necesita saber si es Dolby Atmos (ese se pide en estéreo).
                if (!instrumental) runCatching { api.resolve(RemoteControl.library, listOf(id)) }
                                play(if (instrumental) api.karaokeUrl(id, "instrumental") else songUrl(api, id), from, go)
                if (k?.available != true || instrumental) return@launch
                if (k.state != "queued" && k.state != "working") k = runCatching { api.karaokeRequest(id) }.getOrNull()
                // Mientras el servidor le quita la voz suena normal; al quedar lista cambia sola en el mismo punto.
                while (true) {
                    karaoke = k
                    if (k?.state == "ready") {
                        instrumental = true
                        play(api.karaokeUrl(id, "instrumental"), player.currentPosition, player.playWhenReady)
                        break
                    }
                    if (k != null && k.state != "queued" && k.state != "working") break
                    delay(3000)
                    k = runCatching { api.karaokeStatus(id) }.getOrNull()
                }
            }
        }
        private fun play(url: String, at: Long, go: Boolean = true) {
            player.setMediaItem(MediaItem.fromUri(url), at)
            player.prepare()
            player.playWhenReady = go
        }
        private fun failed() {
            val id = loaded ?: return
            if (instrumental) { instrumental = false; songJob?.cancel(); play(songUrl(api, id), player.currentPosition); return }
            // La tele no pudo con el original: la copia en estéreo.
            if ("stereo=1" !in player.currentMediaItem?.localConfiguration?.uri.toString()) { play("${api.baseUrl}/stream/$id?stereo=1", 0); return }
            scope.launch { delay(2000); if (loaded == id && player.playerError != null) next() }
        }
        fun next() {
            val at = loaded ?: return
            scope.launch {
                for (i in 0 until 5) {
                    val v = runCatching { api.fiestaNext(code) }.getOrNull()
                    if (v != null) { if (loaded == at) { loaded = null; update(v) }; return@launch }
                    delay(2000)
                }
            }
        }

        // ---------- El parlante ----------
        private fun watch() {
            val am = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            var bt: String? = null
            if (Build.VERSION.SDK_INT >= 23) {
                bt = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull {
                    it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || (Build.VERSION.SDK_INT >= 31 && (it.type == AudioDeviceInfo.TYPE_BLE_SPEAKER || it.type == AudioDeviceInfo.TYPE_BLE_HEADSET))
                }?.productName?.toString()
            }
            val name = bt ?: "tele"
            if (name != output) {
                output = name
                speaker = bt
                val saved = sp.getString("fiestaRetraso:$name", null)?.split(",")?.mapNotNull { it.toDoubleOrNull() }
                measured = saved?.size == 2
                // Sin medir se calcula: un parlante Bluetooth ronda los 220 ms; por cable o HDMI, 60.
                delays = if (measured) Delays(saved!![0], saved[1]) else Delays(if (bt != null) 220.0 else 60.0, 0.0)
            }
            direct = voice.direct()
            lagMs = if (direct) delays.lag(voice.pathMs).toInt() else null
            voice.status(FiestaMusic(loaded, player.currentPosition, player.isPlaying && !measuring, instrumental))
        }

        fun measure() {
            if (measuring) return
            if (!voice.direct()) { measureError = "Primero alguien tiene que tocar «Cantar con este celular» en la app, en el mismo Wi-Fi."; return }
            measuring = true; measureError = null
            songJob?.cancel()
            scope.launch {
                val id = loaded; val at = player.currentPosition; val was = player.playWhenReady
                try {
                    player.pause()
                    delay(700) // que se apague lo que venía sonando por el Bluetooth
                    val d = voice.measure(player)
                    val name = output ?: "tele"
                    sp.edit().putString("fiestaRetraso:$name", "${d.voiceOut},${d.musicLate}").apply()
                    delays = d; measured = true
                    Diag.log("fiesta", "retraso medido en $name: voz ${d.voiceOut.toInt()} ms, música ${d.musicLate.toInt()} ms, camino ${voice.pathMs.toInt()} ms")
                } catch (e: CancellationException) { throw e } catch (e: Exception) {
                    measureError = e.message ?: "No se pudo medir"
                    Diag.log("fiesta", "no se pudo medir el retraso: ${e.message}")
                }
                measuring = false
                // Sigue la canción donde iba (o la nueva, si la cambiaron mientras tanto).
                if (loaded == id) load(id, at, was) else load(loaded)
            }
        }

        /** La voz por el servidor: solo cuando el celular no llega directo (otra red, o una app vieja). */
        private suspend fun serverVoice() {
            var after = 0
            val rest = ArrayList<Short>()
            var seq = 0
            while (true) {
                if (state?.singer == null || voice.direct() || voice.sinceSinger() < 2500) { rest.clear(); delay(300); continue }
                val got = try { api.fiestaMicRead(code, after) } catch (e: CancellationException) { throw e } catch (_: Exception) { delay(1500); null } ?: continue
                after = got.first
                if (voice.direct()) continue
                withContext(Dispatchers.Default) {
                    val b = ByteBuffer.wrap(got.second).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                    while (b.remaining() >= 2) rest += b.short
                    // De 16 a 24 kHz: cada 160 muestras salen 240.
                    while (rest.size > 161) {
                        val f = ShortArray(FiestaNet.FRAME) { i -> val p = i * 2; val k = p / 3; val r = (p % 3) / 3f; (rest[k] + (rest[k + 1] - rest[k]) * r).toInt().toShort() }
                        voice.fromServer(seq++, f)
                        rest.subList(0, 160).clear()
                    }
                }
            }
        }
    }

    private class FiestaMusic(val song: String?, val atMs: Long, val playing: Boolean, val instrumental: Boolean) { val at = System.nanoTime() / 1000 }

    /** Recibe la voz por el Wi-Fi y la toca con el menor atraso que deje la tele. */
    private class Voice(val app: Context, val run: Run) {
        private val buffer = VoiceBuffer()
        private val clock = ClockSync()
        private var socket: DatagramSocket? = null
        @Volatile private var live = true
        @Volatile private var key: ByteArray? = null
        @Volatile private var singerAt = 0L
        @Volatile private var lastVoice = 0L
        @Volatile private var peer: InetSocketAddress? = null
        @Volatile private var out: Out? = null
        /** Desde que se canta hasta que la tele escribe la voz (ms), promediado. */
        @Volatile var pathMs = 40.0; private set
        @Volatile private var music: FiestaMusic? = null

        private fun now() = System.nanoTime() / 1000
        fun direct() = lastVoice != 0L && now() - lastVoice < 1_500_000
        fun sinceSinger() = (now() - singerAt) / 1000

        fun open() {
            socket = DatagramSocket().apply { soTimeout = 500; receiveBufferSize = 64 * 1024; runCatching { trafficClass = 0xB8 } }
            Thread({ listen() }, "fiesta-recibe").start()
        }
        fun address(): FiestaDirect? {
            val ips = runCatching {
                NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }.flatMap { it.inetAddresses.toList() }
                    .filter { it is Inet4Address && it.isSiteLocalAddress }.mapNotNull { it.hostAddress }
            }.getOrDefault(emptyList())
            val port = socket?.localPort ?: return null
            return if (ips.isEmpty()) null else FiestaDirect(ips, port)
        }
        fun close() { live = false; out?.stop(); out = null; runCatching { socket?.close() } }

        /** Cambió quién canta (null = nadie). */
        fun singer(hex: String?) {
            val k = hex?.let { FiestaNet.key(it) }
            if (k == null) { key = null; peer = null; lastVoice = 0; out?.stop(); out = null; return }
            if (key?.contentEquals(k) == true) return
            lastVoice = 0; peer = null; singerAt = now()
            clock.reset(); buffer.setSlow(false); buffer.reset()
            key = k
            if (out == null) out = Out().also { it.start() }
        }

        private fun listen() {
            val data = ByteArray(1500)
            val p = DatagramPacket(data, data.size)
            val pcm = ShortArray(FiestaNet.FRAME)
            while (live) {
                val s = socket ?: return
                try { p.length = data.size; s.receive(p) } catch (_: SocketTimeoutException) { continue } catch (_: Exception) { if (!live) return; Thread.sleep(50); continue }
                val t = now()
                val k = key ?: continue
                val b = ByteBuffer.wrap(data, 0, p.length)
                when (FiestaNet.type(data, p.length, k)) {
                    FiestaNet.HELLO -> { peer = p.socketAddress as InetSocketAddress; reply() }
                    FiestaNet.VOICE -> {
                        if (p.length < FiestaNet.VOICE_SIZE) continue
                        if (!direct()) { buffer.setSlow(false); buffer.reset() }
                        peer = p.socketAddress as InetSocketAddress
                        lastVoice = t
                        b.position(FiestaNet.HEAD)
                        val seq = b.int; val at = b.long
                        val cap = if (clock.ready) at - clock.offset else 0L
                        for (i in pcm.indices) pcm[i] = b.short
                        buffer.push(seq, pcm, 0, cap)
                        for (i in pcm.indices) pcm[i] = b.short
                        if (seq > 0) buffer.push(seq - 1, pcm, 0, if (cap == 0L) 0L else cap - 10_000)
                    }
                    FiestaNet.CLOCK -> if (p.length >= FiestaNet.HEAD + 24) { b.position(FiestaNet.HEAD); clock.add(b.long, b.long, b.long, t) }
                    FiestaNet.ORDER -> if (p.length > FiestaNet.HEAD && data[FiestaNet.HEAD].toInt() == 1) main.post { measure() }
                }
            }
        }

        fun fromServer(seq: Int, pcm: ShortArray) { buffer.setSlow(true); buffer.push(seq, pcm, 0, 0); pathMs = 350.0 }

        /** Cada 250 ms: qué suena y por dónde va. El estado sale al celular 10 veces por segundo desde el hilo del audio. */
        fun status(m: FiestaMusic) { music = m }

        private val send = ByteBuffer.allocate(128)
        @Synchronized private fun reply() {
            val k = key ?: return
            val to = peer ?: return
            val m = music
            val d = run.delays
            val t = now()
            var flags = 0
            if (m?.playing == true) flags = flags or FiestaNet.PLAYING
            if (m?.instrumental == true) flags = flags or FiestaNet.INSTRUMENTAL
            if (measured) flags = flags or FiestaNet.MEASURED
            if (measuring) flags = flags or FiestaNet.MEASURING
            if (measureError != null) flags = flags or FiestaNet.FAILED
            if (clock.ready) flags = flags or FiestaNet.CLOCK_OK
            val at = m?.at ?: t
            val guide = m?.let { (d.guide(it.atMs.toDouble(), pathMs) * 1000).toLong() } ?: 0L
            val n = FiestaNet.writeStatus(send, k, FiestaNet.Status(t, at + clock.offset, guide, flags, d.lag(pathMs).toInt(), m?.song))
            runCatching { socket?.send(DatagramPacket(send.array(), n, to)) }
        }

        // ---------- Medir ----------
        private class Tape(seconds: Int) {
            val rec = FloatArray(FiestaNet.RATE * seconds)
            /** Hora (µs) en que se leyó cada pedacito de 10 ms. */
            val at = LongArray(seconds * 100)
            @Volatile var n = 0
            val toneAt = ArrayList<Int>()
        }
        @Volatile private var tape: Tape? = null
        @Volatile private var tone: FloatArray? = null
        private var tonePos = -1

        /**
         * 1) La tele toca tres tonos por el mismo camino de la voz y el celular los oye: eso es todo lo que tarda la voz.
         * 2) Otros tres con el reproductor de la música: eso dice cuánto después suena la música de lo que él cree.
         */
        suspend fun measure(player: ExoPlayer): Delays {
            val t = Tape(12)
            val small = Chirp.make(FiestaNet.RATE)
            val file = File(app.cacheDir, "fiesta-tono.wav")
            val marks = listOf(1.0, 2.0, 3.0)
            withContext(Dispatchers.IO) { file.writeBytes(Chirp.wav(48000, 4.2, marks)) }
            try {
                tape = t
                delay(200)
                repeat(3) { tone = Chirp.make(48000); delay(1000) }
                delay(200)
                player.setMediaItem(MediaItem.fromUri(Uri.fromFile(file)))
                player.prepare(); player.play()
                val zero = ArrayList<Long>() // hora en que el reproductor dice que empezó el archivo
                val until = now() + 6_000_000
                while (now() < until && player.playbackState != Player.STATE_ENDED) {
                    if (player.isPlaying && player.currentPosition > 500) zero += now() - player.currentPosition * 1000
                    delay(25)
                }
                delay(400)
                tape = null
                if (!direct()) throw Exception("Se cortó la voz del celular mientras se medía. Inténtelo otra vez.")
                return withContext(Dispatchers.Default) {
                    val quiet = "No se oyó el tono. Suba el volumen del parlante, acerque el celular y mida otra vez."
                    val heard = t.toneAt.mapNotNull { s -> Chirp.find(t.rec, s, s + FiestaNet.RATE * 9 / 10, small)?.let { (it - s) * 1000.0 / FiestaNet.RATE } }
                    val lag = Chirp.agree(heard) ?: throw Exception(quiet)
                    val path = pathMs
                    if (zero.size < 10) throw Exception("El reproductor no arrancó. Inténtelo otra vez.")
                    val start = zero.sorted()[zero.size / 2]
                    val late = marks.mapNotNull { m ->
                        val said = start + (m * 1_000_000).toLong()
                        val i = (0 until t.n).firstOrNull { t.at[it] >= said - 100_000 } ?: return@mapNotNull null
                        val f = Chirp.find(t.rec, i * FiestaNet.FRAME, (i + 95) * FiestaNet.FRAME, small) ?: return@mapNotNull null
                        val k = f / FiestaNet.FRAME
                        (t.at[k] - said) / 1000.0 + (f % FiestaNet.FRAME) * 1000.0 / FiestaNet.RATE - path
                    }
                    Delays(lag - path, Chirp.agree(late) ?: throw Exception(quiet))
                }
            } finally { tape = null; tone = null; file.delete() }
        }

        // ---------- Tocar la voz ----------
        private inner class Out {
            @Volatile private var on = true
            fun start() { Thread({ loop() }, "fiesta-voz").start() }
            fun stop() { on = false }

            private fun loop() {
                Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
                var track: AudioTrack? = null
                try {
                    val rate = 48000
                    val block = 480
                    val min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
                    val attrs = android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                        .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC).build()
                    val fmt = AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
                    val bytes = maxOf(min, block * 2 * 2)
                    track = if (Build.VERSION.SDK_INT >= 26) AudioTrack.Builder().setAudioAttributes(attrs).setAudioFormat(fmt).setBufferSizeInBytes(bytes)
                        .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY).build()
                    else AudioTrack(attrs, fmt, bytes, AudioTrack.MODE_STREAM, AudioManager.AUDIO_SESSION_ID_GENERATE)
                    if (track.state != AudioTrack.STATE_INITIALIZED) throw Exception("AudioTrack no abrió")
                    // Se empieza con muy poco guardado (20 ms) y solo se sube si la tele no da abasto.
                    var size = bytes / 2
                    if (Build.VERSION.SDK_INT >= 24) size = track.setBufferSizeInFrames(block * 2)
                    track.play()
                    val x = FloatArray(block)
                    val pcm = ShortArray(block)
                    val gate = Gate()
                    var under = 0
                    var n = 0
                    while (on && live) {
                        val cap = buffer.pull(x)
                        val t = now()
                        if (cap != 0L) { val m = (t - cap) / 1000.0; if (m > 0 && m < 1000) pathMs += (m - pathMs) * 0.02 }
                        val rec = tape
                        if (rec != null) {
                            if (rec.n < rec.at.size) {
                                rec.at[rec.n] = t
                                val o = rec.n * FiestaNet.FRAME
                                for (i in 0 until FiestaNet.FRAME) rec.rec[o + i] = (x[i * 2] + x[i * 2 + 1]) / 2
                                rec.n++
                            }
                            x.fill(0f) // mientras se mide, la voz no sale
                            val tn = tone
                            if (tn != null && tonePos < 0) { tonePos = 0; rec.toneAt += (rec.n - 1) * FiestaNet.FRAME }
                            if (tn != null && tonePos >= 0) {
                                for (i in x.indices) if (tonePos < tn.size) x[i] = tn[tonePos++] * 0.7f
                                if (tonePos >= tn.size) { tone = null; tonePos = -1 }
                            }
                        } else {
                            tonePos = -1
                            gate.run(x)
                            val g = micVolume
                            for (i in x.indices) { val v = x[i] * g; x[i] = if (v > 0.7f) 0.7f + 0.3f * Math.tanh((v - 0.7) / 0.3).toFloat() else if (v < -0.7f) -0.7f + 0.3f * Math.tanh((v + 0.7) / 0.3).toFloat() else v }
                        }
                        for (i in x.indices) pcm[i] = (x[i] * 32767).toInt().toShort()
                        var w = 0
                        while (w < block) { val r = track.write(pcm, w, block - w); if (r < 0) throw Exception("la tele cortó el audio ($r)"); w += r }
                        if (++n % 10 == 0) {
                            reply()
                            if (Build.VERSION.SDK_INT >= 24) {
                                val u = track.underrunCount
                                if (u > under) { under = u; if (n > 50 && size < track.bufferCapacityInFrames) size = track.setBufferSizeInFrames(size + block / 2) }
                            }
                        }
                    }
                    Diag.log("fiesta", "voz terminada; camino ${pathMs.toInt()} ms, reloj ${clock.bestRtt / 1000} ms, cortes ${buffer.gaps}, faltas $under, guardado $size")
                } catch (e: Exception) {
                    Diag.log("fiesta", "la voz se cortó: ${e.message}")
                    // Cambió la salida (se conectó o apagó el parlante): se abre otra vez.
                    if (on && live) main.postDelayed({ if (on && live && out === this) out = Out().also { it.start() } }, 800)
                } finally {
                    runCatching { track?.pause(); track?.flush() }
                    runCatching { track?.release() }
                }
            }
        }
    }
}
