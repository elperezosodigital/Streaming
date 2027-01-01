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
    /// El servidor se está actualizando: el video quedó en pausa y sigue solo cuando vuelve.
    private(set) var updating = false

    @ObservationIgnored private var cues: [Cue] = []
    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var statusObs: NSKeyValueObservation?
    @ObservationIgnored private var itemObs: NSKeyValueObservation?
    @ObservationIgnored private var endObs: NSObjectProtocol?
    @ObservationIgnored private var lastSaved: Double = 0
    @ObservationIgnored private var hideTask: Task<Void, Never>?
    @ObservationIgnored private var watchTask: Task<Void, Never>?
    @ObservationIgnored private var resumeAt: Double = 0

    // MARK: Funciones tipo Netflix
    /// Pista de audio elegida (otro idioma); 0 = la que trae el archivo de primera.
    private(set) var audioPick = 0
    /// Cuenta regresiva al siguiente episodio (segundos que faltan) mientras salen los créditos.
    private(set) var nextUpLeft: Int?
    private(set) var nextUpShown = false
    private(set) var stillWatching = false
    /// Miniaturas al adelantar.
    private(set) var trick: TrickplayInfo?
    @ObservationIgnored private var sheets: [Int: UIImage] = [:]
    @ObservationIgnored private var loadingSheets: Set<Int> = []
    private(set) var sheetsVersion = 0
    @ObservationIgnored private var nextUpTask: Task<Void, Never>?
    @ObservationIgnored private var nextUpDismissedFor: String?
    @ObservationIgnored private var skippedIntroFor: String?
    @ObservationIgnored private var autoNexts = 0
    @ObservationIgnored private var lastTouch = Date()
    @ObservationIgnored weak var pip: AVPictureInPictureController?
    var prefs: VideoPrefs { AppModel.shared.videoPrefs }

    // MARK: Video y TV en vivo
    /// Realce de diálogos y volumen parejo: el server rearma el audio (HLS con ?voz=1).
    private(set) var voz = false
    /// Canal propio 24/7 que se está viendo: al terminar sigue con lo que toca.
    @ObservationIgnored private var canal: String?
    /// Modo cine: título del tráiler que pasa antes de la película (nil = ya no hay tráilers).
    private(set) var cinemaTitle: String?
    @ObservationIgnored private var trailers: [Api.CinemaTrailer] = []
    @ObservationIgnored private var cinemaResume: Double = 0
    /// Escena que se está marcando (segundo de inicio) y la que falta guardar (inicio, fin).
    private(set) var sceneStart: Double?
    var pendingScene: (Double, Double)?

    // MARK: Extras con IA (capítulos, ¿qué ha pasado?, quién sale y versión mejorada). Igual que Android.
    private(set) var ia: IaVideoInfo?
    /// Viendo la versión «Mejorada» (se recuerda para el próximo video que la tenga).
    private(set) var mejorada = false
    private(set) var caras: [IaPersona]?
    private(set) var carasMsg: String?
    var capitulos: [IaCapitulo] { ia?.capitulos ?? [] }

    private func loadIa() {
        ia = nil; caras = nil; carasMsg = nil; mejorada = false
        let id = item.id
        guard LocalFiles.shared.file(for: id) == nil, !AppModel.shared.away else { return }
        Task {
            guard let x = try? await AppModel.shared.api.iaVideo(id), self.item.id == id else { return }
            self.ia = x
            if x.mejorada == true, UserDefaults.standard.bool(forKey: "calidadMejorada"), !self.mejorada {
                self.mejorada = true
                self.load(at: self.position)
            }
        }
    }

    func setMejorada(_ on: Bool) {
        guard on != mejorada else { return }
        mejorada = on
        UserDefaults.standard.set(on, forKey: "calidadMejorada")
        if !updating { load(at: position) }
    }

    /// Al pausar: quién sale en pantalla en ese momento (si el server ya revisó el video).
    func buscarCaras() {
        guard ia?.caras == true else { return }
        let id = item.id, t = position
        carasMsg = "Buscando quién sale…"
        caras = nil
        Task {
            do {
                let r = try await AppModel.shared.api.iaCaras(id, t: t)
                guard self.item.id == id else { return }
                self.caras = r.personas
                self.carasMsg = !r.revisado ? "Este video todavía no se ha revisado (se hace de noche)."
                    : r.personas.isEmpty ? "No se reconoce a nadie del reparto en esta parte." : nil
            } catch { self.carasMsg = nil }
        }
    }

    var nextEpisode: MediaItem? {
        let lib = AppModel.shared.library
        let cur = lib.main(of: item) // si se ve otra versión (doblada, 4K…), se busca el episodio principal
        guard let sid = item.showId, let show = lib.show(sid),
              let i = show.episodes.firstIndex(where: { $0.id == cur.id }), i + 1 < show.episodes.count else { return nil }
        return AppModel.shared.preferredVersion(show.episodes[i + 1])
    }

    // MARK: Velocidad, retraso de subtítulos y versión
    private(set) var speed: Float = 1
    /// Retraso de los subtítulos en segundos (+ = salen después).
    private(set) var subDelay: Double = 0

    func setSpeed(_ s: Float) {
        touched()
        speed = s
        player.defaultRate = s
        if isPlaying { player.rate = s }
    }

    /// Ver juntos: corre un poquito más rápido o más lento (1,05 / 0,95) para alcanzar a los demás sin brincar.
    private(set) var jamFactor: Float = 1
    func jamRate(_ f: Float) {
        jamFactor = f
        let r = speed * f
        player.defaultRate = r
        if isPlaying, abs(player.rate - r) > 0.001 { player.rate = r }
    }

    func setSubDelay(_ d: Double) {
        touched()
        subDelay = d
        subtitleText = cues.isEmpty ? nil : WebVTT.cue(at: position - subDelay, in: cues)
    }

    /// Otras versiones del mismo título (4K, doblada…); comparten un solo progreso.
    var versions: [MediaItem] { AppModel.shared.library.main(of: item).versions ?? [] }

    /// Cambiar de versión desde el mismo segundo.
    func switchVersion(_ v: MediaItem) {
        guard v.id != item.id, !updating else { return }
        touched()
        save(force: true)
        let app = AppModel.shared
        app.setVersionPref(app.versionKey(item), v.versionLabel)
        let at = position
        item = v
        duration = v.seconds
        prepareExtras()
        load(at: at)
    }

    init(item: MediaItem, quality: VideoQuality) {
        self.item = item
        self.quality = quality
        duration = item.seconds
        voz = AppModel.shared.videoPrefs.dialogBoost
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
        let app = AppModel.shared
        let resume = app.position(of: item.id)
        canal = app.watchingCanal
        // Canal 24/7 o una frase encontrada en el buscador (IaViews.swift): empieza en ese segundo.
        let forced = app.watchingStart ?? app.watchStart
        app.watchingCanal = nil
        app.watchingStart = nil
        app.watchStart = nil
        prepareExtras()
        let at = forced ?? (resume > 15 ? resume : 0)
        // Modo cine: antes de una película (desde el principio) pasan tráilers de otras películas de la biblioteca.
        if canal == nil, forced == nil, prefs.cinema, !item.isEpisode, at < 60, LocalFiles.shared.file(for: item.id) == nil, !app.away {
            cinemaResume = at
            cinemaTitle = "Próximamente en TicoVibes"
            let id = item.id
            Task {
                let list = await app.api.cinema(id)
                guard !self.closed, self.item.id == id else { return }
                if list.isEmpty { self.endCinema() } else { self.trailers = list; self.playTrailer(0) }
            }
        } else {
            load(at: at)
        }
        scheduleHide()
        watchServer()
        watchIa()
        VerJuntos.shared.attach(self)
    }

    // MARK: Ver juntos
    @ObservationIgnored private var followPaused = false

    /// Lo que manda Ver juntos: la película o el episodio, el segundo y si corre o está en pausa.
    func follow(item new: MediaItem, position pos: Double, playing: Bool) {
        guard !closed, !updating else { return }
        if new.id != item.id {
            save(force: true)
            cancelNextUp()
            stillWatching = false
            item = new
            duration = new.seconds
            prepareExtras()
            followPaused = !playing
            load(at: pos)
            return
        }
        if abs(position - pos) > 2 { seek(to: pos) }
        if playing && !isPlaying { player.play() }
        if !playing && isPlaying { player.pause() }
    }

    /// Lo de cada video al empezar: idioma del audio y subtítulos según el perfil, y miniaturas.
    private func prepareExtras() {
        audioPick = 0
        if !prefs.audioLang.isEmpty, LocalFiles.shared.file(for: item.id) == nil,
           let t = item.audioTracks?.first(where: { $0.lang == prefs.audioLang }) { audioPick = t.n }
        selectSubtitle(defaultSubtitle())
        loadIa()
        nextUpLeft = nil; nextUpShown = false; nextUpTask?.cancel()
        trick = nil; sheets = [:]; loadingSheets = []
        let id = item.id
        if LocalFiles.shared.file(for: id) == nil {
            Task {
                // Si la PC aún las está haciendo, se pregunta otra vez en un minuto (hasta 3 veces).
                for _ in 0..<3 {
                    guard self.item.id == id, !self.closed else { return }
                    if let t = await AppModel.shared.api.trickplay(id), t.ready { if self.item.id == id { self.trick = t }; return }
                    try? await Task.sleep(for: .seconds(60))
                }
            }
        }
    }

    /// Idioma del audio que suena (para decidir los subtítulos).
    private var audioLanguage: String? {
        if let t = item.audioTracks?.first(where: { $0.n == audioPick }) { return t.lang }
        return item.audioTracks?.first?.lang
    }

    /// «auto»: en español si el audio no es español (si lo es, solo los forzados, que traducen carteles y otros idiomas).
    private func defaultSubtitle() -> Int? {
        guard let subs = item.subtitles, !subs.isEmpty, prefs.subLang != "off" else { return nil }
        var want = prefs.subLang
        if want == "auto" {
            if audioLanguage == "es" { return subs.firstIndex { $0.forced == true && ($0.lang ?? "").hasPrefix("es") } }
            want = "es"
        }
        return subs.firstIndex { $0.forced != true && (($0.lang ?? "").hasPrefix(want) || (want == "es" && ($0.label ?? "").lowercased().contains("espa"))) }
    }

    func touched() { lastTouch = Date(); autoNexts = 0 }

    // MARK: Intro y créditos

    var inIntro: Bool {
        guard let r = item.introRange else { return false }
        return position >= r.lowerBound && position < r.upperBound - 1
    }

    func skipIntro() {
        guard let r = item.introRange else { return }
        touched()
        seek(to: r.upperBound)
    }

    /// Desde dónde se ofrece el siguiente episodio: los créditos, o los últimos 25 s si no se sabe.
    private var creditsAt: Double {
        if let c = item.credits, c < duration { return c }
        return duration > 60 ? duration - 25 : .infinity
    }

    private func checkMarkers(_ t: Double) {
        if let r = item.introRange, prefs.autoSkipIntro, skippedIntroFor != item.id, t >= r.lowerBound, t < r.upperBound - 1 {
            skippedIntroFor = item.id
            seek(to: r.upperBound)
            return
        }
        guard nextEpisode != nil, isPlaying else { return }
        if t >= creditsAt, !nextUpShown, nextUpDismissedFor != item.id {
            // Tres episodios seguidos sin tocar nada: «¿Sigues viendo?» (igual que en la web y Android).
            if autoNexts >= 3 { askStillWatching(); return }
            showNextUp()
        } else if t < creditsAt - 2, nextUpShown {
            cancelNextUp()
        }
    }

    private func showNextUp() {
        nextUpShown = true
        nextUpTask?.cancel()
        guard prefs.autoNext else { nextUpLeft = nil; return }
        nextUpLeft = 10
        nextUpTask = Task { [weak self] in
            while let self, !Task.isCancelled, let left = self.nextUpLeft {
                try? await Task.sleep(for: .seconds(1))
                if Task.isCancelled { return }
                if !self.isPlaying { continue }
                if left <= 1 { self.autoNexts += 1; self.playNextEpisode(); return }
                self.nextUpLeft = left - 1
            }
        }
    }

    func cancelNextUp() {
        nextUpTask?.cancel()
        nextUpShown = false
        nextUpLeft = nil
    }

    /// «Ver créditos»: se queda en este episodio.
    func watchCredits() {
        touched()
        nextUpDismissedFor = item.id
        cancelNextUp()
    }

    private func askStillWatching() {
        stillWatching = true
        showControls = false
        player.pause()
    }

    func keepWatching() {
        stillWatching = false
        touched()
        if nextEpisode != nil, position >= creditsAt { playNextEpisode() } else { player.play() }
    }

    // MARK: Idioma del audio

    func selectAudio(_ n: Int) {
        guard n != audioPick else { return }
        touched()
        audioPick = n
        if updating { return }
        load(at: position)
    }

    // MARK: Miniaturas al adelantar

    /// La foto del segundo pedido, si ya está bajada (si no, la pide y avisa cuando llegue).
    func thumbnail(at seconds: Double) -> UIImage? {
        guard let t = trick, let iv = t.interval, let w = t.width, let h = t.height, let cols = t.cols, let rows = t.rows,
              let count = t.count, count > 0 else { return nil }
        let n = min(count - 1, max(0, Int(seconds / iv)))
        let per = cols * rows
        let sheet = n / per, k = n % per
        guard let img = sheets[sheet] else { loadSheet(sheet); return nil }
        let rect = CGRect(x: Double(k % cols) * w, y: Double(k / cols) * h, width: w, height: h)
        guard let cg = img.cgImage?.cropping(to: rect) else { return nil }
        return UIImage(cgImage: cg)
    }

    private func loadSheet(_ n: Int) {
        guard !loadingSheets.contains(n) else { return }
        loadingSheets.insert(n)
        let url = AppModel.shared.api.trickplaySheet(item.id, n)
        let id = item.id
        Task {
            guard let data = try? await URLSession.shared.data(from: url).0, let img = UIImage(data: data), self.item.id == id else {
                self.loadingSheets.remove(n); return
            }
            self.sheets[n] = img
            self.sheetsVersion += 1
        }
    }

    // MARK: Imagen en imagen

    var canPip: Bool { pip != nil }
    func togglePip() {
        guard let pip else { return }
        if pip.isPictureInPictureActive { pip.stopPictureInPicture() } else { pip.startPictureInPicture() }
    }

    // MARK: Actualización del servidor sin cortar
    // Mientras se ve algo del servidor, se le pregunta cada 5 s si se va a actualizar (/api/ping). Si sí, se pausa
    // y se suelta el video; cuando el servidor vuelve a contestar, sigue solo en el mismo punto. Igual en Android y web.

    private func watchServer() {
        watchTask?.cancel()
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                let wait: Double = self?.updating == true ? 3 : 5
                try? await Task.sleep(for: .seconds(wait))
                guard let self, !self.closed, !Task.isCancelled else { return }
                await self.checkServer()
            }
        }
    }

    private func checkServer() async {
        let api = AppModel.shared.api
        if updating {
            if let p = await api.ping(), p.maintenance != true, updating, !closed { resumeAfterUpdate() }
            return
        }
        // Una película descargada en el aparato no depende del servidor.
        guard isPlaying, LocalFiles.shared.file(for: item.id) == nil else { return }
        if let p = await api.ping(), p.maintenance == true, isPlaying, !updating, !closed { pauseForUpdate() }
    }

    private func pauseForUpdate() {
        save(force: true)
        resumeAt = position
        updating = true
        showControls = true
        hideTask?.cancel()
        player.pause()
        player.replaceCurrentItem(with: nil) // suelta la conexión para que el servidor pueda reiniciar
    }

    private func resumeAfterUpdate() {
        updating = false
        load(at: resumeAt)
        scheduleHide()
    }

    private(set) var sourceNote: String?

    private func load(at seconds: Double) {
        let item = self.item, quality = self.quality
        let api = AppModel.shared.api
        let liviana = AppModel.shared.library.livianaReady.contains(item.id)
        let mejor = mejorada && ia?.mejorada == true
        Task {
            let audio = self.audioPick
            let voz = self.voz
            let (url, note) = await api.playbackURL(item, quality: quality, livianaReady: liviana, audio: audio, voz: voz, mejorada: mejor)
            guard self.item.id == item.id, self.quality == quality, self.audioPick == audio, self.voz == voz, self.mejorada == mejor || !mejor else { return }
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
                DownloadManager.shared.episodeFinished(self.item)
                if let c = self.canal { self.nextOnChannel(c); return }
                // Series: al terminar pasa solo al siguiente (si la persona lo tiene así y no pidió ver los créditos).
                if self.prefs.autoNext, self.nextEpisode != nil, !self.stillWatching {
                    self.autoNexts += 1
                    self.playNextEpisode()
                }
            }
        }
        player.replaceCurrentItem(with: pi)
        if seconds > 0 { player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) }
        position = seconds
        if followPaused { followPaused = false } else { player.play() }
    }

    private func tick(_ t: Double) {
        guard t.isFinite, !updating, cinemaTitle == nil else { return }
        position = t
        if let s = sceneStart, t - s >= 60 { sceneStart = nil; pendingScene = (s, s + 60); player.pause() }
        subtitleText = cues.isEmpty ? nil : WebVTT.cue(at: t - subDelay, in: cues)
        if abs(t - lastSaved) >= 10 { save() }
        checkMarkers(t)
    }

    func save(force: Bool = false) {
        guard !updating, cinemaTitle == nil, duration > 0, force || position > 15 else { return }
        lastSaved = position
        AppModel.shared.saveProgress(item, seconds: finished ? duration : position, duration: duration)
    }

    func togglePlay() {
        if updating { return }
        touched()
        let pausing = isPlaying
        if isPlaying { player.pause() } else {
            if finished { seek(to: 0) }
            player.play()
        }
        // Avisa la pausa (o que sigue) para las señales de la casa inteligente.
        if duration > 0, !updating {
            AppModel.shared.saveProgress(item, seconds: position, duration: duration, paused: pausing)
        }
        scheduleHide()
    }

    func seek(to seconds: Double) {
        let s = max(0, min(seconds, max(0, duration - 1)))
        position = s
        finished = false
        player.seek(to: CMTime(seconds: s, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func skip(_ delta: Double) { touched(); seek(to: position + delta); scheduleHide() }

    func change(quality asked: VideoQuality) {
        let q = asked.capped(AppModel.shared.maxQuality)
        guard q != quality || mejorada else { return }
        quality = q
        if mejorada { mejorada = false; UserDefaults.standard.set(false, forKey: "calidadMejorada") }
        if updating { return } // al volver el servidor se carga con la calidad nueva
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

    // MARK: Realce de diálogos

    func toggleVoz() {
        touched()
        voz.toggle()
        var p = AppModel.shared.videoPrefs
        p.dialogBoost = voz
        AppModel.shared.saveVideoPrefs(p)
        if updating || cinemaTitle != nil { return }
        load(at: position)
    }

    // MARK: Modo cine

    private func playTrailer(_ i: Int) {
        guard i < trailers.count, !closed else { endCinema(); return }
        let t = trailers[i]
        cinemaTitle = "Tráiler \(i + 1) de \(trailers.count) · \(t.title)" + (t.year.map { " (\($0))" } ?? "")
        let pi = AVPlayerItem(url: AppModel.shared.api.url(t.url))
        itemObs = pi.observe(\.status, options: [.new]) { [weak self] it, _ in
            let failed = it.status == .failed
            Task { @MainActor in if failed { self?.playTrailer(i + 1) } }
        }
        if let endObs { NotificationCenter.default.removeObserver(endObs) }
        endObs = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: pi, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.playTrailer(i + 1) }
        }
        player.replaceCurrentItem(with: pi)
        player.play()
    }

    /// «Saltar tráilers» o se acabaron: empieza la película.
    func endCinema() {
        guard cinemaTitle != nil else { return }
        cinemaTitle = nil
        trailers = []
        load(at: cinemaResume)
    }

    // MARK: Canales propios 24/7

    /// Terminó el programa: el server dice qué toca ahora en el canal y desde qué segundo.
    private func nextOnChannel(_ c: String) {
        Task {
            let app = AppModel.shared, api = AppModel.shared.api
            let previousID = self.item.id
            guard let on = try? await api.ownChannelNow(c),
                  let next = try? await app.selectedVideo(on.itemId, using: api),
                  !self.closed, self.item.id == previousID else { return }
            self.cancelNextUp()
            self.item = next
            self.duration = next.seconds
            self.prepareExtras()
            self.load(at: on.offset)
        }
    }

    // MARK: Guardar una escena

    func markScene() { touched(); sceneStart = position }
    func cancelScene() { sceneStart = nil }
    func finishScene() {
        guard let s = sceneStart else { return }
        sceneStart = nil
        let end = min(position, s + 60)
        guard end - s >= 2 else { return }
        player.pause()
        pendingScene = (s, end)
    }

    func playNextEpisode() {
        guard let next = nextEpisode, !updating else { return }
        save(force: true)
        if position > duration * 0.9 { DownloadManager.shared.episodeFinished(item) }
        cancelNextUp()
        stillWatching = false
        item = next
        duration = next.seconds
        prepareExtras()
        let p = AppModel.shared.position(of: next.id)
        load(at: p > 15 ? p : 0)
        scheduleHide()
    }

    func scheduleHide() {
        hideTask?.cancel()
        hideTask = Task {
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled && self.isPlaying { withAnimation { self.showControls = false } }
        }
    }

    @ObservationIgnored private var closed = false

    // MARK: Inteligencia artificial (IaViews.swift). Igual que IaPlayer.kt de Android.
    /// Reparto que se ve a la izquierda mientras el video está en pausa.
    private(set) var castShown: [Api.CastMember]?
    /// Botón «Lo que pasó antes» (primeros 40 segundos de un episodio que tiene anteriores).
    private(set) var beforeAvailable = false
    private(set) var beforeEpisodes: [Api.AntesEp] = []
    var beforeOpen = false
    @ObservationIgnored private var castCache: [String: [Api.CastMember]] = [:]
    @ObservationIgnored private var castLoading: Set<String> = []
    @ObservationIgnored private var beforeFor: String?
    @ObservationIgnored private var beforeHiddenFor: String?
    @ObservationIgnored private var pausedSince: Date?
    @ObservationIgnored private var iaTask: Task<Void, Never>?

    private func watchIa() {
        iaTask?.cancel()
        iaTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                guard let self, !self.closed else { return }
                self.checkIa()
            }
        }
    }

    private func checkIa() {
        let it = item
        let local = LocalFiles.shared.file(for: it.id) != nil
        if it.isEpisode && !local && position < 40 && beforeHiddenFor != it.id && !updating {
            if beforeFor != it.id {
                beforeFor = it.id
                beforeAvailable = false
                beforeEpisodes = []
                Task {
                    let eps = (try? await AppModel.shared.api.antes(it.id)) ?? []
                    if self.item.id == it.id && !eps.isEmpty { self.beforeEpisodes = eps; self.beforeAvailable = self.beforeHiddenFor != it.id }
                }
            }
        } else if beforeAvailable {
            beforeAvailable = false
        }
        // Reparto: en pausa (sin estar cargando) por casi un segundo.
        let paused = !isPlaying && !buffering && failed == nil && !finished && !stillWatching && !updating && duration > 0 && !local
        if !paused {
            pausedSince = nil
            if castShown != nil { castShown = nil }
            return
        }
        if pausedSince == nil { pausedSince = Date() }
        guard castShown == nil, let since = pausedSince, Date().timeIntervalSince(since) > 0.9 else { return }
        if let c = castCache[it.id] {
            if !c.isEmpty { castShown = c }
            return
        }
        guard !castLoading.contains(it.id) else { return }
        castLoading.insert(it.id)
        Task {
            let c = (try? await AppModel.shared.api.reparto(it.id)) ?? []
            self.castCache[it.id] = Array(c.prefix(8))
            self.castLoading.remove(it.id)
        }
    }

    /// «Lo que pasó antes»: pausa y muestra las sinopsis de los episodios anteriores.
    func openBefore() {
        let id = item.id
        Task {
            if self.beforeFor != id || self.beforeEpisodes.isEmpty {
                self.beforeFor = id
                self.beforeEpisodes = (try? await AppModel.shared.api.antes(id)) ?? []
            }
            guard self.item.id == id else { return }
            if self.beforeEpisodes.isEmpty { self.sourceNote = "Este es el primer episodio: no hay nada antes."; return }
            self.player.pause()
            self.beforeHiddenFor = id
            self.beforeAvailable = false
            self.beforeOpen = true
        }
    }

    /// El server escucha el audio y corre los subtítulos que se están viendo; al terminar se vuelven a cargar.
    func adjustSubtitles() {
        guard let n = subtitleIndex else { sourceNote = "Primero elija los subtítulos que se ven desfasados."; return }
        let id = item.id
        sourceNote = "El server está escuchando el audio para ajustar los subtítulos. Tarda unos minutos."
        Task {
            let api = AppModel.shared.api
            do {
                var info = try await api.adjustSubs(id, n)
                var waited = 0
                // Se pregunta cada 4 segundos hasta que termine (máximo 15 minutos).
                while (info.state == "esperando" || info.state == "trabajando") && waited < 900 {
                    try? await Task.sleep(for: .seconds(4))
                    waited += 4
                    if self.closed { return }
                    if let i = try? await api.syncInfo(id, n) { info = i }
                }
                guard self.item.id == id else { return }
                switch info.state {
                case "error": self.sourceNote = info.error ?? "No se pudo ajustar"
                case "listo":
                    if info.changed == true {
                        let o = info.offset ?? 0
                        self.sourceNote = "Subtítulos ajustados (\(o > 0 ? "+" : "")\(String(format: "%.1f", o)) s)."
                        if self.subtitleIndex == n { self.selectSubtitle(n) }
                    } else {
                        self.sourceNote = "Los subtítulos ya estaban a tiempo."
                    }
                default: self.sourceNote = "El ajuste sigue en la PC; vuelva a abrir el video en un rato."
                }
            } catch {
                self.sourceNote = (error as? ApiError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    func close() {
        guard !closed else { return }
        closed = true
        iaTask?.cancel()
        VerJuntos.shared.detach(self)
        save()
        player.pause()
        player.replaceCurrentItem(with: nil)
        hideTask?.cancel()
        watchTask?.cancel()
        nextUpTask?.cancel()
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
    var onPip: (AVPictureInPictureController?) -> Void = { _ in }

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
        let pip = v.pip
        DispatchQueue.main.async { onPip(pip) }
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
    @State private var verJuntos = false
    @State private var resumenEn: Double?

    init(item: MediaItem, quality: VideoQuality? = nil) {
        // Si el título tiene varias versiones (4K, doblada…), se toca la elegida o la mejor.
        _model = State(initialValue: VideoModel(item: AppModel.shared.preferredVersion(item), quality: (quality ?? NetworkQuality.suggested()).capped(AppModel.shared.maxQuality)))
    }

    var body: some View {
        let pal = AppModel.shared.palette
        ZStack {
            Color.black.ignoresSafeArea()
            PlayerLayerView(player: model.player) { model.pip = $0 }.ignoresSafeArea()
                .onTapGesture {
                    model.touched()
                    withAnimation(.easeInOut(duration: 0.2)) { model.showControls.toggle() }
                    if model.showControls { model.scheduleHide() }
                }

            if let text = model.subtitleText {
                let st = SubtitleStyle(model.prefs)
                VStack {
                    Spacer()
                    Text(text)
                        .font(.system(size: st.size, weight: .semibold))
                        .multilineTextAlignment(.center)
                        .foregroundStyle(st.color)
                        .shadow(color: st.shadow ? .black : .clear, radius: 2)
                        .padding(.horizontal, 10).padding(.vertical, 4)
                        .background(Color.black.opacity(st.box ? 0.75 : 0), in: RoundedRectangle(cornerRadius: 6))
                        .padding(.bottom, model.showControls ? 110 : 30)
                }
                .padding(.horizontal, 30)
                .allowsHitTesting(false)
            }

            // Omitir intro y siguiente episodio, abajo a la derecha (como Netflix).
            VStack {
                Spacer()
                HStack {
                    Spacer()
                    if model.nextUpShown, let next = model.nextEpisode {
                        nextUpCard(next, pal)
                    } else if model.inIntro && !model.updating {
                        Button { model.skipIntro() } label: {
                            Text("Omitir intro").font(.headline)
                                .padding(.horizontal, 18).padding(.vertical, 11)
                                .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 6))
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(.white.opacity(0.8), lineWidth: 1))
                        }
                        .foregroundStyle(.white)
                        .transition(.opacity)
                    }
                }
                .padding(.trailing, 24)
                .padding(.bottom, model.showControls ? 96 : 28)
            }
            .animation(.easeInOut(duration: 0.2), value: model.inIntro)
            .animation(.easeInOut(duration: 0.2), value: model.nextUpShown)

            // «Lo que pasó antes», abajo a la izquierda en los primeros 40 segundos de un episodio.
            if model.beforeAvailable && !model.updating {
                VStack {
                    Spacer()
                    HStack {
                        Button { model.openBefore() } label: {
                            Text("Lo que pasó antes").font(.headline)
                                .padding(.horizontal, 18).padding(.vertical, 11)
                                .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 6))
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(.white.opacity(0.8), lineWidth: 1))
                        }
                        .foregroundStyle(.white)
                        Spacer()
                    }
                    .padding(.leading, 24)
                    .padding(.bottom, model.showControls ? 96 : 28)
                }
                .transition(.opacity)
            }

            if model.stillWatching {
                VStack(spacing: 16) {
                    Text("¿Sigues viendo?").font(.title2.weight(.bold))
                    HStack(spacing: 12) {
                        Button("Seguir viendo") { model.keepWatching() }.buttonStyle(TicoButtonStyle(palette: pal))
                        Button("Ya no") { closePlayer() }.buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    }
                    .frame(maxWidth: 360)
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(.black.opacity(0.8))
            }

            if model.updating {
                VStack(spacing: 10) {
                    ProgressView().controlSize(.large).tint(.white)
                    Text("TicoVibes se está actualizando").font(.headline)
                    Text("Sigue solo en un momento, donde quedaste.").font(.subheadline).opacity(0.8)
                }
                .multilineTextAlignment(.center)
                .foregroundStyle(.white)
                .padding(24)
                .background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 14))
                .allowsHitTesting(false)
            } else if model.buffering && model.failed == nil {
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

            // Modo cine: qué tráiler pasa y «Saltar tráilers».
            if let t = model.cinemaTitle {
                VStack {
                    HStack {
                        Text(t).font(.subheadline.weight(.semibold)).lineLimit(1)
                            .padding(.horizontal, 12).padding(.vertical, 6)
                            .background(.black.opacity(0.65), in: RoundedRectangle(cornerRadius: 6))
                        Spacer()
                    }
                    Spacer()
                    HStack {
                        Spacer()
                        Button { model.endCinema() } label: { Label("Saltar tráilers", systemImage: "forward.end.fill") }
                            .buttonStyle(TicoButtonStyle(palette: pal)).frame(maxWidth: 220)
                    }
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 24).padding(.vertical, 60)
            }

            // Marcando una escena: cuánto lleva (máximo un minuto).
            if let s = model.sceneStart {
                VStack {
                    Spacer()
                    HStack {
                        Button { model.finishScene() } label: {
                            Label("Escena \(formatTime(max(0, model.position - s))) de 1:00 · Terminar", systemImage: "record.circle")
                                .font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 12).padding(.vertical, 8)
                                .background(Color(red: 0.69, green: 0, blue: 0.13).opacity(0.85), in: RoundedRectangle(cornerRadius: 6))
                        }
                        .foregroundStyle(.white)
                        Spacer()
                    }
                }
                .padding(.leading, 20).padding(.bottom, model.showControls ? 110 : 30)
            }

            // Reparto al pausar (tipo X-Ray): quién sale en el episodio o la película.
            if let cast = model.castShown {
                CastPanel(cast: cast, isEpisode: model.item.isEpisode)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(.top, 72).padding(.leading, 20)
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }
        }
        .statusBarHidden(!model.showControls)
        .persistentSystemOverlays(.hidden)
        .onAppear { model.start() }
        .onDisappear { model.close() }
        .sheet(isPresented: Binding(get: { model.pendingScene != nil }, set: { if !$0 { model.pendingScene = nil } })) {
            if let sc = model.pendingScene {
                NavigationStack { SceneSaveSheet(itemId: model.item.id, start: sc.0, end: sc.1) { model.pendingScene = nil; model.player.play() } }
                    .presentationDetents([.medium, .large])
            }
        }
        .sheet(isPresented: Binding(get: { model.beforeOpen }, set: { model.beforeOpen = $0 })) {
            BeforeSheet(episodes: model.beforeEpisodes) { model.beforeOpen = false; model.player.play() }
                .presentationDetents([.medium, .large])
        }
        .onChange(of: model.isPlaying) { _, playing in if !playing && !model.finished { model.buscarCaras() } }
        .sheet(isPresented: Binding(get: { resumenEn != nil }, set: { if !$0 { resumenEn = nil } })) {
            IaResumenSheet(id: model.item.id, t: resumenEn, titulo: model.item.showName.map { "\($0) · \(model.item.episodeLabel)" } ?? model.item.title)
        }
        .overlay(alignment: .top) {
            if let a = VerJuntos.shared.aviso {
                Text(a).font(.subheadline.bold()).padding(.horizontal, 14).padding(.vertical, 8)
                    .background(.black.opacity(0.75), in: RoundedRectangle(cornerRadius: 10)).foregroundStyle(.white)
                    .padding(.top, 50).allowsHitTesting(false)
            }
        }
        .sheet(isPresented: $verJuntos) {
            NavigationStack {
                VerJuntosSheet(model: model)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { verJuntos = false } } }
            }
            .presentationDetents([.medium, .large])
        }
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
                    if model.canPip {
                        Button { model.togglePip() } label: { Image(systemName: "pip.enter").font(.title3) }
                            .accessibilityLabel("Imagen en imagen")
                    }
                    AirPlayButton().frame(width: 30, height: 30)
                    Button { verJuntos = true } label: {
                        // Con sesión abierta muestra el código al lado, igual que en Android.
                        HStack(spacing: 4) {
                            Image(systemName: VerJuntos.shared.code == nil ? "person.2" : "person.2.fill").font(.title3)
                            if let c = VerJuntos.shared.code { Text(c).font(.subheadline.monospacedDigit().bold()) }
                        }
                    }
                    .accessibilityLabel("Ver juntos")
                    menuButton
                }
                .padding(.horizontal, 20).padding(.top, 8)

                if !model.isPlaying && !model.finished && !model.buffering { iaPausa(pal) }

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

                if model.finished, !model.nextUpShown, let next = model.nextEpisode {
                    Button { model.playNextEpisode() } label: {
                        Label("Siguiente: \(next.episodeLabel)", systemImage: "forward.end.fill")
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal))
                    .padding(.bottom, 8)
                }

                VStack(spacing: 4) {
                    Slider(value: Binding(get: { scrubbing ?? model.position },
                                          set: { scrubbing = $0; model.touched() }),
                           in: 0...max(1, model.duration)) { editing in
                        if !editing, let s = scrubbing { model.seek(to: s); scrubbing = nil; model.scheduleHide() }
                    }
                    .tint(pal.accent)
                    .overlay { chapterMarks }
                    .overlay(alignment: .bottomLeading) { scrubThumbnail }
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
                ForEach(VideoQuality.allCases.filter { $0.capped(AppModel.shared.maxQuality) == $0 }) { q in
                    Button {
                        model.change(quality: q)
                    } label: {
                        if q == model.quality && !model.mejorada { Label(qualityLabel(q), systemImage: "checkmark") } else { Text(qualityLabel(q)) }
                    }
                }
                if model.ia?.mejorada == true {
                    Button { model.setMejorada(true) } label: {
                        if model.mejorada { Label("Mejorada con IA", systemImage: "checkmark") } else { Text("Mejorada con IA") }
                    }
                }
            }
            }
            if model.versions.count > 1 {
                Section("Versión") {
                    ForEach(model.versions, id: \.id) { v in
                        Button { model.switchVersion(v) } label: {
                            let name = v.versionLabel ?? v.title
                            if v.id == model.item.id { Label(name, systemImage: "checkmark") } else { Text(name) }
                        }
                    }
                }
            }
            Section("Velocidad") {
                ForEach([Float(0.5), 0.75, 1, 1.25, 1.5, 2], id: \.self) { r in
                    Button { model.setSpeed(r) } label: {
                        let name = r == 1 ? "Normal" : String(format: "%g×", Double(r)).replacingOccurrences(of: ".", with: ",")
                        if model.speed == r { Label(name, systemImage: "checkmark") } else { Text(name) }
                    }
                }
            }
            if let tracks = model.item.audioTracks, tracks.count > 1, LocalFiles.shared.file(for: model.item.id) == nil {
                Section("Audio") {
                    ForEach(tracks, id: \.n) { t in
                        Button { model.selectAudio(t.n) } label: {
                            if model.audioPick == t.n { Label(t.label, systemImage: "checkmark") } else { Text(t.label) }
                        }
                    }
                }
            }
            if LocalFiles.shared.file(for: model.item.id) == nil {
                Section("Sonido") {
                    Button { model.toggleVoz() } label: {
                        if model.voz { Label("Realce de diálogos y volumen parejo", systemImage: "checkmark") } else { Text("Realce de diálogos y volumen parejo") }
                    }
                }
                // Guardar una escena (máximo 60 s) y compartirla con los amigos: solo en casa o por Tailscale.
                if !AppModel.shared.away {
                    Section("Escena") {
                        if model.sceneStart == nil {
                            Button { model.markScene() } label: { Label("Guardar una escena (marcar el inicio)", systemImage: "record.circle") }
                        } else {
                            Button { model.finishScene() } label: { Label("Terminar la escena aquí", systemImage: "stop.circle") }
                            Button(role: .destructive) { model.cancelScene() } label: { Label("Cancelar la escena", systemImage: "xmark") }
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
            if LocalFiles.shared.file(for: model.item.id) == nil && (model.item.isEpisode || !(model.item.subtitles ?? []).isEmpty) {
                Section("Inteligencia artificial") {
                    if model.item.isEpisode {
                        Button { model.openBefore() } label: { Label("Lo que pasó antes", systemImage: "clock.arrow.circlepath") }
                    }
                    if !(model.item.subtitles ?? []).isEmpty {
                        Button { model.adjustSubtitles() } label: { Label("Ajustar subtítulos automáticamente", systemImage: "wand.and.rays") }
                    }
                }
            }
            if model.ia?.resumen == true {
                Button { resumenEn = model.position } label: { Label("¿Qué ha pasado hasta aquí?", systemImage: "text.bubble") }
            }
            if !model.capitulos.isEmpty {
                Section("Capítulos") {
                    ForEach(model.capitulos, id: \.self) { c in
                        Button { model.touched(); model.seek(to: c.t) } label: { Text("\(formatTime(c.t)) · \(c.titulo)") }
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
                if model.subtitleIndex != nil {
                    Menu("Retraso de los subtítulos: \(delayLabel(model.subDelay))") {
                        ForEach([-3.0, -2, -1, -0.5, 0, 0.5, 1, 2, 3], id: \.self) { d in
                            Button { model.setSubDelay(d) } label: {
                                let name = (d > 0 ? "Después " : d < 0 ? "Antes " : "") + delayLabel(d)
                                if model.subDelay == d { Label(name, systemImage: "checkmark") } else { Text(name) }
                            }
                        }
                    }
                }
            }
        } label: {
            Image(systemName: "gearshape").font(.title3)
        }
    }

    private func delayLabel(_ d: Double) -> String {
        if d == 0 { return "Sin retraso" }
        return (d > 0 ? "+" : "−") + String(format: "%g", abs(d)).replacingOccurrences(of: ".", with: ",") + " s"
    }


    /// Rayitas sobre la barra donde empieza cada capítulo.
    @ViewBuilder private var chapterMarks: some View {
        if model.capitulos.count > 1, model.duration > 0 {
            GeometryReader { geo in
                ForEach(model.capitulos.dropFirst(), id: \.self) { c in
                    Rectangle().fill(.white.opacity(0.85)).frame(width: 2, height: 10)
                        .position(x: geo.size.width * c.t / model.duration, y: geo.size.height / 2)
                }
            }
            .allowsHitTesting(false)
        }
    }

    /// En pausa: «¿Qué ha pasado hasta aquí?», quién sale en pantalla y el capítulo en que va.
    @ViewBuilder private func iaPausa(_ pal: TicoPalette) -> some View {
        let ia = model.ia
        if ia?.resumen == true || ia?.caras == true || !model.capitulos.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                if let c = model.capitulos.last(where: { $0.t <= model.position }) {
                    Text("Capítulo: \(c.titulo)").font(.caption.weight(.semibold)).opacity(0.85)
                }
                if ia?.resumen == true {
                    Button { resumenEn = model.position } label: { Label("¿Qué ha pasado hasta aquí?", systemImage: "text.bubble") }
                        .buttonStyle(TicoButtonStyle(palette: pal))
                        .frame(maxWidth: 300)
                }
                if ia?.caras == true {
                    if let msg = model.carasMsg { Text(msg).font(.caption).opacity(0.8) }
                    ForEach(model.caras ?? []) { p in
                        HStack(spacing: 8) {
                            ServerImage(url: p.foto.map { AppModel.shared.api.url($0) }, title: p.nombre, icon: "person")
                                .frame(width: 36, height: 36).clipShape(RoundedRectangle(cornerRadius: 4))
                            VStack(alignment: .leading, spacing: 1) {
                                Text(p.nombre).font(.subheadline.weight(.semibold))
                                if let r = p.personaje, !r.isEmpty { Text(r).font(.caption).opacity(0.8) }
                            }
                        }
                    }
                }
            }
            .padding(12)
            .background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20).padding(.top, 6)
        }
    }

    /// Foto del minuto al que se mueve la barra (y el nombre del capítulo, si el archivo los trae).
    @ViewBuilder private var scrubThumbnail: some View {
        if let s = scrubbing {
            GeometryReader { geo in
                let _ = model.sheetsVersion
                let chapter = model.item.chapter(at: s)
                let label = chapter.map { "\(formatTime(s)) · \($0)" } ?? formatTime(s)
                if let img = model.thumbnail(at: s) {
                    let w: CGFloat = 176, h = w * img.size.height / max(1, img.size.width)
                    let x = min(max(0, geo.size.width * s / max(1, model.duration) - w / 2), max(0, geo.size.width - w))
                    VStack(spacing: 2) {
                        Image(uiImage: img).resizable().frame(width: w, height: h)
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(.white.opacity(0.7), lineWidth: 1))
                        Text(label).font(.caption.monospacedDigit().weight(.semibold)).lineLimit(1).frame(maxWidth: 220)
                    }
                    .offset(x: x, y: -h - 26)
                } else if chapter != nil {
                    let w: CGFloat = 220
                    let x = min(max(0, geo.size.width * s / max(1, model.duration) - w / 2), max(0, geo.size.width - w))
                    Text(label).font(.caption.monospacedDigit().weight(.semibold)).lineLimit(1)
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 4))
                        .frame(width: w)
                        .offset(x: x, y: -40)
                }
            }
            .allowsHitTesting(false)
        }
    }

    private func nextUpCard(_ next: MediaItem, _ pal: TicoPalette) -> some View {
        HStack(spacing: 12) {
            ServerImage(url: AppModel.shared.api.artURL(next.id), title: next.title)
                .frame(width: 120, height: 68).clipShape(RoundedRectangle(cornerRadius: 4))
            VStack(alignment: .leading, spacing: 3) {
                Text("SIGUIENTE EPISODIO").font(.caption2.weight(.semibold)).opacity(0.75)
                Text("\(next.episodeLabel) · \(next.title)").font(.subheadline.weight(.semibold)).lineLimit(2)
                if let left = model.nextUpLeft { Text("Empieza en \(left) s").font(.caption).opacity(0.85) }
            }
            .frame(maxWidth: 200, alignment: .leading)
            VStack(spacing: 6) {
                Button { model.touched(); model.playNextEpisode() } label: {
                    Label("Ver ahora", systemImage: "play.fill").font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(.white, in: RoundedRectangle(cornerRadius: 6)).foregroundStyle(.black)
                }
                Button { model.watchCredits() } label: { Text("Ver créditos").font(.caption) }
                    .foregroundStyle(.white)
            }
        }
        .foregroundStyle(.white)
        .padding(12)
        .background(.black.opacity(0.85), in: RoundedRectangle(cornerRadius: 10))
    }

    private func qualityLabel(_ q: VideoQuality) -> String {
        if q == .original {
            let res = model.item.resolutionLabel.map { " (\($0))" } ?? ""
            return model.item.playsDirectly ? "Original\(res)" : "Máxima: 1080p"
        }
        return q.label
    }
}

/// Cómo se ven los subtítulos según el perfil (tamaño, color, fondo).
struct SubtitleStyle {
    let size: CGFloat, color: Color, shadow: Bool, box: Bool
    init(_ p: VideoPrefs) {
        size = ["s": 16, "l": 26, "xl": 32][p.subSize] ?? 20
        color = ["yellow": Color(red: 1, green: 0.88, blue: 0.3), "cyan": Color(red: 0.4, green: 1, blue: 1),
                 "green": Color(red: 0.5, green: 1, blue: 0.5)][p.subColor] ?? .white
        shadow = p.subBg != "none"
        box = p.subBg == "box"
    }
}

func formatTime(_ s: Double) -> String {
    guard s.isFinite else { return "0:00" }
    let t = Int(s)
    let h = t / 3600, m = (t % 3600) / 60, sec = t % 60
    return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%d:%02d", m, sec)
}
