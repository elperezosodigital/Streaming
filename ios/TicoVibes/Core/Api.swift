import Foundation

enum ApiError: LocalizedError {
    case badURL, unauthorized, notFound, server(Int, String?), offline(String)
    var errorDescription: String? {
        switch self {
        case .badURL: return "La dirección del servidor no es válida."
        case .unauthorized: return "Correo o PIN incorrectos, o la sesión venció."
        case .notFound: return "No existe."
        case let .server(code, msg): return msg ?? "El servidor respondió \(code)."
        case let .offline(msg): return "No se pudo conectar con el servidor. \(msg)"
        }
    }
}

enum ServerKind {
    case profiles([UserProfile])
    case needsSetup
    /// Se entra escribiendo el correo (o el usuario) y el PIN, sin lista de perfiles (ya ni en la casa).
    case loginForm
}

/// Calidades que el usuario puede elegir para el video.
enum VideoQuality: String, CaseIterable, Identifiable {
    case original, q1080 = "1080", q720 = "720", q480 = "480"
    var id: String { rawValue }
    var label: String {
        switch self {
        case .original: return "Original"
        case .q1080: return "1080p"
        case .q720: return "720p"
        case .q480: return "480p (datos móviles)"
        }
    }
    /// La misma calidad, o el tope que puso el administrador para fuera de casa si esta lo pasa.
    func capped(_ cap: VideoQuality?) -> VideoQuality {
        guard let cap, cap != .original else { return self }
        let order: [VideoQuality] = [.q480, .q720, .q1080, .original]
        return (order.firstIndex(of: self) ?? 0) > (order.firstIndex(of: cap) ?? 3) ? cap : self
    }
}

/// Cliente del servidor TicoVibes (src/server.js).
struct Api {
    let baseURL: URL
    let token: String

