import AVFoundation
import MediaPlayer
import Network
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

    /// El reproductor de la canción que suena. Hay otro (`nextPlayer`) con la siguiente ya cargada: al terminar
    /// se cambia al instante (sin pausa) o, con crossfade, una baja mientras la otra sube.
    @ObservationIgnored private var player = AVPlayer()
    @ObservationIgnored private var nextPlayer: AVPlayer?
    @ObservationIgnored private var nextIndex: Int?
    @ObservationIgnored private var fadingPlayer: AVPlayer?
    @ObservationIgnored private var fadeTask: Task<Void, Never>?
    @ObservationIgnored private var observedPlayer: AVPlayer?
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
    @ObservationIgnored private(set) var wantsToPlay = false
    /// Sin cobertura: lo descargado se toca del aparato y lo que no está descargado se salta.
    @ObservationIgnored private let pathMonitor = NWPathMonitor()
    @ObservationIgnored private var networkUp = true
    /// Hubo un corte de red hace poco: mientras tanto se prefiere lo descargado aunque iOS diga que hay red
    /// (con poca señal el celular sigue "conectado" pero no pasan datos).
    @ObservationIgnored private var troubleUntil = Date.distantPast
    @ObservationIgnored private var stallTask: Task<Void, Never>?
    /// Canción que dejó de bajar por un corte de red: se reintenta hasta que vuelva y sigue en el mismo segundo.
    private struct NetWait { let id: String; var at: Double; let since: Date; var tries = 0 }
    @ObservationIgnored private var netWait: NetWait?
    @ObservationIgnored private var netTask: Task<Void, Never>?
    @ObservationIgnored private var bgTask: UIBackgroundTaskIdentifier = .invalid
    @ObservationIgnored private lazy var icy = IcyReader { [weak self] title in
        MainActor.assumeIsolated {
            guard let self, self.current?.isRadio == true, self.liveTitle != title else { return }
            self.liveTitle = title
            self.updateNowPlaying()
            self.publishSnapshot()
        }
    }

    var isRadio: Bool { current?.isRadio == true }
    var isListen: Bool { current?.isListen == true }

    // MARK: Karaoke (como Apple Music Sing)
    /// El usuario prendió el micrófono en la letra. Queda prendido para las canciones que siguen.
    private(set) var karaokeOn = false
    /// La canción que suena va con la voz separada: el reproductor principal toca la música sin voz y
    /// `voice` toca solo la voz, pegada al mismo tiempo, con el volumen de la barrita.
    private(set) var singing = false
    /// Volumen de la voz al cantar: 0 = sin voz, 1 = la voz como en la canción.
    private(set) var voiceLevel: Double = UserDefaults.standard.object(forKey: "karaokeVoice") as? Double ?? 0.2
    @ObservationIgnored private let voice = AVPlayer()
    @ObservationIgnored private var voiceSync: Task<Void, Never>?

    /// El tiempo exacto de la canción (sin esperar al aviso de cada medio segundo): para la letra palabra por palabra.
    var preciseTime: Double {
        let t = player.currentTime().seconds
        return t.isFinite ? t : position
    }

    // MARK: Volumen de la app, grupos y salida
    /// Volumen de TicoVibes (0 a 1), aparte del volumen del iPhone: lo puede cambiar otro aparato (Mis aparatos).
    private(set) var appVolume: Double = UserDefaults.standard.object(forKey: "appVolume") as? Double ?? 1
    /// La salida de audio que suena ahora (para el ecualizador por audífono o parlante).
    private(set) var outputName = Equalizer.outputName
    /// Sonando en un grupo de varios cuartos: sin crossfade ni autoplay propio; al terminar avisa al grupo.
    @ObservationIgnored var groupEnded: (() -> Void)?
    private var vol: Float { Float(appVolume) }

    func setAppVolume(_ v: Double) {
        appVolume = min(1, max(0, v))
        UserDefaults.standard.set(appVolume, forKey: "appVolume")
        levelChanged()
    }

    /// Grupos: ajuste leve de velocidad (0,95 a 1,05) para alcanzar a los demás sin que se note.
    func setSyncRate(_ r: Float) {
        let rate = min(1.05, max(0.95, r))
        player.defaultRate = rate
        if player.rate != 0, abs(player.rate - rate) > 0.001 { player.rate = rate }
    }

    /// Grupos y Escuchar juntos: salto exacto (sin esperar al aviso de medio segundo). No cuenta como algo que hizo la persona.
    func syncSeek(to seconds: Double) {
        position = seconds
        netWait?.at = seconds
        if singing { voice.pause() }
        let n = beginSeek()
        player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor in self?.endSeek(n); self?.updateNowPlaying(); self?.syncVoice() }
        }
    }

    // MARK: Escuchar juntos
    /// Cuántas veces la persona movió la canción en este aparato (Escuchar juntos se lo manda a los demás).
    @ObservationIgnored private(set) var userSeeks = 0
    /// Un salto que todavía no terminó: mientras tanto el tiempo del reproductor es el viejo.
    @ObservationIgnored private(set) var seeking = false
    @ObservationIgnored private var seekNumber = 0
    private func beginSeek() -> Int { seekNumber += 1; seeking = true; return seekNumber }
    private func endSeek(_ n: Int) { if n == seekNumber { seeking = false } }
    /// Abriendo o esperando datos: su tiempo no sirve para comparar.
    var isBuffering: Bool { player.currentItem?.status != .readyToPlay || player.timeControlStatus == .waitingToPlayAtSpecifiedRate }
    /// En Escuchar juntos no hay crossfade, DJ ni locutor (cada aparato cambiaría de canción a distinta hora),
    /// y un corte de red espera a que vuelva en vez de cambiarles la canción a todos.
    private var inJam: Bool { JamClient.shared.code != nil }

    /// Escuchar juntos: pone esta fila en esta canción y segundo, sonando o en pausa.
    func playSynced(_ items: [MediaItem], startAt: Int, position at: Double, playing: Bool) {
        guard items.indices.contains(startAt) else { return }
        Locutor.shared.callar()
        if !playing { wantsToPlay = false; player.pause() }
        queue = items
        original = items
        index = startAt
        shuffled = false
        endless = false
        wantsEndless = false
        autoplayStart = nil
        failedInARow = 0
        position = at
        loadCurrent(autoplay: playing, keepPosition: true)
        if playing { reportPlayed(items[startAt]) }
    }

    private init() {
        bindObservers()
        setupRemoteCommands()
        restoreQueue()
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let up = path.status == .satisfied
            Task { @MainActor in self?.networkChanged(up) }
        }
        pathMonitor.start(queue: .global(qos: .utility))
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
            let reason = raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
            MainActor.assumeIsolated {
                // Otra salida (audífonos, parlante Bluetooth, AirPlay): su ecualizador guardado.
                if Equalizer.applyForCurrentOutput() { self?.equalizerChanged() }
                self?.outputName = Equalizer.outputName
                if reason == .oldDeviceUnavailable { self?.wantsToPlay = false }
            }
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

    /// Avisos del reproductor que suena (avance cada medio segundo y si está sonando o en pausa).
    /// Se vuelven a poner cada vez que cambia de reproductor (sin pausa o crossfade).
    private func bindObservers() {
        if let old = observedPlayer, let timeObserver { old.removeTimeObserver(timeObserver) }
        statusObserver?.invalidate()
        let p = player
        observedPlayer = p
        p.automaticallyWaitsToMinimizeStalling = true
        timeObserver = p.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600),
                                                 queue: .main) { [weak self] t in
            MainActor.assumeIsolated {
                guard let self, self.player === p else { return }
                self.position = t.seconds.isFinite ? t.seconds : 0
                if let d = self.player.currentItem?.duration.seconds, d.isFinite, d > 0 { self.duration = d }
                // Cada tanto se guarda por dónde va, por si iOS cierra la app.
                if self.isPlaying, Date().timeIntervalSince(self.lastSave) > 15 { self.saveQueue() }
                if self.isPlaying, let cur = self.current, cur.isListen { Listen.shared.tick(cur, position: self.position, duration: self.duration) }
                self.checkUpcoming()
            }
        }
        statusObserver = p.observe(\.timeControlStatus, options: [.new]) { [weak self] p, _ in
            let playing = p.timeControlStatus != .paused
            let reallyPlaying = p.timeControlStatus == .playing
            let waiting = p.timeControlStatus == .waitingToPlayAtSpecifiedRate
            Task { @MainActor in
                guard let self, self.player === p else { return }
                if reallyPlaying { self.radioRetries = 0; self.stallTask?.cancel(); self.networkRecovered() }
                self.syncVoice()
                if waiting { self.watchStall() }
                guard self.isPlaying != playing else { return }
                self.isPlaying = playing
                self.updateNowPlaying()
                self.publishSnapshot()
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
        Locutor.shared.callar()
        Recientes.record(items) // widget «Seguir escuchando»
        original = items
        shuffled = shuffle
        wantsEndless = endless && items.count > 1 && !items.contains(where: \.isRadio)
        self.endless = shuffle && wantsEndless
        failedInARow = 0
        autoplayStart = nil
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
        dropPreload()
        queue.insert(item, at: index + 1)
    }

    func addToQueue(_ item: MediaItem) {
        if queue.isEmpty { play([item]); return }
        dropPreload()
        queue.append(item)
    }

    /// Varias canciones (un álbum, una playlist) justo después de la que suena, en su orden.
    func playNext(_ items: [MediaItem]) {
        guard !items.isEmpty else { return }
        if queue.isEmpty { play(items); return }
        for item in items.reversed() { playNext(item) }
    }

    /// Varias canciones al final de la fila («Reproducir al final» de Apple Music).
    func addToQueue(_ items: [MediaItem]) {
        guard !items.isEmpty else { return }
        if queue.isEmpty { play(items); return }
        for item in items { addToQueue(item) }
    }

    /// Escuchar juntos: la fila cambió en la sesión (alguien agregó canciones) y la que suena sigue igual.
    func replaceQueue(_ items: [MediaItem], currentIndex: Int) {
        guard items.indices.contains(currentIndex), items[currentIndex].id == current?.id,
              items.map(\.id) != queue.map(\.id) else { return }
        dropPreload()
        queue = items
        original = items
        index = currentIndex
        shuffled = false
        endless = false
        autoplayStart = nil
    }

    func togglePlay() {
        if current == nil { return }
        if isPlaying { pause() } else { resume() }
    }

    func pause() {
        wantsToPlay = false; finishFade(); player.pause(); voice.pause(); saveQueue(); CloudQueue.shared.push(force: true)
        if let cur = current, cur.isListen { Listen.shared.tick(cur, position: position, duration: duration, force: true) }
    }

    /// Cambió la velocidad de podcasts/audiolibros: se aplica a lo que suena.
    func applyListenSpeed() {
        guard let cur = current, cur.isListen else { return }
        player.defaultRate = Float(Listen.shared.speed)
        if player.rate != 0 { player.rate = Float(Listen.shared.speed) }
        updateNowPlaying()
    }

    func resume() {
        Self.configureSession()
        try? AVAudioSession.sharedInstance().setActive(true)
        wantsToPlay = true
        // Sin canción cargada (p. ej. la fila guardada al abrir la app): sigue donde iba.
        // Lo mismo si se cortó la red y la canción quedó fallida: con play solo no volvería a bajar.
        let waiting = netWait
        netWait = nil // intentos de nuevo desde cero
        if let waiting, waiting.id == current?.id { position = waiting.at }
        if player.currentItem == nil || player.currentItem?.status == .failed || waiting != nil {
            loadCurrent(autoplay: true, keepPosition: !isRadio)
        } else { player.play() }
    }

    func stop() {
        wantsToPlay = false
        dropPreload()
        finishFade()
        sleepEnd = nil
        sleepAtEndOfSong = false
        autoplayStart = nil
        player.pause()
        player.replaceCurrentItem(with: nil)
        stopVoice()
        karaokeOn = false
        queue = []
        index = 0
        artwork = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        UserDefaults.standard.removeObject(forKey: Self.savedKey)
        SharedState.save(.empty)
        SharedState.saveArtwork(nil)
        reloadWidgets()
    }

    func next() {
        Locutor.shared.callar()
        guard !queue.isEmpty else { return }
        if isRadio { index = (index + 1) % queue.count; loadCurrent(autoplay: true); return }
        if index + 1 >= queue.count, endless { refillShuffle() }
        // La siguiente ya está cargada en el otro reproductor: suena al instante.
        if let j = nextIndex, j == upcomingIndex(), advanceToPreloaded(crossfade: 0) { return }
        if index + 1 < queue.count { index += 1 } else if repeatMode == .all { index = 0 }
        else if Self.autoplayOn && online { Task { await self.fetchAutoplay(play: true) }; return }
        else { pause(); seek(to: 0); return }
        loadCurrent(autoplay: true)
    }

    /// La canción que sigue y las dos de después (para que el locutor las prepare de antemano).
    var upcomingItem: MediaItem? { upcomingIndex().flatMap { queue.indices.contains($0) ? queue[$0] : nil } }
    var upcomingItems: [MediaItem] {
        guard let j = upcomingIndex() else { return [] }
        return Array(queue[j..<min(queue.count, j + 3)]).filter { $0.isAudio }
    }

    /// Qué canción sigue (sin moverse): la próxima de la fila, la primera con Repetir todo, o nada.
    private func upcomingIndex() -> Int? {
        if index + 1 < queue.count { return index + 1 }
        return repeatMode == .all && queue.count > 1 ? 0 : nil
    }

    /// Agrega otra tanda mezclada al final de la fila (lo menos escuchado primero) y quita
    /// de atrás lo ya sonado, para que la fila no crezca sin límite.
    private func refillShuffle() {
        var batch = ShuffleHistory.order(original)
        // Que no se repita la canción que acaba de sonar.
        if batch.count > 1, batch.first == current { batch.append(batch.removeFirst()) }
        queue += batch
        let drop = max(0, index - 50)
        if drop > 0 {
            queue.removeFirst(drop); index -= drop
            if let n = nextIndex { if n >= drop { nextIndex = n - drop } else { dropPreload() } }
        }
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
        netWait?.at = seconds
        if singing { voice.pause() } // la voz se vuelve a pegar sola apenas la música llega al punto nuevo
        userSeeks += 1
        let n = beginSeek()
        player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600)) { [weak self] _ in
            Task { @MainActor in self?.endSeek(n); self?.updateNowPlaying(); self?.syncVoice() }
        }
    }

    // MARK: Karaoke

    /// Prende o apaga el micrófono. Si la canción ya tiene la voz separada, cambia en el mismo punto;
    /// si no, la pide al servidor y cambia sola cuando esté lista (KaraokeStore avisa con `karaokeReady`).
    func setKaraoke(_ on: Bool) {
        guard on != karaokeOn else { return }
        karaokeOn = on
        guard let item = current, !item.notSong else { return }
        if on {
            if KaraokeStore.shared.isReady(item.id) { reloadForKaraoke() }
            else { KaraokeStore.shared.prepare(item.id) }
        } else if singing {
            reloadForKaraoke()
        }
    }

    func setVoiceLevel(_ v: Double) {
        voiceLevel = min(1, max(0, v))
        voice.volume = Float(voiceLevel)
        UserDefaults.standard.set(voiceLevel, forKey: "karaokeVoice")
    }

    /// El servidor terminó de separar esta canción.
    func karaokeReady(_ id: String) {
        guard karaokeOn, !singing, current?.id == id else { return }
        reloadForKaraoke()
    }

    /// Cambia entre la canción original y música + voz separadas, en el mismo segundo y sin perder la fila.
    private func reloadForKaraoke() {
        let playing = wantsToPlay || player.timeControlStatus != .paused
        position = preciseTime
        loadCurrent(autoplay: playing, keepPosition: true)
    }

    private func stopVoice() {
        voiceSync?.cancel(); voiceSync = nil
        voice.pause()
        voice.replaceCurrentItem(with: nil)
        singing = false
    }

    /// Prepara la voz de la canción que se va a cantar y la mantiene pegada a la música mientras suene.
    private func startVoice(_ item: MediaItem) {
        stopVoice()
        let it = AVPlayerItem(url: AppModel.shared.api.karaokeURL(item.id, "voz"))
        it.preferredForwardBufferDuration = 180
        // Sin esperar a "llenar el colchón": así setRate(_:time:atHostTime:) la arranca en el instante exacto.
        voice.automaticallyWaitsToMinimizeStalling = false
        voice.replaceCurrentItem(with: it)
        voice.volume = Float(voiceLevel)
        singing = true
        let id = item.id
        voiceSync = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(300))
                guard let self, !Task.isCancelled, self.current?.id == id, self.singing else { return }
                self.syncVoice()
            }
        }
    }

    /// Si la música suena y la voz no (o se corrió más de 40 ms), la voz arranca en el mismo punto exacto:
    /// las dos usan el reloj del aparato, así que no hay eco.
    private func syncVoice() {
        guard singing, let vItem = voice.currentItem else { return }
        if player.timeControlStatus != .playing { if voice.rate != 0 { voice.pause() }; return }
        guard vItem.status == .readyToPlay else { return }
        let drift = abs(voice.currentTime().seconds - player.currentTime().seconds)
        if voice.rate != 0 && drift.isFinite && drift < 0.04 { return }
        let lead = 0.12
        let host = CMTimeAdd(CMClockGetTime(CMClockGetHostTimeClock()), CMTime(seconds: lead, preferredTimescale: 1_000_000))
        let at = CMTimeAdd(player.currentTime(), CMTime(seconds: lead * Double(player.rate), preferredTimescale: 1_000_000))
        voice.setRate(player.rate, time: at, atHostTime: host)
    }


    func toggleShuffle() {
        guard let cur = current else { return }
        dropPreload()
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
        guard var item = current else { return }
        var keepPosition = keepPosition
        stallTask?.cancel()
        netTask?.cancel()
        if let w = netWait, w.id != item.id || !keepPosition { netWait = nil; endBackground() } // ya es otra canción
        dropPreload()
        finishFade()
        // Sin conexión: si esta canción no está descargada, sigue con la próxima que sí lo esté
        // (si no hay ninguna, se intenta igual por si la red ya volvió).
        if !item.notSong, !isLocal(item), !online, !inJam, let j = nextLocalIndex(after: index) {
            index = j
            item = queue[j]
            keepPosition = false
        }
        var resumeAt = keepPosition && !item.isRadio ? position : 0
        // Para Explorar ("Lo más escuchado") y la radio ("Escuchadas recientemente").
        if autoplay { wantsToPlay = true }
        if autoplay && !keepPosition { reportPlayed(item) }
        Self.configureSession()
        try? AVAudioSession.sharedInstance().setActive(true)
        // Karaoke: con el micrófono prendido, si la canción ya tiene la voz separada y hay conexión con el servidor,
        // suena la música sin voz y la voz va aparte (con su barrita). Si no, la canción normal.
        let sing = karaokeOn && !item.notSong && online && KaraokeStore.shared.isReady(item.id)
        if !sing { stopVoice() }
        if karaokeOn && !item.notSong && !sing { KaraokeStore.shared.prepare(item.id) }
        let playerItem = makeItem(item, sing: sing)
        liveTitle = nil
        watch(playerItem, id: item.id)
        player.replaceCurrentItem(with: playerItem)
        seeking = false
        player.volume = gain(item)
        if sing { startVoice(item) }
        // Podcast o audiolibro: desde donde quedó (si no se está retomando otra cosa) y a su velocidad.
        let listenAt = item.isListen && resumeAt <= 1 ? Listen.shared.resumePoint(item) : 0
        resumeAt = max(resumeAt, listenAt)
        player.defaultRate = item.isListen ? Float(Listen.shared.speed) : 1
        if resumeAt > 1 { player.seek(to: CMTime(seconds: resumeAt, preferredTimescale: 600)) }
        position = resumeAt
        duration = item.seconds
        artwork = nil
        if autoplay { player.play() }
        updateNowPlaying()
        publishSnapshot()
        saveQueue()
        loadArtwork(item)
    }

    /// La canción lista para el reproductor: del aparato si está descargada, si no del servidor.
    private func makeItem(_ item: MediaItem, sing: Bool) -> AVPlayerItem {
        let api = AppModel.shared.api
        let playerItem = AVPlayerItem(url: item.isRadio ? api.radioURL(item) : item.isListen ? api.listenURL(item) : sing ? api.karaokeURL(item.id, "instrumental") : api.audioURL(item))
        // Deja que iOS dé el Dolby Atmos (multicanal) como Audio espacial con AirPods, HomePod o Apple TV.
        playerItem.allowedAudioSpatializationFormats = .monoStereoAndMultichannel
        // Canción: que baje bastante por adelantado. Así, si otra app (Google Maps bajando el mapa) o la
        // misma TicoVibes usan la red un momento, la música no se queda sin datos y no se corta.
        if !item.isRadio {
            playerItem.preferredForwardBufferDuration = 180
            if !sing && !item.isListen { Equalizer.attach(to: playerItem) }
        }
        if item.isRadio { icy.attach(to: playerItem) }
        return playerItem
    }

    /// Qué hacer cuando la canción termina, falla o no se puede abrir.
    private func watch(_ playerItem: AVPlayerItem, id itemId: String) {
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        if let failObserver { NotificationCenter.default.removeObserver(failObserver) }
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: playerItem,
                                                             queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.player.currentItem === playerItem else { return }
                if self.isRadio { self.retryRadio(); return }
                if let cur = self.current, cur.isListen { Listen.shared.tick(cur, position: self.duration, duration: self.duration, force: true, done: true) }
                if let g = self.groupEnded { self.player.pause(); g() }
                else if self.repeatMode == .one { self.seek(to: 0); self.player.play() }
                else if self.sleepAtEndOfSong { self.stopForSleep() }
                // Locutor: si la siguiente trae presentación, primero habla y después sigue la música.
                else if self.inJam || !Locutor.shared.hablar(antesDe: self.upcomingItem, luego: { [weak self] in self?.next() }) { self.next() }
            }
        }
        // Radio: si la emisora corta la señal, se vuelve a sintonizar (hasta 3 veces seguidas).
        failObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: playerItem,
                                                              queue: .main) { [weak self] note in
            let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
            MainActor.assumeIsolated {
                guard let self, self.player.currentItem === playerItem else { return }
                if self.isRadio { self.retryRadio() } else { self.skipFailed(id: itemId, error: error) }
            }
        }
        // Canción que no se puede abrir (archivo dañado, formato que el iPhone no lee, corte de red):
        // antes la música se quedaba parada ahí; ahora se salta a la siguiente.
        itemStatusObserver = playerItem.observe(\.status, options: [.new]) { [weak self] it, _ in
            let failed = it.status == .failed, ready = it.status == .readyToPlay
            let error = it.error
            Task { @MainActor in
                guard let self, self.current?.id == itemId, !self.isRadio, self.player.currentItem === it else { return }
                if failed { self.skipFailed(id: itemId, error: error) } else if ready { self.failedInARow = 0 }
            }
        }
    }

    /// Para Explorar ("Lo más escuchado"), la radio ("Escuchadas recientemente") y el autoplay.
    private func reportPlayed(_ item: MediaItem) {
        let api = AppModel.shared.api
        if item.isRadio { Task { await api.stationPlayed(item.stationId) } }
        else if item.isAudio {
            Task { await api.played(item.id) }
            ShuffleHistory.heard(item.id)
            recentIds.removeAll { $0 == item.id }
            recentIds.insert(item.id, at: 0)
            if recentIds.count > 5 { recentIds.removeLast(recentIds.count - 5) }
        }
    }

    private func loadArtwork(_ item: MediaItem) {
        let api = AppModel.shared.api
        let id = item.id
        let artURL = item.isRadio ? api.radioLogoURL(item) : item.isListen ? api.listenArtURL(item) : api.artURL(id)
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

    // MARK: Sin pausa y crossfade

    /// Crossfade en segundos (0 = canciones seguidas sin pausa). Se elige en Sonido.
    static var crossfade: Double { min(12, max(0, UserDefaults.standard.double(forKey: "crossfade"))) }

    /// Modo DJ (en Sonido): el autoplay ordena por tono y tempo compatibles y el cruce sigue el ritmo.
    static var djOn: Bool { UserDefaults.standard.bool(forKey: "dj") }

    /// Cuánto dura el cruce y en qué segundo empieza (la misma cuenta que la web y Android):
    /// unos 16 tiempos del tempo (de 4 a 12 s); si el servidor midió dónde baja el volumen al final, ahí empieza.
    static func djTransition(_ a: MediaItem, _ b: MediaItem, duration: Double) -> (seconds: Double, startAt: Double) {
        let bpms = [a.bpm, b.bpm].compactMap { $0 }.filter { $0 > 0 }
        let tempo = bpms.isEmpty ? nil : bpms.reduce(0, +) / Double(bpms.count)
        let base = tempo.map { 960 / $0 } ?? max(6, crossfade)
        var seconds = min(12, max(4, base))
        var startAt = duration - seconds
        if let f = a.fadeAt, f < duration {
            let tail = duration - f
            if tail >= 2, tail <= 40 { seconds = max(2, min(seconds, tail)); startAt = f }
        }
        return (seconds, max(0, startAt))
    }

    /// Cada medio segundo mientras suena: prepara la siguiente, empieza el crossfade, pide el autoplay y
    /// revisa el temporizador para dormir.
    private func checkUpcoming() {
        if let end = sleepEnd, Date() >= end { sleepFadeOut() }
        guard let item = current, !item.notSong, isPlaying, duration > 0, repeatMode != .one,
              !singing, !karaokeOn, !sleepAtEndOfSong, groupEnded == nil else { return }
        let left = duration - position
        if left < 45, !endless, upcomingIndex() == nil, Self.autoplayOn, online, autoplayAsked != item.id {
            Task { await fetchAutoplay(play: false) }
        }
        if inJam { if left <= 15 { preloadNext() }; return }
        if item.isAudio { Locutor.shared.preparar(actual: item, siguientes: upcomingItems) }
        let locutorClip = Locutor.shared.tieneClip(upcomingItem?.id)
        // Modo DJ: el cruce dura según el tempo y empieza cuando la canción que sale baja de volumen.
        let nextItem = upcomingIndex().flatMap { queue.indices.contains($0) ? queue[$0] : nil }
        if Self.djOn, !locutorClip, item.isAudio, let nextItem, nextItem.isAudio {
            let tr = Self.djTransition(item, nextItem, duration: duration)
            if position >= tr.startAt - 15 { preloadNext() }
            if position >= tr.startAt, left > 0.3, fadingPlayer == nil, let np = nextPlayer,
               np.currentItem?.status == .readyToPlay, nextIndex == upcomingIndex() {
                advanceToPreloaded(crossfade: min(tr.seconds, left))
            }
            return
        }
        // Con presentación del locutor lista no hay crossfade: termina la canción, habla y sigue la otra.
        let xf = locutorClip ? 0 : Self.crossfade
        if left <= xf + 15 { preloadNext() }
        if xf > 0, left <= xf, left > 0.3, fadingPlayer == nil, let np = nextPlayer,
           np.currentItem?.status == .readyToPlay, nextIndex == upcomingIndex() {
            advanceToPreloaded(crossfade: left)
        }
    }

    /// Carga la siguiente en el otro reproductor (en pausa, bajando datos), para que suene sin pausa.
    private func preloadNext() {
        if index + 1 >= queue.count, endless { refillShuffle() }
        guard let j = upcomingIndex(), j != index, queue.indices.contains(j) else { return }
        if nextIndex == j, nextPlayer != nil { return }
        let item = queue[j]
        guard !item.notSong, isLocal(item) || online else { return }
        dropPreload()
        let p = AVPlayer()
        p.automaticallyWaitsToMinimizeStalling = true
        p.replaceCurrentItem(with: makeItem(item, sing: false))
        nextPlayer = p
        nextIndex = j
    }

    private func dropPreload() {
        nextPlayer?.replaceCurrentItem(with: nil)
        nextPlayer = nil
        nextIndex = nil
    }

    /// Pasa a la canción ya cargada. `crossfade` > 0: la anterior sigue sonando y baja mientras esta sube.
    @discardableResult
    private func advanceToPreloaded(crossfade secs: Double) -> Bool {
        guard let np = nextPlayer, let j = nextIndex, queue.indices.contains(j),
              let pItem = np.currentItem, pItem.status != .failed else { dropPreload(); return false }
        let old = player
        nextPlayer = nil
        nextIndex = nil
        finishFade()
        player = np
        index = j
        seeking = false
        failedInARow = 0
        bindObservers()
        let item = queue[j]
        watch(pItem, id: item.id)
        reportPlayed(item)
        wantsToPlay = true
        Self.configureSession()
        try? AVAudioSession.sharedInstance().setActive(true)
        if secs > 0 {
            np.volume = 0
            np.play()
            fade(from: old, to: np, seconds: secs, oldLevel: old.volume, newLevel: gain(item))
        } else {
            old.pause()
            old.replaceCurrentItem(with: nil)
            np.volume = gain(item)
            np.play()
        }
        position = 0
        duration = item.seconds
        artwork = nil
        liveTitle = nil
        updateNowPlaying()
        publishSnapshot()
        saveQueue()
        loadArtwork(item)
        return true
    }

    /// Curva de igual potencia: no se siente el hueco en el medio.
    private func fade(from old: AVPlayer, to new: AVPlayer, seconds: Double, oldLevel: Float = 1, newLevel: Float = 1) {
        fadingPlayer = old
        fadeTask?.cancel()
        fadeTask = Task { [weak self] in
            let start = Date()
            while !Task.isCancelled {
                let x = min(1, Date().timeIntervalSince(start) / max(0.1, seconds))
                new.volume = Float(sin(x * .pi / 2)) * newLevel
                old.volume = Float(cos(x * .pi / 2)) * oldLevel
                if x >= 1 { break }
                try? await Task.sleep(for: .milliseconds(50))
            }
            new.volume = newLevel
            guard let self, self.fadingPlayer === old else { return }
            self.fadingPlayer = nil
            old.pause()
            old.replaceCurrentItem(with: nil)
            old.volume = 1
        }
    }

    private func finishFade() {
        fadeTask?.cancel()
        fadeTask = nil
        if let f = fadingPlayer { f.pause(); f.replaceCurrentItem(with: nil); f.volume = 1; fadingPlayer = nil }
        player.volume = gain(current)
    }

    // MARK: Volumen parejo (EBU R128)

    /// apagado, cancion o album (se elige en Sonido; igual que la web y Android).
    static var levelMode: String { UserDefaults.standard.string(forKey: "levelMode") ?? "cancion" }
    /// Cuánto bajar esta canción (0…1). El servidor mide cada canción y su álbum (gainDb y albumGainDb).
    /// Volumen final: el volumen parejo de la canción por el volumen de TicoVibes (Mis aparatos).
    func gain(_ item: MediaItem?) -> Float { Self.level(item) * vol }
    static func level(_ item: MediaItem?) -> Float {
        guard let item, item.isAudio, levelMode != "apagado" else { return 1 }
        let db = (levelMode == "album" ? item.albumGainDb ?? item.gainDb : item.gainDb) ?? 0
        return Float(min(1, pow(10, db / 20)))
    }
    /// Cambió el modo en Sonido: la que suena lo toma ya (si no se está fundiendo con otra).
    func levelChanged() { if fadingPlayer == nil { player.volume = gain(current) } }

    // MARK: Autoplay

    /// Al acabarse la fila sigue con música parecida (como Apple Music y Spotify). Se apaga en Sonido.
    static var autoplayOn: Bool {
        // En Escuchar juntos de otra persona, el autoplay lo pone quien la empezó.
        (UserDefaults.standard.object(forKey: "autoplay") as? Bool ?? true) && !JamClient.shared.isGuest
    }
    /// Desde qué lugar de la fila son canciones del autoplay (para mostrarlo en "A continuación").
    private(set) var autoplayStart: Int?
    @ObservationIgnored private var autoplayAsked: String?
    @ObservationIgnored private var recentIds: [String] = []

    private func fetchAutoplay(play: Bool) async {
        guard let cur = current, !cur.notSong else { return }
        if !play && autoplayAsked == cur.id { return }
        autoplayAsked = cur.id
        let ids = (try? await AppModel.shared.api.autoplay(seeds: recentIds.isEmpty ? [cur.id] : recentIds,
                                                          exclude: queue.suffix(300).map(\.id), dj: Self.djOn)) ?? []
        let songs = (try? await AppModel.shared.resolvedSongs(ids)) ?? []
        guard current?.id == cur.id else { return }
        guard !songs.isEmpty else { if play { pause(); seek(to: 0) }; return }
        // Lo que ya sonó queda atrás (máximo 50), para que la fila no crezca sin límite.
        let drop = max(0, index - 50)
        if drop > 0 { dropPreload(); queue.removeFirst(drop); index -= drop }
        autoplayStart = queue.count
        queue += songs
        original = queue
        if shuffled { shuffled = false; endless = false }
        if play { index = queue.count - songs.count; loadCurrent(autoplay: true) }
    }

    // MARK: Temporizador para dormir

    /// Cuándo se detiene la música (o `sleepAtEndOfSong`: al terminar la canción que suena).
    private(set) var sleepEnd: Date?
    private(set) var sleepAtEndOfSong = false

    func setSleepTimer(minutes: Int) {
        sleepAtEndOfSong = false
        sleepEnd = minutes > 0 ? Date().addingTimeInterval(Double(minutes) * 60) : nil
    }

    func setSleepAtEndOfSong() {
        sleepEnd = nil
        sleepAtEndOfSong = true
        dropPreload()
    }

    func cancelSleepTimer() { sleepEnd = nil; sleepAtEndOfSong = false }

    /// Audiolibro: se detiene al terminar el capítulo. Si el archivo trae capítulos adentro, donde empieza el
    /// siguiente (10 s antes, lo que dura en apagarse); si cada capítulo es un archivo, al terminar este.
    func setSleepAtChapterEnd() {
        guard let end = Listen.shared.chapterEnd(current, at: position, duration: duration) else { setSleepAtEndOfSong(); return }
        sleepAtEndOfSong = false
        let speed = max(0.5, Listen.shared.speed)
        sleepEnd = Date().addingTimeInterval(max(0, (end - position) / speed - 10))
    }

    /// Baja el volumen poco a poco (10 s) y pausa, como Apple Music.
    private func sleepFadeOut() {
        sleepEnd = nil
        let p = player
        let base = p.volume
        Task {
            for i in 1...20 {
                guard self.player === p, self.isPlaying else { break }
                p.volume = base * Float(1 - Double(i) / 20)
                try? await Task.sleep(for: .milliseconds(500))
            }
            if self.player === p { self.pause() }
            p.volume = base
        }
    }

    /// Terminó la canción con "Al terminar la canción": queda lista la siguiente, en pausa.
    private func stopForSleep() {
        sleepAtEndOfSong = false
        wantsToPlay = false
        if let j = upcomingIndex() { index = j; loadCurrent(autoplay: false) } else { pause(); seek(to: 0) }
    }

    // MARK: Ecualizador

    /// Se cambió el ecualizador: la canción que suena lo toma ya (si estaba plano, se le pone).
    func equalizerChanged() {
        if let it = player.currentItem, it.audioMix == nil, !isRadio, !singing { Equalizer.attach(to: it) }
        if let it = nextPlayer?.currentItem, it.audioMix == nil { Equalizer.attach(to: it) }
    }

    private func skipFailed(id: String, error: Error? = nil) {
        guard current?.id == id else { return }
        // Se cortó la red con una canción del servidor: seguir con lo descargado (la misma si ya se bajó).
        if let item = current, !isLocal(item), !networkUp || Self.isNetworkError(error) {
            troubleUntil = Date().addingTimeInterval(60)
            if continueWithDownloaded(keepPosition: true) { return }
            // Nada descargado para seguir: se espera la red y continúa sola donde iba (antes saltaba de canción en canción).
            if waitForNetwork(item, why: error) { return }
        }
        failedInARow += 1
        // Si fallan muchas seguidas (p. ej. se cayó la conexión con el servidor), se detiene en vez de dar vueltas.
        guard failedInARow <= 5 else { failedInARow = 0; pause(); return }
        next()
    }

    // MARK: Sin cobertura

    /// Reintenta la canción a los 1, 2, 3, 4 y luego cada 5 s, unos 10 minutos (igual que MusicNet.kt en Android).
    /// false = ya se rindió.
    private func waitForNetwork(_ item: MediaItem, why error: Error?) -> Bool {
        guard !item.notSong, wantsToPlay else { return false }
        if netWait?.id != item.id {
            netWait = NetWait(id: item.id, at: position, since: Date())
            Diag.log("música", "se cortó «\(item.title)» en \(Self.clock(position)) (\(networkUp ? "con red" : "sin red"), \(AppModel.shared.away ? "por internet" : "directo al servidor")): \(Self.reason(error))")
            // Con el teléfono bloqueado y sin sonar, iOS duerme la app: se le piden unos segundos más.
            if bgTask == .invalid {
                bgTask = UIApplication.shared.beginBackgroundTask(withName: "musica-red") { [weak self] in
                    MainActor.assumeIsolated { self?.endBackground() }
                }
            }
        }
        netWait?.tries += 1
        let tries = netWait?.tries ?? 1
        // El servidor contesta con error una y otra vez (no pudo convertir la canción): se pasa a la siguiente.
        if tries > 6, !inJam, Self.isServerError(error) { netWait = nil; endBackground(); return false }
        // En Escuchar juntos no se rinde: la sesión sigue con los demás.
        guard tries <= 120 || inJam else {
            Diag.log("música", "no volvió la conexión en 10 minutos: queda en pausa")
            player.pause(); wantsToPlay = false; endBackground()
            return true
        }
        retryNetwork(after: Double(min(tries, 5)))
        return true
    }

    private func retryNetwork(after seconds: Double) {
        guard let w = netWait else { return }
        netTask?.cancel()
        netTask = Task {
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, current?.id == w.id, wantsToPlay, netWait?.id == w.id else { return }
            position = w.at
            loadCurrent(autoplay: true, keepPosition: true)
        }
    }

    /// Volvió a sonar después de un corte.
    private func networkRecovered() {
        guard let w = netWait, w.id == current?.id else { return }
        Diag.log("música", "siguió en \(Self.clock(w.at)) después de \(Int(Date().timeIntervalSince(w.since))) s")
        netTask?.cancel()
        netWait = nil
        endBackground()
    }

    private func endBackground() {
        guard bgTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(bgTask)
        bgTask = .invalid
    }

    private static func isServerError(_ error: Error?) -> Bool {
        var e = error as NSError?
        while let cur = e {
            if cur.domain == NSURLErrorDomain, cur.code == NSURLErrorBadServerResponse { return true }
            e = cur.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }

    private static func clock(_ s: Double) -> String { String(format: "%d:%02d", Int(s) / 60, Int(s) % 60) }
    private static func reason(_ error: Error?) -> String {
        guard let e = error as NSError? else { return "no llegaban datos" }
        return "\(e.domain) \(e.code)"
    }

    private var online: Bool { networkUp && Date() >= troubleUntil }

    private func isLocal(_ item: MediaItem) -> Bool { LocalFiles.shared.file(for: item.id) != nil }

    /// La próxima canción descargada de la fila (vuelve al principio con Repetir todo; en Aleatorio sin fin, otra tanda).
    private func nextLocalIndex(after i: Int) -> Int? {
        let n = queue.count
        guard n > 1 else { return nil }
        let order = repeatMode == .all || endless ? (1..<n).map { (i + $0) % n } : Array((i + 1)..<max(n, i + 1))
        return order.first { !queue[$0].notSong && isLocal(queue[$0]) }
    }

    /// Sigue con lo descargado: la misma canción desde el archivo si ya está en el aparato, si no la próxima descargada.
    @discardableResult
    private func continueWithDownloaded(keepPosition: Bool) -> Bool {
        guard let item = current, !item.notSong else { return false }
        if isLocal(item) {
            loadCurrent(autoplay: true, keepPosition: keepPosition)
            return true
        }
        guard !inJam, let j = nextLocalIndex(after: index) else { return false }
        index = j
        loadCurrent(autoplay: true)
        return true
    }

    /// Una canción del servidor se quedó cargando: si es por falta de red, a lo descargado.
    private func watchStall() {
        stallTask?.cancel()
        guard let item = current, !item.notSong, !isLocal(item), wantsToPlay else { return }
        let id = item.id
        stallTask = Task {
            var waited = 0
            var loaded = loadedEnd, sinceData = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                guard !Task.isCancelled, current?.id == id, wantsToPlay,
                      player.timeControlStatus == .waitingToPlayAtSpecifiedRate else { return }
                waited += 4
                if loadedEnd > loaded + 0.1 { loaded = loadedEnd; sinceData = 0 } else { sinceData += 4 }
                // Sin red se cambia a los 8 s; con red lenta se le da hasta 20 s antes de pasar a lo descargado.
                if (!networkUp && waited >= 8) || waited >= 20 {
                    if networkUp && sinceData < 20 { continue } // lenta pero llegando: se espera
                    troubleUntil = Date().addingTimeInterval(60)
                    if continueWithDownloaded(keepPosition: true) { return }
                    // No llega nada y no hay descargas: se vuelve a pedir la canción donde iba.
                    if sinceData >= 20, let item = current { _ = waitForNetwork(item, why: nil); return }
                }
            }
        }
    }

    /// Hasta qué segundo está bajada la canción que suena.
    private var loadedEnd: Double {
        player.currentItem?.loadedTimeRanges.map { $0.timeRangeValue.end.seconds }.max() ?? 0
    }

    private func networkChanged(_ up: Bool) {
        guard up != networkUp else { return }
        networkUp = up
        if up { troubleUntil = .distantPast; retryNetwork(after: 0.5); return }
        // Se fue la red justo cuando la canción esperaba datos: no quedarse callado.
        if player.timeControlStatus == .waitingToPlayAtSpecifiedRate { watchStall() }
    }

    private static func isNetworkError(_ error: Error?) -> Bool {
        var e = error as NSError?
        while let cur = e {
            // El servidor sí contestó, pero esa canción no se puede dar (no está o sin permiso): esperar no sirve.
            if cur.domain == NSURLErrorDomain {
                return ![NSURLErrorFileDoesNotExist, NSURLErrorNoPermissionsToReadFile, NSURLErrorUserAuthenticationRequired,
                         NSURLErrorBadURL, NSURLErrorUnsupportedURL].contains(cur.code)
            }
            e = cur.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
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
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? (item.isListen ? Listen.shared.speed : 1.0) : 0.0,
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

    // MARK: Última música (play en los audífonos, como Apple Music)

    /// La fila, la canción y por dónde iba. Al abrir la app (también cuando iOS la abre por detrás porque
    /// se apretó play en los audífonos o en el carro) se recupera, y play sigue donde quedó.
    private struct SavedQueue: Codable {
        var queue: [MediaItem]
        var index: Int
        var position: Double
        var shuffled: Bool
    }
    private static let savedKey = "ultimaFila"
    @ObservationIgnored private var lastSave = Date.distantPast

    func saveQueue() {
        lastSave = Date()
        CloudQueue.shared.push(force: !isPlaying)
        guard queue.indices.contains(index) else { UserDefaults.standard.removeObject(forKey: Self.savedKey); return }
        // Filas muy largas (Aleatorio sin fin): se guarda un tramo alrededor de la que suena.
        let from = max(0, index - 20), to = min(queue.count, from + 300)
        let saved = SavedQueue(queue: Array(queue[from..<to]), index: index - from,
                               position: isRadio ? 0 : position, shuffled: shuffled)
        if let data = try? JSONEncoder().encode(saved) { UserDefaults.standard.set(data, forKey: Self.savedKey) }
    }

    private func restoreQueue() {
        guard queue.isEmpty, let data = UserDefaults.standard.data(forKey: Self.savedKey),
              let saved = try? JSONDecoder().decode(SavedQueue.self, from: data),
              saved.queue.indices.contains(saved.index) else { return }
        queue = saved.queue
        original = saved.queue
        index = saved.index
        position = saved.position
        shuffled = saved.shuffled
        duration = current?.seconds ?? 0
        updateNowPlaying() // en pausa: así iOS sabe qué sigue al apretar play
    }

    private func setupRemoteCommands() {
        let c = MPRemoteCommandCenter.shared()
        c.playCommand.addTarget { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.current != nil else { return .noActionableNowPlayingItem }
                self.resume()
                return .success
            }
        }
        c.pauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.pause() }; return .success }
        c.togglePlayPauseCommand.addTarget { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.current != nil else { return .noActionableNowPlayingItem }
                self.togglePlay()
                return .success
            }
        }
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
