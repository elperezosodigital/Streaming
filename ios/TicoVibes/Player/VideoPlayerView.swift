import AVFoundation
import AVKit
import Network
import Observation
import SwiftUI

/// Estado del reproductor de video.
@MainActor
@Observable
final class VideoModel {
    let player = AVPlayer()
    private(set) var item: MediaItem
    var quality: VideoQuality
    private(set) var isPlaying = false
    private(set) var position: Double = 0
    private(set) var duration: Double = 0
    private(set) var buffering = true
    private(set) var failed: String?
    private(set) var subtitleIndex: Int?
    private(set) var subtitleText: String?
    private(set) var finished = false
    var showControls = true

    @ObservationIgnored private var cues: [Cue] = []
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var statusObs: NSKeyValueObservation?
    @ObservationIgnored private var itemObs: NSKeyValueObservation?
    @ObservationIgnored private var endObs: NSObjectProtocol?
    @ObservationIgnored private var lastSaved: Double = 0
    @ObservationIgnored private var hideTask: Task<Void, Never>?

    var nextEpisode: MediaItem? {
        guard let sid = item.showId, let show = AppModel.shared.library.show(sid),
              let i = show.episodes.firstIndex(of: item), i + 1 < show.episodes.count else { return nil }
        return show.episodes[i + 1]
    }

