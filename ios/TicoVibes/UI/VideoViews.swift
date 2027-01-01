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
            .navigationDestination(for: Show.self) { ShowScreen(show: $0) }
            .navigationDestination(for: CatalogShowRef.self) { CatalogShowDetail(info: $0.info) }
            .navigationDestination(for: Album.self) { AlbumView(album: $0) }
            .navigationDestination(for: ArtistRef.self) { ArtistView(name: $0.name) }
    }
}

/// Una serie conocida solo por su resumen pide sus episodios al abrirse.
struct ShowScreen: View {
    let show: Show
    var body: some View {
        if show.isSummary, let info = show.summary { CatalogShowDetail(info: info) } else { ShowDetailView(show: show) }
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
                          ratingsText(item.rating, item.familia)].compactMap { $0 }.joined(separator: " · "))
                        .font(.subheadline).foregroundStyle(pal.muted)
                    BadgeStrip(badges: item.badges ?? [], short: false)
                    if let g = item.genres, !g.isEmpty { Text(g.joined(separator: ", ")).font(.caption).foregroundStyle(pal.muted) }
                    MovieVersionPicker(item: item)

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
                    if resume > 15, app.continueWatching.contains(where: { $0.id == item.id }) {
                        Button { app.hideFromContinue(item) } label: { Label("Quitar de Continuar viendo", systemImage: "xmark") }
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
                    ExtrasSection(extras: item.extras ?? [])
                    SagaSection(item: item)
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
                        Text([show.year.map(String.init), ageLabel(show.age), ratingsText(show.rating, show.familia), "\(show.episodes.count) episodios"].compactMap { $0 }.joined(separator: " · "))
                            .font(.subheadline).foregroundStyle(pal.muted)
                        BadgeStrip(badges: show.badges, short: false)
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
                EpisodeVersionPicker(episodes: show.episodes)
                if app.continueWatching.contains(where: { $0.showId == show.id }), let next = app.nextEpisode(of: show) {
                    Button { app.hideFromContinue(next) } label: { Label("Quitar de Continuar viendo", systemImage: "xmark") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                }
                MyListButton(key: "s:" + show.id)
                TrailerButton(trailer: TrailerRef(show: show))
                if !app.away { RateButtons(id: show.id) }
                if !app.away { ReportButton(id: show.id, title: show.name) }
                if !app.away { IaResumenButton(show: show) }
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
                ExtrasSection(extras: show.extras)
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

// MARK: Versiones, extras y sagas (igual que en la web y Android)

/// Selector de versión de una película (4K, doblada, edición del director…). Botones rectangulares, la elegida llena.
struct MovieVersionPicker: View {
    let item: MediaItem
    @State private var chosen: String?
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        if let vs = item.versions, vs.count > 1 {
            let cur = chosen ?? app.preferredVersion(item).id
            VStack(alignment: .leading, spacing: 6) {
                Text("Versión").font(.caption).foregroundStyle(pal.muted)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(vs, id: \.id) { v in
                            Button {
                                chosen = v.id
                                app.setVersionPref(app.versionKey(item), v.versionLabel)
                            } label: {
                                Text([v.versionLabel ?? "Original", v.size.map { formatBytes($0) }].compactMap { $0 }.joined(separator: " · "))
                                    .fixedSize()
                            }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: v.id == cur))
                        }
                    }
                }
            }
        }
    }
}

/// Selector de versión de una serie: vale para todos los episodios que la tengan.
struct EpisodeVersionPicker: View {
    let episodes: [MediaItem]
    @State private var chosen: String??
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let labels = episodes.flatMap { ($0.versions ?? []).compactMap(\.versionLabel) }.reduce(into: [String]()) { r, l in if !r.contains(l) { r.append(l) } }
        if labels.count > 1, let first = episodes.first {
            let key = app.versionKey(first)
            let cur: String? = chosen ?? app.versionPref(key)
            VStack(alignment: .leading, spacing: 6) {
                Text("Versión de los episodios").font(.caption).foregroundStyle(pal.muted)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach([String?.none] + labels.map { Optional($0) }, id: \.self) { l in
                            Button {
                                chosen = .some(l)
                                app.setVersionPref(key, l)
                            } label: { Text(l ?? "La mejor que haya").fixedSize() }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: l == cur))
                        }
                    }
                }
            }
        }
    }
}

