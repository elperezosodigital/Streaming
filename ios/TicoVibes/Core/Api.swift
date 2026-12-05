import Foundation

enum ApiError: LocalizedError {
    case badURL, unauthorized, notFound, server(Int, String?), offline(String)
    var errorDescription: String? {
        switch self {
        case .badURL: return "La dirección del servidor no es válida."
        case .unauthorized: return "PIN incorrecto o sesión vencida."
        case .notFound: return "No existe."
        case let .server(code, msg): return msg ?? "El servidor respondió \(code)."
        case let .offline(msg): return "No se pudo conectar con el servidor. \(msg)"
        }
    }
}

enum ServerKind {
    case profiles([UserProfile])
    case needsSetup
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
}

/// Cliente del servidor TicoVibes (src/server.js).
struct Api {
    let baseURL: URL
    let token: String

    static func normalize(_ input: String) -> URL? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        guard !s.isEmpty else { return nil }
        if !s.hasPrefix("http://") && !s.hasPrefix("https://") { s = "http://" + s }
        guard var c = URLComponents(string: s), c.host != nil else { return nil }
        // Sin puerto y por http: el de TicoVibes. Por https (Tailscale) se deja el 443.
        if c.port == nil && c.scheme == "http" { c.port = 8080 }
        return c.url
    }

    // MARK: Cuentas

    func serverKind() async throws -> ServerKind {
        struct Setup: Codable { let needsSetup: Bool }
        let setup: Setup = try await get("/api/setup", auth: false)
        if setup.needsSetup { return .needsSetup }
        let users: [UserProfile] = try await get("/api/users", auth: false)
        return .profiles(users)
    }

    func login(userId: String, pin: String) async throws -> LoginResponse {
        try await send("/api/login", method: "POST", body: ["userId": userId, "pin": pin, "device": "iPhone"], auth: false)
    }

    func setup(name: String, pin: String) async throws -> LoginResponse {
        try await send("/api/setup", method: "POST", body: ["name": name, "pin": pin, "device": "iPhone"], auth: false)
    }

    func saveTheme(_ theme: String) async throws {
        let _: UserProfile = try await send("/api/me", method: "PUT", body: ["theme": theme])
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

    func saveProgress(id: String, seconds: Double, duration: Double) async {
        struct Ok: Codable {}
        let _: Ok? = try? await send("/api/progress/\(id)", method: "POST",
                                      body: ["t": Int(seconds), "duration": Int(duration)])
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
        url("/art/\(id)", season.map { [URLQueryItem(name: "season", value: String($0))] } ?? [])
    }

    func backdropURL(_ id: String) -> URL { url("/art/\(id)", [URLQueryItem(name: "type", value: "backdrop")]) }

    func subtitleURL(_ id: String, index: Int) -> URL { url("/api/subs/\(id)/\(index)") }

    /// Música: el archivo tal cual si el iPhone lo entiende (incluido Dolby Atmos en E-AC-3, que suena
    /// como Audio espacial). Si no (TrueHD en mka, ogg, opus), la copia AAC estéreo del servidor.
    func audioURL(_ item: MediaItem) -> URL {
        item.playsDirectly ? url("/stream/\(item.id)") : url("/stream/\(item.id)", [URLQueryItem(name: "stereo", value: "1")])
    }

    /// Video: "Original" va directo si es mp4/mov (el iPhone lee HEVC y HDR); si no, o si se pide
    /// menos calidad, HLS convertido por el servidor.
    func videoURL(_ item: MediaItem, quality: VideoQuality) -> URL {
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

    private func raw(_ path: String, method: String = "GET", body: Data? = nil, auth: Bool = true) async throws -> Data {
        var c = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        c.path = (c.path == "/" ? "" : c.path) + path
        guard let u = c.url else { throw ApiError.badURL }
        var req = URLRequest(url: u, timeoutInterval: method == "GET" && path == "/api/library" ? 60 : 12)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if auth && !token.isEmpty { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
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
