import AVFoundation
import MediaPlayer
import Observation
import UIKit
import WidgetKit

/// Reproductor de música. Sigue sonando con la pantalla apagada o en otra app, y se controla desde
/// la pantalla de bloqueo, el Centro de control, los audífonos, el widget, CarPlay y Siri.
@MainActor
@Observable
final class AudioPlayer {
    static let shared = AudioPlayer()

    private(set) var queue: [MediaItem] = []
    private(set) var index = 0
    private(set) var isPlaying = false
    private(set) var position: Double = 0
    private(set) var duration: Double = 0
    private(set) var artwork: UIImage?
    /// Radio: la canción que está sonando, si la emisora la manda dentro de la señal (ICY).
    private(set) var liveTitle: String?
    var shuffled = false
    /// Aleatorio "sin fin": al acabarse la fila se mezcla otra tanda de la misma música y sigue sonando.
    private(set) var endless = false
    var repeatMode: RepeatMode = .off

    enum RepeatMode { case off, all, one }

    var current: MediaItem? { queue.indices.contains(index) ? queue[index] : nil }
    var upNext: [MediaItem] { queue.indices.contains(index + 1) ? Array(queue[(index + 1)...]) : [] }

    @ObservationIgnored private let player = AVPlayer()
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var endObserver: NSObjectProtocol?
    @ObservationIgnored private var statusObserver: NSKeyValueObservation?
    @ObservationIgnored private var original: [MediaItem] = []
    @ObservationIgnored private var lastSnapshot: NowPlayingSnapshot?
    @ObservationIgnored private var failObserver: NSObjectProtocol?
    @ObservationIgnored private var radioRetries = 0
    @ObservationIgnored private var wantsEndless = false
    @ObservationIgnored private var itemStatusObserver: NSKeyValueObservation?
    /// Canciones seguidas que no se pudieron reproducir: se saltan, pero si fallan muchas se detiene.
    @ObservationIgnored private var failedInARow = 0
    /// El usuario quiere que suene (no la pausó él): tras una llamada u otra interrupción se reanuda sola.
    @ObservationIgnored private var wantsToPlay = false
    @ObservationIgnored private lazy var icy = IcyReader { [weak self] title in
        MainActor.assumeIsolated {
            guard let self, self.current?.isRadio == true, self.liveTitle != title else { return }
            self.liveTitle = title
            self.updateNowPlaying()
            self.publishSnapshot()
        }
    }

    var isRadio: Bool { current?.isRadio == true }

