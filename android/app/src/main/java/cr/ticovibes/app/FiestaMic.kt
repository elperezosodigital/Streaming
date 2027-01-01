package cr.ticovibes.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.MediaRecorder
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.FiestaState
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.fiestaMic
import cr.ticovibes.app.data.fiestaMicChunk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import kotlin.math.abs

/**
 * El celular como micrófono de la fiesta (igual que en el iPhone: Core/FiestaMic.swift).
 * La voz va directa a la tele por el Wi-Fi, en pedacitos de 10 ms. Si la tele no contesta (es la página web, o el celular
 * está en otra red), va por el servidor, con más retraso.
 * Con audífonos en este celular suena la «guía»: la música adelantada justo lo que tarda la voz en salir por el
 * parlante. Quien canta siguiéndola sale a tiempo con la música, aunque el parlante sea Bluetooth.
 */
object FiestaMic {
    enum class Link { Conectando, Directo, Servidor }

    var on by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null)
    var link by mutableStateOf(Link.Conectando); private set
    /** Cuánto después de cantar sale la voz por el parlante (ms). -1 = la tele todavía no lo sabe. */
    var lagMs by mutableIntStateOf(-1); private set
    /** El retraso se midió de verdad con este parlante (si no, es un cálculo). */
    var measured by mutableStateOf(false); private set
    var measuring by mutableStateOf(false); private set
    var measureFailed by mutableStateOf(false); private set
    var headphones by mutableStateOf(false); private set
    var guideOn by mutableStateOf(true); private set
    /** Ajuste a mano de la guía (ms): + = la guía va más adelantada. */
    var fine by mutableIntStateOf(0); private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val main = Handler(Looper.getMainLooper())
    private var session: Session? = null

    fun hasPermission(ctx: Context) = ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    private fun sp(ctx: Context) = ctx.applicationContext.getSharedPreferences("ticovibes", Context.MODE_PRIVATE)

    fun setGuide(ctx: Context, v: Boolean) { guideOn = v; sp(ctx).edit().putBoolean("fiestaGuia", v).apply() }
    fun setFine(ctx: Context, v: Int) { fine = v.coerceIn(-300, 300); sp(ctx).edit().putInt("fiestaAjuste", fine).apply() }

    fun start(ctx: Context, code: String) {
        if (on) return
        if (!hasPermission(ctx)) { error = "Dele permiso al micrófono a TicoVibes."; return }
        val app = ctx.applicationContext
        error = null; on = true; link = Link.Conectando; lagMs = -1; measured = false; measuring = false; measureFailed = false
        guideOn = sp(app).getBoolean("fiestaGuia", true); fine = sp(app).getInt("fiestaAjuste", 0)
        MusicService.pause() // lo que sonaba en este celular se metería en el micrófono
        session = Session(app, Prefs(app).api(), code).also { it.begin() }
    }

    fun stop(@Suppress("UNUSED_PARAMETER") ctx: Context) { session?.end(); session = null; on = false }

    /** Le pide a la tele que mida el retraso con unos tonos (el celular tiene que oír el parlante). */
    fun measure() { session?.order(1) }

    private fun fail(s: Session, msg: String) = main.post {
        if (session !== s) return@post
        error = msg
        s.end(); session = null; on = false
    }

    private class Session(val app: Context, val api: Api, val code: String) {
        @Volatile var live = true
        @Volatile var lastStatus = 0L
        @Volatile var key = ByteArray(8)
        @Volatile var keyText: String? = null
        @Volatile var addr: InetAddress? = null
        var hosts: List<InetAddress> = emptyList()
        var port = 0
        var socket: DatagramSocket? = null
        private val jobs = ArrayList<Job>()
        private val guide = Guide(app, api)
        private val upload = Channel<ByteArray>(6, BufferOverflow.DROP_OLDEST)
        private var wifi: WifiManager.WifiLock? = null
        private val startedAt = now()

        fun now() = System.nanoTime() / 1000

        fun begin() {
            jobs += scope.launch {
                try {
                    val st: FiestaState = api.fiestaMic(code, true)
                    keyText = st.micKey
                    if (!live) { runCatching { api.fiestaMic(code, false, keyText) }; return@launch }
                    val k = st.micKey?.let { FiestaNet.key(it) }
                    val d = st.direct
                    if (k != null && d != null) {
                        key = k; port = d.port
                        hosts = d.hosts.mapNotNull { runCatching { InetAddress.getByName(it) }.getOrNull() }
                        socket = DatagramSocket().apply { trafficClass = 0xB8; soTimeout = 400 } // prioridad de voz en el Wi-Fi
                        Thread({ listen() }, "fiesta-oye").start()
                    }
                    Thread({ capture() }, "fiesta-voz").start()
                } catch (e: Exception) { fail(this@Session, e.message ?: "No se pudo usar el micrófono"); return@launch }
                // «Sigo cantando», para que nadie le quite el micrófono. Si ya lo tomó otra persona, se apaga.
                while (live) {
                    delay(6000)
                    val k = keyText ?: continue
                    runCatching { api.fiestaMic(code, true, k) }.onFailure { if (live && it.message?.contains("micrófono") == true) fail(this@Session, it.message!!) }
                }
            }
            jobs += scope.launch { for (chunk in upload) runCatching { api.fiestaMicChunk(code, chunk) } } // en orden, uno por uno
            main.post(tick)
            @Suppress("DEPRECATION")
            runCatching {
                wifi = (app.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                    .createWifiLock(if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF, "fiesta")
                    .apply { setReferenceCounted(false); acquire() }
            }
        }

        fun end() {
            if (!live) return
            live = false
            jobs.forEach { it.cancel() }
            upload.close()
            runCatching { socket?.close() }
            runCatching { wifi?.release() }
            main.removeCallbacks(tick)
            main.post { guide.release() }
            val k = keyText
            if (k != null) scope.launch { runCatching { api.fiestaMic(code, false, k) } }
        }

        private fun send(b: ByteBuffer) {
            val s = socket ?: return
            val to = addr?.let { listOf(it) } ?: hosts
            for (h in to) runCatching { s.send(DatagramPacket(b.array(), b.position(), h, port)) }
        }
        fun order(n: Int) { scope.launch { send(FiestaNet.head(ByteBuffer.allocate(16), FiestaNet.ORDER, key).put(n.toByte())) } }

        private fun direct() = lastStatus != 0L && now() - lastStatus < 2_000_000

        // ---------- Lo que contesta la tele ----------
        private fun listen() {
            val buf = ByteArray(512)
            val reply = ByteBuffer.allocate(64)
            val p = DatagramPacket(buf, buf.size)
            while (live) {
                val s = socket ?: return
                try { p.length = buf.size; s.receive(p) } catch (_: SocketTimeoutException) { continue } catch (_: Exception) { if (!live) return; Thread.sleep(50); continue }
                val t = now()
                if (FiestaNet.type(buf, p.length, key) != FiestaNet.STATUS) continue
                val st = FiestaNet.readStatus(buf, p.length) ?: continue
                addr = p.address
                lastStatus = t
                send(FiestaNet.head(reply, FiestaNet.CLOCK, key).putLong(st.tvAt).putLong(t).putLong(now()))
                main.post { if (live) { lagMs = st.lagMs; measured = st.has(FiestaNet.MEASURED); measuring = st.has(FiestaNet.MEASURING); measureFailed = st.has(FiestaNet.FAILED); guide.status = st } }
            }
        }

        private val tick: Runnable = object : Runnable {
            override fun run() {
                if (!live) return
                link = if (direct()) Link.Directo else if (now() - startedAt > 3_000_000) Link.Servidor else Link.Conectando
                headphones = hasHeadphones(app)
                guide.sync(headphones && guideOn && link == Link.Directo && !measuring, fine)
                main.postDelayed(this, 200)
            }
        }

        // ---------- La voz ----------
        @SuppressLint("MissingPermission") // start() ya revisó el permiso
        private fun capture() {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            var rec: AudioRecord? = null
            try {
                val rate = 48000
                val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
                // VOICE_PERFORMANCE es la entrada de Android hecha para karaoke: sin filtros que atrasen la voz.
                val source = if (Build.VERSION.SDK_INT >= 29) MediaRecorder.AudioSource.VOICE_PERFORMANCE else MediaRecorder.AudioSource.VOICE_RECOGNITION
                fun open(src: Int) = AudioRecord(src, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 480 * 2 * 4))
                rec = open(source)
                if (rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); rec = open(MediaRecorder.AudioSource.MIC) }
                if (rec.state != AudioRecord.STATE_INITIALIZED) throw Exception("el micrófono no abrió")
                rec.startRecording()
                val raw = ShortArray(480)
                val cur = ShortArray(FiestaNet.FRAME)
                val before = ShortArray(FiestaNet.FRAME)
                val down = Decimator(2)
                val slowDown = Decimator(3)
                val slow = ShortArray(160)
                var chunk = ByteBuffer.allocate(3200).order(java.nio.ByteOrder.LITTLE_ENDIAN) // 100 ms a 16 kHz
                val out = ByteBuffer.allocate(FiestaNet.VOICE_SIZE)
                val ts = AudioTimestamp()
                var seq = 0
                var total = 0L
                while (live) {
                    var got = 0
                    while (got < raw.size && live) {
                        val n = rec.read(raw, got, raw.size - got)
                        if (n < 0) throw Exception("el micrófono se cortó")
                        got += n
                    }
                    if (!live) break
                    // ¿A qué hora se grabó la primera muestra de este pedacito?
                    var at = System.nanoTime() - 15_000_000
                    if (Build.VERSION.SDK_INT >= 24 && rec.getTimestamp(ts, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS) {
                        val t = ts.nanoTime + (total - ts.framePosition) * 1_000_000_000L / rate
                        if (abs(System.nanoTime() - t) < 500_000_000L) at = t
                    }
                    total += raw.size
                    down.run(raw, raw.size, cur, 0)
                    if (socket != null) {
                        FiestaNet.head(out, FiestaNet.VOICE, key).putInt(seq).putLong(at / 1000)
                        for (v in cur) out.putShort(v)
                        for (v in before) out.putShort(v)
                        send(out)
                    }
                    cur.copyInto(before)
                    seq++
                    // La tele no contesta directo: por el servidor.
                    slowDown.run(raw, raw.size, slow, 0)
                    if (!direct() && (socket == null || now() - startedAt > 1_500_000)) {
                        for (v in slow) chunk.putShort(v)
                        if (!chunk.hasRemaining()) { upload.trySend(chunk.array()); chunk = ByteBuffer.allocate(3200).order(java.nio.ByteOrder.LITTLE_ENDIAN) }
                    } else chunk.clear()
                }
            } catch (e: Exception) {
                if (live) fail(this, "No se pudo usar el micrófono: ${e.message}")
            } finally {
                runCatching { rec?.stop() }
                runCatching { rec?.release() }
            }
        }
    }

    private fun hasHeadphones(app: Context): Boolean {
        val am = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT < 23) return am.isWiredHeadsetOn || am.isBluetoothA2dpOn
        return am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET || it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
                (Build.VERSION.SDK_INT >= 26 && it.type == AudioDeviceInfo.TYPE_USB_HEADSET) || (Build.VERSION.SDK_INT >= 31 && it.type == AudioDeviceInfo.TYPE_BLE_HEADSET)
        }
    }

    /** La guía: la misma música de la tele, en los audífonos, en el punto que la tele dice. Solo se usa en el hilo principal. */
    @OptIn(UnstableApi::class)
    private class Guide(val app: Context, val api: Api) {
        var status: FiestaNet.Status? = null
        private var player: ExoPlayer? = null
        private var loaded: String? = null
        private var jump = 120L // cuánto tarda en arrancar después de un salto (se va aprendiendo)
        private var jumpedAt = 0L

        fun sync(want: Boolean, fine: Int) {
            val s = status
            val now = System.nanoTime() / 1000
            if (!want || s?.song == null || !s.has(FiestaNet.PLAYING) || !s.has(FiestaNet.CLOCK_OK)) { player?.pause(); return }
            val p = player ?: build().also { player = it }
            // La dirección cambia si llega después que es Dolby Atmos (entonces va en estéreo).
            val url = if (s.has(FiestaNet.INSTRUMENTAL)) api.karaokeUrl(s.song, "instrumental") else FiestaHost.songUrl(api, s.song)
            if (loaded != url) {
                loaded = url
                p.setMediaItem(MediaItem.fromUri(url))
                p.prepare()
                jumpedAt = 0
            }
            if (p.playbackState == Player.STATE_IDLE) p.prepare()
            val target = (s.guideUs + (now - s.phoneAt)) / 1000 + fine
            if (target < 0) { p.pause(); return }
            if (!p.playWhenReady) { p.seekTo(target + jump); p.play(); jumpedAt = now; return }
            if (!p.isPlaying) return // cargando
            val d = p.currentPosition - target
            if (abs(d) > 250) {
                // Después de un salto, lo que faltó o sobró se usa para apuntar mejor la próxima vez.
                if (jumpedAt != 0L && now - jumpedAt > 400_000) jump = (jump - d).coerceIn(0, 1500)
                p.seekTo(target + jump); jumpedAt = now
                return
            }
            val speed = if (abs(d) < 8) 1f else 1f - (if (d > 0) 1 else -1) * minOf(0.04f, abs(d) / 1500f + 0.004f)
            if (p.playbackParameters.speed != speed) p.playbackParameters = PlaybackParameters(speed)
        }

        private fun build(): ExoPlayer {
            val http = DefaultHttpDataSource.Factory().setUserAgent("TicoVibes-Android").setAllowCrossProtocolRedirects(true).setDefaultRequestProperties(api.headers)
            return ExoPlayer.Builder(app).setMediaSourceFactory(DefaultMediaSourceFactory(http))
                .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), false)
                .setHandleAudioBecomingNoisy(true) // si se quitan los audífonos, la guía se calla
                .build()
        }

        fun release() { player?.release(); player = null; loaded = null }
    }
}