    init(item: MediaItem, quality: VideoQuality) {
        self.item = item
        self.quality = quality
        duration = item.seconds
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600),
                                                      queue: .main) { [weak self] t in
            MainActor.assumeIsolated { self?.tick(t.seconds) }
        }
        statusObs = player.observe(\.timeControlStatus, options: [.new]) { [weak self] p, _ in
            let status = p.timeControlStatus
            Task { @MainActor in
                self?.isPlaying = status != .paused
                self?.buffering = status == .waitingToPlayAtSpecifiedRate
            }
        }
    }

    func start() {
        AudioPlayer.shared.pause()
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        try? AVAudioSession.sharedInstance().setActive(true)
        let resume = AppModel.shared.position(of: item.id)
        load(at: resume > 15 ? resume : 0)
        if let subs = item.subtitles, !subs.isEmpty {
            // Si hay subtítulos en español, se encienden solos.
            if let es = subs.firstIndex(where: { ($0.lang ?? "").hasPrefix("es") || ($0.label ?? "").lowercased().contains("espa") }) {
                selectSubtitle(es)
            }
        }
        scheduleHide()
    }

    private(set) var sourceNote: String?

    private func load(at seconds: Double) {
        let item = self.item, quality = self.quality
        let api = AppModel.shared.api
        let liviana = AppModel.shared.library.livianaReady.contains(item.id)
        Task {
            let (url, note) = await api.playbackURL(item, quality: quality, livianaReady: liviana)
            guard self.item.id == item.id, self.quality == quality else { return }
            self.sourceNote = note
            self.play(url, at: seconds)
        }
    }

    private func play(_ url: URL, at seconds: Double) {
        let pi = AVPlayerItem(url: url)
        pi.preferredForwardBufferDuration = 30
        failed = nil
        finished = false
        itemObs = pi.observe(\.status, options: [.new]) { [weak self] it, _ in
            let status = it.status
            let message = it.error?.localizedDescription
            Task { @MainActor in
                guard let self else { return }
                if status == .failed {
                    self.failed = message ?? "No se pudo reproducir."
                } else if status == .readyToPlay {
                    if let d = self.player.currentItem?.duration.seconds, d.isFinite, d > 0 { self.duration = d }
                }
            }
        }
        if let endObs { NotificationCenter.default.removeObserver(endObs) }
        endObs = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: pi, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.finished = true
                self.showControls = true
                self.save(force: true)
            }
        }
        player.replaceCurrentItem(with: pi)
        if seconds > 0 { player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) }
        position = seconds
        player.play()
    }

    private func tick(_ t: Double) {
        guard t.isFinite else { return }
        position = t
        subtitleText = cues.isEmpty ? nil : WebVTT.cue(at: t, in: cues)
        if abs(t - lastSaved) >= 10 { save() }
    }

    func save(force: Bool = false) {
        guard duration > 0, force || position > 15 else { return }
        lastSaved = position
        AppModel.shared.saveProgress(item, seconds: finished ? duration : position, duration: duration)
    }

    func togglePlay() {
        if isPlaying { player.pause() } else {
            if finished { seek(to: 0) }
            player.play()
        }
        scheduleHide()
    }

    func seek(to seconds: Double) {
        let s = max(0, min(seconds, max(0, duration - 1)))
        position = s
        finished = false
        player.seek(to: CMTime(seconds: s, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func skip(_ delta: Double) { seek(to: position + delta); scheduleHide() }

    func change(quality q: VideoQuality) {
        guard q != quality else { return }
        quality = q
        load(at: position)
    }

    func selectSubtitle(_ index: Int?) {
        subtitleIndex = index
        cues = []
        subtitleText = nil
        guard let index else { return }
        let url = AppModel.shared.api.subtitleURL(item.id, index: index)
        Task {
            guard let data = try? await URLSession.shared.data(from: url).0 else { return }
            let text = String(data: data, encoding: .utf8) ?? String(decoding: data, as: UTF8.self)
            if self.subtitleIndex == index { self.cues = WebVTT.parse(text) }
        }
    }

    /// Pide a la PC una copia MP4 con el video intacto (minutos, sin reconvertir); la próxima vez se ve directo.
    func prepareOriginal() {
        let id = item.id
        Task {
            do {
                let s = try await AppModel.shared.api.prepareDownload(id, quality: "original")
                sourceNote = s.ready ? "El original ya está listo: elige Original otra vez." : "La PC está preparando el original. En unos minutos se verá sin trabarse."
            } catch {
                sourceNote = (error as? ApiError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func playNextEpisode() {
        guard let next = nextEpisode else { return }
        save(force: true)
        item = next
        duration = next.seconds
        selectSubtitle(nil)
        load(at: AppModel.shared.position(of: next.id))
    }

    func scheduleHide() {
        hideTask?.cancel()
        hideTask = Task {
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled && self.isPlaying { withAnimation { self.showControls = false } }
        }
    }

    @ObservationIgnored private var closed = false

    func close() {
        guard !closed else { return }
        closed = true
        save()
        player.pause()
        player.replaceCurrentItem(with: nil)
        hideTask?.cancel()
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        if let endObs { NotificationCenter.default.removeObserver(endObs) }
        timeObserver = nil
    }
}

/// Elige la calidad según la red: wifi -> la preferida; datos móviles -> la de datos.
enum NetworkQuality {
    private static let monitor: NWPathMonitor = {
        let m = NWPathMonitor()
        m.start(queue: .global(qos: .utility))
        return m
    }()

    static var isExpensive: Bool { monitor.currentPath.isExpensive }

    @MainActor static func suggested() -> VideoQuality {
        isExpensive ? AppModel.shared.cellularQuality : AppModel.shared.preferredQuality
    }
}

/// Capa de video con Imagen en imagen.
struct PlayerLayerView: UIViewRepresentable {
    let player: AVPlayer

    final class LayerView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
        var pip: AVPictureInPictureController?
    }

    func makeUIView(context: Context) -> LayerView {
        let v = LayerView()
        v.backgroundColor = .black
        v.playerLayer.player = player
        v.playerLayer.videoGravity = .resizeAspect
        if AVPictureInPictureController.isPictureInPictureSupported() {
            v.pip = AVPictureInPictureController(playerLayer: v.playerLayer)
            v.pip?.canStartPictureInPictureAutomaticallyFromInline = true
        }
        return v
    }

    func updateUIView(_ uiView: LayerView, context: Context) {}
}

struct AirPlayButton: UIViewRepresentable {
    var tint: UIColor = .white
    func makeUIView(context: Context) -> AVRoutePickerView {
        let v = AVRoutePickerView()
        v.tintColor = tint
        v.activeTintColor = tint
        v.prioritizesVideoDevices = true
        return v
    }
    func updateUIView(_ uiView: AVRoutePickerView, context: Context) {}
}

/// Pantalla completa del reproductor de video, con calidad, subtítulos, AirPlay y siguiente episodio.
struct VideoPlayerView: View {
    @State private var model: VideoModel
    @Environment(\.dismiss) private var dismiss
    @State private var scrubbing: Double?

    init(item: MediaItem, quality: VideoQuality? = nil) {
        _model = State(initialValue: VideoModel(item: item, quality: quality ?? NetworkQuality.suggested()))
    }

    var body: some View {
        let pal = AppModel.shared.palette
        ZStack {
            Color.black.ignoresSafeArea()
            PlayerLayerView(player: model.player).ignoresSafeArea()
                .onTapGesture {
                    withAnimation(.easeInOut(duration: 0.2)) { model.showControls.toggle() }
                    if model.showControls { model.scheduleHide() }
                }

            if let text = model.subtitleText {
                VStack {
                    Spacer()
                    Text(text)
                        .font(.system(size: 20, weight: .semibold))
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.white)
                        .shadow(color: .black, radius: 2)
                        .padding(.horizontal, 10).padding(.vertical, 4)
                        .background(.black.opacity(0.45), in: RoundedRectangle(cornerRadius: 6))
                        .padding(.bottom, model.showControls ? 110 : 30)
                }
                .padding(.horizontal, 30)
                .allowsHitTesting(false)
            }

            if model.buffering && model.failed == nil {
                ProgressView().controlSize(.large).tint(.white)
            }

            if let failed = model.failed {
                VStack(spacing: 12) {
                    Image(systemName: "exclamationmark.triangle").font(.largeTitle)
                    Text(failed).multilineTextAlignment(.center)
                    if model.quality != .q720 {
                        Button("Probar en 720p") { model.change(quality: .q720) }
                            .buttonStyle(TicoButtonStyle(palette: pal))
                    }
                }
                .foregroundStyle(.white)
                .padding(30)
            }

            if model.showControls { controls(pal).transition(.opacity) }
        }
        .statusBarHidden(!model.showControls)
        .persistentSystemOverlays(.hidden)
        .onAppear { model.start() }
        .onDisappear { model.close() }
    }

    /// Cierra el reproductor y vuelve a los menús. Se quita la película directamente del
    /// modelo (no solo con dismiss()), porque dismiss() a veces no cierra la pantalla completa.
    private func closePlayer() {
        model.close()
        AppModel.shared.watching = nil
        dismiss()
    }

    @ViewBuilder
    private func controls(_ pal: TicoPalette) -> some View {
        ZStack {
            LinearGradient(colors: [.black.opacity(0.7), .clear, .clear, .black.opacity(0.8)], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
                .allowsHitTesting(false)
            VStack {
                HStack(spacing: 18) {
                    Button { closePlayer() } label: {
                        Image(systemName: "xmark").font(.title3.weight(.semibold))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Cerrar")
                    VStack(alignment: .leading, spacing: 2) {
                        Text(model.item.showName ?? model.item.title).font(.headline).lineLimit(1)
                        if model.item.isEpisode {
                            Text("\(model.item.episodeLabel) · \(model.item.title)").font(.caption).opacity(0.8).lineLimit(1)
                        }
                        if let note = model.sourceNote {
                            Text(note).font(.caption2).opacity(0.75).lineLimit(2)
                        }
                    }
                    Spacer()
                    AirPlayButton().frame(width: 30, height: 30)
                    menuButton
                }
                .padding(.horizontal, 20).padding(.top, 8)

                Spacer()

                HStack(spacing: 56) {
                    Button { model.skip(-10) } label: { Image(systemName: "gobackward.10").font(.system(size: 30)) }
                    Button { model.togglePlay() } label: {
                        Image(systemName: model.finished ? "arrow.counterclockwise" : model.isPlaying ? "pause.fill" : "play.fill")
                            .font(.system(size: 46))
                    }
                    Button { model.skip(30) } label: { Image(systemName: "goforward.30").font(.system(size: 30)) }
                }

                Spacer()

                if model.finished, let next = model.nextEpisode {
                    Button { model.playNextEpisode() } label: {
                        Label("Siguiente: \(next.episodeLabel)", systemImage: "forward.end.fill")
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal))
                    .padding(.bottom, 8)
                }

                VStack(spacing: 4) {
                    Slider(value: Binding(get: { scrubbing ?? model.position },
                                          set: { scrubbing = $0 }),
                           in: 0...max(1, model.duration)) { editing in
                        if !editing, let s = scrubbing { model.seek(to: s); scrubbing = nil; model.scheduleHide() }
                    }
                    .tint(pal.accent)
                    HStack {
                        Text(formatTime(scrubbing ?? model.position))
                        Spacer()
                        Text("-" + formatTime(max(0, model.duration - (scrubbing ?? model.position))))
                    }
                    .font(.caption.monospacedDigit())
                    .opacity(0.85)
                }
                .padding(.horizontal, 20).padding(.bottom, 12)
            }
            .foregroundStyle(.white)
        }
    }

    private var menuButton: some View {
        Menu {
            if LocalFiles.shared.file(for: model.item.id) != nil {
                Section("Calidad") { Label("Viendo la descarga (sin conexión)", systemImage: "arrow.down.circle.fill") }
            } else {
            Section("Calidad") {
                ForEach(VideoQuality.allCases) { q in
                    Button {
                        model.change(quality: q)
                    } label: {
                        if q == model.quality { Label(qualityLabel(q), systemImage: "checkmark") } else { Text(qualityLabel(q)) }
                    }
                }
            }
            }
            if !model.item.playsDirectly && LocalFiles.shared.file(for: model.item.id) == nil {
                Section("Para que no se trabe") {
                    Button { model.prepareOriginal() } label: {
                        Label("Preparar el original en la PC (usa espacio en disco)", systemImage: "wand.and.stars")
                    }
                }
            }
            if let subs = model.item.subtitles, !subs.isEmpty {
                Section("Subtítulos") {
                    Button { model.selectSubtitle(nil) } label: {
                        if model.subtitleIndex == nil { Label("Sin subtítulos", systemImage: "checkmark") } else { Text("Sin subtítulos") }
                    }
                    ForEach(Array(subs.enumerated()), id: \.offset) { i, s in
                        Button { model.selectSubtitle(i) } label: {
                            let name = s.label ?? s.lang ?? "Subtítulo \(i + 1)"
                            if model.subtitleIndex == i { Label(name, systemImage: "checkmark") } else { Text(name) }
                        }
                    }
                }
            }
        } label: {
            Image(systemName: "gearshape").font(.title3)
        }
    }

    private func qualityLabel(_ q: VideoQuality) -> String {
        if q == .original {
            let res = model.item.resolutionLabel.map { " (\($0))" } ?? ""
            return model.item.playsDirectly ? "Original\(res)" : "Máxima: 1080p"
        }
        return q.label
    }
}

func formatTime(_ s: Double) -> String {
    guard s.isFinite else { return "0:00" }
    let t = Int(s)
    let h = t / 3600, m = (t % 3600) / 60, sec = t % 60
    return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%d:%02d", m, sec)
}
