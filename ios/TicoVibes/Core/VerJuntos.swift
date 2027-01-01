import Foundation
import Observation

/// Ver juntos (como Teleparty o SharePlay): varias personas ven la misma película o el mismo episodio, cada una
/// en su pantalla y en su casa. Usa las mismas sesiones del servidor que Escuchar juntos (kind "video"):
/// cualquiera pausa, adelanta o pasa al siguiente episodio y a las demás les pasa lo mismo al instante.
@MainActor
@Observable
final class VerJuntos {
    static let shared = VerJuntos()

    private(set) var code: String?
    private(set) var state: Api.JamState?
    var error: String?
    /// Aviso corto en el reproductor (alguien salió o se unió, terminó Ver juntos). Se borra solo.
    private(set) var aviso: String?
    /// El último video que Ver juntos abrió en este aparato.
    @ObservationIgnored private var openedFor: String?

    @ObservationIgnored private weak var model: VideoModel?
    @ObservationIgnored private var version = -1
    @ObservationIgnored private var listenTask: Task<Void, Never>?
    @ObservationIgnored private var watchTask: Task<Void, Never>?
    @ObservationIgnored private var appliedAt = Date.distantPast
    @ObservationIgnored private var lastPosition: Double = 0
    @ObservationIgnored private var lastCheck = Date()
    @ObservationIgnored private var lastPlaying = false
    /// Cuándo llegó `state`: la posición de la sesión se calcula desde ahí.
    @ObservationIgnored private var receivedAt = Date()
    @ObservationIgnored private var correctedAt = Date.distantPast
    /// Desde cuándo se está alcanzando corriendo más rápido o más lento.
    @ObservationIgnored private var nudgeSince: Date?
    /// Cuánto tarda este aparato en arrancar después de brincar: se brinca esa cantidad más adelante para caer justo
    /// con los demás. Se aprende solo después de cada brinco (antes quedaba otra vez atrás lo que tardaba en cargar).
    @ObservationIgnored private var lead: Double = 0
    @ObservationIgnored private var learnLead = false
    /// Cuántos segundos va este aparato adelante (+) o atrás (−) de la sesión; nil si no aplica. Sale en la hoja de Ver juntos.
    private(set) var drift: Double?

    private var api: Api { AppModel.shared.api }

    private func hms(_ sec: Double) -> String {
        let t = max(0, Int(sec))
        return t >= 3600 ? String(format: "%d:%02d:%02d", t / 3600, t / 60 % 60, t % 60) : String(format: "%d:%02d", t / 60, t % 60)
    }

    /// Anota en el registro de Ver juntos del servidor algo que este aparato hizo por su cuenta (brincos para alcanzar),
    /// para ver después qué pasó si alguien brinca.
    func note(_ text: String) {
        guard let c = code else { return }
        Task { await api.jamNote(c, text: text) }
    }
    var isHost: Bool { state?.hostId != nil && state?.hostId == AppModel.shared.user?.id }
    var members: [Api.JamMember] { state?.members ?? [] }

    /// Sesiones de Ver juntos abiertas en la casa (para unirse con un toque).
    func openSessions() async -> [Api.JamState] { ((try? await api.jams().open) ?? []).filter(\.isVideo) }

    /// Al abrir la app: esta persona ya estaba viendo con otros.
    func resume(_ s: Api.JamState) async { follow(s) }

    /// Empieza Ver juntos con lo que se está viendo.
    func start(_ m: VideoModel) async {
        model = m
        do {
            let s = try await api.jamStart(queue: [m.item.id], index: 0, position: m.position, playing: m.isPlaying, kind: "video")
            follow(s)
        } catch { self.error = "No se pudo empezar: \(error.localizedDescription)" }
    }

    func join(_ code: String) async {
        do {
            let s = try await api.jamJoin(code)
            if !s.isVideo { await JamClient.shared.join(code); return } // era de música
            // Si la película no está en la biblioteca de esta persona (p. ej. perfil infantil), se dice en vez de no hacer nada.
            if let cur = s.current {
                do { try await AppModel.shared.resolve([cur], series: true) }
                catch { await api.jamLeave(s.code); throw error }
            }
            if let cur = s.current, AppModel.shared.library.item(cur) == nil {
                self.error = "Esa película o serie no está en su biblioteca de TicoVibes, así que no se puede abrir aquí."
                await api.jamLeave(s.code)
                return
            }
            joined(s)
        } catch ApiError.notFound { self.error = "Esa sesión ya terminó." }
        catch { self.error = "No se pudo unir: \(error.localizedDescription)" }
    }

    /// Ya unida (también desde Escuchar juntos con un código de video).
    func joined(_ s: Api.JamState) { follow(s) }

    /// all: «Terminar para todos» (quien la empezó). Si no, sale solo este aparato y los demás siguen.
    func leave(all: Bool = false) async {
        guard let c = code else { return }
        stop()
        await api.jamLeave(c, all: all)
    }

