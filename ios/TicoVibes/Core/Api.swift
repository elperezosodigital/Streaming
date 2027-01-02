import Foundation

enum ApiError: LocalizedError {
    case badURL, unauthorized, notFound, server(Int, String?), offline(String)
    /// Verificación en dos pasos: el PIN está bien, pero falta (o está mal) el código de la app autenticadora.
    case needsCode(String)
    var errorDescription: String? {
        switch self {
        case .badURL: return "La dirección del servidor no es válida."
        case .unauthorized: return "Correo o PIN incorrectos, o la sesión venció."
        case .notFound: return "No existe."
        case let .server(code, msg): return msg ?? "El servidor respondió \(code)."
        case let .offline(msg): return "No se pudo conectar con el servidor. \(msg)"
        case let .needsCode(msg): return msg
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
    /// code: el código de dos pasos, solo cuando el servidor lo pidió (al entrar desde fuera de casa).
    func login(name: String, password: String, code: String = "") async throws -> LoginResponse {
        var body: [String: Any] = ["email": name, "pin": password, "device": "iPhone"]
        if !code.isEmpty { body["code"] = code }
        return try await send("/api/login", method: "POST", body: body, auth: false)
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

    /// Conexiones propias para las consultas: iOS abre 6 por servidor y, si las carátulas las ocupan todas,
    /// una búsqueda o una lista esperaba detrás de ellas hasta vencerse. Las imágenes siguen en URLSession.shared.
    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.httpMaximumConnectionsPerHost = 8
        return URLSession(configuration: c)
    }()

    // MARK: Biblioteca

    func library() async throws -> (LibraryResponse, Data) {
        let data = try await raw("/api/library")
        return (try JSONDecoder().decode(LibraryResponse.self, from: data), data)
    }

    /// La biblioteca solo si cambió. El servidor le pone una huella (ETag) a cada respuesta: si la app manda la
    /// huella de la que ya tiene y es la misma, contesta 304 y no se baja ni se vuelve a armar nada.
    /// Devuelve nil cuando no cambió.
    func library(ifChangedFrom etag: String?) async throws -> (LibraryResponse, Data, String?)? {
        var req = URLRequest(url: url("/api/library"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let etag, !etag.isEmpty { req.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let data: Data, resp: URLResponse
        do { (data, resp) = try await Self.session.data(for: req) }
        catch { throw ApiError.offline(error.localizedDescription) }
        let http = resp as? HTTPURLResponse
        let code = http?.statusCode ?? 0
        switch code {
        case 304: return nil
        case 200..<300:
            return (try JSONDecoder().decode(LibraryResponse.self, from: data), data, http?.value(forHTTPHeaderField: "ETag"))
        case 401: throw ApiError.unauthorized
        case 404: throw ApiError.notFound
        default:
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw ApiError.server(code, msg)
        }
    }

    enum LibraryUpdate {
        case full(LibraryResponse, Data, String?, String?)
        case light(LibraryLightStatus, String?, String)
        case delta(CatalogDelta, String?, String)
    }

    func libraryUpdate(etag: String?, catalogTag: String?) async throws -> LibraryUpdate? {
        let query = etag == nil && catalogTag == nil ? [URLQueryItem(name: "limit", value: "2000")] : []
        var req = URLRequest(url: url("/api/library", query), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let etag, !etag.isEmpty { req.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        req.setValue("1", forHTTPHeaderField: "X-Tico-Catalog-Delta")
        if let catalogTag, !catalogTag.isEmpty { req.setValue(catalogTag, forHTTPHeaderField: "X-Tico-Catalog-Tag") }
        let data: Data, response: URLResponse
        do { (data, response) = try await Self.session.data(for: req) }
        catch { throw ApiError.offline(error.localizedDescription) }
        let http = response as? HTTPURLResponse
        let code = http?.statusCode ?? 0
        switch code {
        case 304: return nil
        case 200..<300:
            let tag = http?.value(forHTTPHeaderField: "X-Tico-Catalog-Tag")
            if !query.isEmpty, let first = try JSONSerialization.jsonObject(with: data) as? [String: Any], first["page"] != nil {
                do {
                    let complete = try await collectLibraryPages(first)
                    return .full(try JSONDecoder().decode(LibraryResponse.self, from: complete), complete,
                        http?.value(forHTTPHeaderField: "X-Tico-Full-ETag"), tag)
                } catch ApiError.unauthorized { throw ApiError.unauthorized }
                catch is CancellationError { throw CancellationError() }
                catch {
                    let complete = try await raw("/api/library")
                    return .full(try JSONDecoder().decode(LibraryResponse.self, from: complete), complete, nil, nil)
                }
            }
            if let fullETag = http?.value(forHTTPHeaderField: "X-Tico-Full-ETag"),
               let tag, tag == catalogTag {
                return .light(try JSONDecoder().decode(LibraryLightStatus.self, from: data), fullETag, tag)
            }
            if let fullETag = http?.value(forHTTPHeaderField: "X-Tico-Full-ETag"), let tag, tag != catalogTag {
                return .delta(try JSONDecoder().decode(CatalogDelta.self, from: data), fullETag, tag)
            }
            return .full(try JSONDecoder().decode(LibraryResponse.self, from: data), data, http?.value(forHTTPHeaderField: "ETag"), tag)
        case 401: throw ApiError.unauthorized
        case 404: throw ApiError.notFound
        default:
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw ApiError.server(code, message)
        }
    }

    private func collectLibraryPages(_ first: [String: Any]) async throws -> Data {
        enum PageError: Error { case invalid }
        guard let expected = first["page"] as? [String: Any],
              let tag = expected["catalogTag"] as? String, !tag.isEmpty,
              let limit = expected["limit"] as? Int, (1...2000).contains(limit),
              let total = expected["totalItems"] as? Int, (0...2000000).contains(total),
              let totalShows = expected["totalShows"] as? Int, (0...2000000).contains(totalShows) else { throw PageError.invalid }
        var rows: [[String: Any]] = [], shows: [[String: Any]] = []
        var body = first
        var offset = 0, showOffset = 0
        while true {
            try Task.checkCancellation()
            guard let page = body["page"] as? [String: Any], page["catalogTag"] as? String == tag,
                  page["limit"] as? Int == limit, page["totalItems"] as? Int == total,
                  page["totalShows"] as? Int == totalShows, page["offset"] as? Int == offset,
                  page["showOffset"] as? Int == showOffset,
                  let items = body["items"] as? [[String: Any]], items.count == min(limit, total - offset),
                  let series = body["shows"] as? [[String: Any]], series.count == min(limit, totalShows - showOffset) else { throw PageError.invalid }
            rows.append(contentsOf: items)
            shows.append(contentsOf: series)
            offset += items.count
            showOffset += series.count
            guard (offset == total ? page["nextOffset"] is NSNull : page["nextOffset"] as? Int == offset),
                  (showOffset == totalShows ? page["nextShowOffset"] is NSNull : page["nextShowOffset"] as? Int == showOffset) else { throw PageError.invalid }
            if offset == total && showOffset == totalShows { break }
            let query = [URLQueryItem(name: "limit", value: String(limit)), URLQueryItem(name: "offset", value: String(offset)),
                         URLQueryItem(name: "showOffset", value: String(showOffset)), URLQueryItem(name: "snapshot", value: tag)]
            var req = URLRequest(url: url("/api/library", query), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            if !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
            let (data, response) = try await Self.session.data(for: req)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if code == 401 { throw ApiError.unauthorized }
            guard code == 200, let next = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw PageError.invalid }
            body = next
        }
        var result = first
        result.removeValue(forKey: "page")
        result["items"] = rows
        result["shows"] = shows
        return try JSONSerialization.data(withJSONObject: result)
    }

    func progress() async throws -> [String: ServerProgress] { try await get("/api/progress") }

    /// Devuelve false si no se pudo (sin conexión): la app lo guarda y lo manda después.
    @discardableResult
    func saveProgress(id: String, seconds: Double, duration: Double, updatedAt: Double? = nil, paused: Bool? = nil) async -> Bool {
        struct Ok: Codable {}
        var body: [String: Any] = ["t": Int(seconds), "duration": Int(duration)]
        if let updatedAt { body["updatedAt"] = Int64(updatedAt) }
        // Pausa o sigue: para las señales de la casa inteligente (luces, etc.).
        if let paused { body["paused"] = paused }
        do {
            let _: Ok = try await send("/api/progress/\(id)", method: "POST", body: body)
            return true
        } catch ApiError.offline {
            return false
        } catch {
            return true // el servidor contestó (por ejemplo, el archivo ya no existe): no reintentar
        }
    }

    /// «Quitar de Continuar viendo»: el servidor lo esconde en todas las versiones, pero el minuto se guarda.
    func hideProgress(id: String) async {
        struct Ok: Codable {}
        let _: Ok? = try? await send("/api/progress/\(id)", method: "POST", body: ["hide": true])
    }

    // MARK: Entrar en una tele con un código
    /// Aprobar desde el celular el código de 6 letras que muestra la tele. Devuelve el nombre de la tele.
    func approveTvCode(_ code: String) async throws -> String {
        struct R: Codable { var device: String? = nil }
        let r: R = try await send("/api/tele/aprobar", method: "POST", body: ["code": code])
        return r.device ?? "la tele"
    }

    // MARK: Sagas (colecciones de TMDB) y las películas que faltan
    struct SagaMissing: Codable, Hashable, Identifiable {
        struct Req: Codable, Hashable { var id: String? = nil; var status: String? = nil }
        let tmdbId: Int
        let title: String
        var year: Int? = nil
        var image: String? = nil
        var request: Req? = nil
        var id: Int { tmdbId }
    }
    struct Saga: Codable, Hashable, Identifiable {
        let id: Int
        let name: String
        var overview: String? = nil
        var poster: String? = nil
        var backdrop: String? = nil
        var items: [String] = []
        var total: Int = 0
        var missing: [SagaMissing] = []
    }
    func sagas() async throws -> [Saga] {
        struct R: Codable { let sagas: [Saga] }
        let r: R = try await get("/api/sagas")
        return r.sagas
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

    /// Manda el registro de fallas de la app al servidor (⚙ → «Registro de fallas de las apps»).
    func sendLog(device: String, version: String, text: String) async throws {
        struct Ok: Codable {}
        let _: Ok = try await send("/api/applog", method: "POST", body: ["device": device, "version": version, "text": text])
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
    func jamStart(queue: [String], index: Int, position: Double, playing: Bool, kind: String = "music", at: Double? = nil) async throws -> JamState {
        var body: [String: Any] = ["queue": queue, "index": index, "position": position, "playing": playing, "kind": kind]
        if let at { body["at"] = at }
        return try await send("/api/jam", method: "POST", body: body)
    }
    func jamJoin(_ code: String) async throws -> JamState { try await send("/api/jam/\(code)/join", method: "POST", body: [:]) }
    /// all: «Terminar para todos» (solo cuenta si la empezó esta persona; si no, la sesión sigue para los demás).
    func jamLeave(_ code: String, all: Bool = false) async { struct Ok: Codable {}; let _: Ok? = try? await send("/api/jam/\(code)/leave", method: "POST", body: ["all": all]) }
    func jamUpdate(_ code: String, queue: [String], index: Int, position: Double, playing: Bool) async throws -> JamState {
        try await send("/api/jam/\(code)/state", method: "POST", body: ["queue": queue, "index": index, "position": position, "playing": playing])
    }
    /// Escuchar juntos: solo lo que cambió. `at` = hora del server en que la canción iba por `position` (así no
    /// importa cuánto tarde en llegar).
    func jamMusic(_ code: String, queue: [String]?, index: Int?, position: Double, playing: Bool, at: Double?) async throws -> JamState {
        var body: [String: Any] = ["position": position, "playing": playing]
        if let queue { body["queue"] = queue }
        if let index { body["index"] = index }
        if let at { body["at"] = at }
        return try await send("/api/jam/\(code)/state", method: "POST", body: body)
    }
    func jamAdd(_ code: String, ids: [String]) async throws -> JamState { try await send("/api/jam/\(code)/add", method: "POST", body: ["ids": ids]) }
    /// Espera hasta que cambie algo en la sesión (hasta 25 s).
    func jamWait(_ code: String, version: Int) async throws -> JamState {
        try await get("/api/jam/\(code)?v=\(version)")
    }
    /// Cómo va la sesión ahora mismo (sin esperar cambios).
    func jamNow(_ code: String) async throws -> JamState { try await get("/api/jam/\(code)") }
    /// Le cuenta al servidor algo que este aparato hizo solo en Ver juntos (sale en el registro de Ver juntos).
    func jamNote(_ code: String, text: String) async { struct Ok: Codable {}; let _: Ok? = try? await send("/api/jam/\(code)/note", method: "POST", body: ["text": text]) }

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

    // MARK: Inteligencia artificial (docs/inteligencia-artificial.md). Igual que Api.kt de Android.

    /// Una frase dicha en una película o episodio, con el segundo donde se dice.
    struct FraseHit: Codable, Hashable { let id: String; let title: String; var sub: String? = nil; var showId: String? = nil; let line: String; let t: Double }
    /// Una película (type "movie") o serie ("show") encontrada por lo que trata, o parecida a otra.
    struct TitleHit: Codable, Hashable { let type: String; let id: String; let title: String; var year: Int? = nil }
    struct TitleHits: Codable { var mode: String? = nil; var results: [TitleHit] = [] }
    struct AntesEp: Codable, Hashable, Identifiable { let id: String; let code: String; let title: String; var plot: String? = nil }
    struct CastMember: Codable, Hashable { let name: String; var character: String? = nil; var photo: String? = nil }
    /// Cómo va el ajuste automático de un subtítulo: nada, esperando, trabajando, listo o error.
    struct SyncInfo: Codable { var state: String? = nil; var offset: Double? = nil; var scale: Double? = nil; var changed: Bool? = nil; var error: String? = nil }
    struct SoundSong: Codable, Hashable { let id: String; let title: String; var artist: String? = nil; var why: String? = nil }
    struct SoundList: Codable { var mode: String? = nil; var note: String? = nil; var name: String? = nil; var songs: [SoundSong] = []; var playlistId: String? = nil }

    /// Texto para ?q=: todo lo que no sea letra o número ASCII va codificado (tildes, &, +, espacios).
    private func q(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~")) ?? ""
    }
    func frases(_ text: String) async throws -> [FraseHit] {
        struct R: Codable { let results: [FraseHit] }
        return (try await get("/api/frases?q=\(q(text))") as R).results
    }
    func significado(_ text: String) async throws -> TitleHits { try await get("/api/significado?q=\(q(text))") }
    func parecidos(_ id: String) async throws -> TitleHits { try await get("/api/parecidos/\(id)") }
    func antes(_ id: String) async throws -> [AntesEp] {
        struct R: Codable { let episodes: [AntesEp] }
        return (try await get("/api/antes/\(id)") as R).episodes
    }
    func reparto(_ id: String) async throws -> [CastMember] {
        struct R: Codable { let cast: [CastMember] }
        return (try await get("/api/reparto/\(id)") as R).cast
    }
    /// Foto del reparto (la dirección viene del servidor: /api/reparto/foto/…).
    func castPhotoURL(_ path: String?) -> URL? { path.map { url($0) } }
    func adjustSubs(_ id: String, _ n: Int) async throws -> SyncInfo { try await send("/api/subs/\(id)/\(n)/ajustar", method: "POST", body: [:]) }
    func syncInfo(_ id: String, _ n: Int) async throws -> SyncInfo { try await get("/api/subs/\(id)/\(n)/ajustar") }
    func similarSongs(_ id: String) async throws -> SoundList { try await get("/api/sonido/parecidas/\(id)") }
    func songRadio(_ id: String) async throws -> SoundList { try await get("/api/sonido/radio/\(id)") }
    func songPath(from: String, to: String) async throws -> SoundList { try await get("/api/sonido/camino?de=\(from)&a=\(to)") }
    /// Playlist por descripción; con save = true queda guardada en sus playlists.
    func describePlaylist(_ text: String, save: Bool) async throws -> SoundList {
        try await send("/api/me/playlist-ia", method: "POST", body: ["text": text, "save": save])
    }

    // MARK: Extras con IA (ideas 9 a 16; tipos en Core/IaServicios.swift). Igual que Android (data/Api.kt).

    func iaFunciones() async throws -> IaFunciones { try await get("/api/servicios-ia") }
    func iaVideo(_ id: String) async throws -> IaVideoInfo { try await get("/api/servicios-ia/video/\(id)") }
    /// Resumen sin adelantar nada: de un video hasta el segundo `t`, o de una serie hasta donde va la persona (t = nil).
    func iaResumen(id: String, t: Double?) async throws -> IaResumen {
        var body: [String: Any] = ["id": id]
        if let t { body["t"] = Int(t) }
        return try await send("/api/servicios-ia/resumen", method: "POST", body: body)
    }
    func iaCaras(_ id: String, t: Double) async throws -> IaCaras { try await get("/api/servicios-ia/caras/\(id)?t=\(Int(t))") }
    func iaAsistente(_ mensajes: [IaMensaje]) async throws -> IaChat {
        try await send("/api/servicios-ia/asistente", method: "POST", body: ["mensajes": mensajes.suffix(12).map { ["role": $0.role, "content": $0.content] }])
    }
    func locutor() async throws -> LocutorEstado { try await get("/api/me/locutor") }
    func setLocutor(_ on: Bool) async throws -> LocutorEstado { try await send("/api/me/locutor", method: "PUT", body: ["on": on]) }
    func locutorClips(ids: [String], prev: String?) async throws -> LocutorClips {
        var body: [String: Any] = ["ids": ids]
        if let prev { body["prev"] = prev }
        return try await send("/api/servicios-ia/locutor", method: "POST", body: body)
    }
    func fotosEstado() async throws -> FotosEstado { try await get("/api/fotos/estado") }
    func fotos(q: String = "", album: String? = nil, persona: String? = nil, antes: Double? = nil) async throws -> FotosLista {
        var items = [URLQueryItem(name: "limite", value: "150")]
        if !q.isEmpty { items.append(URLQueryItem(name: "q", value: q)) }
        if let album { items.append(URLQueryItem(name: "album", value: album)) }
        if let persona { items.append(URLQueryItem(name: "persona", value: persona)) }
        if let antes { items.append(URLQueryItem(name: "antes", value: String(Int64(antes)))) }
        var c = URLComponents(); c.queryItems = items
        return try await get("/api/fotos?\(c.percentEncodedQuery ?? "")")
    }
    func fotoAlbumes() async throws -> [FotoAlbum] { (try await get("/api/fotos/albumes") as FotoAlbumes).albumes }
    func fotosDia(_ fecha: Date = Date()) async throws -> [FotoGrupo] {
        let d = Calendar.current.dateComponents([.month, .day], from: fecha)
        return (try await get(String(format: "/api/fotos/dia?fecha=%02ld-%02ld", d.month ?? 1, d.day ?? 1)) as FotosDia).grupos
    }
    func fotoPersonas() async throws -> [FotoPersona] { (try await get("/api/fotos/personas") as FotoPersonas).personas }
    func nombrarPersona(_ id: String, nombre: String) async throws -> FotoPersona {
        try await send("/api/fotos/personas/\(id)", method: "PUT", body: ["nombre": nombre])
    }
    func fotoURL(_ id: String, mini: Bool = false) -> URL { url("/foto/\(id)\(mini ? "/mini" : "")") }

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
    func playbackURL(_ item: MediaItem, quality: VideoQuality, livianaReady: Bool, audio: Int = 0, voz: Bool = false, mejorada: Bool = false) async -> (URL, String?) {
        if let local = LocalFiles.shared.file(for: item.id) { return (local, nil) }
        // Versión «Mejorada» (preparada de noche con IA para videos viejos en SD o 720p).
        if mejorada && audio == 0 && !voz { return (url("/stream/\(item.id)", [URLQueryItem(name: "v", value: "mejorada")]), "Viendo la versión mejorada.") }
        // Otro idioma o realce de diálogos: el audio se rearma en el server, así que va por HLS (?a= y ?voz=1).
        if audio > 0 || voz {
            let q = quality == .original ? "1080" : quality.rawValue
            var query: [URLQueryItem] = []
            if audio > 0 { query.append(URLQueryItem(name: "a", value: String(audio))) }
            if voz { query.append(URLQueryItem(name: "voz", value: "1")) }
            return (url("/hls/\(item.id)/\(q)/index.m3u8", query), voz ? "Realce de diálogos encendido." : nil)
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

    // MARK: Video y TV en vivo: guía, canales 24/7, filas de Inicio, escenas, clips, modo cine, trivia, grabar y Trakt

    struct GuideRow: Codable, Hashable { let id: String; var name: String? = nil; let programs: [TvProgram] }
    struct Guide: Codable { let from: Double; let to: Double; let channels: [GuideRow]; var propios: [GuideRow]? = nil }
    /// Grilla de la guía: canales con guía XMLTV y los canales propios 24/7.
    func tvGuide(hours: Int = 6) async throws -> Guide { try await get("/api/tv/guia/grilla?horas=\(hours)") }

    /// Canal propio 24/7 que arma el administrador (una serie, un género, una década o una saga).
    struct ChannelProg: Codable, Hashable { let id: String; let title: String; let start: Double; let stop: Double }
    struct OwnChannel: Codable, Identifiable, Hashable {
        let id: String; let name: String; var number: String? = nil; let count: Int; var poster: String? = nil
        var now: ChannelProg? = nil; var next: ChannelProg? = nil
    }
    func ownChannels() async throws -> [OwnChannel] { struct R: Codable { let channels: [OwnChannel] }; return (try await get("/api/canales") as R).channels }
    /// Qué toca ahora en el canal y desde qué segundo (horario fijo según la hora).
    struct OnAir: Codable { let itemId: String; let title: String; let offset: Double; let endsAt: Double }
    func ownChannelNow(_ id: String) async throws -> OnAir { try await get("/api/canales/\(id)/ahora") }

    /// Filas de Inicio en el orden del administrador. kind: continuar | titulos | canales | escenas | recomendadas | recientes.
    struct HomeTitle: Codable, Hashable { let id: String; let type: String }
    struct HomeRow: Codable, Hashable { let key: String; let kind: String; let title: String; var items: [HomeTitle]? = nil }
    func homeRows() async throws -> [HomeRow] { struct R: Codable { let rows: [HomeRow] }; return (try await get("/api/inicio") as R).rows }

    /// Escena guardada (máximo 60 s): mía o de un amigo.
    struct Scene: Codable, Identifiable, Hashable {
        let id: String; let itemId: String; let title: String; var sub: String? = nil; let length: Int; var note: String? = nil
        let status: String; let mine: Bool; var from: String? = nil; var url: String? = nil; var poster: String? = nil; var error: String? = nil
    }
    struct Scenes: Codable { let mine: [Scene]; let shared: [Scene] }
    func scenes() async throws -> Scenes { try await get("/api/escenas") }
    func saveScene(itemId: String, start: Double, end: Double, note: String, to: [String]) async throws {
        let _: Okay = try await send("/api/escenas", method: "POST", body: ["itemId": itemId, "start": start, "end": end, "note": note, "to": to])
    }
    func deleteScene(_ id: String) async throws { _ = try await raw("/api/escenas/\(id)", method: "DELETE") }
    func sceneURL(_ s: Scene) -> URL? { s.url.map { url($0) } }

    /// Feed vertical de clips: escenas que me compartieron y pedazos de tráileres propios.
    struct Clip: Codable, Identifiable, Hashable { let kind: String; let id: String; let itemId: String; let title: String; var sub: String? = nil; let url: String; var poster: String? = nil }
    func clips() async throws -> [Clip] { struct R: Codable { let clips: [Clip] }; return (try await get("/api/clips") as R).clips }

    /// Modo cine: tráilers de otras películas para antes de la película.
    struct CinemaTrailer: Codable, Hashable { let id: String; let title: String; var year: Int? = nil; let url: String }
    func cinema(_ movieId: String) async -> [CinemaTrailer] {
        struct R: Codable { let on: Bool; let trailers: [CinemaTrailer] }
        guard let r: R = try? await get("/api/cine/\(movieId)"), r.on else { return [] }
        return r.trailers
    }

    /// Trivia de la biblioteca: la tele muestra el código y los celulares contestan.
    struct TriviaPlayer: Codable, Hashable { let name: String; let score: Int; let me: Bool; let answered: Bool; var ok: Bool? = nil }
    struct TriviaQuestion: Codable, Hashable { let text: String; var detail: String? = nil; let options: [String]; var itemId: String? = nil; var answer: Int? = nil; var endsAt: Double? = nil }
    struct TriviaMe: Codable, Hashable { let joined: Bool; var score: Int? = nil; var answered: Int? = nil }
    struct Trivia: Codable, Hashable {
        let code: String; let state: String; let isHost: Bool; let hostName: String; let index: Int; let total: Int
        var question: TriviaQuestion? = nil; var timeLeft: Int? = nil; let players: [TriviaPlayer]; let me: TriviaMe
    }
    func triviaCreate(count: Int = 10) async throws -> Trivia { try await send("/api/trivia", method: "POST", body: ["count": count]) }
    func trivia(_ code: String) async throws -> Trivia { try await get("/api/trivia/\(code)") }
    func triviaJoin(_ code: String) async throws -> Trivia { try await send("/api/trivia/\(code)/unirse", method: "POST", body: [:]) }
    func triviaLeave(_ code: String) async { let _: Okay? = try? await send("/api/trivia/\(code)/salir", method: "POST", body: [:]) }
    func triviaAnswer(_ code: String, q: Int, choice: Int) async throws -> Trivia {
        try await send("/api/trivia/\(code)/responder", method: "POST", body: ["q": q, "choice": choice])
    }
    /// empezar | siguiente | otra (solo quien armó el juego).
    func triviaControl(_ code: String, _ action: String) async throws -> Trivia { try await send("/api/trivia/\(code)/\(action)", method: "POST", body: [:]) }

    /// Grabaciones de TV en vivo (se copian sin convertir y entran a la biblioteca «Grabaciones de TV»).
    struct Recording: Codable, Identifiable, Hashable {
        let id: String; let channelName: String; let title: String; let start: Double; let end: Double; let status: String
        var by: String? = nil; var error: String? = nil
    }
    struct RecChannel: Codable, Hashable { let id: String; let name: String }
    struct Recordings: Codable { let recordings: [Recording]; let channels: [RecChannel]; let ffmpeg: Bool }
    func recordings() async throws -> Recordings { try await get("/api/grabaciones") }
    func record(channelId: String, start: Double, end: Double, title: String) async throws {
        _ = try await raw("/api/grabaciones", method: "POST",
                          body: try JSONSerialization.data(withJSONObject: ["channelId": channelId, "start": start, "end": end, "title": title]))
    }
    func cancelRecording(_ id: String) async throws { _ = try await raw("/api/grabaciones/\(id)", method: "DELETE") }

    /// Trakt (lo visto se marca solo) y Letterboxd (CSV para importar).
    struct TraktPending: Codable, Hashable { let code: String; let url: String; let expiresAt: Double }
    struct TraktStatus: Codable, Hashable {
        let configured: Bool; let connected: Bool; var name: String? = nil; var lastSync: Double? = nil; var pending: TraktPending? = nil; var error: String? = nil
    }
    func trakt() async throws -> TraktStatus { try await get("/api/me/trakt") }
    func traktConnect() async throws -> TraktStatus { try await send("/api/me/trakt", method: "POST", body: [:]) }
    func traktDisconnect() async throws -> TraktStatus { try await get("/api/me/trakt", method: "DELETE") }
    func traktSync() async throws { _ = try await raw("/api/me/trakt/sincronizar", method: "POST", body: Data("{}".utf8)) }
    var letterboxdURL: URL { url("/api/me/letterboxd.csv") }

    /// Fondos de películas y series (para el protector de pantalla de la web y la tele).
    struct Backdrop: Codable, Hashable { let id: String; let title: String; var year: Int? = nil; var tagline: String? = nil; let image: String }

    // MARK: Red

    func get<T: Decodable>(_ path: String, method: String = "GET", auth: Bool = true) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await raw(path, method: method, auth: auth))
    }

    func send<T: Decodable>(_ path: String, method: String, body: [String: Any], auth: Bool = true) async throws -> T {
        let data = try await raw(path, method: method, body: try JSONSerialization.data(withJSONObject: body), auth: auth)
        return try JSONDecoder().decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
    }

    func raw(_ path: String, method: String = "GET", body: Data? = nil, auth: Bool = true,
                     contentType: String = "application/json") async throws -> Data {
        var c = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        let parts = path.split(separator: "?", maxSplits: 1).map(String.init)
        c.path = (c.path == "/" ? "" : c.path) + parts[0]
        if parts.count > 1 { c.percentEncodedQuery = parts[1] }
        guard let u = c.url else { throw ApiError.badURL }
        var req = URLRequest(url: u, timeoutInterval: path.hasPrefix("/api/servicios-ia/resumen") || path.hasPrefix("/api/servicios-ia/asistente") ? 240 : path.hasPrefix("/api/fotos") || path.hasPrefix("/api/servicios-ia") ? 40 : method == "GET" && path == "/api/library" ? 60 : path.hasPrefix("/api/identify/audio") ? 240 : path.hasPrefix("/api/me/playlists/import") ? 120 : path.hasPrefix("/api/me/podcasts") || path.hasPrefix("/api/podcasts") ? 40 : path.hasPrefix("/api/identify") ? 30 : (path.hasPrefix("/api/jam/") || path.hasPrefix("/api/fiesta/") || path.hasPrefix("/api/adivina/")) && path.contains("?v=") ? 40 : path.hasPrefix("/api/me/playlist-ia") ? 120 : path.hasPrefix("/api/significado") || path.hasPrefix("/api/sonido") || path.hasPrefix("/api/reparto") ? 30 : 12)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if auth && !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.httpBody = body
            req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        let data: Data, resp: URLResponse
        do { (data, resp) = try await Self.session.data(for: req) }
        catch { throw ApiError.offline(error.localizedDescription) }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        switch code {
        case 200..<300: return data
        case 401:
            // Verificación en dos pasos: el servidor pide el código (needsCode) con su mensaje.
            if let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], o["needsCode"] as? Bool == true {
                throw ApiError.needsCode(o["error"] as? String ?? "Escribe el código de tu app autenticadora")
            }
            throw ApiError.unauthorized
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

// Consulta de pantalla: el cursor está ligado a la sesión, permisos y filtro del servidor.
struct CatalogPage<Row: Decodable>: Decodable {
    struct Metadata: Decodable {
        let snapshot: String
        let limit: Int
        let offset: Int
        let total: Int
        let nextOffset: Int?
    }
    let rows: [Row]
    let page: Metadata
}

enum CatalogPageError: LocalizedError {
    case legacy, invalid
    var errorDescription: String? { "La respuesta del catálogo no es válida." }
}

extension Api {
    func catalogPage<Row: Decodable & Identifiable>(_ view: String, offset: Int = 0,
                snapshot: String? = nil, id: String? = nil, limit: Int = 60, q: String? = nil, sort: String? = nil, mine: Bool = false, genre: String? = nil, atmos: Bool = false) async throws -> CatalogPage<Row> {
        var c = URLComponents()
        c.queryItems = [URLQueryItem(name: "view", value: view), URLQueryItem(name: "limit", value: String(limit)),
                        URLQueryItem(name: "offset", value: String(offset))]
        if let snapshot { c.queryItems?.append(URLQueryItem(name: "snapshot", value: snapshot)) }
        if let id { c.queryItems?.append(URLQueryItem(name: "id", value: id)) }
        if let q, !q.isEmpty { c.queryItems?.append(URLQueryItem(name: "q", value: String(q.prefix(160)))) }
        if let sort { c.queryItems?.append(URLQueryItem(name: "sort", value: sort)) }
        if mine { c.queryItems?.append(URLQueryItem(name: "mine", value: "1")) }
        if let genre, !genre.isEmpty { c.queryItems?.append(URLQueryItem(name: "genre", value: String(genre.prefix(80)))) }
        if atmos { c.queryItems?.append(URLQueryItem(name: "atmos", value: "1")) }
        guard (1...120).contains(limit), (0...2_000_000).contains(offset), offset == 0 || snapshot != nil else { throw CatalogPageError.invalid }
        let data = try await raw("/api/library?" + (c.percentEncodedQuery ?? ""))
        // Servidor anterior: reconoce únicamente el formato completo conocido, nunca un fallo de sesión.
        if let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           o["rows"] == nil, o["page"] == nil, o["items"] is [Any] { throw CatalogPageError.legacy }
        let result = try JSONDecoder().decode(CatalogPage<Row>.self, from: data)
        let p = result.page
        guard p.limit == limit, p.offset == offset, p.total >= offset, p.total <= 2_000_000,
              p.snapshot.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              snapshot == nil || snapshot == p.snapshot,
              result.rows.count == min(limit, p.total - offset),
              Set(result.rows.map(\.id)).count == result.rows.count,
              p.nextOffset == (offset + result.rows.count < p.total ? offset + result.rows.count : nil)
        else { throw CatalogPageError.invalid }
        return result
    }
}

private struct CatalogDetailBatch<Row: Decodable>: Decodable { let rows: [Row] }

extension Api {
    enum CatalogStart {
        /// Servidor actual: Inicio acotado y sus bytes (para la copia del aparato).
        case home(NativeCatalogHome, Data)
        /// Servidor anterior, que contesta siempre la biblioteca entera: se aprovecha, no se baja dos veces.
        case legacy(LibraryUpdate?)
    }

    /// Arranque: pide el Inicio acotado. Manda también la huella de la copia completa, así un servidor anterior
    /// (que ignora `view`) contesta 304 si no cambió. Los errores de red, sesión o formato NO bajan la biblioteca.
    func catalogStart(etag: String?) async throws -> CatalogStart {
        // Sin el token en la dirección: va en el encabezado, y el servidor rechazaba la consulta con parámetros de más (400),
        // así que el iPhone terminaba bajando la biblioteca completa.
        var c = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        c.path = (c.path == "/" ? "" : c.path) + "/api/library"
        c.queryItems = [URLQueryItem(name: "view", value: "home"), URLQueryItem(name: "boot", value: "1")]
        guard let address = c.url else { throw ApiError.badURL }
        var req = URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let etag, !etag.isEmpty { req.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let data: Data, response: URLResponse
        do { (data, response) = try await Self.session.data(for: req) }
        catch is CancellationError { throw CancellationError() }
        catch { throw ApiError.offline(error.localizedDescription) }
        let http = response as? HTTPURLResponse
        switch http?.statusCode ?? 0 {
        case 304 where etag != nil: return .legacy(nil)
        case 200..<300:
            if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any], json["context"] == nil, json["items"] is [Any] {
                return .legacy(.full(try JSONDecoder().decode(LibraryResponse.self, from: data), data, http?.value(forHTTPHeaderField: "ETag"), nil))
            }
            let home = try JSONDecoder().decode(NativeCatalogHome.self, from: data)
            guard home.isValid else { throw CatalogPageError.invalid }
            return .home(home, data)
        case 401: throw ApiError.unauthorized
        case 404: throw ApiError.notFound
        case let code:
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw ApiError.server(code, message)
        }
    }

    /// Títulos, episodios, canciones y series por id, mezclados (para las pantallas que reciben ids sueltos).
    func catalogRecords(_ ids: [String]) async throws -> (items: [MediaItem], shows: [ShowInfo]) {
        let rows = try await catalogDetailRows(ids, as: CatalogRecord.self)
        var items: [MediaItem] = [], shows: [ShowInfo] = []
        for row in rows {
            switch row {
            case .item(let m): items.append(m)
            case .show(let s): shows.append(s)
            }
        }
        return (items, shows)
    }

    /// Todos los episodios de una serie, por páginas de la misma instantánea.
    func catalogEpisodes(_ showId: String) async throws -> [MediaItem] {
        var episodes: [MediaItem] = [], seen = Set<String>(), offset = 0
        var snapshot: String?, total: Int?
        while true {
            let page: CatalogPage<MediaItem> = try await catalogPage("episodes", offset: offset, snapshot: snapshot, id: showId, limit: 120)
            try Task.checkCancellation()
            guard total == nil || total == page.page.total,
                  page.rows.allSatisfy({ $0.showId == showId && seen.insert($0.id).inserted }) else { throw CatalogPageError.invalid }
            episodes += page.rows
            total = page.page.total
            guard let next = page.page.nextOffset else { return episodes }
            offset = next; snapshot = page.page.snapshot
        }
    }

    /// Un artista o álbum por su id del catálogo.
    func catalogGroup(_ id: String) async throws -> MusicCatalogRow? {
        try await catalogDetailRows([id], as: MusicCatalogRow.self).first
    }

    /// Un álbum o artista guardado con la clave anterior (por nombre): busca el que coincide exactamente.
    func catalogGroup(view: String, named name: String, where matches: (MusicCatalogRow) -> Bool) async throws -> MusicCatalogRow? {
        let page: CatalogPage<MusicCatalogRow> = try await catalogPage(view, limit: 120, q: name)
        return page.rows.first(where: matches)
    }

    func catalogArtist(named name: String) async throws -> MusicCatalogRow? {
        try await catalogGroup(view: "artists", named: name) { $0.label.caseInsensitiveCompare(name) == .orderedSame }
    }

    /// Álbum por la clave de la app («artista|álbum», atajos de Siri de versiones anteriores).
    func catalogAlbum(key: String) async throws -> MusicCatalogRow? {
        let title = key.split(separator: "|", maxSplits: 1).last.map(String.init) ?? key
        return try await catalogGroup(view: "albums", named: title) { "\($0.artist ?? "")|\($0.label)".caseInsensitiveCompare(key) == .orderedSame }
    }

    /// Álbum o artista fijado (la clave de los fijados es la de la web: «a|artista|álbum» o «d|carpeta»).
    func catalogGroup(pin: MusicPin) async throws -> MusicCatalogRow? {
        if pin.type == "artista" { return try await catalogArtist(named: pin.id) }
        if pin.id.hasPrefix("a|") {
            return try await catalogGroup(view: "albums", named: pin.name) {
                "a|\($0.artist ?? "")|\($0.label)".caseInsensitiveCompare(pin.id) == .orderedSame
            }
        }
        let page: CatalogPage<MusicCatalogRow> = try await catalogPage("albums", q: pin.name)
        for row in page.rows where row.label.caseInsensitiveCompare(pin.name) == .orderedSame {
            let first: CatalogPage<MediaItem> = try await catalogPage("tracks", id: row.id, limit: 1)
            if let song = first.rows.first, "d|\(song.folder ?? "")" == pin.id { return row }
        }
        return nil
    }

    /// Solo resuelve IDs solicitados; conserva la cola completa y su orden.
    func catalogDetails(_ ids: [String]) async throws -> [MediaItem] {
        try await catalogDetailRows(ids, as: MediaItem.self)
    }

    func catalogVideoTitles(_ ids: [String]) async throws -> [CatalogVideoTitle] {
        try await catalogDetailRows(ids, as: CatalogVideoTitle.self)
    }

    private func catalogDetailRows<Row: CatalogDetail>(_ ids: [String], as type: Row.Type) async throws -> [Row] {
        var unique: [String] = [], seen = Set<String>()
        for id in ids {
            guard !id.isEmpty, id.utf8.count <= 80,
                  id.utf8.allSatisfy({ ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) ||
                                       ($0 >= 97 && $0 <= 122) || $0 == 95 || $0 == 45 })
            else { throw CatalogPageError.invalid }
            if seen.insert(id).inserted { unique.append(id) }
        }
        let batches = stride(from: 0, to: unique.count, by: 60).map { Array(unique[$0..<min($0 + 60, unique.count)]) }
        // Hasta 3 lotes a la vez: una fila de 500 canciones no espera nueve idas y vueltas seguidas.
        let found = try await withThrowingTaskGroup(of: [String: Row].self) { group in
            var next = 0
            func add() {
                guard next < batches.count else { return }
                let batch = batches[next]
                next += 1
                group.addTask { try await self.catalogDetailBatch(batch) }
            }
            for _ in 0..<3 { add() }
            var all: [String: Row] = [:]
            while let part = try await group.next() {
                all.merge(part) { a, _ in a }
                add()
            }
            return all
        }
        return ids.compactMap { found[$0] }
    }

    private func catalogDetailBatch<Row: CatalogDetail>(_ batch: [String]) async throws -> [String: Row] {
        let data = try await raw("/api/library?view=details&ids=" + batch.joined(separator: ","))
        try Task.checkCancellation()
        let rows: [Row]
        do {
            rows = try JSONDecoder().decode(CatalogDetailBatch<Row>.self, from: data).rows
        } catch {
            if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               object["rows"] == nil, object["items"] is [Any] {
                throw CatalogPageError.legacy
            }
            throw error
        }
        guard let matched = matchCatalogDetails(rows, requested: batch) else { throw CatalogPageError.invalid }
        return matched
    }

    /// Resuelve exclusivamente la selección solicitada; la biblioteca local es opcional.
    /// El fallback legado no dispara otra descarga del catálogo.
    func selectedAudio(_ ids: [String], from library: Library) async throws -> [MediaItem] {
        let local = ids.compactMap { library.item($0) }.filter(\.isAudio)
        if local.map(\.id) == ids { return local }
        do {
            return try await catalogDetails(ids).filter(\.isAudio)
        } catch CatalogPageError.legacy {
            return local
        } catch ApiError.notFound {
            return local
        }
    }

    func catalogTracks(_ id: String, mine: Bool = false) async throws -> [MediaItem] {
        try await catalogSongs(view: "tracks", id: id, mine: mine, atmos: false)
    }

    /// Las canciones Dolby Atmos de Mi biblioteca.
    func catalogAtmosSongs() async throws -> [MediaItem] { try await catalogSongs(view: "music", id: nil, mine: true, atmos: true) }

    private func catalogSongs(view: String, id: String?, mine: Bool, atmos: Bool) async throws -> [MediaItem] {
        var tracks: [MediaItem] = [], seen = Set<String>(), offset = 0
        var snapshot: String?, total: Int?
        while true {
            let p: CatalogPage<MediaItem> = try await catalogPage(view, offset: offset, snapshot: snapshot, id: id, limit: 120, mine: mine, atmos: atmos)
            try Task.checkCancellation()
            guard total == nil || total == p.page.total else { throw CatalogPageError.invalid }
            for track in p.rows {
                guard track.isAudio, seen.insert(track.id).inserted else { throw CatalogPageError.invalid }
                tracks.append(track)
            }
            total = p.page.total
            guard let next = p.page.nextOffset else { return tracks }
            offset = next; snapshot = p.page.snapshot
        }
    }
}
