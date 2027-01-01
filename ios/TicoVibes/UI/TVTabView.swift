import SwiftUI

/// Una película o una serie, para las filas de TV.
struct TVTitle: Identifiable, Hashable {
    let movie: MediaItem?
    let show: Show?
    var id: String { key }
    var key: String { show.map { "s:" + $0.id } ?? "m:" + movie!.id }
    var name: String { show?.name ?? movie!.title }
    // OJO: no usar `show?.x ?? movie!.x` con datos opcionales: si la serie no trae x, la app se cierra (movie es nil).
    var year: Int? { if let show { show.year } else { movie?.year } }
    var genres: [String] { show?.genres ?? movie?.genres ?? [] }
    var age: Int? { if let show { show.age } else { movie?.age } }
    var isShow: Bool { show != nil }
    var added: Double { show?.newest ?? movie?.mtime ?? 0 }
    var hasBackdrop: Bool { show != nil || movie!.backdrop != nil }
    /// Insignias (4K, HDR, Dolby Vision, Atmos, Nuevo) y las dos calificaciones (TMDB y la familia).
    var badges: [String] { show.map { $0.badges } ?? movie!.badges ?? [] }
    var ratings: String? { show.map { ratingsText($0.rating, $0.familia) } ?? ratingsText(movie!.rating, movie!.familia) }
    func poster(_ api: Api) -> URL { api.artURL(show?.id ?? movie!.id) }
    func wide(_ api: Api) -> URL {
        if let s = show { return api.backdropURL(s.id) }
        return movie!.backdrop != nil ? api.backdropURL(movie!.id) : api.artURL(movie!.id)
    }
    /// Etiqueta de "Nuevo en TicoVibes": una serie con episodios recién llegados dice cuáles.
    var newTag: String {
        guard let s = show, !s.isSummary else { return "NUEVO" }
        let newest = s.episodes.map { $0.mtime ?? 0 }.max() ?? 0
        let fresh = s.episodes.filter { newest - ($0.mtime ?? 0) < 7 * 86_400 }
        if fresh.count == s.episodes.count { return "NUEVO" }
        let seasons = Set(fresh.compactMap(\.season))
        let last = s.episodes.compactMap(\.season).max()
        let wholeSeason = seasons.count == 1 && seasons.first == last && !s.episodes.contains { $0.season == last && !fresh.contains($0) }
        return wholeSeason ? "NUEVA TEMPORADA" : "EPISODIOS NUEVOS"
    }
}

extension Library {
    /// Película o serie por su clave «m:<id>» o «s:<id>» (también las que solo se conocen por consulta).
    func title(_ key: String) -> TVTitle? {
        guard key.count > 2 else { return nil }
        let id = String(key.dropFirst(2))
        if key.hasPrefix("s:") { return show(id).map { TVTitle(movie: nil, show: $0) } }
        guard key.hasPrefix("m:"), let m = item(id), m.isVideo, !m.isEpisode else { return nil }
        return TVTitle(movie: m, show: nil)
    }
    /// El título de un video suelto: la película, o la serie de ese episodio.
    func title(ofItem id: String) -> TVTitle? {
        guard let m = item(id) else { return show(id).map { TVTitle(movie: nil, show: $0) } }
        return m.showId.map { title("s:" + $0) } ?? title("m:" + m.id)
    }
}

/// Trae los títulos que esta pantalla necesita y el Inicio acotado no incluye. Se repite si cambia la cuenta, la ruta
/// o el catálogo; con la biblioteca completa no pide nada.
struct ResolvesTitles: ViewModifier {
    let ids: [String]
    let series: Bool
    private struct Key: Equatable { let ids: [String]; let url: URL?; let token: String; let catalog: UUID }
    func body(content: Content) -> some View {
        let app = AppModel.shared
        content.task(id: Key(ids: ids, url: app.activeURL, token: app.token, catalog: app.library.catalogIdentity)) {
            for wait in [0.0, 3, 15] {
                if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
                if Task.isCancelled { return }
                do { try await app.resolve(ids, series: series); return } catch {}
            }
        }
    }
}
extension View {
    func resolves(_ ids: [String], series: Bool = false) -> some View { modifier(ResolvesTitles(ids: ids, series: series)) }
}

