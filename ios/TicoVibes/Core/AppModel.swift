import Foundation
import Observation
import SwiftUI

/// Estado de toda la app: servidor, usuario, tema, biblioteca y progreso.
@MainActor
@Observable
final class AppModel {
    static let shared = AppModel()

    enum Phase { case connect, profiles, ready }

    private let ud = UserDefaults.standard
    private(set) var connected: Bool { didSet { ud.set(connected, forKey: "connected") } }

    /// La dirección escrita al conectar (normalmente la de la casa).
    var serverText: String { didSet { ud.set(serverText, forKey: "server"); rememberServer(serverText) } }
    /// Todas las direcciones con todo el contenido que han funcionado: casa, Tailscale (.ts.net o 100.x)…
    private(set) var knownServers: [String] { didSet { ud.set(knownServers, forKey: "knownServers") } }
    /// Dirección elegida en la última prueba (nil = serverText).
    private(set) var activeURL: URL?
    private(set) var token: String { didSet { ud.set(token, forKey: "token") } }
    /// Dirección de internet (Cloudflare, solo música) que anuncia el servidor; se usa fuera de casa.
    private(set) var awayText: String { didSet { ud.set(awayText, forKey: "awayServer") } }
    /// true cuando la casa no contesta y hablamos por la dirección de internet.
    private(set) var away = false
    /// false cuando el servidor tiene la radio apagada (/api/setup radio: false): se esconde la pestaña Radio.
    private(set) var radioEnabled: Bool = UserDefaults.standard.object(forKey: "radioEnabled") as? Bool ?? true {
        didSet { UserDefaults.standard.set(radioEnabled, forKey: "radioEnabled") }
    }
    /// false cuando el servidor tiene la TV en vivo apagada (/api/setup tv: false, p. ej. el demo para Apple).
    private(set) var tvEnabled: Bool = UserDefaults.standard.object(forKey: "tvEnabled") as? Bool ?? true {
        didSet { UserDefaults.standard.set(tvEnabled, forKey: "tvEnabled") }
    }
    /// La pestaña «En vivo» (TV + radio) se ve si el servidor tiene alguna de las dos.
    var liveEnabled: Bool { radioEnabled || tvEnabled }
    private(set) var user: UserProfile?
    var palette: TicoPalette = Themes.volcan
    var library: Library = .empty {
        didSet {
            if oldValue.catalogIdentity == library.catalogIdentity { myLibrary = myLibrary.applying(library.lightStatus) }
            else { myLibrary = library.filtered { mySongs.contains($0.id) } }
        }
    }
    /// Canciones de "Mi biblioteca" (cada usuario agrega los álbumes que quiere).
    var mySongs: Set<String> = [] { didSet { if oldValue != mySongs { myLibrary = library.filtered { mySongs.contains($0.id) } } } }
    /// La biblioteca de música de este usuario: Artistas, Álbumes y Canciones muestran solo esto.
    private(set) var myLibrary: Library = .empty
    /// Playlists de este usuario (la que se tocó de último va primero).
    var playlists: [Playlist] = [] { didSet { if playlists != oldValue { Recientes.publishFavorites() } } }
    /// Playlists que otras personas de la casa compartieron (cualquiera les agrega canciones).
    var sharedPlaylists: [Playlist] = []
    /// Canciones esperando que se elija a qué playlist van (abre la hoja "Agregar a una playlist").
    var playlistPick: PlaylistPick?
    /// Perfil (se abre con la foto arriba a la derecha).
    var showProfile = false
    /// Le falta el correo (o el PIN): sale la ventana «Completa tu cuenta», que no se puede cerrar.
    var needsCompletion = false
    /// Nombre de este aparato (Sala, Cuarto…), como en Android.
    var deviceName: String = UserDefaults.standard.string(forKey: "deviceName") ?? "iPhone" {
        didSet { UserDefaults.standard.set(deviceName, forKey: "deviceName") }
    }
    /// Películas y series que se pueden ver: fuera de casa (o sin conexión) solo las descargadas, sin avisos.
    var videoLibrary: Library {
        if away || activeURL == nil && errorMessage != nil {
            return library.with(items: DownloadManager.shared.done.map(\.item).filter { $0.isVideo })
        }
        return library
    }
    var loading = false
    /// Video abierto en pantalla completa.
    var watching: MediaItem? { didSet { if let watching, watching.id != oldValue?.id { prepareWatching(watching) } } }
    /// Canal propio 24/7: desde qué segundo empieza lo que se abre (y de qué canal es, para seguir con lo que toca).
    var watchingStart: Double?
    var watchingCanal: String?
    /// Segundo donde debe empezar el próximo video que se abra (frase encontrada en el buscador). Se usa una vez.
    var watchStart: Double?
    /// Canción elegida para «Parecidas», «Radio» o «Camino» (abre SoundSheet, IaViews.swift).
    var soundPick: SoundPick?
    /// Abre la hoja «Playlist por descripción».
    var describing = false
    /// Pantalla grande de "Reproduciendo" (música).
    var showNowPlaying = false
    /// La página que se está viendo llegó al fondo: el mini reproductor se esconde para no tapar la última fila.
    var miniPlayerHidden = false
    /// La página que se está viendo está cerca del final: solo ahí la barra de pestañas se puede encoger.
    var nearPageBottom = false
    var errorMessage: String?
    /// id -> (segundos, duración, terminado, cuándo)
    private(set) var progress: [String: ServerProgress] = [:]
    /// Cómo le gusta ver a la persona (idiomas, subtítulos, siguiente episodio); viene de su perfil del servidor.
    var videoPrefs = VideoPrefs()
    /// Calidad máxima fuera de casa (la pone el administrador por persona); nil = sin tope.
    var maxQuality: VideoQuality? = nil

