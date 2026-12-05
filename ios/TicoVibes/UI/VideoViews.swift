import SwiftUI

// MARK: Inicio

struct HomeView: View {
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let lib = app.library
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                if let error = app.errorMessage {
                    Label(error, systemImage: "wifi.exclamationmark")
                        .font(.callout).foregroundStyle(pal.fg)
                        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                        .background(pal.panel, in: RoundedRectangle(cornerRadius: 8))
                }
                if app.away && app.errorMessage == nil {
                    Label("Fuera de casa: solo música. Las películas y series se ven en casa.", systemImage: "music.note")
                        .font(.callout).foregroundStyle(pal.fg)
                        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                        .background(pal.panel, in: RoundedRectangle(cornerRadius: 8))
                }
                if lib.items.isEmpty && !app.loading {
                    Text("Todavía no hay nada en tu biblioteca. Agrega carpetas desde el panel de Bibliotecas en la PC.")
                        .foregroundStyle(pal.muted)
                }

                let cont = app.continueWatching
                if !cont.isEmpty {
                    Row(title: "Continuar viendo") {
                        ForEach(cont) { item in
                            Button { app.watching = item } label: {
                                PosterCard(item: item, title: item.showName ?? item.title,
                                           subtitle: item.isEpisode ? item.episodeLabel : durationText(item.seconds - app.position(of: item.id)).map { "Quedan \($0)" },
                                           url: app.api.artURL(item.id), width: 220, progress: app.fraction(of: item.id), aspect: 16.0 / 9.0)
                            }
                        }
                    }
                }
                let downloaded = DownloadManager.shared.done.map(\.item).filter { $0.isVideo }
                if !downloaded.isEmpty {
                    Row(title: "Descargado") {
                        ForEach(downloaded) { item in
                            Button { app.watching = item } label: {
                                PosterCard(item: item, title: item.showName ?? item.title,
                                           subtitle: item.isEpisode ? item.episodeLabel : item.year.map(String.init),
                                           url: app.api.artURL(item.id), progress: app.fraction(of: item.id))
                            }
                        }
                    }
                }
                if !lib.recentMovies.isEmpty {
                    Row(title: "Películas recientes") {
                        ForEach(lib.recentMovies) { m in
                            NavigationLink(value: m) {
                                PosterCard(item: m, title: m.title, subtitle: m.year.map(String.init), url: app.api.artURL(m.id),
                                           progress: app.fraction(of: m.id))
                            }
                        }
                    }
                }
                if !lib.shows.isEmpty {
                    Row(title: "Series") {
                        ForEach(lib.shows) { s in
                            NavigationLink(value: s) {
                                PosterCard(item: nil, title: s.name, subtitle: "\(s.seasons.count) temporada\(s.seasons.count == 1 ? "" : "s")",
                                           url: app.api.artURL(s.id))
                            }
                        }
                    }
                }
                if !lib.recentAlbums.isEmpty {
                    Row(title: "Música agregada") {
                        ForEach(lib.recentAlbums) { a in
                            NavigationLink(value: a) {
                                PosterCard(item: nil, title: a.title, subtitle: a.artist, url: app.api.artURL(a.cover.id), width: 140, aspect: 1)
                            }
                        }
                    }
                }
            }
            .padding(.vertical)
        }
        .refreshable { await app.refresh() }
        .navigationTitle("TicoVibes")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if app.loading { ProgressView().tint(pal.fg) }
            }
        }
        .ticoScreen()
        .mediaDestinations()
    }
}

/// Fila horizontal con título.
struct Row<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(text: title).padding(.horizontal)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 14) { content }.padding(.horizontal)
            }
            .buttonStyle(.plain)
        }
    }
}

extension View {
    /// Destinos de navegación compartidos por todas las pestañas.
    func mediaDestinations() -> some View {
        navigationDestination(for: MediaItem.self) { MovieDetailView(item: $0) }
            .navigationDestination(for: Show.self) { ShowDetailView(show: $0) }
            .navigationDestination(for: Album.self) { AlbumView(album: $0) }
            .navigationDestination(for: ArtistRef.self) { ArtistView(name: $0.name) }
    }
}

struct ArtistRef: Hashable { let name: String }

// MARK: Películas

struct MoviesView: View {
    @State private var query = ""
    var body: some View {
        let app = AppModel.shared
        let movies = app.library.movies.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) }
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 105), spacing: 14)], spacing: 18) {
                ForEach(movies) { m in
                    NavigationLink(value: m) {
                        PosterCard(item: m, title: m.title, subtitle: m.year.map(String.init), url: app.api.artURL(m.id),
                                   width: 105, progress: app.fraction(of: m.id))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding()
        }
        .searchable(text: $query, prompt: "Buscar películas")
        .refreshable { await app.refresh() }
        .navigationTitle("Películas")
        .ticoScreen()
        .mediaDestinations()
    }
}

struct MovieDetailView: View {
    let item: MediaItem
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let resume = app.position(of: item.id)
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                ZStack(alignment: .bottomLeading) {
                    ServerImage(url: item.backdrop != nil ? app.api.backdropURL(item.id) : app.api.artURL(item.id), title: item.title)
                        .frame(height: 230).frame(maxWidth: .infinity).clipped()
                    LinearGradient(colors: [.clear, pal.bg], startPoint: .center, endPoint: .bottom)
                }
                .frame(height: 230)

