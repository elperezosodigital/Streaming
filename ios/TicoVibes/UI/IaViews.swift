import SwiftUI

/*
 Inteligencia artificial en el iPhone y el iPad (docs/inteligencia-artificial.md). Igual que IaUi.kt de Android:
 - Buscar por lo que trata una película («la del robot que se enamora») y por frases dichas (abre en ese minuto).
 - «Más como esto» en el detalle de una película o serie.
 - Canciones parecidas por sonido, radio de una canción y camino entre dos canciones (menú «…» de una canción).
 - Playlist por descripción, con una razón por canción.
 El reproductor de video tiene lo suyo en VideoPlayerView.swift (Lo que pasó antes, reparto al pausar y ajustar subtítulos).
 */

/// «parecidas», «radio» o «camino», para la canción elegida en el menú «…».
struct SoundPick: Identifiable { let id = UUID(); let kind: String; let song: MediaItem }

/// Abre el reproductor en un segundo dado (frase encontrada).
@MainActor func playVideo(_ item: MediaItem, at seconds: Double) {
    AppModel.shared.watchStart = max(1, seconds)
    AppModel.shared.watching = item
}

/// «12:34» o «1:02:03».
func minuteLabel(_ t: Double) -> String {
    let s = Int(max(0, t)), h = s / 3600, m = (s % 3600) / 60, r = s % 60
    return h > 0 ? String(format: "%d:%02d:%02d", h, m, r) : String(format: "%d:%02d", m, r)
}

/// Un resultado conserva el tipo de título y permite navegar sin materializar episodios.
fileprivate enum IaVideoResult: Identifiable {
    case local(TVTitle)
    case remote(CatalogVideoTitle)

    var id: String { key }
    var key: String {
        switch self { case .local(let title): return title.key; case .remote(let title): return title.key }
    }

    @MainActor @ViewBuilder var card: some View {
        let api = AppModel.shared.api
        switch self {
        case .local(let title):
            TitleLink(title: title) {
                PosterCard(item: title.movie, title: title.name, subtitle: title.year.map(String.init), url: title.poster(api), width: 110)
            }
        case .remote(.movie(let movie)):
            NavigationLink(value: movie) {
                PosterCard(item: movie, title: movie.title, subtitle: movie.year.map(String.init), url: api.artURL(movie.id), width: 110)
            }.buttonStyle(.plain)
        case .remote(.show(let info)):
            NavigationLink(value: CatalogShowRef(info: info)) {
                PosterCard(item: nil, title: info.name, subtitle: info.year.map(String.init), url: api.artURL(info.id), width: 110)
            }.buttonStyle(.plain)
        }
    }

    @MainActor static func resolve(_ hits: [Api.TitleHit], api: Api) async -> [IaVideoResult] {
        let lib = AppModel.shared.videoLibrary
        var found: [String: IaVideoResult] = [:], missing: [String] = []
        var keys: [String] = [], seen = Set<String>()
        for hit in hits {
            let key = (hit.type == "show" ? "s:" : "m:") + hit.id
            guard seen.insert(key).inserted else { continue }
            keys.append(key)
            if hit.type == "show", let show = lib.show(hit.id) {
                found[key] = .local(TVTitle(movie: nil, show: show))
            } else if hit.type != "show", let item = lib.item(hit.id), item.isVideo, !item.isEpisode {
                found[key] = .local(TVTitle(movie: item, show: nil))
            } else { missing.append(hit.id) }
        }
        if !missing.isEmpty, let titles = try? await api.catalogVideoTitles(missing), soundSessionIsCurrent(api) {
            let wanted = Set(keys)
            for title in titles where wanted.contains(title.key) { found[title.key] = .remote(title) }
        }
        guard soundSessionIsCurrent(api) else { return [] }
        return keys.compactMap { found[$0] }
    }
}

/// Lo que encuentra la IA para lo escrito en el buscador de películas y series.
struct IaFound {
    fileprivate var titles: [IaVideoResult]
    var mode: String
    var frases: [Api.FraseHit]

