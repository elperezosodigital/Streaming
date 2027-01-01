import SwiftUI

// MARK: Biblioteca

/// Las tres bibliotecas. Se abren con enlaces por valor desde la raíz de Biblioteca: con enlaces
/// de vista (NavigationLink { MusicHomeView() }) los enlaces de adentro (Artistas, álbumes...) no hacían nada.
enum LibrarySection: Hashable { case music, movies, shows }

extension View {
    /// Todos los destinos de la pestaña Biblioteca, declarados una sola vez en su raíz.
    func libraryDestinations() -> some View {
        mediaDestinations()
            .navigationDestination(for: LibrarySection.self) { section in
                switch section {
                case .music: MusicHomeView()
                case .movies: MoviesView()
                case .shows: ShowsView()
                }
            }
            .navigationDestination(for: PlaylistRef.self) { PlaylistView(id: $0.id) }
            .navigationDestination(for: Api.Mix.self) { MixView(mix: $0) }
            .navigationDestination(for: MusicList.self) { list in
                let mine = AppModel.shared.myLibrary
                switch list {
                case .playlists: PlaylistsView()
                case .artists: ArtistsView()
                case .albums: AlbumsView(title: "Álbumes", albums: mine.albums, allAlbums: AppModel.shared.library.albums, root: false, mine: true)
                case .songs: SongsView()
                case .atmos: AlbumsView(title: "Dolby Atmos", albums: mine.atmosAlbums, allAlbums: AppModel.shared.library.atmosAlbums, root: false, mine: true)
                case .downloaded: DownloadedSongsView()
                }
            }
    }
}

/// Biblioteca: solo Música, Películas y Series (lista con flechas) y "Agregado recientemente".
struct LibraryView: View {
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let lib = app.library
        let vlib = app.videoLibrary
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let error = app.errorMessage {
                    Label(error, systemImage: "wifi.exclamationmark")
                        .font(.callout).foregroundStyle(pal.fg)
                        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                        .background(pal.panel, in: RoundedRectangle(cornerRadius: 8))
                        .padding(.horizontal).padding(.bottom, 8)
                }
                libraryRow("Música", icon: "music.note", value: .music)
                libraryRow("Películas", icon: "film", value: .movies)
                libraryRow("Series", icon: "tv", value: .shows)

                let recent = recentItems(lib: lib, vlib: vlib)
                if !recent.isEmpty {
                    Text("Agregado recientemente").font(.title2.weight(.bold)).foregroundStyle(pal.fg)
                        .padding(.horizontal).padding(.top, 22).padding(.bottom, 10)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 230), spacing: 16)], spacing: 18) {
                        ForEach(recent, id: \.id) { r in r.view }
                    }
                    .padding(.horizontal)
                }
            }
            .padding(.vertical)
        }
        .refreshable { await app.refresh() }
        .navigationTitle("Biblioteca")
        .profileButton()
        .ticoScreen()
        .libraryDestinations()
    }

    private func libraryRow(_ title: String, icon: String, value: LibrarySection) -> some View {
        let pal = AppModel.shared.palette
        return VStack(spacing: 0) {
            NavigationLink(value: value) {
                HStack(spacing: 14) {
                    Image(systemName: icon).font(.title3).foregroundStyle(pal.accent).frame(width: 30)
                    Text(title).font(.title3).foregroundStyle(pal.fg)
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(pal.muted)
                }
                .padding(.vertical, 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Divider().overlay(pal.panel).padding(.leading, 44)
        }
        .padding(.horizontal)
    }

    private struct Recent { let id: String; let at: Double; let view: AnyView }

    private func recentItems(lib: Library, vlib: Library) -> [Recent] {
        let app = AppModel.shared
        let pal = app.palette
        var out: [Recent] = []
        for a in lib.recentAlbums {
            let at = a.tracks.map { $0.mtime ?? 0 }.max() ?? 0
            out.append(Recent(id: "a" + a.id, at: at, view: AnyView(NavigationLink(value: a) {
                cardLabel(title: a.title, sub: a.artist, url: app.api.artURL(a.cover.id), pal: pal)
            }.buttonStyle(.plain))))
        }
        for m in vlib.recentMovies.prefix(12) {
            out.append(Recent(id: "m" + m.id, at: m.mtime ?? 0, view: AnyView(NavigationLink(value: m) {
                cardLabel(title: m.title, sub: "Película", url: app.api.artURL(m.id), pal: pal)
            }.buttonStyle(.plain))))
        }
        for s in vlib.shows {
            let at = s.episodes.map { $0.mtime ?? 0 }.max() ?? 0
            out.append(Recent(id: "s" + s.id, at: at, view: AnyView(NavigationLink(value: s) {
                cardLabel(title: s.name, sub: "Serie", url: app.api.artURL(s.id), pal: pal)
            }.buttonStyle(.plain))))
        }
        return Array(out.sorted { $0.at > $1.at }.prefix(24))
    }

    private func cardLabel(title: String, sub: String, url: URL, pal: TicoPalette) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ServerImage(url: url, title: title, icon: "music.note")
                .aspectRatio(1, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            Text(title).font(.subheadline).foregroundStyle(pal.fg).lineLimit(1)
            Text(sub).font(.subheadline).foregroundStyle(pal.muted).lineLimit(1)
        }
    }
}

