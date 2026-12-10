import AVFoundation
import ShazamKit

/// Escuchar con el micrófono para Identificar: canciones con ShazamKit (viene en iOS) y diálogos
/// de películas y series, que se graban aquí y el server pasa a texto.
enum AudioIdentify {
    enum Failure: LocalizedError {
        case noPermission, recorder
        var errorDescription: String? {
            switch self {
            case .noPermission: return "TicoVibes no tiene permiso para el micrófono. Actívalo en Ajustes → TicoVibes."
            case .recorder: return "No se pudo grabar."
            }
        }
    }

    /// Escucha hasta reconocer la canción (o hasta que Shazam se rinda). nil = no la conoce.
    static func listenSong() async throws -> (title: String, artist: String)? {
        guard await AVAudioApplication.requestRecordPermission() else { throw Failure.noPermission }
        let session = SHManagedSession()
        defer { session.cancel() }
        switch await session.result() {
        case .match(let match):
            guard let item = match.mediaItems.first else { return nil }
            return (item.title ?? "", item.artist ?? "")
        case .noMatch:
            return nil
        case .error(let error, _):
            throw error
        }
    }

    /// Graba unos segundos del diálogo en AAC (.m4a).
    static func recordDialogue(seconds: Double = 12) async throws -> URL {
        guard await AVAudioApplication.requestRecordPermission() else { throw Failure.noPermission }
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
        try audio.setActive(true)
        defer { try? audio.setCategory(.playback, mode: .default, policy: .longFormAudio) }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("dialogo.m4a")
        try? FileManager.default.removeItem(at: url)
        let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100,
                                       AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 96000]
        let recorder = try AVAudioRecorder(url: url, settings: settings)
        guard recorder.record(forDuration: seconds) else { throw Failure.recorder }
        try await Task.sleep(nanoseconds: UInt64((seconds + 0.3) * 1_000_000_000))
        recorder.stop()
        return url
    }
}
