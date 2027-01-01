#if DEBUG
import SwiftUI

/// Solo para las capturas de la App Store (flujo "Capturas para la App Store" en GitHub Actions).
/// Va dentro de #if DEBUG: no existe en la versión que se sube a TestFlight y a la tienda.
/// Se activa con argumentos al abrir la app en el simulador:
///   -TVShotServer https://demo… -TVShotUser Revisor -TVShotPin 1234 -TVShotScreen movie
@MainActor
enum ScreenshotMode {
    private static var ud: UserDefaults { .standard }
    static var screen: String? { ud.string(forKey: "TVShotScreen") }

    /// Conecta y entra con el usuario indicado, sin pasar por las pantallas de conexión y PIN.
    static func prepare() {
        guard let server = ud.string(forKey: "TVShotServer"),
              let name = ud.string(forKey: "TVShotUser"),
              let pin = ud.string(forKey: "TVShotPin") else { return }
        let app = AppModel.shared
        if app.serverText != server { app.serverText = server }
        app.markConnected()
        guard app.token.isEmpty || app.user == nil, let url = Api.normalize(server) else { return }
        Task {
            let api = Api(baseURL: url, token: "")
            guard case .profiles(let users)? = try? await api.serverKind(),
                  let u = users.first(where: { $0.name == name }),
                  let r = try? await api.login(userId: u.id, pin: pin) else { return }
            app.signedIn(r)
        }
    }

    private static func album(_ lib: Library) async -> Album? {
        if let a = lib.albums.first(where: { $0.title.contains("Peer") }) ?? lib.albums.first { return a }
        let api = AppModel.shared.api
        guard let row = lib.summary?.albums.first(where: { $0.label.contains("Peer") }) ?? lib.summary?.albums.first,
              let tracks = try? await api.catalogTracks(row.id), let first = tracks.first else { return nil }
        return Album(id: first.albumKey, title: row.label, artist: row.artist ?? first.artistName, year: row.year, tracks: tracks)
    }

    /// Abre la pantalla pedida cuando ya cargó la biblioteca.
    static func route(tab: Binding<Int>, path: Binding<NavigationPath>, tvPath: Binding<NavigationPath>) async {
        guard let screen else { return }
        let app = AppModel.shared
        for _ in 0..<60 where !app.library.isLoaded { try? await Task.sleep(for: .milliseconds(500)) }
        let lib = app.library
        let vlib = app.videoLibrary
        // TV (3): películas y series. Música (2): la lista, Explorar y los álbumes.
        tab.wrappedValue = ["movies", "movie", "shows", "show", "tv"].contains(screen) ? 3 : 2
        switch screen {
        case "movie":
            if let m = vlib.movies.first(where: { $0.title.contains("Sintel") }) ?? vlib.movies.first { tvPath.wrappedValue.append(m) }
        case "show":
            if let s = vlib.shows.first { tvPath.wrappedValue.append(s) }
        case "album":
            if let a = await album(lib) { path.wrappedValue.append(a) }
        case "nowplaying":
            if let a = await album(lib) {
                AudioPlayer.shared.play(a.tracks)
                try? await Task.sleep(for: .seconds(2))
                app.showNowPlaying = true
            }
        default: break
        }
    }
}
#endif