// MARK: Películas y Series

/// Tarjeta ancha de "Destacado".
struct FeaturedCard: View {
    let title: String
    let subtitle: String
    let url: URL
    var body: some View {
        let pal = AppModel.shared.palette
        ZStack(alignment: .bottomLeading) {
            ServerImage(url: url, title: title)
                .aspectRatio(16.0 / 9.0, contentMode: .fill)
                .frame(maxWidth: .infinity)
                .clipped()
            LinearGradient(colors: [.clear, .black.opacity(0.85)], startPoint: .center, endPoint: .bottom)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.title2.weight(.heavy)).foregroundStyle(.white)
                if !subtitle.isEmpty { Text(subtitle).font(.subheadline).foregroundStyle(pal.muted) }
            }
            .padding(14)
        }
        .aspectRatio(16.0 / 9.0, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

/// Destacado del día (cambia una vez al día).
private func pickOfTheDay<T>(_ list: [T]) -> T? {
    guard !list.isEmpty else { return nil }
    return list[Int(Date().timeIntervalSince1970 / 86_400) % list.count]
}

struct MoviesView: View {
    @State private var query = ""
    @State private var identifying = false
    var body: some View {
        let app = AppModel.shared
        let lib = app.videoLibrary
        let movies = lib.movies.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) }
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if query.isEmpty {
                    if let m = pickOfTheDay(lib.movies.filter { $0.backdrop != nil }.isEmpty ? lib.movies : lib.movies.filter { $0.backdrop != nil }) {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionTitle(text: "Destacado")
                            NavigationLink(value: m) {
                                FeaturedCard(title: m.title, subtitle: [m.year.map(String.init), m.genres?.prefix(2).joined(separator: ", ")].compactMap { $0 }.joined(separator: " · "),
                                             url: m.backdrop != nil ? app.api.backdropURL(m.id) : app.api.artURL(m.id))
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(.horizontal)
                    }
                    let cont = app.continueWatching.filter { !$0.isEpisode && lib.item($0.id) != nil }
                    if !cont.isEmpty {
                        Row(title: "Continuar viendo") {
                            ForEach(cont) { item in
                                Button { app.watching = item } label: {
                                    PosterCard(item: item, title: item.title,
                                               subtitle: durationText(item.seconds - app.position(of: item.id)).map { "Quedan \($0)" },
                                               url: app.api.artURL(item.id), width: 220, progress: app.fraction(of: item.id), aspect: 16.0 / 9.0)
                                }
                                .contextMenu { Button("Quitar de Continuar viendo", systemImage: "xmark") { app.hideFromContinue(item) } }
                            }
                        }
                    }
                    if !lib.recentMovies.isEmpty {
                        Row(title: "Agregado recientemente") {
                            ForEach(lib.recentMovies) { m in
                                NavigationLink(value: m) {
                                    PosterCard(item: m, title: m.title, subtitle: m.year.map(String.init), url: app.api.artURL(m.id), progress: app.fraction(of: m.id))
                                }
                            }
                        }
                    }
                    SectionTitle(text: "Todas las películas").padding(.horizontal)
                }
                if movies.isEmpty {
                    Text(query.isEmpty ? "No hay películas." : "Nada coincide con “\(query)”.").foregroundStyle(AppModel.shared.palette.muted).padding(.horizontal)
                    if !query.isEmpty {
                        Button { identifying = true } label: {
                            Label("Pedir “\(query)”", systemImage: "magnifyingglass")
                        }
                        .foregroundStyle(AppModel.shared.palette.accent).padding(.horizontal)
                    }
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 105), spacing: 14)], spacing: 18) {
                    ForEach(movies) { m in
                        NavigationLink(value: m) {
                            PosterCard(item: m, title: m.title, subtitle: m.year.map(String.init), url: app.api.artURL(m.id),
                                       width: 105, progress: app.fraction(of: m.id))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal)
            }
            .padding(.vertical)
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar películas")
        .refreshable { await app.refresh() }
        .hidesMiniPlayerAtBottom()
        .navigationTitle("Películas")
        .sheet(isPresented: $identifying) { IdentifySheet(type: "pelicula", query: query) }
        .profileButton()
        .ticoScreen()
    }
}

