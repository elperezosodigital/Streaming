package cr.ticovibes.app

import android.content.Context

/** Esta versión se compiló sin ShazamKit (falta android/app/libs/shazamkit-android-release.aar). */
object ShazamImpl {
    const val available = false
    @Suppress("UNUSED_PARAMETER")
    suspend fun listen(context: Context, token: suspend () -> String): SongMatch? = null
}
