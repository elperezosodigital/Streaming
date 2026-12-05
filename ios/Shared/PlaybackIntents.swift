import AppIntents
import Foundation

// Botones del widget y del Centro de control. Por ser AudioPlaybackIntent, iOS los ejecuta dentro
// de la app (aunque esté en segundo plano), donde vive el reproductor.

struct TogglePlaybackIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Pausar o seguir"
    static var description = IntentDescription("Pausa o sigue la música de TicoVibes.")

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
        await MainActor.run { AudioPlayer.shared.togglePlay() }
        #endif
        return .result()
    }
}

struct NextTrackIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Siguiente canción"

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
        await MainActor.run { AudioPlayer.shared.next() }
        #endif
        return .result()
    }
}

struct PreviousTrackIntent: AudioPlaybackIntent {
    static var title: LocalizedStringResource = "Canción anterior"

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
        await MainActor.run { AudioPlayer.shared.previous() }
        #endif
        return .result()
    }
}