    private init() {
        player.automaticallyWaitsToMinimizeStalling = true
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600),
                                                      queue: .main) { [weak self] t in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.position = t.seconds.isFinite ? t.seconds : 0
                if let d = self.player.currentItem?.duration.seconds, d.isFinite, d > 0 { self.duration = d }
            }
        }
        statusObserver = player.observe(\.timeControlStatus, options: [.new]) { [weak self] p, _ in
            let playing = p.timeControlStatus != .paused
            let reallyPlaying = p.timeControlStatus == .playing
            Task { @MainActor in
                if reallyPlaying { self?.radioRetries = 0 }
                guard let self, self.isPlaying != playing else { return }
                self.isPlaying = playing
                self.updateNowPlaying()
                self.publishSnapshot()
            }
        }
        setupRemoteCommands()
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil,
                                               queue: .main) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let opts = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let type = raw.flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            MainActor.assumeIsolated { self?.handleInterruption(type, shouldResume: AVAudioSession.InterruptionOptions(rawValue: opts).contains(.shouldResume)) }
        }
        // Audífonos desconectados: iOS pausa la música y no debe volver sola después.
        NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil,
                                               queue: .main) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            guard raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:)) == .oldDeviceUnavailable else { return }
            MainActor.assumeIsolated { self?.wantsToPlay = false }
        }
        // Si iOS reinicia el sistema de audio (pasa a veces tras una llamada), se rearma la sesión y sigue.
        NotificationCenter.default.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil,
                                               queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.wantsToPlay else { return }
                AudioPlayer.configureSession()
                try? AVAudioSession.sharedInstance().setActive(true)
                self.loadCurrent(autoplay: true, keepPosition: true)
            }
        }
    }

    /// Llamadas, FaceTime, alarmas, Siri: iOS pausa la música. Al terminar, si sonaba antes, vuelve a sonar sola
    /// (como Apple Music), aunque iOS no mande "shouldResume" (muchas llamadas terminan sin esa marca).
    private func handleInterruption(_ type: AVAudioSession.InterruptionType?, shouldResume: Bool) {
        // Si el usuario la había pausado antes de la llamada, se queda pausada.
        guard type == .ended, wantsToPlay, current != nil else { return }
        resumeAfterCall(attempt: 0)
    }

    /// Justo al colgar, iOS a veces todavía no devuelve el audio: se reintenta unas veces.
    private func resumeAfterCall(attempt: Int) {
        Self.configureSession()
        do {
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            guard attempt < 5 else { return }
            Task { try? await Task.sleep(for: .seconds(1)); self.resumeAfterCall(attempt: attempt + 1) }
            return
        }
        // La radio en vivo se vuelve a sintonizar (la señal vieja ya quedó atrás); una canción sigue donde iba.
        if isRadio || player.currentItem == nil || player.currentItem?.status == .failed {
            loadCurrent(autoplay: true, keepPosition: !isRadio)
        } else {
            player.play()
        }
    }

    static func configureSession() {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, policy: .longFormAudio)
    }

    // MARK: Controles

    /// `endless`: para el Aleatorio de toda la biblioteca: nunca se detiene, al acabarse vuelve a mezclar.
    func play(_ items: [MediaItem], startAt: Int = 0, shuffle: Bool = false, endless: Bool = false) {
        guard !items.isEmpty else { return }
        original = items
        shuffled = shuffle
        wantsEndless = endless && items.count > 1 && !items.contains(where: \.isRadio)
        self.endless = shuffle && wantsEndless
        failedInARow = 0
        if shuffle {
            var rest = items
            let first = startAt < items.count && startAt > 0 ? rest.remove(at: startAt) : nil
            queue = (first.map { [$0] } ?? []) + ShuffleHistory.order(rest)
            index = 0
        } else {
            queue = items
            index = min(max(0, startAt), items.count - 1)
        }
        loadCurrent(autoplay: true)
    }

    func playNext(_ item: MediaItem) {
        if queue.isEmpty { play([item]); return }
        queue.insert(item, at: index + 1)
    }

    func addToQueue(_ item: MediaItem) {
        if queue.isEmpty { play([item]); return }
        queue.append(item)
    }

    func togglePlay() {
        if current == nil { return }
        if isPlaying { pause() } else { resume() }
    }

    func pause() { wantsToPlay = false; player.pause() }

    func resume() {
        Self.configureSession()
        try? AVAudioSession.sharedInstance().setActive(true)
        wantsToPlay = true
        if player.currentItem == nil { loadCurrent(autoplay: true) } else { player.play() }
    }

    func stop() {
        wantsToPlay = false
        player.pause()
        player.replaceCurrentItem(with: nil)
        queue = []
        index = 0
        artwork = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        SharedState.save(.empty)
        SharedState.saveArtwork(nil)
        reloadWidgets()
    }

    func next() {
        guard !queue.isEmpty else { return }
        if isRadio { index = (index + 1) % queue.count; loadCurrent(autoplay: true); return }
        if index + 1 >= queue.count, endless { refillShuffle() }
        if index + 1 < queue.count { index += 1 } else if repeatMode == .all { index = 0 } else { pause(); seek(to: 0); return }
        loadCurrent(autoplay: true)
    }

    /// Agrega otra tanda mezclada al final de la fila (lo menos escuchado primero) y quita
    /// de atrás lo ya sonado, para que la fila no crezca sin límite.
    private func refillShuffle() {
        var batch = ShuffleHistory.order(original)
        // Que no se repita la canción que acaba de sonar.
        if batch.count > 1, batch.first == current { batch.append(batch.removeFirst()) }
        queue += batch
        let drop = max(0, index - 50)
        if drop > 0 { queue.removeFirst(drop); index -= drop }
    }

    func previous() {
        guard !queue.isEmpty else { return }
        if isRadio { index = (index - 1 + queue.count) % queue.count; loadCurrent(autoplay: true); return }
        if position > 3 || index == 0 { seek(to: 0); return }
        index -= 1
        loadCurrent(autoplay: true)
    }

    func jump(to i: Int) {
        guard queue.indices.contains(i) else { return }
        index = i
        loadCurrent(autoplay: true)
    }

    func seek(to seconds: Double) {
        position = seconds
        player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600)) { [weak self] _ in
            Task { @MainActor in self?.updateNowPlaying() }
        }
    }

    func toggleShuffle() {
        guard let cur = current else { return }
        shuffled.toggle()
        if shuffled {
            var rest = queue
            rest.remove(at: index)
            queue = [cur] + ShuffleHistory.order(rest)
            index = 0
            endless = wantsEndless
        } else {
            endless = false
            queue = original
            index = original.firstIndex(of: cur) ?? 0
        }
    }

    func cycleRepeat() {
        repeatMode = repeatMode == .off ? .all : repeatMode == .all ? .one : .off
    }

    // MARK: Carga

    private func loadCurrent(autoplay: Bool, keepPosition: Bool = false) {
        guard let item = current else { return }
        let resumeAt = keepPosition && !item.isRadio ? position : 0
        // Para Explorar ("Lo más escuchado") y la radio ("Escuchadas recientemente").
        if autoplay { wantsToPlay = true }
        if autoplay && !keepPosition {
            let api = AppModel.shared.api
            if item.isRadio { Task { await api.stationPlayed(item.stationId) } }
            else if item.isAudio { Task { await api.played(item.id) }; ShuffleHistory.heard(item.id) }
        }
        Self.configureSession()
        try? AVAudioSession.sharedInstance().setActive(true)
        let api = AppModel.shared.api
        let playerItem = AVPlayerItem(url: item.isRadio ? api.radioURL(item) : api.audioURL(item))
        // Deja que iOS dé el Dolby Atmos (multicanal) como Audio espacial con AirPods, HomePod o Apple TV.
        playerItem.allowedAudioSpatializationFormats = .monoStereoAndMultichannel
        // Canción: que baje bastante por adelantado. Así, si otra app (Google Maps bajando el mapa) o la
        // misma TicoVibes usan la red un momento, la música no se queda sin datos y no se corta.
        if !item.isRadio { playerItem.preferredForwardBufferDuration = 180 }
        liveTitle = nil
        if item.isRadio { icy.attach(to: playerItem) }
        let itemId = item.id
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        if let failObserver { NotificationCenter.default.removeObserver(failObserver) }
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: playerItem,
                                                             queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.isRadio { self.retryRadio(); return }
                if self.repeatMode == .one { self.seek(to: 0); self.player.play() } else { self.next() }
            }
        }
        // Radio: si la emisora corta la señal, se vuelve a sintonizar (hasta 3 veces seguidas).
        failObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: playerItem,
                                                              queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                if self?.isRadio == true { self?.retryRadio() } else { self?.skipFailed(id: itemId) }
            }
        }
        // Canción que no se puede abrir (archivo dañado, formato que el iPhone no lee, corte de red):
        // antes la música se quedaba parada ahí; ahora se salta a la siguiente.
        itemStatusObserver = playerItem.observe(\.status, options: [.new]) { [weak self] it, _ in
            let failed = it.status == .failed, ready = it.status == .readyToPlay
            Task { @MainActor in
                guard let self, self.current?.id == itemId, !self.isRadio else { return }
                if failed { self.skipFailed(id: itemId) } else if ready { self.failedInARow = 0 }
            }
        }
        player.replaceCurrentItem(with: playerItem)
        if resumeAt > 1 { player.seek(to: CMTime(seconds: resumeAt, preferredTimescale: 600)) }
        position = resumeAt
        duration = item.seconds
        artwork = nil
        if autoplay { player.play() }
        updateNowPlaying()
        publishSnapshot()
        let id = item.id
        let artURL = item.isRadio ? api.radioLogoURL(item) : api.artURL(id)
        Task {
            var data: Data?
            if let artURL { data = try? await URLSession.shared.data(from: artURL).0 }
            guard self.current?.id == id else { return }
            if let data, let img = UIImage(data: data) {
                self.artwork = img
                SharedState.saveArtwork(img.preparingThumbnail(of: CGSize(width: 400, height: 400))?.jpegData(compressionQuality: 0.85))
            } else {
                SharedState.saveArtwork(nil)
            }
            self.updateNowPlaying()
            self.publishSnapshot(force: true)
        }
    }

    private func skipFailed(id: String) {
        guard current?.id == id else { return }
        failedInARow += 1
        // Si fallan muchas seguidas (p. ej. se cayó la conexión con el servidor), se detiene en vez de dar vueltas.
        guard failedInARow <= 5 else { failedInARow = 0; pause(); return }
        next()
    }

    private func retryRadio() {
        guard isRadio, radioRetries < 3 else { radioRetries = 0; pause(); return }
        radioRetries += 1
        let id = current?.id
        Task {
            try? await Task.sleep(for: .seconds(2 * radioRetries))
            if self.current?.id == id { self.loadCurrent(autoplay: true) }
        }
    }

    // MARK: Pantalla de bloqueo y Centro de control

    private func updateNowPlaying() {
        guard let item = current else { return }
        if item.isRadio {
            var info: [String: Any] = [
                MPMediaItemPropertyTitle: liveTitle ?? item.title,
                MPMediaItemPropertyArtist: liveTitle == nil ? item.songArtist : item.title,
                MPNowPlayingInfoPropertyIsLiveStream: true,
                MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
                MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            ]
            if let img = artwork { info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img } }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            MPNowPlayingInfoCenter.default().playbackState = isPlaying ? .playing : .paused
            return
        }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: item.title,
            MPMediaItemPropertyArtist: item.songArtist,
            MPMediaItemPropertyAlbumTitle: item.albumName,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            MPNowPlayingInfoPropertyPlaybackQueueIndex: index,
            MPNowPlayingInfoPropertyPlaybackQueueCount: queue.count,
        ]
        if let img = artwork {
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = isPlaying ? .playing : .paused
    }

    private func setupRemoteCommands() {
        let c = MPRemoteCommandCenter.shared()
        c.playCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.resume() }; return .success }
        c.pauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.pause() }; return .success }
        c.togglePlayPauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.togglePlay() }; return .success }
        c.nextTrackCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.next() }; return .success }
        c.previousTrackCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.previous() }; return .success }
        c.changePlaybackPositionCommand.addTarget { [weak self] e in
            guard let e = e as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            MainActor.assumeIsolated { self?.seek(to: e.positionTime) }
            return .success
        }
    }

    // MARK: Widget

    func publishSnapshot(force: Bool = false) {
        let snap: NowPlayingSnapshot
        if let item = current {
            snap = NowPlayingSnapshot(title: item.title, artist: item.isRadio ? (liveTitle ?? item.songArtist) : item.songArtist,
                                      album: item.albumName, isPlaying: isPlaying,
                                      hasArtwork: artwork != nil, themeId: AppModel.shared.palette.id, updatedAt: Date())
        } else {
            snap = .empty
        }
        var a = snap, b = lastSnapshot ?? .empty
        a.updatedAt = .distantPast; b.updatedAt = .distantPast
        if !force && a == b && lastSnapshot != nil { return }
        lastSnapshot = snap
        SharedState.save(snap)
        reloadWidgets()
    }

    private func reloadWidgets() {
        WidgetCenter.shared.reloadAllTimelines()
        ControlCenter.shared.reloadAllControls()
    }
}

