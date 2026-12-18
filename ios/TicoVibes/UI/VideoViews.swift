import SwiftUI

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

/// «Mi lista» en el detalle de una película o serie (se ve en TV → Mi lista). Igual que Android.
struct MyListButton: View {
    let key: String
    var body: some View {
        let app = AppModel.shared
        let on = app.myList.contains(key)
        Button { app.toggleMyList(key) } label: { Label(on ? "En Mi lista" : "Mi lista", systemImage: on ? "checkmark" : "plus") }
            .buttonStyle(TicoButtonStyle(palette: app.palette, filled: false))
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
                    Text([item.year.map(String.init), ageLabel(item.age), durationText(item.seconds), item.resolutionLabel,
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
                    MyListButton(key: "m:" + item.id)
                    TrailerButton(trailer: TrailerRef(movie: item))
                    if !app.away { RateButtons(id: item.id) }
                    if !app.away { ReportButton(id: item.id, title: item.title) }
                    if let plot = item.plot { Text(plot).foregroundStyle(pal.fg.opacity(0.9)) }
                    if let c = item.cast, !c.isEmpty { Text("Con \(c.prefix(4).joined(separator: ", "))").font(.caption).foregroundStyle(pal.muted) }
                    if let d = item.director { Text("Dirigida por \(d)").font(.caption).foregroundStyle(pal.muted) }
                }
                .padding(.horizontal)
                MoreLikeThis(id: item.id) // IaViews.swift
            }
        }
        .ignoresSafeArea(edges: .top)
        .ticoScreen()
    }
}

// MARK: Series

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
                        Text([show.year.map(String.init), ageLabel(show.age), "\(show.episodes.count) episodios"].compactMap { $0 }.joined(separator: " · "))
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
                MyListButton(key: "s:" + show.id)
                TrailerButton(trailer: TrailerRef(show: show))
                if !app.away { RateButtons(id: show.id) }
                if !app.away { ReportButton(id: show.id, title: show.name) }
                if let plot = show.plot { Text(plot).foregroundStyle(pal.fg.opacity(0.9)).font(.callout) }
                if !show.cast.isEmpty { Text("Con \(show.cast.prefix(4).joined(separator: ", "))").font(.caption).foregroundStyle(pal.muted) }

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
                MoreLikeThis(id: show.id).padding(.horizontal, -16) // IaViews.swift (la fila trae su propio margen)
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