    /// Busca por significado y por frases (después de una pausa corta mientras se escribe). nil si no hay qué buscar.
    @MainActor static func load(_ text: String) async -> IaFound? {
        let q = text.trimmingCharacters(in: .whitespaces)
        let app = AppModel.shared
        guard q.count >= 3, !app.away else { return nil }
        try? await Task.sleep(for: .milliseconds(450))
        if Task.isCancelled { return nil }
        let api = app.api
        let meaning = try? await api.significado(q)
        guard soundSessionIsCurrent(api) else { return nil }
        let frases = (try? await api.frases(q)) ?? []
        guard soundSessionIsCurrent(api) else { return nil }
        let titles = await IaVideoResult.resolve(meaning?.results ?? [], api: api)
        guard soundSessionIsCurrent(api) else { return nil }
        return IaFound(titles: titles, mode: meaning?.mode ?? "palabras", frases: Array(frases.prefix(20)))
    }

    func has(skip: Set<String>) -> Bool { titles.contains { !skip.contains($0.key) } || !frases.isEmpty }
}

/// Las dos filas debajo de lo que coincide por nombre.
struct IaSearchSection: View {
    let found: IaFound?
    var skip: Set<String> = []

    var body: some View {
        if let f = found {
            let titles = f.titles.filter { !skip.contains($0.key) }
            VStack(alignment: .leading, spacing: 18) {
                if !titles.isEmpty {
                    Row(title: f.mode == "ia" ? "Por lo que trata (con IA)" : "Por lo que trata") {
                        ForEach(titles) { t in
                            t.card
                        }
                    }
                }
                if !f.frases.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        SectionTitle(text: "Frases dichas")
                        ForEach(Array(f.frases.enumerated()), id: \.offset) { _, h in FraseRow(hit: h) }
                    }
                    .padding(.horizontal)
                }
            }
        }
    }
}

/// Una frase encontrada: la línea, de qué película o episodio es y el minuto. Toque = ver desde ahí.
struct FraseRow: View {
    let hit: Api.FraseHit
    @State private var loading = false
    @State private var notice: String?
    var body: some View {
        let pal = AppModel.shared.palette
        Button {
            Task {
                loading = true
                defer { loading = false }
                let app = AppModel.shared, api = AppModel.shared.api
                do {
                    if let item = try await app.selectedVideo(hit.id, using: api) {
                        playVideo(item, at: hit.t - 3)
                    } else { notice = "El video ya no está disponible." }
                } catch is CancellationError {} catch { notice = error.localizedDescription }
            }
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "quote.opening").foregroundStyle(pal.accent).frame(width: 26)
                VStack(alignment: .leading, spacing: 2) {
                    Text("«\(hit.line)»").italic().foregroundStyle(pal.fg).lineLimit(3).multilineTextAlignment(.leading)
                    Text([hit.title, hit.sub ?? ""].filter { !$0.isEmpty }.joined(separator: " · ") + " · min \(minuteLabel(hit.t))")
                        .font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                }
                Spacer()
                Image(systemName: "play.fill").foregroundStyle(pal.muted).accessibilityLabel("Ver desde ahí")
            }
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(loading)
        .alert("No se pudo abrir el video", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
            Button("Listo", role: .cancel) {}
        } message: { Text(notice ?? "") }
    }
}

/// «Más como esto» en el detalle de una película o serie (id de la película o de la serie).
struct MoreLikeThis: View {
    let id: String
    @State private var list: [IaVideoResult] = []
    var body: some View {
        let app = AppModel.shared
        // Un VStack (no un Group): así .task corre aunque todavía no haya nada que mostrar.
        VStack(alignment: .leading, spacing: 0) {
            if list.isEmpty {
                Color.clear.frame(height: 1)
            } else {
                Row(title: "Más como esto") {
                    ForEach(list) { t in
                        t.card
                    }
                }
            }
        }
        .task(id: id) {
            let api = app.api
            guard !app.away, let r = try? await api.parecidos(id), soundSessionIsCurrent(api) else { return }
            let resolved = await IaVideoResult.resolve(r.results, api: api)
            guard soundSessionIsCurrent(api) else { return }
            list = resolved
        }
    }
}