struct ShowsView: View {
    @State private var query = ""
    @State private var identifying = false
    var body: some View {
        let app = AppModel.shared
        let lib = app.videoLibrary
        let shows = lib.shows.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if query.isEmpty {
                    if let s = pickOfTheDay(lib.shows) {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionTitle(text: "Destacado")
                            NavigationLink(value: s) {
                                FeaturedCard(title: s.name, subtitle: [s.year.map(String.init), s.genres.prefix(2).joined(separator: ", ")].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "),
                                             url: app.api.backdropURL(s.id))
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(.horizontal)
                    }
                    let cont = app.continueWatching.filter { $0.isEpisode && lib.item($0.id) != nil }
                    if !cont.isEmpty {
                        Row(title: "Continuar viendo") {
                            ForEach(cont) { item in
                                Button { app.watching = item } label: {
                                    PosterCard(item: item, title: item.showName ?? item.title, subtitle: item.episodeLabel,
                                               url: app.api.artURL(item.id), width: 220, progress: app.fraction(of: item.id), aspect: 16.0 / 9.0)
                                }
                                .contextMenu { Button("Quitar de Continuar viendo", systemImage: "xmark") { app.hideFromContinue(item) } }
                            }
                        }
                    }
                    let recent = Array(lib.shows.sorted { ($0.episodes.map { $0.mtime ?? 0 }.max() ?? 0) > ($1.episodes.map { $0.mtime ?? 0 }.max() ?? 0) }.prefix(20))
                    if !recent.isEmpty {
                        Row(title: "Agregado recientemente") {
                            ForEach(recent) { s in
                                NavigationLink(value: s) { PosterCard(item: nil, title: s.name, subtitle: s.year.map(String.init), url: app.api.artURL(s.id)) }
                            }
                        }
                    }
                    SectionTitle(text: "Todas las series").padding(.horizontal)
                }
                if shows.isEmpty {
                    Text(query.isEmpty ? "No hay series." : "Nada coincide con “\(query)”.").foregroundStyle(AppModel.shared.palette.muted).padding(.horizontal)
                    if !query.isEmpty {
                        Button { identifying = true } label: {
                            Label("Pedir “\(query)”", systemImage: "magnifyingglass")
                        }
                        .foregroundStyle(AppModel.shared.palette.accent).padding(.horizontal)
                    }
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 105), spacing: 14)], spacing: 18) {
                    ForEach(shows) { s in
                        NavigationLink(value: s) {
                            PosterCard(item: nil, title: s.name, subtitle: s.year.map(String.init), url: app.api.artURL(s.id), width: 105)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal)
            }
            .padding(.vertical)
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar series")
        .refreshable { await app.refresh() }
        .hidesMiniPlayerAtBottom()
        .navigationTitle("Series")
        .sheet(isPresented: $identifying) { IdentifySheet(type: "serie", query: query) }
        .profileButton()
        .ticoScreen()
    }
}

// MARK: Explorar

/// Lo que era Explorar (invita a salir de la rutina: lo nuevo, lo que escucha la familia, lo más escuchado,
/// los Top 100 y géneros por descubrir). Desde 2026-12-12 va dentro de Música, debajo de la lista; con
/// musicOnly no muestra películas ni series (esas están en la pestaña TV). Igual que Android (ExploreTab).
struct ExploreSections: View {
    var musicOnly = false
    @State private var data: Api.Explore?
    @State private var failed = false
    @State private var resolved: [String: MediaItem] = [:]
    @State private var loadedScope: String?
    @State private var detailError: String?
    @State private var retry = 0