private func formatBytes(_ b: Double) -> String {
    b >= 1e9 ? String(format: "%.1f GB", b / 1e9).replacingOccurrences(of: ".", with: ",") : "\(max(1, Int(b / 1e6))) MB"
}

/// Extras de la ficha: escenas eliminadas, detrás de cámaras, entrevistas, cortos.
struct ExtrasSection: View {
    let extras: [MediaItem]
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        if !extras.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("Extras").font(.headline).foregroundStyle(pal.fg)
                ForEach(extras) { x in
                    Button { app.watching = x } label: {
                        HStack(spacing: 12) {
                            ServerImage(url: app.api.artURL(x.id), title: x.title, icon: "play.rectangle")
                                .frame(width: 120, height: 68).clipShape(RoundedRectangle(cornerRadius: 6))
                            VStack(alignment: .leading, spacing: 3) {
                                Text(x.title).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(2)
                                Text([x.extraType, durationText(x.seconds)].compactMap { $0 }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(pal.muted)
                            }
                            Spacer(minLength: 0)
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.top, 6)
        }
    }
}

/// La saga de una película (colección de TMDB): las que hay y las que faltan, con botón para pedirlas.
struct SagaSection: View {
    let item: MediaItem
    @State private var saga: Api.Saga?
    @State private var asked: [Int: String] = [:]
    @State private var message: String?
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        // ZStack y no Group: con el Group vacío, .task no corre y la colección nunca aparece.
        ZStack(alignment: .topLeading) {
            if let sg = saga {
                VStack(alignment: .leading, spacing: 10) {
                    Text("\(sg.name) · tienes \(sg.items.count) de \(sg.total)").font(.headline).foregroundStyle(pal.fg)
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(alignment: .top, spacing: 12) {
                            ForEach(sg.items.compactMap { app.library.item($0) }, id: \.id) { m in
                                NavigationLink(value: m) {
                                    PosterCard(item: m, title: m.title, subtitle: m.year.map(String.init), url: app.api.artURL(m.id), width: 105)
                                }
                                .buttonStyle(.plain)
                            }
                            ForEach(sg.missing) { x in
                                VStack(alignment: .leading, spacing: 5) {
                                    ServerImage(url: x.image.flatMap(URL.init(string:)), title: x.title)
                                        .frame(width: 105, height: 157).clipShape(RoundedRectangle(cornerRadius: 8))
                                        .overlay(alignment: .topLeading) {
                                            Text("TE FALTA").font(.system(size: 10, weight: .black)).foregroundStyle(.white)
                                                .padding(.horizontal, 5).padding(.vertical, 1)
                                                .background(.black.opacity(0.75), in: RoundedRectangle(cornerRadius: 3)).padding(5)
                                        }
                                    Text(x.title).font(.subheadline.weight(.medium)).lineLimit(2).foregroundStyle(pal.fg)
                                    if let st = asked[x.tmdbId] ?? x.request?.status {
                                        Text(st == "agregado" ? "Ya está agregada" : "Pedida").font(.caption).foregroundStyle(pal.accent)
                                    } else {
                                        Button("Pedir") { pedir(x, sg) }
                                            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                                    }
                                }
                                .frame(width: 105)
                            }
                        }
                    }
                    if let message { Text(message).font(.caption).foregroundStyle(pal.muted) }
                }
                .padding(.top, 6)
            }
        }
        .task(id: item.collectionId) {
            guard let cid = item.collectionId, !app.away else { return }
            saga = (try? await app.api.sagas())?.first { $0.id == cid }
        }
        .resolves(saga?.items ?? [])
    }

    private func pedir(_ x: Api.SagaMissing, _ sg: Api.Saga) {
        let api = AppModel.shared.api
        Task {
            do {
                _ = try await api.createRequest(kind: "pelicula", artist: "", title: x.title, note: "Falta de la saga «\(sg.name)»",
                                                year: x.year.map(String.init), image: x.image, extId: "tmdb:movie:\(x.tmdbId)")
                asked[x.tmdbId] = "pendiente"
            } catch {
                message = (error as? ApiError)?.errorDescription ?? error.localizedDescription
            }
        }
    }
}