// MARK: Música: parecidas, radio y camino

private func modeText(_ l: Api.SoundList) -> String {
    switch l.mode {
    case "sonido": return "Por cómo suenan (el server escuchó cada canción)."
    case "audiomuse": return "Por cómo suenan (AudioMuse-AI)."
    case "ia": return "Armada con IA."
    default: return "Por artista, género y época: el sonido de estas canciones todavía no se ha analizado."
    }
}

@MainActor private func soundSessionIsCurrent(_ api: Api) -> Bool {
    let current = AppModel.shared.api
    return !Task.isCancelled && current.baseURL == api.baseURL && current.token == api.token
}

@MainActor private func songsOf(_ l: Api.SoundList, api: Api) async throws -> [MediaItem] {
    let songs = try await api.selectedAudio(l.songs.map(\.id), from: AppModel.shared.library)
    guard soundSessionIsCurrent(api) else { throw CancellationError() }
    return songs
}

/// Una canción de la lista con su porqué.
private struct SoundRow: View {
    let title: String
    let artist: String?
    let why: String?
    let action: () -> Void
    var body: some View {
        let pal = AppModel.shared.palette
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(1)
                if let a = artist, !a.isEmpty { Text(a).font(.caption).foregroundStyle(pal.muted).lineLimit(1) }
                if let w = why, !w.isEmpty { Text(w).font(.caption).foregroundStyle(pal.accent).lineLimit(2) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(pal.bg)
    }
}

/// Hoja de «Canciones parecidas», «Radio» o «Camino hacia otra canción».
struct SoundSheet: View {
    let pick: SoundPick
    @Environment(\.dismiss) private var dismiss
    @State private var target: MediaItem?
    @State private var result: Api.SoundList?
    @State private var error: String?
    @State private var query = ""
    @State private var candidates: [MediaItem] = []
    @State private var candidateError: String?
    @State private var resolved: [MediaItem] = []