/// Pestaña TV del iPhone y el iPad (pedido de Hernan, 2026-12-12): películas y series juntas y a la vez
/// separadas, estilo Netflix. Arriba Inicio · Series · Películas · Mi lista; portada grande con Reproducir y
/// Mi lista; filas de Continuar viendo, Top 10, Porque viste…, Nuevo en TicoVibes y géneros.
/// Igual que Android (PhoneTv.kt). Fuera de casa solo aparece lo descargado (videoLibrary).
struct TVTabView: View {
    enum View2: String, CaseIterable { case inicio = "Inicio", series = "Series", peliculas = "Películas", miLista = "Mi lista" }
    @State private var view: View2 = .inicio
    @State private var genre: String?
    @State private var catalogRefresh = 0
    @State private var query = ""
    @State private var searchSeries = false
    @State private var identifying = false
    @State private var explore: Api.Explore?
    @State private var verJuntos = false
    /// Inicio: filas en el orden del administrador (temporada, canales 24/7, escenas…). nil = server viejo: como antes.
    @State private var homeRows: [Api.HomeRow]?
    @State private var ownChannels: [Api.OwnChannel] = []
    @State private var sharedScenes: [Api.Scene] = []
    /// Por lo que trata y frases dichas (IaViews.swift), debajo de lo que coincide por nombre. Igual que Android.
    @State private var ia: IaFound?
    @State private var playError: String?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let lib = app.videoLibrary
        let all = titles(lib, which: nil)
        let q = query.trimmingCharacters(in: .whitespaces)
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                ConnectionBanner()
                if !q.isEmpty {
                    let found = all.filter { $0.name.localizedStandardContains(q) }.sorted { $0.name < $1.name }
                    Picker("Tipo", selection: $searchSeries) {
                        Text("Películas").tag(false)
                        Text("Series").tag(true)
                    }.pickerStyle(.segmented).padding(.horizontal)
                    remoteVideoGrid(lib, series: searchSeries, query: q)
                    Button { identifying = true } label: { Label("Pedir “\(q)”", systemImage: "magnifyingglass") }
                        .foregroundStyle(pal.accent).padding(.horizontal)
                    IaSearchSection(found: ia, skip: Set(found.map(\.key)))
                } else {
                    tabs
                    if view == .miLista {
                        VideoFavoritesGrid(library: lib, keys: app.myList)
                    } else if !app.away && !lib.isLoaded && app.loading {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                    } else if all.isEmpty {
                        Text(app.away ? "Fuera de casa solo se ven las películas y series que descargó en este aparato." : "Todavía no hay películas ni series.")
                            .foregroundStyle(pal.muted).padding()
                    } else {
                        browse(lib, which: view == .series ? true : view == .peliculas ? false : nil)
                    }
                }
            }
            .padding(.vertical)
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar películas y series")
        .refreshable { await app.refresh(); catalogRefresh += 1 }
        .task { explore = try? await app.api.explore() }
        .task {
            if let r = try? await app.api.homeRows() { homeRows = r }
            ownChannels = (try? await app.api.ownChannels()) ?? []
            sharedScenes = (try? await app.api.scenes().shared) ?? []
        }
        .resolves(app.away ? [] : neededIds, series: true)
        .task(id: q) { ia = nil; ia = await IaFound.load(q) }
        .hidesMiniPlayerAtBottom()
        .navigationTitle("TV")
        .sheet(isPresented: $identifying) { IdentifySheet(type: "pelicula", query: query) }
        .alert("No se pudo reproducir", isPresented: Binding(get: { playError != nil }, set: { if !$0 { playError = nil } })) { Button("Listo", role: .cancel) {} } message: { Text(playError ?? "") }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button { verJuntos = true } label: { Label("Ver juntos", systemImage: "person.2") }
            }
            // Fotos de la casa (si el administrador agregó la biblioteca); fuera de casa no.
            if IaExtras.shared.fotos && !app.away {
                ToolbarItem(placement: .topBarLeading) {
                    Button { IaExtras.shared.showFotos = true } label: { Label("Fotos", systemImage: "photo.on.rectangle") }
                }
            }
        }
        .sheet(isPresented: $verJuntos) {
            NavigationStack {
                VerJuntosSheet()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { verJuntos = false } } }
            }
            .presentationDetents([.medium, .large])
        }
        .profileButton()
        .ticoScreen()
        .mediaDestinations()
    }

    /// Lo que muestran las filas de Inicio y viene solo como id.
    private var neededIds: [String] {
        let app = AppModel.shared
        let rows = (homeRows ?? []).filter { $0.kind == "titulos" }.flatMap { ($0.items ?? []).map(\.id) }
        let recs = app.recommendations.flatMap { $0.titles.prefix(20).map(\.id) }
        let others = (explore?.topVideo ?? []) + (explore?.watching ?? []).map(\.id) + app.library.leaving.map(\.id)
        return app.myList.prefix(60).map { String($0.dropFirst(2)) } + rows + recs + others
    }

    // Pestañas de texto con raya debajo (sin forma de pastilla).
    private var tabs: some View {
        let pal = AppModel.shared.palette
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 22) {
                ForEach(View2.allCases, id: \.self) { v in
                    Button { view = v; genre = nil } label: {
                        VStack(spacing: 6) {
                            Text(v.rawValue).font(.headline).foregroundStyle(v == view ? pal.fg : pal.muted)
                            Rectangle().fill(v == view ? pal.accent : .clear).frame(height: 2)
                        }
                        .fixedSize()
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal)
        }
    }

    private func titles(_ lib: Library, which: Bool?) -> [TVTitle] {
        let m = which == true ? [] : lib.movies.map { TVTitle(movie: $0, show: nil) }
        let s = which == false ? [] : lib.shows.map { TVTitle(movie: nil, show: $0) }
        return m + s
    }

    @ViewBuilder
    private func browse(_ lib: Library, which: Bool?) -> some View {
        let app = AppModel.shared
        let pal = app.palette
        let all = titles(lib, which: which)
        let counts = all.flatMap(\.genres).reduce(into: [String: Int]()) { $0[$1, default: 0] += 1 }
        let genres = lib.summary?.genres ?? counts.keys.sorted { (counts[$0]!, $1) > (counts[$1]!, $0) }
        if which != nil && !genres.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 18) {
                    ForEach([nil] + genres.map { Optional($0) }, id: \.self) { g in
                        Button { genre = g } label: {
                            VStack(spacing: 5) {
                                Text(g ?? "Todos").font(.subheadline.weight(.semibold)).foregroundStyle(g == genre ? pal.fg : pal.muted)
                                Rectangle().fill(g == genre ? pal.accent : .clear).frame(height: 2)
                            }
                            .fixedSize()
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal)
            }
        }
        if let g = genre, let which {
            remoteVideoGrid(lib, series: which, genre: g)
        } else if all.isEmpty {
            Text(which == true ? "No hay series aquí." : "No hay películas aquí.").foregroundStyle(pal.muted).padding(.horizontal)
        } else {
            let fits: (TVTitle?) -> TVTitle? = { t in t.flatMap { which == nil || $0.isShow == which! ? $0 : nil } }
            let byKey: (String) -> TVTitle? = { fits(lib.title($0)) }
            let titleOf: (String) -> TVTitle? = { fits(lib.title(ofItem: $0)) }
            let pool = all.filter(\.hasBackdrop).isEmpty ? all : all.filter(\.hasBackdrop)
            let pick = pool[Int(Date().timeIntervalSince1970 / 86_400) % pool.count]
            hero(pick)
            let cont = app.continueWatching.filter { lib.item($0.id) != nil && (which == nil || $0.isEpisode == which!) }
            if which == nil, let rows = homeRows, !app.away {
                ordered(rows, all: all, byKey: byKey, titleOf: titleOf, cont: cont, genres: genres)
            } else {
            continueRow(cont)
            posterRow("Mi lista", app.myList.prefix(60).compactMap(byKey))
            let top = (explore?.topVideo ?? []).compactMap(titleOf).reduce(into: [TVTitle]()) { r, t in if !r.contains(t) { r.append(t) } }
            if which != false { top10(top.filter(\.isShow), "Top 10 series entre tus amigos") }
            if which != true { top10(top.filter { !$0.isShow }, "Top 10 películas entre tus amigos") }
            // Recomendaciones del servidor (me gusta y lo visto); si aún no hay, lo parecido a lo último que vio.
            let recRows = app.recommendations.map { row in
                (row.title, row.titles.compactMap { byKey(($0.type == "show" ? "s:" : "m:") + $0.id) })
            }.filter { $0.1.count >= 3 }
            if !recRows.isEmpty {
                ForEach(recRows, id: \.0) { title, list in posterRow(title, Array(list.prefix(20))) }
            } else if let seen = cont.lazy.compactMap({ titleOf($0.id) }).first {
                posterRow("Porque viste \(seen.name)", Array(all.filter { $0.key != seen.key && $0.genres.contains(where: seen.genres.contains) }.prefix(15)))
            }
            posterRow("Nuevo en TicoVibes", Array(all.sorted { $0.added > $1.added }.prefix(20)), tags: true)
            // «Se va pronto»: lo que el administrador va a quitar, con la fecha de salida. Igual que Android.
            let leaving = lib.leaving.compactMap { l in byKey((l.kind == "show" ? "s:" : "m:") + l.id).map { ($0, l.dateText) } }
            posterRow("Se va pronto", leaving.map { $0.0 }, subtitles: Dictionary(leaving.map { ($0.0.key, $0.1) }, uniquingKeysWith: { a, _ in a }))
            if which == nil {
                let watching = (explore?.watching ?? []).compactMap { w in titleOf(w.id).map { (w.name, $0) } }
                if !watching.isEmpty {
                    Row(title: "Lo que están viendo los demás") {
                        ForEach(watching, id: \.1.key) { n, t in
                            TitleLink(title: t) {
                                PosterCard(item: nil, title: t.name, subtitle: "Lo está viendo \(n)", url: t.poster(app.api))
                            }
                        }
                    }
                }
            }
            ForEach(Array(genres.prefix(6)), id: \.self) { g in genreRow(g, all: all, which: which, partial: lib.isPartial) }
            // Todo el catálogo de la A a la Z (se perdió en el rediseño: antes era «Todas las películas / series»).
            if which != nil {
                Text(which == true ? "Todas las series" : "Todas las películas").font(.title2.weight(.bold)).foregroundStyle(pal.fg)
                    .padding(.horizontal).padding(.top, 6)
                if which == true {
                    NativeCatalogGrid<ShowInfo, Show>(view: "shows", revision: catalogRefresh, legacy: lib.shows, legacyID: { $0.id },
                        remoteCard: { info in
                            NavigationLink(value: CatalogShowRef(info: info)) {
                                PosterCard(item: nil, title: info.name, subtitle: info.year.map(String.init), url: app.api.artURL(info.id), width: 105, badges: info.badges ?? [])
                            }.buttonStyle(.plain)
                        }, legacyCard: { show in
                            NavigationLink(value: show) {
                                PosterCard(item: nil, title: show.name, subtitle: show.year.map(String.init), url: app.api.artURL(show.id), width: 105, badges: show.badges)
                            }.buttonStyle(.plain)
                        })
                } else {
                    NativeCatalogGrid<MediaItem, MediaItem>(view: "movies", revision: catalogRefresh, legacy: lib.movies, legacyID: { $0.id },
                        remoteCard: { movie in movieCatalogCard(movie) }, legacyCard: { movie in movieCatalogCard(movie) })
                }
            }
            }
        }
    }

    private func continueRow(_ cont: [MediaItem]) -> some View {
        let app = AppModel.shared
        return Group {
            if !cont.isEmpty {
                Row(title: "Continuar viendo") {
                    ForEach(cont) { item in
                        Button { app.watching = item } label: {
                            PosterCard(item: item, title: item.showName ?? item.title, subtitle: item.isEpisode ? item.episodeLabel : "Seguir viendo",
                                       url: app.api.artURL(item.id), width: 220, progress: app.fraction(of: item.id), aspect: 16.0 / 9.0)
                        }
                        .contextMenu { Button("Quitar de Continuar viendo", systemImage: "xmark") { app.hideFromContinue(item) } }
                    }
                }
            }
        }
    }

    /// Inicio con las filas en el orden que dejó el administrador en la web; después, Mi lista, Top 10 y géneros.
    @ViewBuilder
    private func ordered(_ rows: [Api.HomeRow], all: [TVTitle], byKey: @escaping (String) -> TVTitle?, titleOf: @escaping (String) -> TVTitle?,
                         cont: [MediaItem], genres: [String]) -> some View {
        let app = AppModel.shared
        let recRows = app.recommendations.map { row in
            (row.title, row.titles.compactMap { byKey(($0.type == "show" ? "s:" : "m:") + $0.id) })
        }.filter { $0.1.count >= 3 }
        let used = Set(rows.filter { $0.kind == "titulos" }.map(\.title) + recRows.map(\.0))
        ForEach(rows, id: \.key) { r in
            switch r.kind {
            case "continuar": continueRow(cont)
            case "titulos": posterRow(r.title, (r.items ?? []).compactMap { byKey(($0.type == "show" ? "s:" : "m:") + $0.id) })
            case "canales": OwnChannelsRow(channels: ownChannels, title: r.title)
            case "escenas": ScenesRow(scenes: sharedScenes, title: r.title)
            case "recomendadas":
                if !recRows.isEmpty {
                    ForEach(recRows, id: \.0) { title, list in posterRow(title, Array(list.prefix(20))) }
                } else if let seen = cont.lazy.compactMap({ titleOf($0.id) }).first {
                    posterRow("Porque viste \(seen.name)", Array(all.filter { $0.key != seen.key && $0.genres.contains(where: seen.genres.contains) }.prefix(15)))
                }
            case "recientes": posterRow("Nuevo en TicoVibes", Array(all.sorted { $0.added > $1.added }.prefix(20)), tags: true)
            default: EmptyView()
            }
        }
        posterRow("Mi lista", app.myList.prefix(60).compactMap(byKey))
        let top = (explore?.topVideo ?? []).compactMap(titleOf).reduce(into: [TVTitle]()) { r, t in if !r.contains(t) { r.append(t) } }
        top10(top.filter(\.isShow), "Top 10 series entre tus amigos")
        top10(top.filter { !$0.isShow }, "Top 10 películas entre tus amigos")
        let watching = (explore?.watching ?? []).compactMap { w in titleOf(w.id).map { (w.name, $0) } }
        if !watching.isEmpty {
            Row(title: "Lo que están viendo los demás") {
                ForEach(watching, id: \.1.key) { n, t in
                    TitleLink(title: t) {
                        PosterCard(item: nil, title: t.name, subtitle: "Lo está viendo \(n)", url: t.poster(app.api))
                    }
                }
            }
        }
        ForEach(Array(genres.prefix(6)).filter { !used.contains($0) }, id: \.self) { g in
            genreRow(g, all: all, which: nil, partial: app.videoLibrary.isPartial)
        }
    }

    @ViewBuilder
    private func genreRow(_ g: String, all: [TVTitle], which: Bool?, partial: Bool) -> some View {
        if partial {
            GenreRow(genre: g, which: which, revision: catalogRefresh) { posterRow(g, $0) }
        } else {
            let list = all.filter { $0.genres.contains(g) }
            if list.count >= 2 { posterRow(g, list) }
        }
    }

    /// Portada: en el iPhone el póster vertical; en el iPad la imagen ancha. Encima, título y botones.
    private func hero(_ t: TVTitle) -> some View {
        let app = AppModel.shared
        let inList = app.myList.contains(t.key)
        let ep: MediaItem? = t.show.flatMap { app.nextEpisode(of: $0) } ?? t.movie
        let resume = ep.map { app.position(of: $0.id) > 15 } ?? false
        let label = t.show?.isSummary == true ? "Ver" : t.isShow ? "\(resume ? "Continuar" : "Ver") \(ep?.episodeLabel ?? "")" : (resume ? "Seguir viendo" : "Reproducir")
        return GeometryReader { g in
            let wide = g.size.width > 600
            ZStack(alignment: wide ? .bottomLeading : .bottom) {
                TitleLink(title: t) {
                    ServerImage(url: wide ? t.wide(app.api) : t.poster(app.api), title: t.name)
                        .frame(width: g.size.width, height: g.size.height).clipped()
                }
                .buttonStyle(.plain)
                HeroTrailer(trailer: TrailerRef(t)).frame(width: g.size.width, height: g.size.height).clipped()
                LinearGradient(colors: [.clear, .black.opacity(0.88)], startPoint: .center, endPoint: .bottom).allowsHitTesting(false)
                VStack(alignment: wide ? .leading : .center, spacing: 4) {
                    Text(t.isShow ? "SERIE" : "PELÍCULA").font(.caption2.weight(.bold)).tracking(1.5).foregroundStyle(.white.opacity(0.8))
                    Text(t.name).font(.title.weight(.black)).foregroundStyle(.white).lineLimit(2).multilineTextAlignment(wide ? .leading : .center)
                    let info = ([ageLabel(t.age)].compactMap { $0 } + t.genres.prefix(3)).joined(separator: " · ")
                    if !info.isEmpty { Text(info).font(.footnote).foregroundStyle(.white.opacity(0.85)) }
                    HStack(spacing: 10) {
                        Button { play(t, ep) } label: { Label(label.trimmingCharacters(in: .whitespaces), systemImage: "play.fill").lineLimit(1) }
                            .buttonStyle(HeroButtonStyle(primary: true))
                        Button { app.toggleMyList(t.key) } label: { Label("Mi lista", systemImage: inList ? "checkmark" : "plus").lineLimit(1) }
                            .buttonStyle(HeroButtonStyle(primary: false))
                        TrailerButton(trailer: TrailerRef(t), hero: true)
                    }
                    .frame(maxWidth: wide ? 480 : .infinity)
                    .padding(.top, 8)
                    if !app.away { RateButtons(id: t.show?.id ?? t.movie!.id, compact: true, tint: .white) }
                }
                .padding(16)
            }
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .aspectRatio(UIDevice.current.userInterfaceIdiom == .pad ? 16.0 / 6.0 : 4.0 / 5.0, contentMode: .fit)
        .padding(.horizontal)
    }

    private func play(_ t: TVTitle, _ ep: MediaItem?) {
        let app = AppModel.shared
        if let ep { app.watching = ep; return }
        guard let show = t.show else { return }
        Task {
            do { try await app.play(show: show) }
            catch is CancellationError {}
            catch { playError = error.localizedDescription }
        }
    }

    private func posterRow(_ title: String, _ list: [TVTitle], tags: Bool = false, subtitles: [String: String] = [:]) -> some View {
        let app = AppModel.shared
        let pal = app.palette
        return Group {
            if !list.isEmpty {
                Row(title: title) {
                    ForEach(list) { t in
                        TitleLink(title: t) {
                            PosterCard(item: t.movie, title: t.name, subtitle: subtitles[t.key] ?? [t.year.map(String.init), t.ratings].compactMap { $0 }.joined(separator: " · "),
                                       url: t.poster(app.api), width: 116,
                                       progress: t.movie.map { app.fraction(of: $0.id) } ?? 0, badges: t.badges)
                                .overlay(alignment: .topLeading) {
                                    if tags {
                                        Text(t.newTag).font(.system(size: 9, weight: .black)).foregroundStyle(pal.onAccent).lineLimit(1)
                                            .frame(width: 116).padding(.vertical, 2).background(pal.accent)
                                    }
                                }
                        }
                    }
                }
            }
        }
    }

    private func top10(_ list: [TVTitle], _ title: String) -> some View {
        let app = AppModel.shared
        let pal = app.palette
        return Group {
            if !list.isEmpty {
                Row(title: title) {
                    ForEach(Array(list.prefix(10).enumerated()), id: \.element.key) { i, t in
                        TitleLink(title: t) {
                            HStack(alignment: .bottom, spacing: -8) {
                                Text("\(i + 1)").font(.system(size: 72, weight: .black)).foregroundStyle(pal.bg)
                                    .shadow(color: pal.muted, radius: 0, x: 1, y: 1).shadow(color: pal.muted, radius: 0, x: -1, y: -1)
                                ServerImage(url: t.poster(app.api), title: t.name)
                                    .frame(width: 100, height: 150).clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func remoteVideoGrid(_ lib: Library, series: Bool, query: String = "", genre: String? = nil) -> some View {
        let app = AppModel.shared
        if series {
            let local = lib.shows.filter { (query.isEmpty || $0.name.localizedStandardContains(query)) && (genre == nil || $0.genres.contains(genre!)) }
            NativeCatalogGrid<ShowInfo, Show>(view: "shows", revision: catalogRefresh, legacy: local, legacyID: { $0.id }, query: query, genre: genre,
                remoteCard: { info in
                    NavigationLink(value: CatalogShowRef(info: info)) {
                        PosterCard(item: nil, title: info.name, subtitle: info.year.map(String.init), url: app.api.artURL(info.id), width: 105, badges: info.badges ?? [])
                    }.buttonStyle(.plain)
                }, legacyCard: { show in
                    NavigationLink(value: show) {
                        PosterCard(item: nil, title: show.name, subtitle: show.year.map(String.init), url: app.api.artURL(show.id), width: 105, badges: show.badges)
                    }.buttonStyle(.plain)
                })
        } else {
            let local = lib.movies.filter { (query.isEmpty || $0.title.localizedStandardContains(query)) && (genre == nil || ($0.genres ?? []).contains(genre!)) }
            NativeCatalogGrid<MediaItem, MediaItem>(view: "movies", revision: catalogRefresh, legacy: local, legacyID: { $0.id }, query: query, genre: genre,
                remoteCard: { movie in movieCatalogCard(movie) }, legacyCard: { movie in movieCatalogCard(movie) })
        }
    }

    private func movieCatalogCard(_ movie: MediaItem) -> some View {
        let app = AppModel.shared
        return NavigationLink(value: movie) {
            PosterCard(item: movie, title: movie.title, subtitle: movie.year.map(String.init), url: app.api.artURL(movie.id), width: 105, badges: movie.badges ?? [])
        }.buttonStyle(.plain)
    }

    private func grid(_ list: [TVTitle]) -> some View {
        let app = AppModel.shared
        return LazyVGrid(columns: [GridItem(.adaptive(minimum: 105), spacing: 14)], spacing: 18) {
            ForEach(list) { t in
                TitleLink(title: t) {
                    PosterCard(item: t.movie, title: t.name, subtitle: t.year.map(String.init), url: t.poster(app.api), width: 105, badges: t.badges)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal)
    }
}

/// Una fila de género cuando el catálogo no está entero en el aparato: pide los 20 más nuevos de ese género al aparecer.
private struct GenreRow<Content: View>: View {
    let genre: String
    let which: Bool?
    let revision: Int
    @ViewBuilder let content: ([TVTitle]) -> Content
    @State private var list: [TVTitle] = []
    private struct Key: Equatable { let genre: String; let which: Bool?; let url: URL?; let token: String; let catalog: UUID; let revision: Int }

    var body: some View {
        let app = AppModel.shared
        // VStack y no Group: con el contenido vacío, .task no corre.
        LazyVStack(spacing: 0) {
            Color.clear.frame(height: 1)
            if list.count >= 2 { content(list) }
        }
        .task(id: Key(genre: genre, which: which, url: app.activeURL, token: app.token, catalog: app.library.catalogIdentity, revision: revision)) {
            guard !app.away, app.activeURL != nil else { return }
            let api = app.api
            var movies: [MediaItem] = [], shows: [ShowInfo] = []
            do {
                if which != true {
                    let page: CatalogPage<MediaItem> = try await api.catalogPage("movies", limit: 20, sort: "recent", genre: genre)
                    movies = page.rows
                }
                if which != false {
                    let page: CatalogPage<ShowInfo> = try await api.catalogPage("shows", limit: 20, sort: "recent", genre: genre)
                    shows = page.rows
                }
            } catch { return } // la fila conserva lo que tenía
            guard !Task.isCancelled, app.api.baseURL == api.baseURL, app.api.token == api.token else { return }
            let all = movies.map { TVTitle(movie: $0, show: nil) } + shows.map { TVTitle(movie: nil, show: Show(summary: $0)) }
            list = Array(all.sorted { $0.added > $1.added }.prefix(20))
        }
    }
}

/// Mi lista resuelve sólo los títulos guardados que no están presentes localmente.
private struct VideoFavoritesGrid: View {
    let library: Library
    let keys: [String]
    private struct Scope: Equatable {
        let url: URL
        let token: String
        let missing: [String]
        let offline: Bool
        let retry: Int
    }
    @State private var loaded: Scope?
    @State private var remote: [String: CatalogVideoTitle] = [:]
    @State private var failure: String?
    @State private var retry = 0

    private func uniqueKeys(_ keys: [String]) -> [String] {
        var seen = Set<String>()
        return keys.filter { seen.insert($0).inserted }
    }

    private func local(_ key: String) -> TVTitle? { library.title(key) }

    var body: some View {
        let app = AppModel.shared
        let client = app.api
        let unique = uniqueKeys(keys)
        let missing = unique.filter { local($0) == nil && ($0.hasPrefix("m:") || $0.hasPrefix("s:")) && $0.count > 2 }
        let scope = Scope(url: client.baseURL, token: client.token, missing: missing,
                          offline: app.away || app.activeURL == nil, retry: retry)
        let available = unique.filter { local($0) != nil || (loaded == scope && remote[$0] != nil) }
        VStack(alignment: .leading, spacing: 12) {
            if available.isEmpty && (missing.isEmpty || scope.offline || loaded == scope) {
                Text(keys.isEmpty ? "Toque “Mi lista” en una película o serie para guardarla aquí." : "No hay títulos guardados disponibles en esta conexión.").foregroundStyle(app.palette.muted).padding(.horizontal)
            }
            if !missing.isEmpty && !scope.offline && loaded != scope {
                ProgressView("Cargando Mi lista…").padding(.horizontal)
            }
            if loaded == scope, let failure {
                Text(failure).foregroundStyle(app.palette.muted).padding(.horizontal)
                Button("Reintentar") { retry += 1 }.padding(.horizontal)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 105), spacing: 14)], spacing: 18) {
                ForEach(available, id: \.self) { key in
                    if let t = local(key) {
                        TitleLink(title: t) {
                            PosterCard(item: t.movie, title: t.name, subtitle: t.year.map(String.init),
                                       url: t.poster(client), width: 105, badges: t.badges)
                        }.buttonStyle(.plain)
                    } else if let title = remote[key], loaded == scope {
                        switch title {
                        case .movie(let movie):
                            NavigationLink(value: movie) {
                                PosterCard(item: movie, title: movie.title, subtitle: movie.year.map(String.init),
                                           url: client.artURL(movie.id), width: 105, badges: movie.badges ?? [])
                            }.buttonStyle(.plain)
                        case .show(let info):
                            NavigationLink(value: CatalogShowRef(info: info)) {
                                PosterCard(item: nil, title: info.name, subtitle: info.year.map(String.init),
                                           url: client.artURL(info.id), width: 105, badges: info.badges ?? [])
                            }.buttonStyle(.plain)
                        }
                    }
                }
            }.padding(.horizontal)
        }
        .task(id: scope) {
            loaded = nil; remote = [:]; failure = nil
            if scope.offline || missing.isEmpty { loaded = scope; return }
            do {
                let rows = try await client.catalogVideoTitles(missing.map { String($0.dropFirst(2)) })
                try Task.checkCancellation()
                guard app.api.baseURL == client.baseURL, app.api.token == client.token, !app.away else { return }
                let allowed = Set(missing)
                remote = Dictionary(rows.filter { allowed.contains($0.key) }.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
            } catch CatalogPageError.legacy {
                // Se conserva únicamente la lista local en un servidor anterior.
            } catch {
                guard !Task.isCancelled, app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                failure = error.localizedDescription
            }
            loaded = scope
        }
    }
}

/// Botones de la portada de TV: rectángulos con esquinas suaves (sin forma de pastilla).
struct HeroButtonStyle: ButtonStyle {
    let primary: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.bold))
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(maxWidth: .infinity)
            .foregroundStyle(primary ? Color.black : Color.white)
            .background(primary ? Color.white : Color.white.opacity(0.22), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

/// Abre el detalle de la película o de la serie.
struct TitleLink<Label: View>: View {
    let title: TVTitle
    @ViewBuilder var label: Label
    var body: some View {
        if let m = title.movie { NavigationLink(value: m) { label } } else if let s = title.show { NavigationLink(value: s) { label } }
    }
}

/// Aviso arriba cuando no se pudo hablar con el server (estaba en la vieja Biblioteca y se perdió en el rediseño).
struct ConnectionBanner: View {
    var body: some View {
        let app = AppModel.shared
        if let error = app.errorMessage {
            Label(error, systemImage: "wifi.exclamationmark")
                .font(.callout).foregroundStyle(app.palette.fg)
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(app.palette.panel, in: RoundedRectangle(cornerRadius: 8))
                .padding(.horizontal)
        }
    }
}

// Una página a la vez: no se acumulan las filas ni se reutiliza un cursor de otra cuenta.
private struct NativeCatalogScope: Hashable {
    let url: URL
    let token: String
    let view: String
    let revision: Int
    let local: Bool
    let query: String
    let genre: String?
    let group: String?
    let mine: Bool
    let atmos: Bool
    let limit: Int
}

private struct NativeCatalogRequest: Hashable {
    let scope: NativeCatalogScope
    var offset = 0
    var snapshot: String? = nil
    var retry = 0
}

struct NativeCatalogGrid<Remote: Decodable & Identifiable, Local>: View {
    let view: String
    let revision: Int
    let legacy: [Local]
    let legacyID: (Local) -> String
    let query: String
    let genre: String?
    let group: String?
    let mine: Bool
    let atmos: Bool
    let allowAway: Bool
    let cardWidth: CGFloat
    let limit: Int
    let showControls: Bool
    let singleColumn: Bool
    let onLegacy: (() -> Void)?
    let pageCard: ((Remote, [Remote]) -> AnyView)?
    let remoteCard: (Remote) -> AnyView
    let legacyCard: (Local) -> AnyView
    @State private var target: NativeCatalogRequest?
    @State private var loaded: NativeCatalogRequest?
    @State private var result: CatalogPage<Remote>?
    @State private var oldServer = false
    @State private var failure: String?

    init<R: View, L: View>(view: String, revision: Int, legacy: [Local], legacyID: @escaping (Local) -> String,
                           query: String = "", genre: String? = nil, group: String? = nil, mine: Bool = false,
                           atmos: Bool = false, allowAway: Bool = false, cardWidth: CGFloat = 105,
                           limit: Int = 60, showControls: Bool = true, singleColumn: Bool = false, onLegacy: (() -> Void)? = nil,
                           pageCard: ((Remote, [Remote]) -> AnyView)? = nil,
                           @ViewBuilder remoteCard: @escaping (Remote) -> R, @ViewBuilder legacyCard: @escaping (Local) -> L) {
        self.view = view; self.revision = revision; self.legacy = legacy; self.legacyID = legacyID
        self.query = query; self.genre = genre; self.group = group; self.mine = mine; self.atmos = atmos
        self.allowAway = allowAway; self.cardWidth = cardWidth
        self.limit = limit; self.showControls = showControls; self.singleColumn = singleColumn
        self.onLegacy = onLegacy; self.pageCard = pageCard
        self.remoteCard = { AnyView(remoteCard($0)) }; self.legacyCard = { AnyView(legacyCard($0)) }
    }

    var body: some View {
        let app = AppModel.shared
        let api = app.api
        let scope = NativeCatalogScope(url: api.baseURL, token: api.token, view: view, revision: revision,
                                       local: (!allowAway && app.away) || app.activeURL == nil, query: query, genre: genre, group: group, mine: mine, atmos: atmos, limit: limit)
        let request = target?.scope == scope ? target! : NativeCatalogRequest(scope: scope)
        let ready = loaded == request
        let local = scope.local || (ready && oldServer)
        let offset = local ? min(request.offset, max(0, (legacy.count - 1) / limit * limit)) : request.offset
        let total = local ? legacy.count : (ready ? result?.page.total ?? 0 : 0)
        VStack(spacing: 12) {
            if !local && !ready {
                ProgressView()
            } else if !local, let failure {
                Text(failure).foregroundStyle(app.palette.muted)
                Button("Reiniciar catálogo") { target = NativeCatalogRequest(scope: scope, retry: request.retry + 1) }
            } else {
                LazyVGrid(columns: [GridItem(singleColumn ? .flexible() : .adaptive(minimum: cardWidth), spacing: 14)], spacing: 18) {
                    if local {
                        ForEach(Array(legacy.dropFirst(offset).prefix(limit).enumerated()), id: \.offset) { _, row in legacyCard(row).id(legacyID(row)) }
                    } else if let result, ready {
                        ForEach(result.rows) { row in
                            if let pageCard { pageCard(row, result.rows) } else { remoteCard(row) }
                        }
                    }
                }
                if total == 0 && showControls { Text("No hay títulos.").foregroundStyle(app.palette.muted) }
                if showControls && total > limit {
                    HStack {
                        Button("Anterior") { target = NativeCatalogRequest(scope: scope, offset: max(0, offset - limit), snapshot: local ? nil : result?.page.snapshot) }.disabled(offset == 0)
                        Spacer()
                        Text("\(offset + 1)–\(min(offset + limit, total)) de \(total)").font(.caption)
                        Spacer()
                        Button("Siguiente") { target = NativeCatalogRequest(scope: scope, offset: offset + limit, snapshot: local ? nil : result?.page.snapshot) }.disabled(offset + limit >= total)
                    }
                }
            }
        }
        .padding(.horizontal)
        .task(id: request) {
            if scope.local { return }
            // El servidor antiguo se detecta una sola vez para esta sesión/revisión.
            if oldServer, loaded?.scope == scope { loaded = request; return }
            result = nil; failure = nil; oldServer = false; loaded = nil
            do {
                if !query.isEmpty { try await Task.sleep(nanoseconds: 250_000_000) }
                let page: CatalogPage<Remote> = try await api.catalogPage(view, offset: request.offset, snapshot: request.snapshot, id: group, limit: limit, q: query, mine: mine, genre: genre, atmos: atmos)
                try Task.checkCancellation()
                result = page; loaded = request
            } catch {
                guard !Task.isCancelled else { return }
                switch error {
                case CatalogPageError.legacy, ApiError.notFound, ApiError.server(400, _):
                    oldServer = true
                    onLegacy?()
                case ApiError.server(409, _) where request.offset > 0:
                    target = NativeCatalogRequest(scope: scope, retry: request.retry + 1)
                    return
                default: failure = error.localizedDescription
                }
                loaded = request
            }
        }
    }
}

struct CatalogShowRef: Hashable { let info: ShowInfo }

/// Abrir una serie pide sólo los episodios de ella, incluyendo los que llegaron después del último refresco.
struct CatalogShowDetail: View {
    let info: ShowInfo
    @State private var show: Show?
    @State private var loadedScope: NativeCatalogScope?
    @State private var failure: String?
    @State private var retry = 0
    var body: some View {
        let app = AppModel.shared
        let api = app.api
        let scope = NativeCatalogScope(url: api.baseURL, token: api.token, view: info.id, revision: retry, local: app.away || app.activeURL == nil, query: "", genre: nil, group: nil, mine: false, atmos: false, limit: 120)
        Group {
            if loadedScope == scope, let show { ShowDetailView(show: show) }
            else if loadedScope == scope, let failure {
                VStack { Text(failure); Button("Reintentar") { retry += 1 } }
            } else { ProgressView() }
        }
        .task(id: scope) {
            show = nil; failure = nil; loadedScope = nil
            if scope.local { show = app.videoLibrary.show(info.id); if show == nil { failure = "Serie no disponible sin conexión." }; loadedScope = scope; return }
            do {
                let episodes = try await api.catalogEpisodes(info.id)
                guard !episodes.isEmpty else { throw ApiError.notFound }
                guard app.api.baseURL == api.baseURL, app.api.token == api.token else { return }
                let full = Show(info: info, episodes: episodes)
                app.library.memory?.remember(show: full)
                show = full
                loadedScope = scope
            } catch {
                guard !Task.isCancelled else { return }
                failure = error.localizedDescription
                loadedScope = scope
            }
        }
    }
}