    private struct ExploreAlbum: Identifiable {
        let id: String
        let local: Album?
        let remote: MusicCatalogRow?
    }

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let lib = app.library
        let vlib = app.videoLibrary
        let client = app.api
        let scope = "\(client.baseURL)|\(client.token)|\(musicOnly)|\(retry)"
        let current = loadedScope == scope ? data : nil
        let item: (String) -> MediaItem? = { id in
            (loadedScope == scope ? resolved[id] : nil) ?? lib.item(id) ?? vlib.item(id)
        }
        let videoItem: (String) -> MediaItem? = { id in
            if app.away || app.activeURL == nil { return vlib.item(id) }
            return item(id)
        }
        let albums: ([String]) -> [ExploreAlbum] = { ids in
            var seen = Set<String>()
            return ids.compactMap { id in
                guard let song = item(id), song.isAudio else { return nil }
                if let group = song.catalogAlbum {
                    guard seen.insert(song.webAlbumKey).inserted else { return nil }
                    return ExploreAlbum(id: group.id, local: nil, remote: group)
                }
                guard let album = lib.album(song.albumKey), seen.insert(song.webAlbumKey).inserted else { return nil }
                return ExploreAlbum(id: album.id, local: album, remote: nil)
            }
        }
        let surprise: [MediaItem] = (current?.surprise ?? []).compactMap(item).filter { $0.isAudio && !app.mySongs.contains($0.id) }
            VStack(alignment: .leading, spacing: 24) {
                NavigationLink { ResumenView() } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "sparkles").font(.title2).foregroundStyle(pal.accent)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Tu \(String(Calendar.current.component(.year, from: Date()))) en TicoVibes").font(.headline).foregroundStyle(pal.fg)
                            Text("Tus canciones, artistas y momentos del año").font(.subheadline).foregroundStyle(pal.muted)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").foregroundStyle(pal.muted)
                    }
                    .padding(14)
                    .background(pal.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .padding(.horizontal)
                if !surprise.isEmpty {
                    let artists = surprise.map(\.artistName).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Sal de tu rutina").font(.caption).foregroundStyle(pal.muted)
                            Text("Música nueva para usted").font(.headline).foregroundStyle(pal.fg)
                            Text("Lo que no está en su biblioteca, parecido a lo que escucha: \(artists.prefix(3).joined(separator: ", "))\(artists.count > 3 ? " y más" : "")")
                                .font(.subheadline).foregroundStyle(pal.muted).lineLimit(2)
                        }
                        Spacer()
                        Button { AudioPlayer.shared.play(surprise) } label: { Text("Sorpréndeme").font(.subheadline.weight(.semibold)) }
                            .buttonStyle(TicoButtonStyle(palette: pal))
                    }
                    .padding(14)
                    .background(LinearGradient(colors: [pal.panel, pal.accent.opacity(0.35)], startPoint: .leading, endPoint: .trailing),
                                in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .padding(.horizontal)
                }
                MixesRow()
                if let d = current {
                    if let detailError {
                        Text(detailError).font(.caption).foregroundStyle(pal.muted).padding(.horizontal)
                        Button("Reintentar") { retry += 1 }.padding(.horizontal)
                    }
                    let newest = d.newest.compactMap(item)
                    let newAlbums = albums(newest.filter { $0.isAudio }.map(\.id))
                    let newVideos = musicOnly ? [] : uniqueVideos(d.newest.compactMap(videoItem).filter { $0.isVideo })
                    if !newAlbums.isEmpty || !newVideos.isEmpty {
                        Row(title: "Lo nuevo en TicoVibes") {
                            ForEach(newAlbums.prefix(20)) { albumCard($0) }
                            ForEach(newVideos.prefix(20)) { videoCard($0, sub: nil) }
                        }
                    }
                    // Los Top 100 van justo después de lo nuevo.
                    ChartRows(charts: d.charts ?? [])
                    ForEach(d.family, id: \.self) { f in
                        let list = albums(f.songs)
                        if !list.isEmpty { Row(title: "Lo que escucha \(f.name)") { ForEach(list.prefix(20)) { albumCard($0) } } }
                    }
                    let top = albums(d.topMusic)
                    if !top.isEmpty { Row(title: "Lo más escuchado por ti y tus amigos") { ForEach(top) { albumCard($0) } } }
                    let topV = musicOnly ? [] : uniqueVideos(d.topVideo.compactMap(videoItem))
                    if !topV.isEmpty { Row(title: "Lo más visto por ti y tus amigos") { ForEach(topV) { videoCard($0, sub: nil) } } }
                    let watching: [(Api.Explore.Watching, MediaItem)] = musicOnly ? [] : d.watching.compactMap { w in videoItem(w.id).map { (w, $0) } }
                    if !watching.isEmpty {
                        Row(title: "Lo que están viendo los demás") {
                            ForEach(watching, id: \.0) { w, v in videoCard(v, sub: "Lo está viendo \(w.name)") }
                        }
                    }
                    if !d.genres.isEmpty {
                        Row(title: "Géneros por descubrir") {
                            ForEach(d.genres, id: \.self) { g in
                                if let a = lib.albums.first(where: { $0.tracks.contains { ($0.genres ?? []).contains(g) } }) {
                                    NavigationLink(value: a) { genreTile(g) }
                                } else if lib.isPartial {
                                    NavigationLink { GenreSongsView(genre: g) } label: { genreTile(g) }
                                } else {
                                    genreTile(g)
                                }
                            }
                        }
                    }
                } else if loadedScope == scope && failed {
                    Text("No se pudo cargar Explorar.").foregroundStyle(pal.muted).padding()
                    Button("Reintentar") { retry += 1 }.padding(.horizontal)
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                }
            }
            .padding(.bottom)
            .task(id: scope) { await load(using: client, scope: scope) }
    }

    private func load(using client: Api, scope: String) async {
        let app = AppModel.shared
        loadedScope = nil; data = nil; resolved = [:]; failed = false; detailError = nil
        do {
            let d = try await client.explore()
            try Task.checkCancellation()
            guard app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
            var wanted = d.newest + d.topMusic + d.family.flatMap(\.songs) + (d.surprise ?? [])
            if !musicOnly && !app.away { wanted += d.topVideo + d.watching.map(\.id) }
            var seen = Set<String>()
            let missing = wanted.filter { seen.insert($0).inserted && app.library.item($0) == nil }
            if !missing.isEmpty {
                do {
                    let rows = try await client.catalogDetails(missing)
                    try Task.checkCancellation()
                    guard app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                    resolved = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                } catch CatalogPageError.legacy {
                    // Servidor anterior: usar únicamente la copia local disponible.
                } catch {
                    guard !Task.isCancelled, app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                    detailError = error.localizedDescription
                }
            }
            data = d
        } catch {
            guard !Task.isCancelled, app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
            failed = true
        }
        loadedScope = scope
    }

    private func uniqueVideos(_ list: [MediaItem]) -> [MediaItem] {
        var seen = Set<String>()
        return list.filter { seen.insert($0.showId ?? $0.id).inserted }
    }

    @ViewBuilder
    private func albumCard(_ entry: ExploreAlbum) -> some View {
        let app = AppModel.shared
        if let group = entry.remote {
            NavigationLink(destination: MusicCatalogAlbumView(row: group)) {
                PosterCard(item: nil, title: group.label, subtitle: group.artist, url: app.api.artURL(group.coverId), width: 140, aspect: 1)
            }
        } else if let a = entry.local {
            NavigationLink(value: a) {
                PosterCard(item: nil, title: a.title, subtitle: a.artist, url: app.api.artURL(a.cover.id), width: 140, aspect: 1)
            }
        }
    }

    @ViewBuilder
    private func videoCard(_ v: MediaItem, sub: String?) -> some View {
        let app = AppModel.shared
        if let sid = v.showId, let show = app.videoLibrary.show(sid) {
            NavigationLink(value: show) { PosterCard(item: nil, title: show.name, subtitle: sub ?? "Serie", url: app.api.artURL(show.id)) }
        } else {
            NavigationLink(value: v) { PosterCard(item: v, title: v.title, subtitle: sub ?? v.year.map(String.init), url: app.api.artURL(v.id)) }
        }
    }

    private func genreTile(_ g: String) -> some View {
        let pal = AppModel.shared.palette
        return Text(g).font(.headline).foregroundStyle(.white)
            .frame(width: 150, height: 76, alignment: .bottomLeading)
            .padding(10)
            .background(LinearGradient(colors: [pal.accent, pal.panel], startPoint: .topLeading, endPoint: .bottomTrailing),
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

/// Canciones de un género, por páginas.
struct GenreSongsView: View {
    let genre: String
    var body: some View {
        ScrollView {
            NativeCatalogGrid<MediaItem, MediaItem>(view: "music", revision: 0, legacy: [], legacyID: { $0.id }, genre: genre,
                allowAway: true, singleColumn: true,
                pageCard: { song, page in
                    AnyView(Button { AudioPlayer.shared.play(page, startAt: page.firstIndex(where: { $0.id == song.id }) ?? 0) } label: {
                        SongRow(song: song, showArt: true)
                    }.buttonStyle(.plain).contextMenu { queueMenu(song) })
                }, remoteCard: { SongRow(song: $0, showArt: true) }, legacyCard: { SongRow(song: $0, showArt: true) })
                .padding(.vertical)
        }
        .navigationTitle(genre)
        .ticoScreen()
    }
}