    func saveVideoPrefs(_ p: VideoPrefs) {
        videoPrefs = p
        ud.set(try? JSONEncoder().encode(p), forKey: "videoPrefs")
        let a = api
        Task { try? await a.saveVideoPrefs(p) }
    }

    /// Me gusta / no es para mí (id de película o serie -> 1, 2 o -1) y filas recomendadas.
    var ratings: [String: Int] = [:]
    var recommendations: [RecRow] = []
    func rate(_ id: String, _ value: Int) {
        let next = ratings[id] == value ? 0 : value
        if next == 0 { ratings[id] = nil } else { ratings[id] = next }
        let a = api, generation = sessionGeneration
        Task { @MainActor in
            if let r = try? await a.rate(id, next), sessionIsCurrent(a, generation) { ratings = r }
            guard sessionIsCurrent(a, generation) else { return }
            if let rows = try? await a.recommendations(), sessionIsCurrent(a, generation) { recommendations = rows }
        }
    }

    var preferredQuality: VideoQuality {
        didSet { ud.set(preferredQuality.rawValue, forKey: "quality") }
    }
    var cellularQuality: VideoQuality {
        didSet { ud.set(cellularQuality.rawValue, forKey: "qualityCell") }
    }

    var phase: Phase {
        if Api.normalize(serverText) == nil || !connected { return .connect }
        return token.isEmpty || user == nil ? .profiles : .ready
    }

    var api: Api {
        let home = Api.normalize(serverText) ?? URL(string: "http://localhost:8080")!
        return Api(baseURL: activeURL ?? home, token: token)
    }

    private func rememberServer(_ text: String) {
        guard let u = Api.normalize(text)?.absoluteString, u != Api.normalize(awayText)?.absoluteString else { return }
        knownServers = Array(([u] + knownServers.filter { $0 != u }).prefix(8))
    }

    /// Direcciones de la casa (Wi-Fi/cable) que anuncia el servidor: se prueban primero.
    private(set) var lanServers: [String] { didSet { ud.set(lanServers, forKey: "lanServers") } }

    /// Guarda lo que anuncia el servidor; true si apareció una dirección nueva (de la casa o de
    /// Tailscale) que hay que probar: así, si el servidor se muda, la app la encuentra sola.
    private func learn(_ info: Api.Probe) -> Bool {
        if radioEnabled != (info.radio ?? true) { radioEnabled = info.radio ?? true }
        if tvEnabled != (info.tv ?? true) { tvEnabled = info.tv ?? true }
        if let pub = info.publicUrl, !pub.isEmpty { awayText = pub }
        var privNueva = false
        if let priv = info.privateUrl, !priv.isEmpty, let u = Api.normalize(priv)?.absoluteString {
            privNueva = !knownServers.contains(u) && u != Api.normalize(awayText)?.absoluteString
            rememberServer(priv)
        }
        let lan = (info.lanUrls ?? []).compactMap { Api.normalize($0)?.absoluteString }
        let nueva = lan.contains { !lanServers.contains($0) }
        if !lan.isEmpty { lanServers = Array(lan.prefix(3)) }
        return nueva || privNueva
    }

    /// La dirección escrita ya no contesta pero otra con todo el contenido sí (p. ej. el servidor
    /// se mudó de PC): se guarda la nueva como dirección escrita y se olvida la vieja.
    private func adoptServer(_ nueva: URL, old: URL) {
        guard nueva != old, nueva != Api.normalize(awayText) else { return }
        serverText = nueva.absoluteString
        knownServers = [nueva.absoluteString] + knownServers.filter { $0 != old.absoluteString && $0 != nueva.absoluteString }
    }