    private var title: String {
        switch pick.kind {
        case "radio": return "Radio de «\(pick.song.title)»"
        case "camino": return target.map { "De «\(pick.song.title)» a «\($0.title)»" } ?? "Camino desde «\(pick.song.title)» hasta…"
        default: return "Parecidas a «\(pick.song.title)»"
        }
    }

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        NavigationStack {
            List {
                if pick.kind == "camino" && target == nil {
                    TextField("¿Hasta qué canción?", text: $query).textInputAutocapitalization(.never).listRowBackground(pal.panel)
                    if let candidateError { Text(candidateError).foregroundStyle(pal.muted) }
                    ForEach(candidates) { s in SoundRow(title: s.title, artist: s.songArtist, why: nil) { target = s } }
                } else if let error {
                    Text(error).foregroundStyle(pal.muted).listRowBackground(pal.bg)
                } else if let r = result {
                    let songs = resolved
                    Text(([modeText(r)] + [r.note].compactMap { $0 }).joined(separator: " ")).font(.caption).foregroundStyle(pal.muted)
                        .listRowBackground(pal.bg)
                    if songs.isEmpty {
                        Text("No encontré canciones para esto.").foregroundStyle(pal.muted).listRowBackground(pal.bg)
                    } else {
                        Button { dismiss(); AudioPlayer.shared.play(songs) } label: { Label("Reproducir todo", systemImage: "play.fill") }
                            .buttonStyle(TicoButtonStyle(palette: pal)).listRowBackground(pal.bg)
                        ForEach(Array(r.songs.enumerated()), id: \.offset) { _, s in
                            SoundRow(title: s.title, artist: s.artist, why: s.why) {
                                if let i = songs.firstIndex(where: { $0.id == s.id }) { dismiss(); AudioPlayer.shared.play(songs, startAt: i) }
                            }
                        }
                    }
                } else {
                    HStack { Spacer(); ProgressView(); Spacer() }.listRowBackground(pal.bg)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(pal.bg)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cerrar") { dismiss() } } }
        }
        .task(id: target?.id ?? "") { await load() }
        .task(id: query) { await searchCandidates() }
    }

    private func searchCandidates() async {
        candidates = []; candidateError = nil
        guard pick.kind == "camino", target == nil else { return }
        let n = query.trimmingCharacters(in: .whitespaces), app = AppModel.shared
        guard n.count >= 2 else { return }
        let api = app.api
        do {
            try await Task.sleep(for: .milliseconds(250))
            let rows: [MediaItem]
            do {
                let page: CatalogPage<MediaItem> = try await api.catalogPage("music", limit: 31, q: n)
                rows = page.rows
            } catch CatalogPageError.legacy {
                rows = Array(app.library.music.filter { $0.title.localizedStandardContains(n) || $0.songArtist.localizedStandardContains(n) }.prefix(31))
            } catch ApiError.notFound {
                rows = Array(app.library.music.filter { $0.title.localizedStandardContains(n) || $0.songArtist.localizedStandardContains(n) }.prefix(31))
            }
            guard soundSessionIsCurrent(api), query.trimmingCharacters(in: .whitespaces) == n else { return }
            candidates = Array(rows.filter { $0.isAudio && $0.id != pick.song.id }.prefix(30))
        } catch {
            guard soundSessionIsCurrent(api) else { return }
            candidateError = error.localizedDescription
        }
    }

    private func load() async {
        if pick.kind == "camino" && target == nil { return }
        result = nil; error = nil; resolved = []
        let api = AppModel.shared.api
        do {
            let list: Api.SoundList
            switch pick.kind {
            case "radio": list = try await api.songRadio(pick.song.id)
            case "camino":
                guard let target else { return }
                list = try await api.songPath(from: pick.song.id, to: target.id)
            default: list = try await api.similarSongs(pick.song.id)
            }
            let songs = try await songsOf(list, api: api)
            guard soundSessionIsCurrent(api) else { return }
            resolved = songs; result = list
        } catch {
            guard soundSessionIsCurrent(api) else { return }
            self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
        }
    }
}

// MARK: Playlist por descripción

private let describeExamples = ["música para cocinar un domingo", "algo tranquilo para estudiar", "fiesta de los 80"]

struct DescribePlaylistSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var busy = false
    @State private var result: Api.SoundList?
    @State private var error: String?
    @State private var saved: String?
    @State private var resolved: [MediaItem] = []

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        NavigationStack {
            List {
                if let r = result {
                    let songs = resolved
                    Text(([r.mode == "ia" ? "Armada con IA." : "Armada con las etiquetas, géneros y el sonido de su música."] + [r.note].compactMap { $0 }).joined(separator: " "))
                        .font(.caption).foregroundStyle(pal.muted).listRowBackground(pal.bg)
                    if songs.isEmpty {
                        Text("No encontré canciones para esto. Pruebe con otras palabras.").foregroundStyle(pal.muted).listRowBackground(pal.bg)
                    } else {
                        HStack(spacing: 10) {
                            Button { dismiss(); AudioPlayer.shared.play(songs) } label: { Label("Reproducir", systemImage: "play.fill") }
                                .buttonStyle(TicoButtonStyle(palette: pal))
                            Button {
                                Task {
                                    let p = await app.createPlaylist(name: r.name ?? text, songs: songs.map(\.id))
                                    saved = p != nil ? "Guardada en sus playlists" : "No se pudo guardar"
                                }
                            } label: { Label("Guardar", systemImage: "text.badge.plus") }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                        }
                        .listRowBackground(pal.bg)
                        if let saved { Text(saved).font(.caption).foregroundStyle(pal.accent).listRowBackground(pal.bg) }
                        ForEach(Array(r.songs.enumerated()), id: \.offset) { _, s in
                            SoundRow(title: s.title, artist: s.artist, why: s.why) {
                                if let i = songs.firstIndex(where: { $0.id == s.id }) { dismiss(); AudioPlayer.shared.play(songs, startAt: i) }
                            }
                        }
                    }
                } else {
                    Text("Escriba lo que quiere escuchar y TicoVibes arma la lista con su música, con el porqué de cada canción.")
                        .font(.caption).foregroundStyle(pal.muted).listRowBackground(pal.bg)
                    TextField(describeExamples[0], text: $text, axis: .vertical).lineLimit(1...3).listRowBackground(pal.panel)
                    ForEach(describeExamples, id: \.self) { ex in
                        Button { text = ex } label: { Text("«\(ex)»").foregroundStyle(pal.accent) }.listRowBackground(pal.bg)
                    }
                    if busy { HStack { Spacer(); ProgressView(); Spacer() }.listRowBackground(pal.bg) }
                    if let error { Text(error).foregroundStyle(pal.muted).listRowBackground(pal.bg) }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(pal.bg)
            .navigationTitle(result?.name ?? "Playlist por descripción")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cerrar") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if result == nil {
                        Button("Armar") { Task { await make() } }.disabled(text.trimmingCharacters(in: .whitespaces).isEmpty || busy)
                    } else {
                        Button("Otra") { result = nil; saved = nil; resolved = [] }
                    }
                }
            }
        }
    }

    private func make() async {
        busy = true; error = nil; resolved = []
        defer { busy = false }
        let api = AppModel.shared.api
        do {
            let list = try await api.describePlaylist(text.trimmingCharacters(in: .whitespaces), save: false)
            let songs = try await songsOf(list, api: api)
            guard soundSessionIsCurrent(api) else { return }
            resolved = songs; result = list
        } catch {
            guard soundSessionIsCurrent(api) else { return }
            self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
        }
    }
}