                VStack(alignment: .leading, spacing: 14) {
                    Text(item.title).font(.title.weight(.bold)).foregroundStyle(pal.fg)
                    Text([item.year.map(String.init), durationText(item.seconds), item.resolutionLabel,
                          item.rating.map { String(format: "★ %.1f", $0) }].compactMap { $0 }.joined(separator: " · "))
                        .font(.subheadline).foregroundStyle(pal.muted)
                    if let g = item.genres, !g.isEmpty { Text(g.joined(separator: ", ")).font(.caption).foregroundStyle(pal.muted) }

                    Button { app.watching = item } label: {
                        Label(resume > 15 ? "Seguir desde \(formatTime(resume))" : "Reproducir", systemImage: "play.fill")
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal))
                    if resume > 15 {
                        Button {
                            app.saveProgress(item, seconds: 0, duration: max(item.seconds, 1))
                            app.watching = item
                        } label: { Label("Desde el principio", systemImage: "arrow.counterclockwise") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    }
                    DownloadButton(item: item)
                    if let plot = item.plot { Text(plot).foregroundStyle(pal.fg.opacity(0.9)) }
                }
                .padding(.horizontal)
            }
        }
        .ignoresSafeArea(edges: .top)
        .ticoScreen()
    }
}

// MARK: Series

struct ShowsView: View {
    @State private var query = ""
    var body: some View {
        let app = AppModel.shared
        let shows = app.library.shows.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 105), spacing: 14)], spacing: 18) {
                ForEach(shows) { s in
                    NavigationLink(value: s) {
                        PosterCard(item: nil, title: s.name, subtitle: s.year.map(String.init), url: app.api.artURL(s.id), width: 105)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding()
        }
        .searchable(text: $query, prompt: "Buscar series")
        .refreshable { await app.refresh() }
        .navigationTitle("Series")
        .ticoScreen()
        .mediaDestinations()
    }
}

struct ShowDetailView: View {
    let show: Show
    @State private var season: Int?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let current = season ?? app.nextEpisode(of: show)?.season ?? show.seasons.first ?? 0
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top, spacing: 14) {
                    ServerImage(url: app.api.artURL(show.id), title: show.name)
                        .frame(width: 120, height: 180)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 6) {
                        Text(show.name).font(.title2.weight(.bold)).foregroundStyle(pal.fg)
                        Text([show.year.map(String.init), "\(show.episodes.count) episodios"].compactMap { $0 }.joined(separator: " · "))
                            .font(.subheadline).foregroundStyle(pal.muted)
                        if !show.genres.isEmpty { Text(show.genres.joined(separator: ", ")).font(.caption).foregroundStyle(pal.muted) }
                    }
                }
                if let next = app.nextEpisode(of: show) {
                    let resume = app.position(of: next.id)
                    Button { app.watching = next } label: {
                        Label(resume > 15 ? "Seguir \(next.episodeLabel)" : "Ver \(next.episodeLabel)", systemImage: "play.fill")
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal))
                }
                if let plot = show.plot { Text(plot).foregroundStyle(pal.fg.opacity(0.9)).font(.callout) }

                if show.seasons.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 20) {
                            ForEach(show.seasons, id: \.self) { s in
                                Button { season = s } label: {
                                    VStack(spacing: 6) {
                                        Text(s == 0 ? "Especiales" : "Temporada \(s)")
                                            .font(.headline)
                                            .foregroundStyle(s == current ? pal.fg : pal.muted)
                                        Rectangle().fill(s == current ? pal.accent : .clear).frame(height: 3)
                                    }
                                    .fixedSize()
                                }
                            }
                        }
                    }
                }

                HStack {
                    Text("\(show.episodes(in: current).count) episodios").font(.subheadline).foregroundStyle(pal.muted)
                    Spacer()
                    Text("Descargar temporada").font(.subheadline).foregroundStyle(pal.muted)
                    DownloadAllButton(items: show.episodes(in: current), asksQuality: true)
                }
                LazyVStack(spacing: 14) {
                    ForEach(show.episodes(in: current)) { ep in
                        Button { app.watching = ep } label: { EpisodeRow(episode: ep) }.buttonStyle(.plain)
                            .contextMenu { downloadMenu(ep) }
                    }
                }
            }
            .padding()
        }
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
    }
}

struct EpisodeRow: View {
    let episode: MediaItem
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        HStack(alignment: .top, spacing: 12) {
            ServerImage(url: app.api.artURL(episode.id), title: episode.episodeLabel, icon: "play.rectangle")
                .frame(width: 140, height: 79)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(alignment: .bottom) {
                    let f = app.fraction(of: episode.id)
                    if f > 0 {
                        GeometryReader { g in
                            Rectangle().fill(pal.accent).frame(width: g.size.width * f, height: 3)
                        }.frame(height: 3)
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if app.isWatched(episode.id) {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(pal.accent).padding(4)
                    }
                }
            VStack(alignment: .leading, spacing: 4) {
                Text("\(episode.episode.map { "\($0). " } ?? "")\(episode.title)")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(2)
                if let d = durationText(episode.seconds) { Text(d).font(.caption).foregroundStyle(pal.muted) }
                if let plot = episode.plot { Text(plot).font(.caption).foregroundStyle(pal.muted).lineLimit(2) }
            }
            Spacer(minLength: 0)
            DownloadIcon(item: episode)
        }
    }
}