    /// Elige por dónde hablar con el servidor: prueba a la vez la casa (lo que anuncia el servidor),
    /// la dirección escrita y las demás conocidas (Tailscale…), y usa la primera de la lista que
    /// conteste; si ninguna, la de internet (solo música). Si el servidor anuncia una dirección de la
    /// casa que no se había probado, se prueba enseguida otra vez. Devuelve true si cambió.
    @discardableResult
    func pickRoute() async -> Bool {
        guard let home = Api.normalize(serverText) else { return false }
        let generation = sessionGeneration
        var selectedServer = serverText
        let before = activeURL
        for _ in 0..<2 {
            let awayURL = Api.normalize(awayText)
            var list: [URL] = []
            for k in lanServers + [home.absoluteString] + knownServers {
                if let u = URL(string: k), !list.contains(u), u != awayURL { list.append(u) }
            }
            let probes = list
            let answers = await withTaskGroup(of: (Int, Api.Probe?).self) { g in
                for (i, u) in probes.enumerated() { g.addTask { (i, await Api.probe(u)) } }
                var r = [Int: Api.Probe]()
                for await (i, p) in g { if let p { r[i] = p } }
                return r
            }
            guard generation == sessionGeneration, serverText == selectedServer, !Task.isCancelled else { return false }
            if let i = answers.keys.min(), let info = answers[i] {
                let nueva = learn(info)
                activeURL = list[i]
                away = list[i] == Api.normalize(awayText)
                if let w = list.firstIndex(of: home), answers[w] == nil { adoptServer(list[i], old: home); selectedServer = serverText }
                if !nueva || lanServers.contains(list[i].absoluteString) { break }
            } else if let out = awayURL, let info = await Api.probe(out, timeout: 6) {
                guard generation == sessionGeneration, serverText == selectedServer, !Task.isCancelled else { return false }
                let nueva = learn(info)
                activeURL = out; away = true
                if !nueva { break }
            } else {
                guard generation == sessionGeneration, serverText == selectedServer, !Task.isCancelled else { return false }
                activeURL = nil; away = false // sin conexión: se ve lo descargado
                break
            }
        }
        return activeURL != before
    }

    private init() {
        serverText = ud.string(forKey: "server") ?? ""
        connected = ud.bool(forKey: "connected")
        token = ud.string(forKey: "token") ?? ""
        awayText = ud.string(forKey: "awayServer") ?? ""
        knownServers = ud.stringArray(forKey: "knownServers") ?? []
        lanServers = ud.stringArray(forKey: "lanServers") ?? []
        preferredQuality = VideoQuality(rawValue: ud.string(forKey: "quality") ?? "") ?? .original
        cellularQuality = VideoQuality(rawValue: ud.string(forKey: "qualityCell") ?? "") ?? .q720
        if let data = ud.data(forKey: "user"), let u = try? JSONDecoder().decode(UserProfile.self, from: data) {
            user = u
            palette = Themes.byId(ud.string(forKey: "theme_\(u.id)") ?? u.theme)
        }
        loadPersistedProgress()
        migrateLegacyPendingProgress()
        if let data = ud.data(forKey: "videoPrefs"), let p = try? JSONDecoder().decode(VideoPrefs.self, from: data) { videoPrefs = p }
        if !token.isEmpty, user != nil, let data = try? Data(contentsOf: Self.homeCache),
           let home = try? JSONDecoder().decode(NativeCatalogHome.self, from: data), home.isValid {
            // El último Inicio: se ve al instante mientras llega el de ahora.
            library = Library(home: home, memory: CatalogMemory())
        } else if !token.isEmpty, user != nil, let data = try? Data(contentsOf: Self.libraryCache),
           let r = try? JSONDecoder().decode(LibraryResponse.self, from: data) {
            library = Library(response: r)
            // La huella de esa copia: si el servidor tiene la misma, al abrir no se baja otra vez.
            libraryEtag = ud.string(forKey: Self.libraryEtagKey)
            libraryTag = ud.string(forKey: Self.libraryTagKey)
        }
        SharedState.defaults?.set(palette.id, forKey: "theme")
    }