    static func normalize(_ input: String) -> URL? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        guard !s.isEmpty else { return nil }
        let lower = s.lowercased()
        let hadScheme = lower.hasPrefix("http://") || lower.hasPrefix("https://")
        if !hadScheme { s = "http://" + s }
        guard var c = URLComponents(string: s), let host = c.host, !host.isEmpty else { return nil }
        if !hadScheme && c.port == nil && !isHomeHost(host) {
            // Un dominio de internet (ej. ticovibes.hernanshic.com, por Cloudflare): https sin puerto.
            c.scheme = "https"
        }
        // Sin puerto y por http: el de TicoVibes. Por https se deja el 443.
        if c.port == nil && c.scheme == "http" { c.port = 8080 }
        return c.url
    }

    /// IP, localhost, nombre sin punto, .local o Tailscale (.ts.net): se habla por http al puerto 8080.
    static func isHomeHost(_ host: String) -> Bool {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if h == "localhost" || !h.contains(".") || h.contains(":") { return true }
        if h.hasSuffix(".local") || h.hasSuffix(".lan") || h.hasSuffix(".home") || h.hasSuffix(".ts.net") { return true }
        return h.split(separator: ".").allSatisfy { !$0.isEmpty && $0.allSatisfy(\.isNumber) }
    }

    /// Lo que contesta /api/ping: si el servidor está por reiniciarse para actualizarse.
    struct Ping: Decodable { var ok: Bool? = nil; var maintenance: Bool? = nil }

    /// ¿El servidor se va a actualizar? nil = no contesta (se está reiniciando o no hay red).
    func ping() async -> Ping? { try? await get("/api/ping", auth: false) }

    /// Lo que contesta /api/setup: las otras direcciones que anuncia el servidor.
    struct Probe: Decodable { var publicUrl: String? = nil; var privateUrl: String? = nil; var lanUrls: [String]? = nil; var radio: Bool? = nil; var tv: Bool? = nil }

    /// ¿Responde TicoVibes aquí antes de `timeout`? nil = no contesta.
    static func probe(_ base: URL, timeout: TimeInterval = 2.5) async -> Probe? {
        var req = URLRequest(url: base.appendingPathComponent("api/setup"), timeoutInterval: timeout)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = timeout
        cfg.timeoutIntervalForResource = timeout + 1
        guard let (data, resp) = try? await URLSession(configuration: cfg).data(for: req),
              let code = (resp as? HTTPURLResponse)?.statusCode, (200..<300).contains(code) else { return nil }
        return (try? JSONDecoder().decode(Probe.self, from: data)) ?? Probe()
    }

    // MARK: Cuentas

    func serverKind() async throws -> ServerKind {
        struct Setup: Codable { let needsSetup: Bool; var loginForm: Bool? = nil; var loginEmail: Bool? = nil }
        let setup: Setup = try await get("/api/setup", auth: false)
        if setup.needsSetup { return .needsSetup }
        if setup.loginForm == true || setup.loginEmail == true { return .loginForm }
        let users: [UserProfile] = try await get("/api/users", auth: false)
        return .profiles(users)
    }

    func login(userId: String, pin: String) async throws -> LoginResponse {
        try await send("/api/login", method: "POST", body: ["userId": userId, "pin": pin, "device": "iPhone"], auth: false)
    }

    /// Iniciar sesión con el correo (o el nombre de usuario, si la persona todavía no tiene correo) y el PIN.
    func login(name: String, password: String) async throws -> LoginResponse {
        try await send("/api/login", method: "POST", body: ["email": name, "pin": password, "device": "iPhone"], auth: false)
    }

    /// Completar la cuenta al entrar: el correo que falta y, si no tiene, un PIN.
    func completeAccount(email: String, pin: String) async throws -> UserProfile {
        try await send("/api/me/completar", method: "POST", body: ["email": email, "pin": pin])
    }

    // MARK: Amigos (solo ellos ven lo tuyo)
    struct FriendRequest: Codable, Identifiable, Hashable { let id: String; let user: UserProfile?; let email: String? }
    struct Friends: Codable {
        var friends: [UserProfile] = []
        var incoming: [FriendRequest] = []
        var outgoing: [FriendRequest] = []
        var message: String? = nil
    }
    func friends() async throws -> Friends { try await get("/api/me/friends") }
    func addFriend(email: String) async throws -> Friends { try await send("/api/me/friends", method: "POST", body: ["email": email]) }
    func acceptFriend(_ requestId: String) async throws -> Friends {
        try await send("/api/me/friends/requests/\(requestId)/accept", method: "POST", body: [:])
    }
    /// Rechazar una solicitud que llegó o cancelar una que mandé.
    func dropFriendRequest(_ requestId: String) async throws -> Friends {
        try await send("/api/me/friends/requests/\(requestId)", method: "DELETE", body: [:])
    }
    func removeFriend(_ userId: String) async throws -> Friends {
        try await send("/api/me/friends/\(userId)", method: "DELETE", body: [:])
    }

    func setup(name: String, pin: String) async throws -> LoginResponse {
        try await send("/api/setup", method: "POST", body: ["name": name, "pin": pin, "device": "iPhone"], auth: false)
    }

    func saveVideoPrefs(_ p: VideoPrefs) async throws {
        let _: UserProfile = try await send("/api/me", method: "PUT", body: ["video": p.dict])
    }

    // MARK: Reportar un problema, mis aparatos y correo semanal
    private struct Okay: Decodable { var ok: Bool? = nil }
    private struct SessionsResponse: Decodable { let sessions: [DeviceSession] }
    func report(itemId: String, kind: String, note: String) async throws {
        let _: Okay = try await send("/api/reportes", method: "POST", body: ["itemId": itemId, "kind": kind, "note": note])
    }
    func sessions() async throws -> [DeviceSession] { (try await get("/api/me/sesiones") as SessionsResponse).sessions }
    func closeSession(_ id: String) async throws { _ = try await raw("/api/me/sesiones/\(id)", method: "DELETE") }
    func meExtras() async throws -> MeExtras { try await get("/api/me") }
    func setBoletin(_ on: Bool) async throws { let _: Okay = try await send("/api/me/boletin", method: "PUT", body: ["on": on]) }

    // MARK: Me gusta, recomendaciones y tráileres (Netflix 2/3)
    func ratings() async throws -> [String: Int] { try await get("/api/me/ratings") }
    /// 1 me gusta, 2 me encanta, -1 no es para mí, 0 quitar.
    func rate(_ id: String, _ value: Int) async throws -> [String: Int] {
        try await send("/api/me/ratings/\(id)", method: "PUT", body: ["value": value])
    }
    func recommendations() async throws -> [RecRow] { (try await get("/api/me/recommendations") as RecsResponse).rows }
    func trailerURL(_ id: String) -> URL { url("/trailer/\(id)") }

    /// Miniaturas al adelantar de una película o episodio (si la PC ya las hizo).
    func trickplay(_ id: String) async -> TrickplayInfo? { try? await get("/api/trickplay/\(id)") }
    func trickplaySheet(_ id: String, _ n: Int) -> URL { url("/trickplay/\(id)/\(n).jpg") }

    func saveTheme(_ theme: String) async throws {
        let _: UserProfile = try await send("/api/me", method: "PUT", body: ["theme": theme])
    }

    /// Sube la foto de perfil (JPEG). Devuelve el usuario actualizado.
    func uploadAvatar(_ jpeg: Data) async throws -> UserProfile {
        let data = try await raw("/api/me/avatar", method: "PUT", body: jpeg, contentType: "image/jpeg")
        return try JSONDecoder().decode(UserProfile.self, from: data)
    }

    func removeAvatar() async throws -> UserProfile {
        let data = try await raw("/api/me/avatar", method: "DELETE")
        return try JSONDecoder().decode(UserProfile.self, from: data)
    }

    /// La foto se ve sin sesión (sale en "¿Quién está viendo?").
    func avatarURL(_ path: String?) -> URL? {
        guard let path, !path.isEmpty else { return nil }
        guard let url = URL(string: path, relativeTo: baseURL)?.absoluteURL else { return nil }
        // Por internet la foto solo sale con sesión: se manda el token en la dirección.
        guard !token.isEmpty, var c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        c.queryItems = (c.queryItems ?? []) + [URLQueryItem(name: "token", value: token)]
        return c.url ?? url
    }

    func logout() async {
        struct Ok: Codable {}
        let _: Ok? = try? await send("/api/logout", method: "POST", body: [:])
    }

    // MARK: Biblioteca

    func library() async throws -> (LibraryResponse, Data) {
        let data = try await raw("/api/library")
        return (try JSONDecoder().decode(LibraryResponse.self, from: data), data)
    }

    func progress() async throws -> [String: ServerProgress] { try await get("/api/progress") }

    /// Devuelve false si no se pudo (sin conexión): la app lo guarda y lo manda después.
    @discardableResult
    func saveProgress(id: String, seconds: Double, duration: Double, updatedAt: Double? = nil) async -> Bool {
        struct Ok: Codable {}
        var body: [String: Any] = ["t": Int(seconds), "duration": Int(duration)]
        if let updatedAt { body["updatedAt"] = Int64(updatedAt) }
        do {
            let _: Ok = try await send("/api/progress/\(id)", method: "POST", body: body)
            return true
        } catch ApiError.offline {
            return false
        } catch {
            return true // el servidor contestó (por ejemplo, el archivo ya no existe): no reintentar
        }
    }

    // MARK: TV en vivo (canales de Costa Rica)

    /// Canales con su señal oficial. Vacío (404) si la TV está apagada o el perfil es infantil.
    func tvChannels() async throws -> [TvChannel] {
        struct R: Codable { let channels: [TvChannel] }
        let r: R = try await get("/api/tv")
        return r.channels
    }
    /// Qué se puede ver ahora: type "hls" (url = señal del canal) o "youtube" (videoId); si no, reason.
    struct TvLive: Codable { let live: Bool; let type: String?; let url: String?; let videoId: String?; let reason: String?; let homepage: String? }
    func tvLive(_ id: String) async throws -> TvLive { try await get("/api/tv/\(id)/live") }
    func tvLogoURL(_ c: TvChannel) -> URL? { c.logo.map { url($0) } }

    // MARK: Radio en vivo

    func radio() async throws -> [Station] {
        struct R: Codable { let stations: [Station] }
        let r: R = try await get("/api/radio")
        return r.stations
    }

    struct Country: Codable, Hashable { let code: String; let name: String }
    struct MyRadio: Codable { var favorites: [Station]; var recent: [Station] }
    private struct Stations: Codable { let stations: [Station] }

    /// Favoritas y escuchadas recientemente de este usuario.
    func myRadio() async throws -> MyRadio { try await get("/api/me/radio") }
    func favoriteStation(_ id: String, on: Bool) async throws -> MyRadio {
        try await send("/api/me/radio/favorite", method: "POST", body: ["id": id, "on": on])
    }
    func stationPlayed(_ id: String) async {
        let _: MyRadio? = try? await send("/api/me/radio/played", method: "POST", body: ["id": id])
    }
    func radioCountries() async throws -> [Country] {
        struct R: Codable { let countries: [Country] }
        let r: R = try await get("/api/radio/countries")
        return r.countries
    }
    func radioCountry(_ code: String) async throws -> [Station] { let r: Stations = try await get("/api/radio/country/\(code)"); return r.stations }
    func radioFeatured() async throws -> [Station] { let r: Stations = try await get("/api/radio/featured"); return r.stations }
    func radioFind(_ q: String) async throws -> [Station] {
        let enc = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        let r: Stations = try await get("/api/radio/find?q=\(enc)")
        return r.stations
    }

    // MARK: Mi biblioteca de música y Explorar

    private struct Songs: Codable { let songs: [String] }
    /// Canciones que este usuario agregó a su biblioteca.
    func myMusic() async throws -> Set<String> { let r: Songs = try await get("/api/me/music"); return Set(r.songs) }
    func changeMyMusic(add: [String] = [], remove: [String] = []) async throws -> Set<String> {
        let r: Songs = try await send("/api/me/music", method: "POST", body: ["add": add, "remove": remove])
        return Set(r.songs)
    }
    // MARK: Playlists de cada usuario
    private struct Playlists: Codable { let playlists: [Playlist]; let shared: [Playlist]? }
    func playlists() async throws -> [Playlist] { try await allPlaylists().mine }
    /// Las suyas y las que sus amigos compartieron.
    func allPlaylists() async throws -> (mine: [Playlist], shared: [Playlist]) {
        let r: Playlists = try await get("/api/me/playlists")
        return (r.playlists, r.shared ?? [])
    }
    func createPlaylist(name: String, songs: [String]) async throws -> Playlist {
        try await send("/api/me/playlists", method: "POST", body: ["name": name, "songs": songs])
    }
    /// name: nombre nuevo. add: al final. remove: quitar. order: el orden completo nuevo.
    func changePlaylist(_ id: String, name: String? = nil, add: [String] = [], remove: [String] = [], order: [String]? = nil,
                        shared: Bool? = nil) async throws -> Playlist {
        var body: [String: Any] = ["add": add, "remove": remove]
        if let name { body["name"] = name }
        if let shared { body["shared"] = shared }
        if let order { body["songs"] = order }
        return try await send("/api/me/playlists/\(id)", method: "PUT", body: body)
    }
    // MARK: Podcasts y audiolibros
    private struct Books: Codable { let books: [AudioBook] }
    func audiobooks() async throws -> [AudioBook] { let r: Books = try await get("/api/audiolibros"); return r.books }
    private struct Feeds: Codable { let podcasts: [PodcastFeed] }
    func myPodcasts() async throws -> [PodcastFeed] { let r: Feeds = try await get("/api/me/podcasts"); return r.podcasts }
    func podcast(_ id: String) async throws -> PodcastFeed { try await get("/api/podcasts/\(id)") }
    private struct Found: Codable { let results: [PodcastResult] }
    func searchPodcasts(_ q: String) async throws -> [PodcastResult] {
        let r: Found = try await get("/api/podcasts/buscar?q=\(q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?"))) ?? "")")
        return r.results
    }
    func subscribePodcast(_ feedUrl: String) async throws -> PodcastFeed { try await send("/api/me/podcasts", method: "POST", body: ["feedUrl": feedUrl]) }
    func unsubscribePodcast(_ id: String) async throws {
        struct Ok: Codable {}
        let _: Ok = try await send("/api/me/podcasts/\(id)", method: "DELETE", body: [:])
    }
    func listenState<T: Decodable>() async throws -> T { try await get("/api/me/escuchar") }
    func saveListen(_ body: [String: Any]) async throws {
        struct Ok: Codable {}
        let _: Ok = try await send("/api/me/escuchar", method: "PUT", body: body)
    }
    func listenURL(_ item: MediaItem) -> URL { url(item.listenPath) }
    func listenArtURL(_ item: MediaItem) -> URL? {
        guard let a = item.backdrop, !a.isEmpty else { return nil }
        return a.hasPrefix("http") ? URL(string: a) : url(a)
    }

    /// Importar una playlist de Spotify, Apple Music, YouTube Music, etc. (enlace) o una lista pegada (texto/CSV).
    /// El servidor arma la playlist con lo que ya está y pide lo que falta.
    struct ImportResult: Codable { let playlist: Playlist; let service: String?; let total: Int; let found: Int; let missing: Int; let requested: Int }
    func importPlaylist(url: String, text: String, name: String, pedir: Bool) async throws -> ImportResult {
        try await send("/api/me/playlists/import", method: "POST", body: ["url": url, "text": text, "name": name, "pedir": pedir])
    }
    func deletePlaylist(_ id: String) async throws {
        struct Ok: Codable {}
        let _: Ok = try await send("/api/me/playlists/\(id)", method: "DELETE", body: [:])
    }

    /// Cuenta lo que escucha cada uno (para "Lo más escuchado" en Explorar).
    func played(_ id: String) async {
        struct Ok: Codable {}
        let _: Ok? = try? await send("/api/played/\(id)", method: "POST", body: [:])
    }

    /// Tu año en TicoVibes: resumen anual de lo que escuchó este usuario.
    func resumen(year: Int? = nil) async throws -> Resumen {
        try await get(year.map { "/api/me/resumen?year=\($0)" } ?? "/api/me/resumen")
    }

    struct Explore: Codable {
        struct Watching: Codable, Hashable { let name: String; let id: String }
        struct Family: Codable, Hashable { let name: String; let songs: [String] }
        let newest: [String]
        let topMusic: [String]
        let topVideo: [String]
        let watching: [Watching]
        let family: [Family]
        let genres: [String]
        /// Sorpréndeme: mezcla de canciones que no están en su biblioteca, parecidas a lo que escucha.
        let surprise: [String]?
        /// Top 100 de Apple Music y Spotify (el server las revisa cada mañana).
        let charts: [ChartSummary]?
    }
    func explore() async throws -> Explore { try await get("/api/explore") }

    // MARK: Autoplay y mezclas «Para ti»

    /// Una mezcla que arma el servidor para esta persona (diaria, Descubrimiento semanal, En repetición…).
    struct Mix: Codable, Identifiable, Hashable {
        let id: String
        let kind: String?
        let name: String
        let subtitle: String?
        let songs: [String]
        let cover: [String]?
    }
    func mixes() async throws -> [Mix] {
        struct R: Codable { let mixes: [Mix] }
        let r: R = try await get("/api/me/mixes")
        return r.mixes
    }

    // MARK: Escuchar juntos (Jam)

    struct JamMember: Codable, Hashable { let userId: String; let name: String }
    struct JamState: Codable, Hashable {
        let code: String
        /// "music" (Escuchar juntos) o "video" (Ver juntos).
        var kind: String? = nil
        let hostId: String?
        let hostName: String?
        let version: Int?
        let ended: Bool?
        let members: [JamMember]?
        let queue: [String]?
        let index: Int?
        let current: String?
        let position: Double?
        let playing: Bool?
        let by: String?
        let serverTime: Double?
    }
    struct JamList: Codable { let mine: JamState?; let open: [JamState] }
    func jams() async throws -> JamList { try await get("/api/jam") }
    func jamStart(queue: [String], index: Int, position: Double, playing: Bool, kind: String = "music") async throws -> JamState {
        try await send("/api/jam", method: "POST", body: ["queue": queue, "index": index, "position": position, "playing": playing, "kind": kind])
    }
    func jamJoin(_ code: String) async throws -> JamState { try await send("/api/jam/\(code)/join", method: "POST", body: [:]) }
    func jamLeave(_ code: String) async { struct Ok: Codable {}; let _: Ok? = try? await send("/api/jam/\(code)/leave", method: "POST", body: [:]) }
    func jamUpdate(_ code: String, queue: [String], index: Int, position: Double, playing: Bool) async throws -> JamState {
        try await send("/api/jam/\(code)/state", method: "POST", body: ["queue": queue, "index": index, "position": position, "playing": playing])
    }
    func jamAdd(_ code: String, ids: [String]) async throws -> JamState { try await send("/api/jam/\(code)/add", method: "POST", body: ["ids": ids]) }
    /// Espera hasta que cambie algo en la sesión (hasta 25 s).
    func jamWait(_ code: String, version: Int) async throws -> JamState {
        try await get("/api/jam/\(code)?v=\(version)")
    }

    /// Autoplay: canciones parecidas a las últimas que sonaron (`seeds`, la más reciente primero).
    /// `dj`: modo DJ: el servidor las ordena por tono y tempo compatibles (rueda Camelot).
    func autoplay(seeds: [String], exclude: [String], dj: Bool = false) async throws -> [String] {
        struct R: Codable { let songs: [String] }
        let r: R = try await get("/api/me/autoplay?seed=\(seeds.prefix(5).joined(separator: ","))&exclude=\(exclude.suffix(300).joined(separator: ","))\(dj ? "&dj=1" : "")")
        return r.songs
    }

    // MARK: Mis aparatos (como Spotify Connect) y grupos de varios cuartos

    struct DeviceState: Codable, Hashable {
        let id: String?
        let title: String?
        let artist: String?
        let position: Double?
        let duration: Double?
        let playing: Bool?
        let volume: Double?
        let queue: [String]?
        let index: Int?
        let group: String?
    }
    struct Aparato: Codable, Hashable, Identifiable {
        let id: String
        let name: String
        let kind: String?
        let me: Bool?
        let live: Bool?
        let delayMs: Double?
        let state: DeviceState?
    }
    struct Anchor: Codable, Hashable { let pos: Double; let at: Double }
    struct GroupMember: Codable, Hashable { let id: String; let name: String; let online: Bool?; let delayMs: Double? }
    struct Grupo: Codable, Hashable, Identifiable {
        let id: String
        let name: String
        let version: Int?
        let queue: [String]
        let index: Int
        let current: String?
        let playing: Bool
        let anchor: Anchor
        let position: Double?
        let members: [GroupMember]
    }
    struct AparatosList: Codable { let devices: [Aparato]; let groups: [Grupo]; let serverTime: Double? }
    /// Una orden que llega a este aparato (por la conexión en vivo o en la respuesta del reporte).
    struct Orden: Codable {
        let action: String
        var id: String? = nil
        var item: String? = nil
        var t: Double? = nil
        var queue: [String]? = nil
        var index: Int? = nil
        var v: Double? = nil
        var volume: Double? = nil
        var ids: [String]? = nil
        var next: Bool? = nil
        var from: String? = nil
        var to: String? = nil
        var group: Grupo? = nil
        var left: String? = nil
        var aparato: String? = nil
    }
    struct ReportAnswer: Codable { let orders: [Orden]; let delayMs: Double?; let serverTime: Double? }

    func aparatos(me: String) async throws -> AparatosList { try await get("/api/aparatos?yo=\(me)") }
    func reportDevice(_ body: [String: Any]) async throws -> ReportAnswer { try await send("/api/aparatos/estado", method: "POST", body: body) }
    func deviceCommand(_ id: String, _ body: [String: Any]) async throws {
        let _: Okay = try await send("/api/aparatos/\(id)/orden", method: "POST", body: body)
    }
    func transfer(from: String, to: String) async throws {
        let _: Okay = try await send("/api/aparatos/pasar", method: "POST", body: ["from": from, "to": to])
    }
    func setDelay(_ id: String, ms: Int) async throws {
        struct R: Codable { let delayMs: Double }
        let _: R = try await send("/api/aparatos/\(id)/retraso", method: "PUT", body: ["ms": ms])
    }
    func createGroup(name: String, members: [String]) async throws -> Grupo { try await send("/api/grupos", method: "POST", body: ["name": name, "members": members]) }
    func updateGroup(_ id: String, name: String? = nil, members: [String]? = nil) async throws -> Grupo {
        var b: [String: Any] = [:]
        if let name { b["name"] = name }
        if let members { b["members"] = members }
        return try await send("/api/grupos/\(id)", method: "PUT", body: b)
    }
    func deleteGroup(_ id: String) async throws { _ = try await raw("/api/grupos/\(id)", method: "DELETE") }
    func group(_ id: String) async throws -> Grupo { try await get("/api/grupos/\(id)") }
    func groupCommand(_ id: String, _ body: [String: Any]) async throws -> Grupo { try await send("/api/grupos/\(id)/orden", method: "POST", body: body) }

    /// Hora del server en ms y cuánto tardó la ida y vuelta (para el reloj común de los grupos).
    func serverClock() async -> (offset: Double, rtt: Double)? {
        struct H: Codable { let t: Double }
        let t0 = Date().timeIntervalSince1970 * 1000
        guard let h: H = try? await get("/api/hora") else { return nil }
        let t1 = Date().timeIntervalSince1970 * 1000
        return (h.t - (t0 + t1) / 2, t1 - t0)
    }

    /// Conexión en vivo para recibir órdenes (la misma de Siri y Alexa).
    func eventsRequest(aparato: String, name: String, kind: String) -> URLRequest {
        var req = URLRequest(url: url("/api/remote/events", [URLQueryItem(name: "aparato", value: aparato),
                                                               URLQueryItem(name: "nombre", value: name),
                                                               URLQueryItem(name: "tipo", value: kind)]), timeoutInterval: 90)
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        if !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return req
    }

    // MARK: Adivina la canción

    struct AdivinaPlayer: Codable, Hashable {
        struct Answer: Codable, Hashable { let choice: Int; let ms: Double; let points: Int; let ok: Bool }
        let userId: String
        let name: String
        let score: Int
        let answered: Bool?
        let last: Answer?
    }
    struct Adivina: Codable {
        let code: String
        var mode: String? = nil
        var hostName: String? = nil
        var isHost: Bool? = nil
        var version: Int? = nil
        var ended: Bool? = nil
        var phase: String? = nil
        var round: Int? = nil
        var rounds: Int? = nil
        var leftMs: Double? = nil
        var options: [String]? = nil
        var correct: Int? = nil
        var song: String? = nil
        var clip: String? = nil
        var mine: AdivinaPlayer.Answer? = nil
        var myScore: Int? = nil
        var joined: Bool? = nil
        var players: [AdivinaPlayer]? = nil
    }
    func adivinaCreate(mode: String, rounds: Int, from: String, plays: Bool) async throws -> Adivina {
        try await send("/api/adivina", method: "POST", body: ["modo": mode, "rondas": rounds, "de": from, "juega": plays])
    }
    func adivina(_ code: String, version: Int? = nil) async throws -> Adivina {
        try await get("/api/adivina/\(code)\(version.map { "?v=\($0)" } ?? "")")
    }
    func adivinaAction(_ code: String, _ action: String, body: [String: Any] = [:]) async throws -> Adivina {
        try await send("/api/adivina/\(code)/\(action)", method: "POST", body: body)
    }
    func adivinaLeave(_ code: String) async { let _: Okay? = try? await send("/api/adivina/\(code)/salir", method: "POST", body: [:]) }
    func adivinaClip(_ path: String) -> URL { url(path) }

    // MARK: Last.fm y ListenBrainz

    struct ScrobbleStatus: Codable {
        struct LastFm: Codable { let available: Bool?; let connected: Bool; let name: String?; let waiting: Bool? }
        struct LB: Codable { let connected: Bool; let name: String? }
        let lastfm: LastFm
        let listenbrainz: LB
        let sent: Int?
    }
    func scrobble() async throws -> ScrobbleStatus { try await get("/api/me/scrobble") }
    func lastfmConnect() async throws -> URL? {
        struct R: Codable { let url: String }
        let r: R = try await send("/api/me/scrobble/lastfm/conectar", method: "POST", body: [:])
        return URL(string: r.url)
    }
    func lastfmDone() async throws -> ScrobbleStatus { try await send("/api/me/scrobble/lastfm/listo", method: "POST", body: [:]) }
    func listenbrainzSet(_ token: String) async throws -> ScrobbleStatus { try await send("/api/me/scrobble/listenbrainz", method: "PUT", body: ["token": token]) }
    func scrobbleDisconnect(_ service: String) async throws -> ScrobbleStatus {
        try JSONDecoder().decode(ScrobbleStatus.self, from: try await raw("/api/me/scrobble/\(service)", method: "DELETE"))
    }

    // MARK: Letras (estilo Apple Music)

    /// Una línea de la letra: t = cuándo empieza (ms); words = tiempo de cada palabra si el .lrc lo trae.
    struct LyricLine: Codable, Hashable {
        struct Word: Codable, Hashable { let t: Double; let w: String }
        let t: Double
        let text: String
        let words: [Word]?
    }
    struct Lyrics: Codable {
        let found: Bool
        let synced: [LyricLine]
        let plain: String?
        let source: String?
        /// De dónde salen los tiempos de cada palabra: archivo (.lrc mejorado), whisper o estimado (repartido por el servidor).
        var wordsFrom: String? = nil
    }

    /// Letra de una canción: el .lrc de su carpeta o LRCLIB (lo busca el servidor). nil = no tiene.
    func lyrics(_ id: String) async throws -> Lyrics? {
        let l: Lyrics = try await get("/api/lyrics/\(id)")
        return l.found && (!l.synced.isEmpty || !(l.plain ?? "").isEmpty) ? l : nil
    }

    /// Karaoke de una canción: el servidor separa la voz de la música con Demucs (una vez por canción).
    /// state: none (nunca), queued (en fila), working (separando), ready, error.
    struct KaraokeStatus: Codable {
        let available: Bool
        let state: String
        let progress: Double?
        let etaSec: Double?
        let position: Int?
        let waiting: Bool?
        let error: String?
    }

    func karaokeStatus(_ id: String) async throws -> KaraokeStatus { try await get("/api/karaoke/\(id)") }
    /// Pide separar la voz ya (si no está). Si el servidor no tiene el karaoke instalado responde 503.
    func karaokeRequest(_ id: String) async throws -> KaraokeStatus { try await send("/api/karaoke/\(id)", method: "POST", body: [:]) }
    /// part: "instrumental" (todo menos la voz) o "voz". Mismo largo exacto que la canción.
    func karaokeURL(_ id: String, _ part: String) -> URL { url("/karaoke/\(id)/\(part).m4a") }

    struct ChartSummary: Codable, Hashable, Identifiable {
        let id: String
        let source: String
        let title: String
        let genre: String?
        let count: Int
        let inLibrary: Int
        let cover: String?
    }
    struct ChartSong: Codable, Hashable {
        let rank: Int
        let title: String
        let artist: String
        let art: String?
        /// Canción de la biblioteca (nil si no está).
        let id: String?
        let requested: Bool?
    }
    struct ChartList: Codable {
        let id: String
        let source: String
        let title: String
        let genre: String?
        let updatedAt: Double
        let songs: [ChartSong]
    }
    func chart(_ id: String) async throws -> ChartList { try await get("/api/charts/\(id)") }

    /// Señal de la emisora (pasa por el servidor, así funciona en casa, por Tailscale o por internet).
    func radioURL(_ item: MediaItem) -> URL { url("/radio/\(item.stationId)") }

    func radioLogoURL(_ item: MediaItem) -> URL? {
        guard let logo = item.backdrop, !logo.isEmpty else { return nil }
        return logo.hasPrefix("http") ? URL(string: logo) : url(logo)
    }

    // MARK: Pedidos de música

    func requests() async throws -> [MusicRequest] { try await get("/api/requests") }

    // MARK: Bibliotecas (solo administrador): escanear cada una por separado

    struct AdminLibrary: Decodable, Identifiable {
        let id: String
        let name: String
        let type: String
        let typeLabel: String?
        let count: Int?
        let shows: Int?
    }
    struct ScanStatus: Decodable { let scanning: Bool?; let library: String? }
    struct AdminLibraries: Decodable { let libraries: [AdminLibrary]; let status: ScanStatus? }
    func adminLibraries() async throws -> AdminLibraries { try await get("/api/libraries") }
    /// Empieza a escanear una biblioteca en el servidor y contesta de una vez (no espera a que termine).
    func scanLibrary(_ id: String) async throws {
        struct Started: Decodable {}
        let _: Started = try await send("/api/libraries/\(id)/scan?background=1", method: "POST", body: [:])
    }

    // MARK: Alexa (vincular un Echo a este perfil)

    struct AlexaStatus: Codable { var linked: Int; var enabled: Bool?; var code: String?; var expiresIn: Int? }
    // MARK: Avisos al celular (pedidos que llegaron y episodios nuevos)
    struct AvisoPrefs: Codable, Equatable { var pedidos: Bool = true; var episodios: Bool = true }
    struct Aviso: Codable, Identifiable, Hashable {
        struct Target: Codable, Hashable { var show: String? = nil; var item: String? = nil; var request: String? = nil }
        let id: String; let at: Double; let kind: String; let title: String; let body: String; var target: Target? = nil
    }
    struct Avisos: Codable { let avisos: [Aviso]; let now: Double; let prefs: AvisoPrefs; var iphone: Bool? = nil }
    func avisos(since: Double = 0) async throws -> Avisos { try await get("/api/me/avisos?since=\(Int64(since))") }
    func saveAvisoPrefs(_ p: AvisoPrefs) async throws -> AvisoPrefs {
        struct R: Codable { let prefs: AvisoPrefs }
        let r: R = try await send("/api/me/avisos", method: "PUT", body: ["pedidos": p.pedidos, "episodios": p.episodios])
        return r.prefs
    }
    func registerPush(token: String, sandbox: Bool, name: String) async throws {
        struct Ok: Codable {}
        let _: Ok = try await send("/api/me/avisos/device", method: "POST",
                                   body: ["token": token, "platform": "ios", "env": sandbox ? "sandbox" : "production", "name": name])
    }
    func forgetPush(token: String) async {
        struct Ok: Codable {}
        let _: Ok? = try? await send("/api/me/avisos/device", method: "DELETE", body: ["token": token])
    }
    func testAviso() async throws {
        struct Ok: Codable {}
        let _: Ok = try await send("/api/me/avisos/prueba", method: "POST", body: [:])
    }

    func alexaStatus() async throws -> AlexaStatus { try await get("/api/me/alexa") }
    func alexaCode() async throws -> AlexaStatus { try await send("/api/me/alexa", method: "POST", body: [:]) }
    func alexaUnlink() async throws -> AlexaStatus { try await send("/api/me/alexa", method: "DELETE", body: [:]) }

    func createRequest(kind: String, artist: String, title: String?, note: String?,
                       year: String? = nil, image: String? = nil, extId: String? = nil) async throws -> MusicRequest {
        var body: [String: Any] = ["kind": kind, "artist": artist]
        if let title, !title.isEmpty { body["title"] = title }
        if let note, !note.isEmpty { body["note"] = note }
        if let year { body["year"] = year }
        if let image { body["image"] = image }
        if let extId { body["extId"] = extId }
        return try await send("/api/requests", method: "POST", body: body)
    }

    /// Identificar: busca en internet (MusicBrainz o TMDB) para pedir con el nombre exacto.
    func identify(type: String, query: String) async throws -> IdentifySearch {
        var c = URLComponents()
        c.queryItems = [URLQueryItem(name: "type", value: type), URLQueryItem(name: "q", value: query)]
        let q = (c.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
        return try await get("/api/identify?\(q)")
    }

    /// Qué sabe hacer el server con audio (diálogos con Whisper).
    func identifyCapabilities() async -> IdentifyCapabilities {
        (try? await get("/api/identify/capabilities")) ?? IdentifyCapabilities(dialogue: false, shazamAndroid: false)
    }

    /// Diálogo grabado: el server lo pasa a texto y busca la frase entre las famosas de películas y series.
    func identifyAudio(file: URL, type: String) async throws -> DialogueResult {
        let data = try Data(contentsOf: file)
        let out = try await raw("/api/identify/audio?type=\(type)", method: "POST", body: data, contentType: "audio/mp4")
        return try JSONDecoder().decode(DialogueResult.self, from: out)
    }

    func updateRequest(_ id: String, status: String, adminNote: String?) async throws -> MusicRequest {
        var body: [String: Any] = ["status": status]
        if let adminNote { body["adminNote"] = adminNote }
        return try await send("/api/requests/\(id)", method: "PUT", body: body)
    }

    /// Corrige artista, nombre o año de un pedido. Si con el nombre nuevo ya está en la biblioteca, vuelve como «agregado».
    func editRequest(_ id: String, artist: String?, title: String?, year: String?) async throws -> MusicRequest {
        var body: [String: Any] = [:]
        if let artist { body["artist"] = artist }
        if let title { body["title"] = title }
        if let year { body["year"] = year }
        return try await send("/api/requests/\(id)", method: "PUT", body: body)
    }

    func deleteRequest(_ id: String) async throws {
        struct Ok: Codable {}
        let _: Ok = try await send("/api/requests/\(id)", method: "DELETE", body: [:])
    }

    // MARK: Descargas

    struct DownloadStatus: Codable {
        let ready: Bool
        let progress: Double?
        let size: Double?
        let error: String?
    }

    func prepareDownload(_ id: String, quality: String) async throws -> DownloadStatus {
        try await send("/api/download/\(id)?q=\(quality)", method: "POST", body: [:])
    }

    /// Le avisa al servidor que ya no hace falta prepararla (si nadie más la espera, deja de convertir).
    func cancelDownload(_ id: String, quality: String) async {
        _ = try? await raw("/api/download/\(id)?q=\(quality)", method: "DELETE")
    }

    func downloadStatus(_ id: String, quality: String) async throws -> DownloadStatus {
        try await get("/api/download/\(id)/status?q=\(quality)")
    }

    // MARK: Direcciones (con ?token= porque AVPlayer e imágenes no mandan cabeceras)

    func url(_ path: String, _ query: [URLQueryItem] = []) -> URL {
        var c = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        c.path = (c.path == "/" ? "" : c.path) + path
        var items = query
        if !token.isEmpty { items.append(URLQueryItem(name: "token", value: token)) }
        c.queryItems = items.isEmpty ? nil : items
        return c.url!
    }

    func artURL(_ id: String, season: Int? = nil) -> URL {
        if season == nil, LocalFiles.shared.hasArt(id) { return LocalFiles.artURL(id) } // guardada para sin conexión
        return url("/art/\(id)", season.map { [URLQueryItem(name: "season", value: String($0))] } ?? [])
    }

    func backdropURL(_ id: String) -> URL { url("/art/\(id)", [URLQueryItem(name: "type", value: "backdrop")]) }

    func subtitleURL(_ id: String, index: Int) -> URL {
        LocalFiles.shared.subtitle(id, index) ?? url("/api/subs/\(id)/\(index)")
    }

    /// Música: el archivo tal cual si el iPhone lo entiende (incluido Dolby Atmos en E-AC-3, que suena
    /// como Audio espacial). Si no (TrueHD en mka, ogg, opus), la copia AAC estéreo del servidor.
    func audioURL(_ item: MediaItem) -> URL {
        if let local = LocalFiles.shared.file(for: item.id) { return local }
        return remoteAudioURL(item)
    }

    func remoteAudioURL(_ item: MediaItem) -> URL {
        item.playsDirectly ? url("/stream/\(item.id)") : url("/stream/\(item.id)", [URLQueryItem(name: "stereo", value: "1")])
    }

    /// Elige la mejor fuente para ver sin trabar la PC (que no tiene buena tarjeta gráfica):
    /// 1. el archivo descargado; 2. mp4/mov original tal cual; 3. el "original" ya preparado en la PC
    /// (MP4 con el video intacto, HEVC/HDR, de /api/download); 4. la versión liviana 1080p ya preparada;
    /// 5. si nada de eso existe, HLS convertido al vuelo.
    /// audio: pista de audio elegida (otro idioma). Si no es la primera, siempre va por HLS con ?a=.
    func playbackURL(_ item: MediaItem, quality: VideoQuality, livianaReady: Bool, audio: Int = 0) async -> (URL, String?) {
        if let local = LocalFiles.shared.file(for: item.id) { return (local, nil) }
        if audio > 0 {
            let q = quality == .original ? "1080" : quality.rawValue
            return (url("/hls/\(item.id)/\(q)/index.m3u8", [URLQueryItem(name: "a", value: String(audio))]), nil)
        }
        if quality == .original && item.playsDirectly { return (url("/stream/\(item.id)"), nil) }
        if quality == .original, let s = try? await downloadStatus(item.id, quality: "original"), s.ready {
            return (url("/download/\(item.id)", [URLQueryItem(name: "q", value: "original")]), nil)
        }
        if (quality == .original || quality == .q1080) && livianaReady {
            return (url("/stream/\(item.id)", [URLQueryItem(name: "v", value: "liviana")]),
                    quality == .original ? "Viendo la versión 1080p preparada en la PC." : nil)
        }
        let note = quality == .original && !item.playsDirectly
            ? "La PC está convirtiendo a 1080p mientras ves. Si se traba, prueba 720p o pide que preparen esta película."
            : nil
        return (videoURL(item, quality: quality), note)
    }

    /// Video: "Original" va directo si es mp4/mov (el iPhone lee HEVC y HDR); si no, o si se pide
    /// menos calidad, HLS convertido por el servidor.
    func videoURL(_ item: MediaItem, quality: VideoQuality) -> URL {
        if let local = LocalFiles.shared.file(for: item.id) { return local }
        if quality == .original && item.playsDirectly { return url("/stream/\(item.id)") }
        let q = quality == .original ? "1080" : quality.rawValue
        return url("/hls/\(item.id)/\(q)/index.m3u8")
    }

    // MARK: Red

    private func get<T: Decodable>(_ path: String, auth: Bool = true) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await raw(path, auth: auth))
    }

    private func send<T: Decodable>(_ path: String, method: String, body: [String: Any], auth: Bool = true) async throws -> T {
        let data = try await raw(path, method: method, body: try JSONSerialization.data(withJSONObject: body), auth: auth)
        return try JSONDecoder().decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
    }

    private func raw(_ path: String, method: String = "GET", body: Data? = nil, auth: Bool = true,
                     contentType: String = "application/json") async throws -> Data {
        var c = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        let parts = path.split(separator: "?", maxSplits: 1).map(String.init)
        c.path = (c.path == "/" ? "" : c.path) + parts[0]
        if parts.count > 1 { c.percentEncodedQuery = parts[1] }
        guard let u = c.url else { throw ApiError.badURL }
        var req = URLRequest(url: u, timeoutInterval: method == "GET" && path == "/api/library" ? 60 : path.hasPrefix("/api/identify/audio") ? 240 : path.hasPrefix("/api/me/playlists/import") ? 120 : path.hasPrefix("/api/me/podcasts") || path.hasPrefix("/api/podcasts") ? 40 : path.hasPrefix("/api/identify") ? 30 : (path.hasPrefix("/api/jam/") || path.hasPrefix("/api/adivina/")) && path.contains("?v=") ? 40 : 12)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if auth && !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.httpBody = body
            req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        let data: Data, resp: URLResponse
        do { (data, resp) = try await URLSession.shared.data(for: req) }
        catch { throw ApiError.offline(error.localizedDescription) }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        switch code {
        case 200..<300: return data
        case 401: throw ApiError.unauthorized
        case 404: throw ApiError.notFound
        default:
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw ApiError.server(code, msg)
        }
    }
}

extension Api.JamState {
    var isVideo: Bool { kind == "video" }
}