/// Fila «Playlist por descripción…» en Playlists (junto a Nueva e Importar).
struct DescribePlaylistRow: View {
    var body: some View {
        let pal = AppModel.shared.palette
        Button { AppModel.shared.describing = true } label: {
            HStack(spacing: 14) {
                ZStack {
                    RoundedRectangle(cornerRadius: 6, style: .continuous).fill(pal.panel)
                    Image(systemName: "sparkles").font(.title2.weight(.semibold)).foregroundStyle(pal.accent)
                }
                .frame(width: 60, height: 60)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Playlist por descripción…").font(.headline).foregroundStyle(pal.accent)
                    Text("«música para cocinar un domingo»").font(.caption).foregroundStyle(pal.muted)
                }
            }
        }
    }
}

// MARK: Reproductor: reparto al pausar y Lo que pasó antes

/// Reparto del episodio o la película, a la izquierda mientras el video está en pausa.
struct CastPanel: View {
    let cast: [Api.CastMember]
    let isEpisode: Bool
    var body: some View {
        let api = AppModel.shared.api
        VStack(alignment: .leading, spacing: 8) {
            Text(isEpisode ? "EN ESTE EPISODIO" : "EN ESTA PELÍCULA").font(.caption.weight(.bold)).opacity(0.85)
            ForEach(Array(cast.prefix(8).enumerated()), id: \.offset) { _, c in
                HStack(spacing: 10) {
                    ServerImage(url: api.castPhotoURL(c.photo), title: "", icon: "person.fill")
                        .frame(width: 40, height: 52).clipShape(RoundedRectangle(cornerRadius: 4))
                    VStack(alignment: .leading, spacing: 1) {
                        Text(c.name).font(.subheadline.weight(.bold)).lineLimit(1)
                        if let ch = c.character, !ch.isEmpty { Text(ch).font(.caption).opacity(0.75).lineLimit(1) }
                    }
                }
            }
        }
        .foregroundStyle(.white)
        .padding(12)
        .frame(width: 280, alignment: .leading)
        .background(.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 8))
    }
}

/// «Lo que pasó antes»: las sinopsis de los episodios anteriores.
struct BeforeSheet: View {
    let episodes: [Api.AntesEp]
    let onClose: () -> Void
    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            List(episodes) { ep in
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(ep.code) · \(ep.title)").font(.headline).foregroundStyle(pal.fg)
                    Text(ep.plot ?? "(sin resumen)").font(.callout).foregroundStyle(pal.fg.opacity(0.85))
                }
                .listRowBackground(pal.bg)
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(pal.bg)
            .navigationTitle("Lo que pasó antes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Seguir viendo") { onClose() } } }
        }
    }
}