    private static var libraryCache: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("library.json")
    }

    /// Copia del Inicio acotado (unos pocos KB). Solo de la cuenta abierta: se borra al entrar otra o salir.
    private static var homeCache: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("inicio.json")
    }

    // MARK: Conexión y cuentas

    func markConnected() { connected = true }

    func changeServer() {
        AvisosManager.shared.forget(api)
        connected = false
        signOutLocally()
    }

    func signedIn(_ r: LoginResponse) {
        Aparatos.shared.stop()
        CloudQueue.shared.reset()
        MusicaStore.shared.reset()
        sessionGeneration &+= 1
        loading = false
        lastRefresh = .distantPast
        if user?.id != r.user.id || token != r.token {
            // Un login directo también es una frontera de cuenta; nunca mostrar la caché anterior.
            if user != nil { AudioPlayer.shared.stop() }
            if let url = SiriCatalog.url { try? FileManager.default.removeItem(at: url) }
            libraryEtag = nil; libraryTag = nil
            ud.removeObject(forKey: Self.libraryEtagKey)
            ud.removeObject(forKey: Self.libraryTagKey)
            try? FileManager.default.removeItem(at: Self.libraryCache)
            try? FileManager.default.removeItem(at: Self.homeCache)
            library = .empty
            mySongs = []; playlists = []; sharedPlaylists = []; playlistPick = nil
            progress = [:]; ratings = [:]; recommendations = []
            maxQuality = nil; videoPrefs = VideoPrefs(); errorMessage = nil
        }
        token = r.token
        setUser(r.user)
        loadPersistedProgress()
        migrateLegacyPendingProgress()
        needsCompletion = r.user.needsEmail == true || r.user.needsPin == true
        Task { await refresh(); await AvisosManager.shared.start() }
    }

    private func setUser(_ u: UserProfile) {
        user = u
        ud.set(try? JSONEncoder().encode(u), forKey: "user")
        palette = Themes.byId(ud.string(forKey: "theme_\(u.id)") ?? u.theme)
        SharedState.defaults?.set(palette.id, forKey: "theme")
    }

    /// Usuario actualizado por el servidor (por ejemplo, foto nueva).
    func updateUser(_ u: UserProfile) { setUser(u) }

    func choose(theme: TicoPalette) {
        palette = theme
        if let u = user { ud.set(theme.id, forKey: "theme_\(u.id)") }
        SharedState.defaults?.set(theme.id, forKey: "theme")
        AudioPlayer.shared.publishSnapshot()
        Task { try? await api.saveTheme(theme.id) }
    }

    func signOut() {
        let a = api
        AvisosManager.shared.forget(a) // este iPhone deja de recibir los avisos de quien sale
        Task { await a.logout() }
        AudioPlayer.shared.stop()
        signOutLocally()
    }

    private func signOutLocally() {
        Aparatos.shared.stop()
        CloudQueue.shared.reset()
        MusicaStore.shared.reset()
        sessionGeneration &+= 1
        loading = false
        lastRefresh = .distantPast
        if let url = SiriCatalog.url { try? FileManager.default.removeItem(at: url) }
        token = ""
        user = nil
        libraryEtag = nil
        libraryTag = nil
        ud.removeObject(forKey: Self.libraryTagKey)
        library = .empty
        try? FileManager.default.removeItem(at: Self.libraryCache)
        try? FileManager.default.removeItem(at: Self.homeCache)
        ud.removeObject(forKey: Self.libraryEtagKey)
        progress = [:]
        ratings = [:]
        recommendations = []
        needsCompletion = false
        maxQuality = nil
        playlistPick = nil
        mySongs = []
        playlists = []
        sharedPlaylists = []
        ud.removeObject(forKey: "user")
    }

    // MARK: Datos

    /// Todavía no llegó la primera respuesta (no es lo mismo que una biblioteca vacía).
    var isWaiting: Bool { !library.isLoaded && (loading || errorMessage != nil) }
    @ObservationIgnored private var lastRefresh = Date.distantPast
    @ObservationIgnored private var sessionGeneration = 0
    /// Huella (ETag) de la biblioteca que la app tiene cargada; nil = hay que bajarla entera.
    @ObservationIgnored private var libraryEtag: String?
    private static let libraryEtagKey = "libraryEtag"
    @ObservationIgnored private var libraryTag: String?
    private static let libraryTagKey = "libraryCatalogTag"

    /// Al volver a la app: solo si pasó un rato. Antes se recargaba todo (pruebas de red, biblioteca,
    /// progreso) cada vez que se entraba, y esa ráfaga de datos le quitaba red a la canción que sonaba.
    func refreshIfStale() async {
        guard Date().timeIntervalSince(lastRefresh) > 300 else { return }
        await refresh()
    }

    func refresh() async {
        guard !loading else { return }
        lastRefresh = Date()
        guard !token.isEmpty else { return }
        let generation = sessionGeneration
        loading = true
        defer { if generation == sessionGeneration { loading = false } }
        library.memory?.seed(local: DownloadManager.shared.done.map(\.item))
        await pickRoute()
        guard generation == sessionGeneration, !token.isEmpty else { return }
        let client = api
        do {
            // Solo el Inicio acotado. La biblioteca entera queda para un servidor anterior, que no lo conoce; un fallo
            // de red, de sesión o de formato nunca la baja.
            var fresh: Data?
            var freshEtag: String?
            var freshTag: String?
            var update: Api.LibraryUpdate?
            var me: MeInfo??
            do {
                switch try await client.catalogStart(etag: libraryEtag) {
                case let .home(home, data):
                    guard generation == sessionGeneration else { return }
                    await adopt(home, data: data, using: client, generation: generation)
                    guard generation == sessionGeneration else { return }
                    me = .some(home.context.me)
                case let .legacy(found): update = found
                }
            } catch ApiError.notFound {
                update = try await client.libraryUpdate(etag: libraryEtag, catalogTag: libraryTag)
            } catch ApiError.server(400, _) {
                update = try await client.libraryUpdate(etag: libraryEtag, catalogTag: libraryTag)
            }
            guard generation == sessionGeneration else { return }
            if let update {
                try? FileManager.default.removeItem(at: Self.homeCache)
                switch update {
                case let .full(resp, data, etag, tag):
                    library = Library(response: resp)
                    fresh = data; freshEtag = etag; freshTag = tag
                    libraryEtag = nil; libraryTag = nil
                    me = .some(resp.me)
                case let .delta(delta, etag, tag):
                    do {
                        guard let base = libraryTag else { throw CatalogDeltaError.invalid }
                        let response = try library.applying(delta, base: base)
                        let encoded = try JSONEncoder().encode(response)
                        library = Library(response: response)
                        fresh = encoded; freshEtag = etag; freshTag = tag
                        libraryEtag = nil; libraryTag = nil
                        me = .some(response.me)
                    } catch {
                        // Si la base local ya no sirve, el siguiente refresh pide todo de nuevo.
                        libraryEtag = nil; libraryTag = nil
                        throw error
                    }
                case let .light(status, etag, tag):
                    library = library.applying(status)
                    libraryEtag = etag; libraryTag = tag
                    me = .some(status.me)
                }
            }
            if case let .some(me) = me {
                if let me, me.needsEmail == true || me.needsPin == true { needsCompletion = true }
                maxQuality = me?.calidadMaxima.flatMap { VideoQuality(rawValue: $0) }
                if let p = me?.video, p != videoPrefs {
                    videoPrefs = p
                    ud.set(try? JSONEncoder().encode(p), forKey: "videoPrefs")
                }
            }
            if let mine = try? await client.myMusic(), generation == sessionGeneration { mySongs = mine }
            guard generation == sessionGeneration else { return }
            if !away {
                if let r = try? await client.ratings(), generation == sessionGeneration { ratings = r }
                guard generation == sessionGeneration else { return }
                if let rows = try? await client.recommendations(), generation == sessionGeneration { recommendations = rows }
                guard generation == sessionGeneration else { return }
            }
            if let pls = try? await client.allPlaylists(), generation == sessionGeneration { playlists = pls.mine; sharedPlaylists = pls.shared }
            guard generation == sessionGeneration else { return }
            await JamClient.shared.resume()
            guard generation == sessionGeneration else { return }
            JamClient.shared.watchFriends()
            Aparatos.shared.start() // Mis aparatos: este iPhone se puede controlar desde otro
            await HomePodSiri.saveCatalog() // «Oye Siri, pon … en TicoVibes» en el HomePod
            guard generation == sessionGeneration else { return }
            if let fresh {
                if !away { // afuera solo llega la música: la copia del disco sigue siendo la de casa
                    try? fresh.write(to: Self.libraryCache, options: .atomic)
                    ud.set(freshEtag, forKey: Self.libraryEtagKey)
                    ud.set(freshTag, forKey: Self.libraryTagKey)
                }
                libraryEtag = freshEtag
                libraryTag = freshTag
            }
            TicoShortcuts.updateAppShortcutParameters()
            await flushPendingProgress(using: client, generation: generation)
            guard generation == sessionGeneration else { return }
            if let p = try? await client.progress(), generation == sessionGeneration {
                // Lo visto sin conexión que el servidor aún no tiene se conserva.
                var merged = p
                for (id, local) in progress where (local.updatedAt ?? 0) > (p[id]?.updatedAt ?? 0) { merged[id] = local }
                progress = merged
                persistProgress()
                try? await resolve(continueIds)
                guard generation == sessionGeneration else { return }
            }
            await DownloadManager.shared.downloadPendingNext()
            guard generation == sessionGeneration else { return }
            errorMessage = nil
        } catch ApiError.unauthorized {
            if generation == sessionGeneration { signOutLocally() }
        } catch ApiError.offline {
            guard generation == sessionGeneration else { return }
            errorMessage = "Sin conexión con el servidor. Puedes ver y oír lo que descargaste."
        } catch {
            guard generation == sessionGeneration else { return }
            errorMessage = error.localizedDescription
        }
    }

    /// Cambia al Inicio recién llegado. La memoria de títulos empieza de cero (así lo que el servidor quitó o ya no
    /// deja ver desaparece), pero antes se traen los de «Continuar viendo» para que la fila no parpadee.
    private func adopt(_ home: NativeCatalogHome, data: Data, using client: Api, generation: Int) async {
        let memory = CatalogMemory()
        memory.seed(local: DownloadManager.shared.done.map(\.item))
        let ids = continueIds
        if !ids.isEmpty, !away, let found = try? await client.catalogRecords(ids) {
            memory.remember(found.items, shows: found.shows, requested: ids)
        }
        guard generation == sessionGeneration else { return }
        // Lo que se está viendo sigue sabiendo cuál es su siguiente episodio.
        if let watching {
            memory.remember([library.main(of: watching)])
            if let sid = watching.showId, let show = library.memory?.show(sid) { memory.remember(show: show) }
        }
        library = Library(home: home, memory: memory)
        libraryEtag = nil; libraryTag = nil
        ud.removeObject(forKey: Self.libraryEtagKey)
        ud.removeObject(forKey: Self.libraryTagKey)
        try? FileManager.default.removeItem(at: Self.libraryCache) // copia completa de la versión anterior
        if !away { try? data.write(to: Self.homeCache, options: .atomic) }
    }

    // MARK: Títulos por id (sin la biblioteca completa)

    /// Trae los ids que falten; después `library.item` y `library.show` ya los conocen. Con la biblioteca completa no
    /// pide nada. `series`: también el resumen de las series de los episodios encontrados.
    func resolve(_ ids: [String], series: Bool = false) async throws {
        try await fetchMissing(ids)
        guard series else { return }
        try await fetchMissing(ids.compactMap { library.item($0)?.showId })
    }

    private func fetchMissing(_ ids: [String]) async throws {
        let missing = library.unresolved(ids).filter { $0.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil }
        guard !missing.isEmpty, activeURL != nil else { return }
        let client = api, generation = sessionGeneration
        let found = try await client.catalogRecords(missing)
        guard sessionIsCurrent(client, generation) else { throw CancellationError() }
        library.memory?.remember(found.items, shows: found.shows, requested: missing)
    }

    /// Las canciones de una lista de ids, en orden (sin las que ya no existen).
    func resolvedSongs(_ ids: [String]) async throws -> [MediaItem] {
        let missing = library.unresolved(ids)
        guard !missing.isEmpty, activeURL != nil else { return ids.compactMap { library.item($0) }.filter(\.isAudio) }
        let client = api, generation = sessionGeneration
        let found = try await client.catalogRecords(missing).items
        guard sessionIsCurrent(client, generation) else { throw CancellationError() }
        library.memory?.remember(found, requested: missing)
        // De lo recién llegado y no de la memoria: una lista más larga que su tope no pierde canciones.
        let fresh = Dictionary(found.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return ids.compactMap { fresh[$0] ?? library.item($0) }.filter(\.isAudio)
    }

    /// Botones que reproducen o agregan una lista de ids: primero trae los que falten; si no se puede, avisa.
    func withSongs(_ ids: [String], _ use: @escaping @MainActor ([MediaItem]) -> Void) {
        Task {
            do {
                let songs = try await resolvedSongs(ids)
                if !songs.isEmpty { use(songs) }
            } catch is CancellationError {
            } catch { errorMessage = error.localizedDescription }
        }
    }

    /// La serie con sus episodios; los pide si solo se tiene el resumen.
    func loadShow(_ id: String, reload: Bool = false) async throws -> Show {
        if !reload, let show = loadedShow(id) { return show }
        if library.show(id) == nil { try await resolve([id]) }
        guard library.isPartial else {
            guard let show = library.show(id) else { throw ApiError.notFound }
            return show
        }
        guard let info = library.show(id)?.summary else { throw ApiError.notFound }
        let client = api, generation = sessionGeneration
        let episodes = try await client.catalogEpisodes(id)
        guard sessionIsCurrent(client, generation) else { throw CancellationError() }
        guard !episodes.isEmpty else { throw ApiError.notFound }
        let show = Show(info: info, episodes: episodes)
        library.memory?.remember(show: show)
        return show
    }

    /// La serie si sus episodios ya están aquí (cargados o descargados en el aparato).
    func loadedShow(_ id: String) -> Show? {
        if let show = library.show(id), !show.isSummary { return show }
        if let show = videoLibrary.show(id), !show.isSummary { return show }
        return nil
    }

    /// Reproduce el episodio que toca de una serie de la que quizás solo se tiene el resumen.
    func play(show: Show) async throws {
        let full = show.isSummary ? try await loadShow(show.id) : show
        watching = nextEpisode(of: full)
    }

    /// Al abrir un video: recordarlo (versiones, progreso compartido) y traer su serie para el siguiente episodio.
    private func prepareWatching(_ item: MediaItem) {
        guard library.isPartial, item.isVideo else { return }
        if library.item(item.id) == nil { library.memory?.remember([item]) }
        guard let sid = item.showId, loadedShow(sid) == nil, !away, activeURL != nil else { return }
        Task { _ = try? await loadShow(sid) }
    }

    // MARK: Progreso ("Continuar viendo")

    /// Agregar o quitar canciones de "Mi biblioteca".
    func changeMyMusic(add: [String] = [], remove: [String] = []) async {
        let client = api, generation = sessionGeneration
        if let s = try? await client.changeMyMusic(add: add, remove: remove),
           sessionIsCurrent(client, generation) { mySongs = s }
    }

    // MARK: Playlists

    /// No aplicar una respuesta tardía de otra cuenta o ruta.
    private func sessionIsCurrent(_ client: Api, _ generation: Int) -> Bool {
        generation == sessionGeneration && api.baseURL == client.baseURL && api.token == client.token
    }

    /// Recupera una selección de video sin descargar la biblioteca. No abre videos de otra sesión.
    func selectedVideo(_ id: String, using client: Api) async throws -> MediaItem? {
        let generation = sessionGeneration
        guard sessionIsCurrent(client, generation), !Task.isCancelled, !away else { throw CancellationError() }
        if let item = videoLibrary.item(id), item.isVideo { return item }
        let item = try await client.catalogDetails([id]).first
        guard sessionIsCurrent(client, generation), !Task.isCancelled, !away else { throw CancellationError() }
        return item?.isVideo == true ? item : nil
    }

    /// Lo que se agrega a una playlist también entra a "Mi biblioteca" (el servidor lo hace; aquí se recarga).
    @discardableResult
    func createPlaylist(name: String, songs: [String] = []) async -> Playlist? {
        let client = api, generation = sessionGeneration
        guard let p = try? await client.createPlaylist(name: name, songs: songs),
              sessionIsCurrent(client, generation) else { return nil }
        playlists.removeAll { $0.id == p.id }
        playlists.insert(p, at: 0)
        if !songs.isEmpty, let mine = try? await client.myMusic(),
           sessionIsCurrent(client, generation) { mySongs = mine }
        return sessionIsCurrent(client, generation) ? p : nil
    }
    /// Importa una playlist de otro servicio (enlace) o pegada (texto). Lanza el error del servidor para mostrarlo.
    func importPlaylist(url: String, text: String, name: String, pedir: Bool) async throws -> Api.ImportResult {
        let client = api, generation = sessionGeneration
        let r = try await client.importPlaylist(url: url, text: text, name: name, pedir: pedir)
        guard sessionIsCurrent(client, generation) else { throw CancellationError() }
        if let pls = try? await client.allPlaylists(), sessionIsCurrent(client, generation) {
            playlists = pls.mine; sharedPlaylists = pls.shared
        }
        guard sessionIsCurrent(client, generation) else { throw CancellationError() }
        if r.found > 0, let mine = try? await client.myMusic(),
           sessionIsCurrent(client, generation) { mySongs = mine }
        guard sessionIsCurrent(client, generation) else { throw CancellationError() }
        return r
    }
    func changePlaylist(_ id: String, name: String? = nil, add: [String] = [], remove: [String] = [], order: [String]? = nil,
                        shared: Bool? = nil) async {
        let client = api, generation = sessionGeneration
        // Compartida por otra persona: se cambia en el servidor y se vuelve a leer.
        if !playlists.contains(where: { $0.id == id }), sharedPlaylists.contains(where: { $0.id == id }) {
            _ = try? await client.changePlaylist(id, add: add, remove: remove, order: order)
            guard sessionIsCurrent(client, generation) else { return }
            if let pls = try? await client.allPlaylists(), sessionIsCurrent(client, generation) {
                playlists = pls.mine; sharedPlaylists = pls.shared
            }
            guard sessionIsCurrent(client, generation) else { return }
            if !add.isEmpty, let mine = try? await client.myMusic(),
               sessionIsCurrent(client, generation) { mySongs = mine }
            return
        }
        // Se ve al instante; si el servidor no contesta, se vuelve a lo que tiene él.
        if let i = playlists.firstIndex(where: { $0.id == id }) {
            var p = playlists[i]
            if let name { p.name = name }
            if let shared { p.shared = shared }
            var list = order ?? p.songs
            let removed = Set(remove)
            list.removeAll { removed.contains($0) }
            var known = Set(list)
            for a in add where known.insert(a).inserted { list.append(a) }
            p.songs = list
            playlists[i] = p
        }
        let result = try? await client.changePlaylist(id, name: name, add: add, remove: remove, order: order, shared: shared)
        guard sessionIsCurrent(client, generation) else { return }
        if let p = result {
            playlists.removeAll { $0.id == p.id }
            playlists.insert(p, at: 0)
            if !add.isEmpty, let mine = try? await client.myMusic(),
               sessionIsCurrent(client, generation) { mySongs = mine }
        } else if let pls = try? await client.allPlaylists(), sessionIsCurrent(client, generation) {
            playlists = pls.mine; sharedPlaylists = pls.shared
        }
    }
    func deletePlaylist(_ id: String) async {
        let client = api
        playlists.removeAll { $0.id == id }
        try? await client.deletePlaylist(id)
    }
    /// Canciones de una playlist que existen en la biblioteca (por internet o tras un borrado, algunas pueden faltar).
    func songs(of p: Playlist) -> [MediaItem] { p.songs.compactMap { library.item($0) } }

    func position(of id: String) -> Double {
        guard let p = progress[id], p.finished != true else { return 0 }
        return p.t ?? 0
    }

    func fraction(of id: String) -> Double {
        guard let p = progress[id], let d = p.duration, d > 0, p.finished != true else { return 0 }
        return min(1, (p.t ?? 0) / d)
    }

    func isWatched(_ id: String) -> Bool { progress[id]?.finished == true }

    func saveProgress(_ item: MediaItem, seconds: Double, duration: Double, paused: Bool? = nil) {
        guard duration > 0 else { return }
        let finished = seconds > duration * 0.95
        let now = Date().timeIntervalSince1970 * 1000
        // Las versiones (4K, doblada…) comparten un solo progreso; si estaba quitado de «Continuar viendo», regresa.
        for id in library.versionIds(item.id) + [item.id] {
            progress[id] = ServerProgress(t: finished ? 0 : seconds, duration: duration, finished: finished, updatedAt: now)
        }
        persistProgress()
        let a = api, id = item.id, generation = sessionGeneration
        Task {
            if !(await a.saveProgress(id: id, seconds: seconds, duration: duration, paused: paused)),
               generation == sessionGeneration {
                // Sin conexión: se guarda únicamente bajo el perfil que inició la petición.
                self.pendingProgress[id] = PendingProgress(t: seconds, duration: duration, updatedAt: now)
            }
        }
    }

    struct PendingProgress: Codable { let t: Double; let duration: Double; let updatedAt: Double }

    private var pendingProgress: [String: PendingProgress] {
        get {
            guard let id = user?.id else { return [:] }
            return (try? JSONDecoder().decode([String: PendingProgress].self,
                from: ud.data(forKey: "pendingProgress_\(id)") ?? Data())) ?? [:]
        }
        set {
            guard let id = user?.id else { return }
            ud.set(try? JSONEncoder().encode(newValue), forKey: "pendingProgress_\(id)")
        }
    }

    /// El formato anterior no guardaba propietario. Solo se migra si cada marca coincide
    /// exactamente con el progreso persistido del perfil actual; lo ambiguo se conserva sin enviar.
    private func migrateLegacyPendingProgress() {
        guard let id = user?.id, let data = ud.data(forKey: "pendingProgress"),
              let rows = try? JSONDecoder().decode([String: PendingProgress].self, from: data),
              !rows.isEmpty,
              rows.allSatisfy({ entry in progress[entry.key]?.updatedAt == entry.value.updatedAt }) else { return }
        let key = "pendingProgress_\(id)"
        if ud.data(forKey: key) == nil { ud.set(data, forKey: key) }
        ud.removeObject(forKey: "pendingProgress")
    }

    /// Manda el progreso que se guardó sin conexión.
    private func flushPendingProgress(using client: Api, generation: Int) async {
        let pending = pendingProgress
        guard !pending.isEmpty else { return }
        var left = pending
        for (id, p) in pending {
            guard generation == sessionGeneration else { return }
            if await client.saveProgress(id: id, seconds: p.t, duration: p.duration, updatedAt: p.updatedAt) { left[id] = nil }
        }
        guard generation == sessionGeneration else { return }
        pendingProgress = left
    }

    private func persistProgress() {
        guard let u = user else { return }
        ud.set(try? JSONEncoder().encode(progress), forKey: "progress_\(u.id)")
    }

    private func loadPersistedProgress() {
        guard let u = user, let data = ud.data(forKey: "progress_\(u.id)"),
              let p = try? JSONDecoder().decode([String: ServerProgress].self, from: data) else { return }
        progress = p
    }

    /// Los ids a medias más recientes, para traer sus títulos en una sola consulta.
    private var continueIds: [String] {
        Array(progress.filter { $0.value.finished != true && ($0.value.t ?? 0) > 15 && $0.value.hidden != true }
            .sorted { ($0.value.updatedAt ?? 0) > ($1.value.updatedAt ?? 0) }.prefix(60).map(\.key))
    }

    /// Videos a medias, del más reciente al más viejo (sin los que la persona quitó de la fila).
    var continueWatching: [MediaItem] {
        var seen = Set<String>()
        return progress
            .filter { $0.value.finished != true && ($0.value.t ?? 0) > 15 && $0.value.hidden != true }
            .sorted { ($0.value.updatedAt ?? 0) > ($1.value.updatedAt ?? 0) }
            .compactMap { library.item($0.key) }
            .filter { $0.isVideo && seen.insert($0.id).inserted }
    }

    /// «Quitar de Continuar viendo»: se esconde (aquí y en el servidor) todo lo de ese título; el minuto se guarda.
    func hideFromContinue(_ item: MediaItem) {
        let key = item.showId ?? library.main(of: item).id
        let ids = progress.keys.filter { id in
            guard let it = library.item(id) else { return id == item.id }
            return (it.showId ?? it.id) == key
        }
        let mains = Set(ids.map { library.item($0)?.id ?? $0 })
        for id in Set(ids.flatMap { library.versionIds($0) } + ids) {
            if let p = progress[id] { progress[id] = ServerProgress(t: p.t, duration: p.duration, finished: p.finished, updatedAt: p.updatedAt, hidden: true) }
        }
        persistProgress()
        let a = api
        Task { for id in mains { await a.hideProgress(id: id) } }
    }

    // MARK: Varias versiones de un título (4K, 1080p, doblada, edición del director)
    /// La elección se recuerda por película o por serie (todos sus episodios en la misma versión).
    func versionKey(_ item: MediaItem) -> String { "version_\(user?.id ?? "")_\(item.showId ?? library.main(of: item).id)" }
    func versionPref(_ key: String) -> String? { ud.string(forKey: key) }
    func setVersionPref(_ key: String, _ label: String?) {
        if let label { ud.set(label, forKey: key) } else { ud.removeObject(forKey: key) }
        myListTick += 1 // avisa a las pantallas
    }
    /// La versión que se toca: la elegida, o la mejor (la primera). Si ya es una versión suelta, esa misma.
    func preferredVersion(_ item: MediaItem) -> MediaItem {
        let m = library.main(of: item)
        guard let vs = m.versions, vs.count > 1, m.id == item.id else { return item }
        let label = versionPref(versionKey(m))
        return vs.first { $0.versionLabel == label } ?? vs[0]
    }

    /// Mi lista (películas y series) de este usuario, guardada en el aparato: "m:<id>" o "s:<id>".
    /// Igual que Android (Prefs.myList). myListTick avisa a las pantallas cuando cambia.
    private var myListTick = 0
    var myList: [String] {
        _ = myListTick
        return ud.stringArray(forKey: "milista_\(user?.id ?? "")") ?? []
    }
    func toggleMyList(_ key: String) {
        var l = myList
        if let i = l.firstIndex(of: key) { l.remove(at: i) } else { l.insert(key, at: 0) }
        ud.set(l, forKey: "milista_\(user?.id ?? "")")
        myListTick += 1
    }

    /// Siguiente episodio sin ver de una serie (o el primero).
    func nextEpisode(of show: Show) -> MediaItem? {
        if let resume = show.episodes.first(where: { position(of: $0.id) > 15 }) { return resume }
        if let lastSeen = show.episodes.lastIndex(where: { isWatched($0.id) }), lastSeen + 1 < show.episodes.count {
            return show.episodes[lastSeen + 1]
        }
        return show.episodes.first
    }
}
