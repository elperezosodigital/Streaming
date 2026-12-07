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
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: raw) == .ended,
                  let opts = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt,
                  AVAudioSession.InterruptionOptions(rawValue: opts).contains(.shouldResume) else { return }
            MainActor.assumeIsolated { self?.player.play() }
        }
    }

    static func configureSession() {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, policy: .longFormAudio)
    }

    // MARK: Controles

    func play(_ items: [MediaItem], startAt: Int = 0, shuffle: Bool = false) {
        guard !items.isEmpty else { return }
        original = items
        shuffled = shuffle
        if shuffle {
            var rest = items
            let first = startAt < items.count && startAt > 0 ? rest.remove(at: startAt) : nil
            rest.shuffle()
            queue = (first.map { [$0] } ?? []) + rest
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

    func pause() { player.pause() }

    func resume() {
        Self.configureSession()
        try? AVAudioSession.sharedInstance().setActive(true)
        if player.currentItem == nil { loadCurrent(autoplay: true) } else { player.play() }
    }

    func stop() {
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
        if index + 1 < queue.count { index += 1 } else if repeatMode == .all { index = 0 } else { pause(); seek(to: 0); return }
        loadCurrent(autoplay: true)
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
            rest.shuffle()
            queue = [cur] + rest
            index = 0
        } else {
            queue = original
            index = original.firstIndex(of: cur) ?? 0
        }
    }

    func cycleRepeat() {
        repeatMode = repeatMode == .off ? .all : repeatMode == .all ? .one : .off
    }

    // MARK: Carga

    private func loadCurrent(autoplay: Bool) {
        guard let item = current else { return }
        // Para Explorar ("Lo más escuchado") y la radio ("Escuchadas recientemente").
        if autoplay {
            let api = AppModel.shared.api
            if item.isRadio { Task { await api.stationPlayed(item.stationId) } }
            else if item.isAudio { Task { await api.played(item.id) } }
        }
        Self.configureSession()
        try? AVAudioSession.sharedInstance().setActive(true)
        let api = AppModel.shared.api
        let playerItem = AVPlayerItem(url: item.isRadio ? api.radioURL(item) : api.audioURL(item))
        // Deja que iOS dé el Dolby Atmos (multicanal) como Audio espacial con AirPods, HomePod o Apple TV.
        playerItem.allowedAudioSpatializationFormats = .monoStereoAndMultichannel
        liveTitle = nil
        if item.isRadio { icy.attach(to: playerItem) }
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
            MainActor.assumeIsolated { if self?.isRadio == true { self?.retryRadio() } }
        }
        player.replaceCurrentItem(with: playerItem)
        position = 0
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