    private func avisar(_ text: String) {
        aviso = text
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            if self?.aviso == text { self?.aviso = nil }
        }
    }

    /// El reproductor de video se abrió: si hay sesión, se pone igual que ella.
    /// Si la persona abrió otra película o serie por su cuenta, sale de Ver juntos (los demás siguen); antes la mandaba a todos.
    func attach(_ m: VideoModel) {
        model = m
        guard let s = state else { return }
        if let cur = s.current, !sameTitle(cur, m.item.id) {
            Task { await leave() }
            avisar("Saliste de Ver juntos porque abriste otro video.")
            return
        }
        apply(s, fresh: false) // en el segundo de ahora, no el de cuando llegó
    }

    /// Por dónde va la sesión ahora mismo: lo que dijo el servidor más lo que ha corrido desde que llegó.
    private func sessionNow(_ s: Api.JamState) -> Double {
        max(0, s.position ?? 0) + ((s.playing ?? false) ? Date().timeIntervalSince(receivedAt) : 0)
    }

    /// ¿El id de la sesión es este mismo título? Cuenta cualquier versión (4K, 1080p, doblada…).
    private func sameTitle(_ a: String?, _ b: String) -> Bool {
        guard let a else { return false }
        return a == b || AppModel.shared.library.versionIds(a).contains(b)
    }

    /// Se cerró el reproductor: quien cierra la película sale de Ver juntos.
    /// Se cerró el reproductor. Ya no saca de Ver juntos: antes, al salir de la película se cerraba la sesión para
    /// todos sin avisar y cada quien seguía solo. Al volver a abrirla, se pone otra vez en el segundo de los demás.
    func detach(_ m: VideoModel) {
        guard model === m else { return }
        model = nil
    }

    @ObservationIgnored private var fetching: Task<Void, Never>?
    private func stop() {
        openedFor = nil
        model?.jamRate(1)
        listenTask?.cancel(); listenTask = nil
        fetching?.cancel(); fetching = nil
        watchTask?.cancel(); watchTask = nil
        code = nil
        state = nil
        version = -1
    }

    private func follow(_ s: Api.JamState) {
        let first = code != s.code
        code = s.code
        apply(s)
        guard first else { return }
        listenTask?.cancel()
        listenTask = Task { [weak self] in await self?.listen(s.code) }
        watchTask?.cancel()
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                self?.watchLocal()
            }
        }
    }

    private func listen(_ c: String) async {
        var misses = 0
        while !Task.isCancelled, code == c {
            do {
                let s = try await api.jamWait(c, version: version)
                misses = 0
                if s.ended == true { stop(); error = "Terminó Ver juntos."; avisar("Terminó Ver juntos."); return }
                let before = Set((state?.members ?? []).map(\.name))
                let now = Set((s.members ?? []).map(\.name))
                for n in before.subtracting(now) { avisar("\(n) salió de Ver juntos.") }
                if !before.isEmpty { for n in now.subtracting(before) { avisar("\(n) se unió a Ver juntos.") } }
                apply(s)
            } catch {
                misses += 1
                try? await Task.sleep(for: .seconds(min(10, 2 * misses)))
            }
        }
    }

    /// Otro puso un título que aquí no se ha consultado: se pide y se aplica lo último que diga la sesión.
    private func fetch(_ id: String) {
        fetching?.cancel()
        fetching = Task { [weak self] in
            for wait in [0.0, 2, 5, 15] {
                if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
                guard !Task.isCancelled, self?.state?.current == id else { return }
                do { try await AppModel.shared.resolve([id], series: true) } catch { continue }
                guard !Task.isCancelled, let self, let s = self.state, s.current == id else { return }
                if AppModel.shared.library.item(id) != nil { self.apply(s, fresh: false) }
                return
            }
        }
    }

    /// Pone este aparato igual que la sesión: la misma película, el mismo segundo, en pausa o corriendo.
    private func apply(_ s: Api.JamState, fresh: Bool = true) {
        if fresh { receivedAt = Date() }
        state = s
        version = s.version ?? version
        guard let curId = s.current, let item = AppModel.shared.library.item(curId) else {
            if let id = s.current, !AppModel.shared.library.unresolved([id]).isEmpty { fetch(id) }
            return
        }
        appliedAt = Date()
        let pos = sessionNow(s)
        lastPosition = pos
        lastCheck = Date()
        lastPlaying = s.playing ?? false
        // Con el reproductor cerrado solo se vuelve a abrir si los demás pusieron otro video (o al unirse): una pausa
        // o un adelanto de otro no abre la película encima de lo que esta persona esté haciendo.
        if model == nil && openedFor == curId { return }
        openedFor = curId
        guard let m = model else {
            // Abre el reproductor; cuando arranque llama a attach() y se acomoda al segundo de los demás.
            if AppModel.shared.watching?.id != item.id {
                Task {
                    try? await Task.sleep(for: .milliseconds(1000))
                    AppModel.shared.watching = item
                }
            }
            return
        }
        if sameTitle(curId, m.item.id), abs(m.position - pos) > 30 {
            note("sigue a \(s.by ?? "la sesión"): de \(hms(m.position)) a \(hms(pos))")
        }
        // Otra versión del mismo título (4K aquí, 1080p allá): se sigue con la de este aparato.
        m.follow(item: sameTitle(curId, m.item.id) ? m.item : item, position: pos, playing: s.playing ?? true)
        lastPosition = m.position
    }

    /// Cada segundo:
    /// - Si alguien hizo algo en este aparato (pausa, adelantó, otro episodio), se manda a los demás.
    /// - Si no, y este aparato se quedó atrás o se adelantó (se trabó cargando), se pone solo en el segundo de la
    ///   sesión, sin avisar a nadie. Antes, al volver de cargar, el iPhone creía que la persona había retrocedido
    ///   y mandaba su segundo atrasado a todos: los demás brincaban hacia atrás y veían partes repetidas.
    /// Ver otra versión del mismo título cuenta como lo mismo (antes los aparatos se peleaban la versión cada 2,5 s).
    private func watchLocal() {
        guard let c = code, let s = state, let m = model else { return }
        let now = Date()
        let expected = lastPosition + (lastPlaying ? now.timeIntervalSince(lastCheck) : 0)
        lastCheck = now
        lastPosition = m.position
        lastPlaying = m.isPlaying
        // Cargando, con error o terminado: no se compara ni se manda su segundo (movería a los demás a un segundo falso).
        guard !m.buffering, m.failed == nil, !m.finished, now.timeIntervalSince(appliedAt) > 2.5 else { return }
        let touched = !sameTitle(s.current, m.item.id) || m.isPlaying != (s.playing ?? false) || abs(m.position - expected) > 4
        if touched {
            appliedAt = now
            let id = m.item.id, pos = m.position, playing = m.isPlaying
            Task {
                if let r = try? await api.jamUpdate(c, queue: [id], index: 0, position: pos, playing: playing), code == c {
                    state = r
                    version = r.version ?? version
                    receivedAt = Date()
                }
            }
            return
        }
        let d = m.position - sessionNow(s) // + = este aparato va adelantado
        drift = m.isPlaying == (s.playing ?? false) ? d : nil
        guard m.isPlaying, s.playing == true else { m.jamRate(1); nudgeSince = nil; return }
        // Primera medida después de un brinco (ya cargó y corre): cuánto quedó atrás o adelante es lo que tarda en arrancar.
        if learnLead { learnLead = false; lead = min(10, max(0, lead - d)) }
        // Desfase chico: se alcanza sin brincar, corriendo un 5 % más rápido o más lento hasta quedar a menos de 0,15 s.
        if abs(d) <= 3 {
            if d < -1.5 { m.jamRate(1.1) } else if d < -0.4 { m.jamRate(1.05) } else if d > 1.5 { m.jamRate(0.9) }
            else if d > 0.4 { m.jamRate(0.95) } else if abs(d) < 0.15 { m.jamRate(1) }
            guard m.jamFactor != 1 else { nudgeSince = nil; return }
            if nudgeSince == nil { nudgeSince = now }
            // Respaldo: si en 12 s no lo logró, se brinca al segundo de la sesión.
            if abs(d) < 1 || now.timeIntervalSince(nudgeSince ?? now) < 12 { return }
        }
        // Desfase grande: se brinca al segundo de la sesión (cada 8 s como mucho).
        m.jamRate(1)
        nudgeSince = nil
        guard now.timeIntervalSince(correctedAt) > 8 else { return }
        // Más de 30 s: antes de brincar se pregunta al servidor por dónde va de verdad. Lo que este aparato tiene
        // guardado puede ser viejo (se perdió un aviso) y no debe brincar minutos por eso.
        if abs(d) > 30 { correctedAt = now; recheck(c, mine: m.position); return }
        syncNow()
    }

    private func recheck(_ c: String, mine: Double) {
        Task {
            guard let s = try? await api.jamNow(c), code == c, s.ended != true else { return }
            let there = s.position ?? 0
            if abs(mine - there) > 30 { note("iba en \(hms(mine)) y la sesión en \(hms(there)): brinca para alcanzarla") }
            apply(s)
        }
    }

    /// «Sincronizar ahora»: este aparato brinca al segundo de la sesión (no mueve a los demás).
    func syncNow() {
        guard let s = state, let m = model else { return }
        correctedAt = Date()
        appliedAt = Date()
        m.jamRate(1)
        let playing = s.playing ?? false
        m.seek(to: sessionNow(s) + (playing ? lead : 0))
        lastPosition = m.position
        lastCheck = Date()
        learnLead = playing
    }
}