/// Lee el título de la canción que mandan las emisoras dentro de la señal (metadatos ICY "StreamTitle").
final class IcyReader: NSObject, AVPlayerItemMetadataOutputPushDelegate {
    private let onTitle: (String?) -> Void
    init(onTitle: @escaping (String?) -> Void) { self.onTitle = onTitle }

    func attach(to item: AVPlayerItem) {
        let out = AVPlayerItemMetadataOutput(identifiers: nil)
        out.setDelegate(self, queue: .main)
        item.add(out)
    }

    func metadataOutput(_ output: AVPlayerItemMetadataOutput, didOutputTimedMetadataGroups groups: [AVTimedMetadataGroup],
                        from track: AVPlayerItemTrack?) {
        let items = groups.flatMap(\.items)
        let title = items.first { $0.identifier == .icyMetadataStreamTitle || $0.commonKey == .commonKeyTitle }?.stringValue?
            .trimmingCharacters(in: .whitespaces)
        onTitle(title?.isEmpty == false && title != "-" ? title : nil)
    }
}

/// Recuerda qué canciones sonaron hace poco (en este aparato), para que cada vez que se toca
/// Aleatorio empiece por lo que no se ha escuchado últimamente y no salgan siempre las mismas.
enum ShuffleHistory {
    private static let key = "shuffleHistory"
    private static let limit = 2000

    /// Lo nunca o hace mucho escuchado va primero (mezclado); lo reciente va al final, también mezclado.
    static func order(_ items: [MediaItem]) -> [MediaItem] {
        let recent = UserDefaults.standard.stringArray(forKey: key) ?? []
        guard !recent.isEmpty else { return items.shuffled() }
        var rank: [String: Int] = [:]
        for (i, id) in recent.enumerated() { rank[id] = i }   // 0 = lo más viejo
        let fresh = items.filter { rank[$0.id] == nil }.shuffled()
        // Lo escuchado se divide en dos mitades (más viejo / más reciente) y cada mitad se mezcla.
        let heard = items.filter { rank[$0.id] != nil }.sorted { rank[$0.id]! < rank[$1.id]! }
        let half = heard.count / 2
        return fresh + Array(heard[..<half]).shuffled() + Array(heard[half...]).shuffled()
    }

    static func heard(_ id: String) {
        var recent = UserDefaults.standard.stringArray(forKey: key) ?? []
        recent.removeAll { $0 == id }
        recent.append(id)
        if recent.count > limit { recent.removeFirst(recent.count - limit) }
        UserDefaults.standard.set(recent, forKey: key)
    }
}
