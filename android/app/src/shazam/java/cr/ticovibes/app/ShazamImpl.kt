package cr.ticovibes.app

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import com.shazam.shazamkit.AudioSampleRateInHz
import com.shazam.shazamkit.DeveloperToken
import com.shazam.shazamkit.DeveloperTokenProvider
import com.shazam.shazamkit.MatchResult
import com.shazam.shazamkit.ShazamKit
import com.shazam.shazamkit.ShazamKitResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import java.util.Locale

/** Reconocer canciones con ShazamKit de Apple. El permiso lo firma el server (la llave no está en la app). */
object ShazamImpl {
    const val available = true
    private const val RATE = 48_000
    private const val SECONDS = 10

    @SuppressLint("MissingPermission") // la pantalla pide el permiso del micrófono antes de llamar aquí
    suspend fun listen(context: Context, token: suspend () -> String): SongMatch? = withContext(Dispatchers.IO) {
        val jwt = token()
        val provider = object : DeveloperTokenProvider {
            override fun provideDeveloperToken(): DeveloperToken = DeveloperToken(jwt)
        }
        val catalog = ShazamKit.createShazamCatalog(provider, Locale.getDefault())
        val session = when (val r = ShazamKit.createSession(catalog)) {
            is ShazamKitResult.Success -> r.data
            is ShazamKitResult.Failure -> throw Exception("No se pudo abrir Shazam")
        }
        val generator = when (val r = ShazamKit.createSignatureGenerator(AudioSampleRateInHz.SAMPLE_RATE_48000)) {
            is ShazamKitResult.Success -> r.data
            is ShazamKitResult.Failure -> throw Exception("No se pudo preparar Shazam")
        }
        // Graba PCM 16 bits mono a 48 kHz, como pide ShazamKit.
        val minBuf = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = AudioRecord(MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, minBuf * 4)
        val chunk = ByteArray(minBuf)
        var total = 0
        try {
            rec.startRecording()
            while (total < RATE * 2 * SECONDS) {
                val n = rec.read(chunk, 0, chunk.size)
                if (n <= 0) break
                generator.append(chunk, n, System.currentTimeMillis())
                total += n
            }
        } finally { runCatching { rec.stop() }; rec.release() }
        when (val m = session.match(generator.generateSignature())) {
            is MatchResult.Match -> m.matchedMediaItems.firstOrNull()?.let { SongMatch(it.title.orEmpty(), it.artist.orEmpty()) }
            else -> null
        }
    }
}
