package cr.ticovibes.app

import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File

/** Lo que reconoció Shazam. */
data class SongMatch(val title: String, val artist: String)

/** Grabar con el micrófono para Identificar: canciones con Shazam y diálogos para el server. */
object AudioCapture {
    /** El Fire TV y algunas tablets no tienen micrófono: ahí no salen los botones de escuchar. */
    fun hasMic(context: Context) = context.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)

    /** ¿Esta app trae ShazamKit? (solo si se compiló con el archivo de Apple; ver docs/identificar-audio.md) */
    val shazamAvailable: Boolean get() = ShazamImpl.available

    /** Escucha unos segundos y pregunta a Shazam. null = no la reconoció. */
    suspend fun listenSong(context: Context, token: suspend () -> String): SongMatch? = ShazamImpl.listen(context, token)

    /** Graba el diálogo en AAC (.m4a), por defecto 12 segundos. */
    suspend fun recordDialogue(context: Context, seconds: Int = 12): File = withContext(Dispatchers.IO) {
        val file = File(context.cacheDir, "dialogo.m4a")
        file.delete()
        @Suppress("DEPRECATION")
        val rec = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
        try {
            rec.setAudioSource(MediaRecorder.AudioSource.MIC)
            rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            rec.setAudioChannels(1)
            rec.setAudioSamplingRate(44100)
            rec.setAudioEncodingBitRate(96000)
            rec.setOutputFile(file.absolutePath)
            rec.prepare()
            rec.start()
            delay(seconds * 1000L)
            rec.stop()
        } finally { rec.release() }
        file
    }
}
