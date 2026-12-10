import SwiftUI

/// Solo el administrador: la lista de bibliotecas del servidor, cada una con su botón "Escanear"
/// para que TicoVibes vuelva a leer sus carpetas (películas, series o música nuevas).
struct LibrariesAdminSection: View {
    @State private var libraries: [Api.AdminLibrary] = []
    @State private var current: String?        // nombre de la biblioteca que el servidor está escaneando
    @State private var waiting: Set<String> = []  // las que se tocaron y esperan su turno
    @State private var loaded = false
    @State private var error: String?
    @State private var polling = false

    var body: some View {
        let pal = AppModel.shared.palette
        // La sección siempre se dibuja: una vista vacía dentro de una List nunca aparece y su .task no corre.
        Section {
            if !loaded && error == nil {
                Text("Revisando…").font(.callout).foregroundStyle(pal.muted)
            } else if loaded && libraries.isEmpty {
                Text("Todavía no hay bibliotecas. Se agregan desde la página web del servidor, en Bibliotecas.")
                    .font(.callout).foregroundStyle(pal.muted)
            }
            ForEach(libraries) { lib in
                HStack(spacing: 12) {
                    Image(systemName: icon(lib.type)).foregroundStyle(pal.accent).frame(width: 24)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(lib.name).foregroundStyle(pal.fg)
                        Text(state(lib)).font(.caption).foregroundStyle(pal.muted)
                    }
                    Spacer()
                    if current == lib.name {
                        ProgressView().tint(pal.accent)
                    } else if waiting.contains(lib.id) {
                        Text("En espera").font(.caption).foregroundStyle(pal.muted)
                    } else {
                        Button { Task { await scan(lib) } } label: {
                            Label("Escanear", systemImage: "arrow.clockwise")
                                .font(.callout.weight(.semibold))
                        }
                        .buttonStyle(.borderless)
                        .foregroundStyle(pal.accent)
                    }
                }
            }
            if let error { Text(error).font(.caption).foregroundStyle(Color(hex: 0xFF6B6B)) }
        } header: {
            Text("Bibliotecas")
        } footer: {
            Text("Escanear vuelve a leer las carpetas de esa biblioteca en el servidor, para que aparezca lo que agregaste o se quite lo que borraste.")
        }
        .task { await load() }
    }

    private func icon(_ type: String) -> String {
        switch type {
        case "movies": return "film"
        case "shows": return "tv"
        case "music": return "music.note"
        default: return "folder"
        }
    }

    private func state(_ lib: Api.AdminLibrary) -> String {
        if current == lib.name { return "Escaneando…" }
        let n = lib.count ?? 0
        switch lib.type {
        case "shows": return "\(lib.shows ?? 0) series · \(n) episodios"
        case "music": return n == 1 ? "1 canción" : "\(n) canciones"
        case "movies": return n == 1 ? "1 película" : "\(n) películas"
        default: return lib.typeLabel ?? ""
        }
    }

    private func load() async {
        do {
            let r = try await AppModel.shared.api.adminLibraries()
            libraries = r.libraries
            current = r.status?.scanning == true ? r.status?.library : nil
            loaded = true
            error = nil
            if current != nil { await follow() }
        } catch {
            self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
        }
    }

    private func scan(_ lib: Api.AdminLibrary) async {
        waiting.insert(lib.id)
        do {
            try await AppModel.shared.api.scanLibrary(lib.id)
            error = nil
            await follow()
        } catch {
            waiting.remove(lib.id)
            self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
        }
    }

    /// Pregunta al servidor cada 2 segundos hasta que termine de escanear; luego recarga todo.
    private func follow() async {
        guard !polling else { return }
        polling = true
        defer { polling = false }
        var misses = 0
        while !Task.isCancelled {
            guard let r = try? await AppModel.shared.api.adminLibraries() else {
                misses += 1
                if misses >= 5 { error = "Se perdió la conexión con el servidor."; waiting = []; current = nil; return }
                try? await Task.sleep(for: .seconds(2))
                continue
            }
            misses = 0
            libraries = r.libraries
            let scanning = r.status?.scanning == true
            current = scanning ? r.status?.library : nil
            if let name = current, let lib = libraries.first(where: { $0.name == name }) { waiting.remove(lib.id) }
            if !scanning { waiting = []; break }
            try? await Task.sleep(for: .seconds(2))
        }
        await AppModel.shared.refresh() // que aparezca lo nuevo en Películas, Series y Música
    }
}
