import SwiftUI

// Buscador de Música igual en todas partes (Música, Playlists, Artistas, Álbumes, Canciones, Dolby Atmos),
// como el de Apple Music: selector «TicoVibes | Mi biblioteca», filtros «Mejores resultados · Artistas ·
// Álbumes · Canciones · Playlists», filas con carátula y el botón «…» con las mismas opciones que Apple Music
// (también al mantener presionado). Pedido de Hernan, 2026-12-13. Android hace lo mismo en ui/MusicSearch.kt.

/// Filtros de los resultados, como los de Apple Music.
enum SearchKind: String, CaseIterable, Hashable {
    case top = "Mejores resultados", artists = "Artistas", albums = "Álbumes", songs = "Canciones", playlists = "Playlists"
}

/// Un resultado del buscador.
enum SearchHit: Identifiable {
    case artist(String), album(Album), song(MediaItem), playlist(Playlist)
    var id: String {
        switch self {
        case .artist(let n): return "ar:" + n
        case .album(let a): return "al:" + a.id
        case .song(let s): return "so:" + s.id
        case .playlist(let p): return "pl:" + p.id
        }
    }
}

/// Abre una playlist desde el buscador (tipo propio para no chocar con otros destinos de PlaylistRef).
struct SearchPlaylistRef: Hashable { let id: String }

/// Qué coincide con lo escrito. No distingue mayúsculas ni tildes ("beele" encuentra "Beéle").
/// Lo que empieza igual va antes que lo que solo lo contiene, como en Apple Music.
struct MusicSearchMatches {
    let artists: [String]
    let albums: [Album]
    let songs: [MediaItem]
    let playlists: [Playlist]
    let top: [SearchHit]
    var isEmpty: Bool { artists.isEmpty && albums.isEmpty && songs.isEmpty && playlists.isEmpty }

    static func fold(_ s: String) -> String { s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }

    /// 3 = igual, 2 = empieza igual, 1 = una palabra empieza igual, 0 = lo contiene, nil = no coincide.
    static func score(_ text: String, _ q: String) -> Int? {
        let t = fold(text)
        if t == q { return 3 }
        if t.hasPrefix(q) { return 2 }
        if t.contains(" " + q) || t.contains("(" + q) { return 1 }
        return t.contains(q) ? 0 : nil
    }

    init(query: String, library lib: Library, playlists pls: [Playlist]) {
        let q = Self.fold(query.trimmingCharacters(in: .whitespaces))
        func best(_ main: String, _ others: [String]) -> Int? {
            if let s = Self.score(main, q) { return s }
            return others.contains { Self.score($0, q) != nil } ? -1 : nil
        }
        // Tipos escritos a mano: con closures cortas el compilador no alcanzaba a deducirlos a tiempo.
        var ar: [(String, Int)] = []
        for n in lib.artists { if let sc = Self.score(n, q) { ar.append((n, sc)) } }
        ar.sort { (x: (String, Int), y: (String, Int)) -> Bool in
            if x.1 != y.1 { return x.1 > y.1 }
            return x.0.localizedCaseInsensitiveCompare(y.0) == .orderedAscending
        }
        var al: [(Album, Int)] = []
        for a in lib.albums { if let sc = best(a.title, [a.artist]) { al.append((a, sc)) } }
        al.sort { (x: (Album, Int), y: (Album, Int)) -> Bool in
            if x.1 != y.1 { return x.1 > y.1 }
            return (x.0.year ?? 0) > (y.0.year ?? 0)
        }
        var so: [(MediaItem, Int)] = []
        for s in lib.music { if let sc = best(s.title, [s.songArtist, s.albumName]) { so.append((s, sc)) } }
        so.sort { (x: (MediaItem, Int), y: (MediaItem, Int)) -> Bool in
            if x.1 != y.1 { return x.1 > y.1 }
            return x.0.title.localizedCaseInsensitiveCompare(y.0.title) == .orderedAscending
        }
        var seen = Set<String>()
        var pl: [(Playlist, Int)] = []
        for p in pls where seen.insert(p.id).inserted { if let sc = Self.score(p.name, q) { pl.append((p, sc)) } }
        pl.sort { (x: (Playlist, Int), y: (Playlist, Int)) -> Bool in x.1 > y.1 }
        artists = ar.prefix(50).map { (x: (String, Int)) -> String in x.0 }
        albums = al.prefix(80).map { (x: (Album, Int)) -> Album in x.0 }
        songs = so.prefix(200).map { (x: (MediaItem, Int)) -> MediaItem in x.0 }
        playlists = pl.map { (x: (Playlist, Int)) -> Playlist in x.0 }

        // Mejores resultados: lo que más se parece primero; a igual parecido, artista, álbum, canción, playlist.
        var mix: [(SearchHit, Int, Int)] = []
        for x in ar.prefix(3) { mix.append((SearchHit.artist(x.0), x.1, 0)) }
        for x in al.prefix(4) { mix.append((SearchHit.album(x.0), x.1, 1)) }
        for x in so.prefix(8) { mix.append((SearchHit.song(x.0), x.1, 2)) }
        for x in pl.prefix(3) { mix.append((SearchHit.playlist(x.0), x.1, 3)) }
        // sort estable: a igual parecido y tipo, queda el orden de arriba.
        let order: [Int] = Array(mix.indices).sorted { (i: Int, j: Int) -> Bool in
            if mix[i].1 != mix[j].1 { return mix[i].1 > mix[j].1 }
            if mix[i].2 != mix[j].2 { return mix[i].2 < mix[j].2 }
            return i < j
        }
        top = order.prefix(16).map { (i: Int) -> SearchHit in mix[i].0 }
    }
}

/// Resultados del buscador de Música.
struct MusicSearchResults: View {
    let query: String
    let library: Library
    var playlists: [Playlist] = []
    var onArtist: (String) -> Void = { _ in }
    var onAlbum: (Album) -> Void = { _ in }
    var onPlaylist: (Playlist) -> Void = { _ in }
    var onSong: () -> Void = {}
    @State private var kind: SearchKind = .top

    var body: some View {
        let pal = AppModel.shared.palette
        let m = MusicSearchMatches(query: query, library: library, playlists: playlists)
        let kinds = SearchKind.allCases.filter { k in
            switch k {
            case .top: return true
            case .artists: return !m.artists.isEmpty
            case .albums: return !m.albums.isEmpty
            case .songs: return !m.songs.isEmpty
            case .playlists: return !m.playlists.isEmpty
            }
        }
        let shown = kinds.contains(kind) ? kind : .top
        VStack(alignment: .leading, spacing: 0) {
            if m.isEmpty {
                Text("Nada coincide con “\(query)”.").foregroundStyle(pal.muted).padding()
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(kinds, id: \.self) { k in
                            Button { kind = k } label: {
                                Text(k.rawValue).font(.subheadline.weight(.semibold))
                                    .foregroundStyle(k == shown ? pal.onAccent : pal.fg)
                                    .padding(.horizontal, 12).padding(.vertical, 7)
                                    .background(k == shown ? pal.accent : pal.panel, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal)
                }
                .padding(.vertical, 10)

                let hits: [SearchHit] = {
                    switch shown {
                    case .top: return m.top
                    case .artists: return m.artists.map { .artist($0) }
                    case .albums: return m.albums.map { .album($0) }
                    case .songs: return m.songs.map { .song($0) }
                    case .playlists: return m.playlists.map { .playlist($0) }
                    }
                }()
                LazyVStack(spacing: 0) {
                    ForEach(hits) { hit in
                        SearchHitRow(hit: hit, showKind: shown == .top, songs: m.songs,
                                     onArtist: onArtist, onAlbum: onAlbum, onPlaylist: onPlaylist, onSong: onSong)
                        Divider().overlay(pal.panel).padding(.leading, 84)
                    }
                }
            }
        }
        .padding(.bottom, 20)
    }
}

/// Una fila de resultado: carátula (redonda si es artista), nombre, qué es y el botón «…».
struct SearchHitRow: View {
    let hit: SearchHit
    var showKind = false
    /// Las canciones encontradas: al tocar una suena desde ahí, como en Apple Music.
    var songs: [MediaItem] = []
    var onArtist: (String) -> Void = { _ in }
    var onAlbum: (Album) -> Void = { _ in }
    var onPlaylist: (Playlist) -> Void = { _ in }
    /// Con el catálogo por páginas: abre el álbum o artista que contestó el servidor.
    var onGroup: ((MusicCatalogRow) -> Void)? = nil
    var onSong: () -> Void = {}

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        HStack(spacing: 12) {
            Button(action: open) {
                HStack(spacing: 12) {
                    art(app).frame(width: 56, height: 56)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title).foregroundStyle(isCurrent ? pal.accent : pal.fg).lineLimit(1)
                        HStack(spacing: 5) {
                            if isAtmos { AtmosBadge(compact: true) }
                            Text(subtitle(app)).font(.subheadline).foregroundStyle(pal.muted).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 4)
                    if case .song(let s) = hit { DownloadIcon(item: s) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if case .artist = hit {
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(pal.muted)
            } else {
                Menu { menu } label: {
                    Image(systemName: "ellipsis").font(.body.weight(.semibold)).foregroundStyle(pal.fg)
                        .frame(width: 34, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("Más opciones")
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 6)
        .contextMenu { menu }
    }

    @ViewBuilder private var menu: some View {
        switch hit {
        case .artist(let n): artistMenu(n)
        case .album(let a): albumMenu(a, onArtist: onArtist)
        case .song(let s): songMenu(s, onAlbum: onAlbum, onArtist: onGroup == nil ? onArtist : nil, onGroup: onGroup)
        case .playlist(let p): playlistMenu(p)
        }
    }

    private func open() {
        switch hit {
        case .artist(let n): onArtist(n)
        case .album(let a): onAlbum(a)
        case .playlist(let p): onPlaylist(p)
        case .song(let s):
            onSong()
            let list = songs.contains(where: { $0.id == s.id }) ? songs : [s]
            AudioPlayer.shared.play(list, startAt: list.firstIndex { $0.id == s.id } ?? 0)
        }
    }

    private var title: String {
        switch hit {
        case .artist(let n): return n
        case .album(let a): return a.title
        case .song(let s): return s.title
        case .playlist(let p): return p.name
        }
    }

    private var isCurrent: Bool {
        if case .song(let s) = hit { return AudioPlayer.shared.current?.id == s.id }
        return false
    }

    private var isAtmos: Bool {
        switch hit {
        case .album(let a): return a.isAtmos
        case .song(let s): return s.isAtmos
        default: return false
        }
    }

    private func subtitle(_ app: AppModel) -> String {
        let parts: [String?]
        switch hit {
        case .artist: parts = ["Artista"]
        case .album(let a): parts = [showKind ? "Álbum" : nil, a.artist, showKind ? nil : a.year.map(String.init)]
        case .song(let s): parts = [showKind ? "Canción" : nil, s.songArtist]
        case .playlist(let p):
            parts = [showKind ? "Playlist" : nil, p.ownerName.map { "De \($0)" }, songCount(app.library.isPartial ? p.songs.count : app.songs(of: p).count)]
        }
        return parts.compactMap { $0 }.joined(separator: " · ")
    }

    @ViewBuilder private func art(_ app: AppModel) -> some View {
        switch hit {
        case .artist(let n):
            ServerImage(url: app.library.albums(by: n).first.map { app.api.artURL($0.cover.id) }, title: "", icon: "music.mic")
                .clipShape(Circle())
        case .album(let a):
            ServerImage(url: app.api.artURL(a.cover.id), title: a.title, icon: "music.note")
                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        case .song(let s):
            ServerImage(url: app.api.artURL(s.id), icon: "music.note")
                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        case .playlist(let p):
            PlaylistCover(playlist: p)
        }
    }
}

// MARK: Menús «…» (los mismos de Apple Music)

/// Texto para compartir (TicoVibes es privado: se comparte el nombre, no un enlace).
private func shareText(_ parts: String...) -> String { parts.joined(separator: " — ") + " · en TicoVibes" }

/// Menú de una canción. «Ir al álbum» e «Ir al artista» salen solo donde se puede abrir otra pantalla.
@MainActor @ViewBuilder
func songMenu(_ s: MediaItem, onAlbum: ((Album) -> Void)? = nil, onArtist: ((String) -> Void)? = nil,
              onGroup: ((MusicCatalogRow) -> Void)? = nil) -> some View {
    let app = AppModel.shared
    let inMine = app.mySongs.contains(s.id)
    Button {
        Task { if inMine { await app.changeMyMusic(remove: [s.id]) } else { await app.changeMyMusic(add: [s.id]) } }
    } label: {
        Label(inMine ? "Quitar de mi biblioteca" : "Agregar a mi biblioteca", systemImage: inMine ? "minus.circle" : "plus")
    }
    downloadMenu(s)
    Button { app.playlistPick = PlaylistPick(songs: [s.id]) } label: { Label("Agregar a una playlist…", systemImage: "text.badge.plus") }
    Divider()
    Button { AudioPlayer.shared.playNext(s) } label: { Label("Reproducir después", systemImage: "text.line.first.and.arrowtriangle.forward") }
    Button { AudioPlayer.shared.addToQueue(s) } label: { Label("Reproducir al final", systemImage: "text.line.last.and.arrowtriangle.forward") }
    Divider()
    if let onAlbum, let a = app.library.album(s.albumKey) {
        Button { onAlbum(a) } label: { Label("Ir al álbum", systemImage: "square.stack") }
    }
    if let onArtist {
        Button { onArtist(s.artistName) } label: { Label("Ir al artista", systemImage: "music.mic") }
    }
    if let onGroup {
        Button { app.openGroup(of: s, artist: false, onGroup) } label: { Label("Ir al álbum", systemImage: "square.stack") }
        Button { app.openGroup(of: s, artist: true, onGroup) } label: { Label("Ir al artista", systemImage: "music.mic") }
    }
    Button { app.startStation(from: s) } label: { Label("Crear estación", systemImage: "dot.radiowaves.left.and.right") }
    // Por cómo suena (IaViews.swift): las parecidas, una radio que va cambiando poco a poco y el camino hasta otra canción.
    Button { app.soundPick = SoundPick(kind: "parecidas", song: s) } label: { Label("Canciones parecidas", systemImage: "waveform") }
    Button { app.soundPick = SoundPick(kind: "radio", song: s) } label: { Label("Radio de esta canción", systemImage: "wave.3.right") }
    Button { app.soundPick = SoundPick(kind: "camino", song: s) } label: { Label("Camino hacia otra canción…", systemImage: "point.topleft.down.to.point.bottomright.curvepath") }
    ShareLink(item: shareText(s.title, s.songArtist)) { Label("Compartir canción", systemImage: "square.and.arrow.up") }
}

/// Menú de un álbum.
@MainActor @ViewBuilder
func albumMenu(_ a: Album, onArtist: ((String) -> Void)? = nil) -> some View {
    let app = AppModel.shared
    let ids = a.tracks.map(\.id)
    let inMine = !ids.isEmpty && ids.allSatisfy { app.mySongs.contains($0) }
    Button { AudioPlayer.shared.play(a.tracks) } label: { Label("Reproducir", systemImage: "play.fill") }
    Button { AudioPlayer.shared.play(a.tracks, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
    Divider()
    Button {
        Task { if inMine { await app.changeMyMusic(remove: ids) } else { await app.changeMyMusic(add: ids) } }
    } label: {
        Label(inMine ? "Quitar de mi biblioteca" : "Agregar a mi biblioteca", systemImage: inMine ? "minus.circle" : "plus")
    }
    collectionDownload(a.tracks, label: "Descargar álbum")
    Button { app.playlistPick = PlaylistPick(songs: ids) } label: { Label("Agregar a una playlist…", systemImage: "text.badge.plus") }
    Divider()
    Button { AudioPlayer.shared.playNext(a.tracks) } label: { Label("Reproducir después", systemImage: "text.line.first.and.arrowtriangle.forward") }
    Button { AudioPlayer.shared.addToQueue(a.tracks) } label: { Label("Reproducir al final", systemImage: "text.line.last.and.arrowtriangle.forward") }
    Divider()
    if let onArtist {
        Button { onArtist(a.artist) } label: { Label("Ir al artista", systemImage: "music.mic") }
    }
    ShareLink(item: shareText(a.title, a.artist)) { Label("Compartir álbum", systemImage: "square.and.arrow.up") }
}

/// Menú de un artista (al mantener presionado).
@MainActor @ViewBuilder
func artistMenu(_ name: String) -> some View {
    let tracks = AppModel.shared.library.albums(by: name).flatMap(\.tracks)
    Button { AudioPlayer.shared.play(tracks) } label: { Label("Reproducir", systemImage: "play.fill") }
    Button { AudioPlayer.shared.play(tracks, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
    ShareLink(item: shareText(name)) { Label("Compartir artista", systemImage: "square.and.arrow.up") }
}

/// Menú de una playlist.
@MainActor @ViewBuilder
func playlistMenu(_ p: Playlist) -> some View {
    let app = AppModel.shared
    let ids = p.songs
    Button { app.withSongs(ids) { AudioPlayer.shared.play($0) } } label: { Label("Reproducir", systemImage: "play.fill") }
    Button { app.withSongs(ids) { AudioPlayer.shared.play($0, shuffle: true) } } label: { Label("Aleatorio", systemImage: "shuffle") }
    Divider()
    let missing = ids.filter { needsDownload($0) }
    if !missing.isEmpty {
        Button { app.withSongs(missing) { DownloadManager.shared.download($0, quality: .original) } } label: { Label("Descargar", systemImage: "arrow.down.circle") }
    }
    Button { app.withSongs(ids) { AudioPlayer.shared.playNext($0) } } label: { Label("Reproducir después", systemImage: "text.line.first.and.arrowtriangle.forward") }
    Button { app.withSongs(ids) { AudioPlayer.shared.addToQueue($0) } } label: { Label("Reproducir al final", systemImage: "text.line.last.and.arrowtriangle.forward") }
}

@MainActor private func needsDownload(_ id: String) -> Bool {
    switch DownloadManager.shared.state(id) {
    case nil, .failed?: return true
    default: return false
    }
}

/// «Descargar» de un álbum o playlist: baja lo que falta; si ya está todo, no sale.
@MainActor @ViewBuilder
private func collectionDownload(_ tracks: [MediaItem], label: String) -> some View {
    let dm = DownloadManager.shared
    let missing = tracks.filter { needsDownload($0.id) }
    if !missing.isEmpty {
        Button { for t in missing { dm.download(t, quality: .original) } } label: { Label(label, systemImage: "arrow.down.circle") }
    }
}

extension AppModel {
    /// «Ir al álbum» / «Ir al artista» desde una canción encontrada en el servidor.
    func openGroup(of s: MediaItem, artist: Bool, _ open: @escaping @MainActor (MusicCatalogRow) -> Void) {
        let client = api
        Task {
            do {
                var row = try await client.catalogDetails([s.id]).first?.catalogAlbum
                if artist {
                    if let id = row?.artistId { row = try await client.catalogGroup(id) } else { row = try await client.catalogArtist(named: s.artistName) }
                }
                guard api.baseURL == client.baseURL, api.token == client.token, let row else { return }
                open(row)
            } catch { errorMessage = error.localizedDescription }
        }
    }

    /// «Crear estación»: suena la canción y detrás canciones parecidas de TicoVibes (las mismas del autoplay).
    func startStation(from s: MediaItem) {
        AudioPlayer.shared.play([s])
        Task {
            let ids = (try? await api.autoplay(seeds: [s.id], exclude: [s.id])) ?? []
            let more = (try? await resolvedSongs(ids)) ?? []
            guard !more.isEmpty, AudioPlayer.shared.current?.id == s.id else { return }
            AudioPlayer.shared.addToQueue(more)
        }
    }
}

/// Pone el buscador de Música en una pantalla: con algo escrito, la pantalla muestra los resultados
/// (siempre los mismos, estén en Música o en una sección); sin nada escrito, muestra [content].
// La búsqueda no necesita convertir todo el catálogo en Library. Sólo el servidor legado
// conserva MusicSearchResults; el resultado remoto navega mediante estado del host.
struct RemoteMusicSearchResults: View {
    let query: String
    let mine: Bool
    let playlists: [Playlist]
    let onGroup: (MusicCatalogRow) -> Void
    let onPlaylist: (Playlist) -> Void
    let onSong: () -> Void
    let onLegacy: () -> Void
    @State private var kind: SearchKind = .top
    @State private var playlistOffset = 0

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let found = MusicSearchMatches(query: query, library: .empty, playlists: playlists).playlists
        VStack(alignment: .leading, spacing: 12) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack {
                    ForEach(SearchKind.allCases, id: \.self) { k in
                        Button { kind = k; playlistOffset = 0 } label: {
                            Text(k.rawValue).font(.subheadline.weight(.semibold))
                                .foregroundStyle(k == kind ? pal.onAccent : pal.fg)
                                .padding(.horizontal, 12).padding(.vertical, 7)
                                .background(k == kind ? pal.accent : pal.panel, in: RoundedRectangle(cornerRadius: 8))
                        }.buttonStyle(.plain)
                    }
                }.padding(.horizontal)
            }
            if kind == .top || kind == .artists {
                if kind == .top { Text("Artistas").font(.headline).padding(.horizontal) }
                groupPage("artists", limit: kind == .top ? 6 : 60)
            }
            if kind == .top || kind == .albums {
                if kind == .top { Text("Álbumes").font(.headline).padding(.horizontal) }
                groupPage("albums", limit: kind == .top ? 6 : 60)
            }
            if kind == .top || kind == .songs {
                if kind == .top { Text("Canciones").font(.headline).padding(.horizontal) }
                songPage(limit: kind == .top ? 6 : 60)
            }
            if kind == .top || kind == .playlists {
                let offset = min(playlistOffset, max(0, (found.count - 1) / 60 * 60))
                if kind == .top && !found.isEmpty { Text("Playlists").font(.headline).padding(.horizontal) }
                ForEach(Array(found.dropFirst(kind == .top ? 0 : offset).prefix(kind == .top ? 6 : 60))) { pl in
                    SearchHitRow(hit: .playlist(pl), onPlaylist: onPlaylist)
                }
                if kind == .playlists && found.count > 60 {
                    HStack {
                        Button("Anterior") { playlistOffset = max(0, offset - 60) }.disabled(offset == 0)
                        Spacer(); Text("\(offset + 1)–\(min(offset + 60, found.count)) de \(found.count)").font(.caption); Spacer()
                        Button("Siguiente") { playlistOffset = offset + 60 }.disabled(offset + 60 >= found.count)
                    }.padding(.horizontal)
                }
            }
        }.onChange(of: query) { _, _ in playlistOffset = 0 }
    }

    private func groupPage(_ view: String, limit: Int) -> some View {
        let app = AppModel.shared
        return NativeCatalogGrid<MusicCatalogRow, MusicCatalogRow>(view: view, revision: mine ? app.mySongs.hashValue : 0,
            legacy: [], legacyID: { $0.id }, query: query, mine: mine, allowAway: true,
            limit: limit, showControls: limit == 60, singleColumn: true, onLegacy: onLegacy,
            remoteCard: { row in
                Button { onGroup(row) } label: {
                    HStack(spacing: 12) {
                        ServerImage(url: app.api.artURL(row.coverId), title: row.label, icon: view == "artists" ? "music.mic" : "music.note")
                            .frame(width: 58, height: 58).clipShape(RoundedRectangle(cornerRadius: view == "artists" ? 29 : 6))
                        VStack(alignment: .leading) {
                            Text(row.label).foregroundStyle(app.palette.fg)
                            Text(row.artist ?? "Artista").font(.caption).foregroundStyle(app.palette.muted)
                        }
                        Spacer()
                    }
                }.buttonStyle(.plain)
            }, legacyCard: { Text($0.label) })
    }

    private func songPage(limit: Int) -> some View {
        let app = AppModel.shared
        return NativeCatalogGrid<MediaItem, MediaItem>(view: "music", revision: mine ? app.mySongs.hashValue : 0,
            legacy: [], legacyID: { $0.id }, query: query, mine: mine, allowAway: true,
            limit: limit, showControls: limit == 60, singleColumn: true, onLegacy: onLegacy,
            pageCard: { song, songs in AnyView(SearchHitRow(hit: .song(song), songs: songs, onGroup: onGroup, onSong: onSong)) },
            remoteCard: { Text($0.title) }, legacyCard: { Text($0.title) })
    }
}

struct MusicSearchHost<Content: View>: View {
    let prompt: String
    @ViewBuilder let content: () -> Content
    @State private var query = ""
    @State private var scope: MusicScope
    // Lo que se abre desde el buscador va en el estado de la pantalla (no en enlaces dentro de los resultados):
    // al tocar un resultado iOS cierra el buscador, los resultados desaparecen y el enlace se perdía.
    @State private var openArtist: ArtistRef?
    @State private var openAlbum: Album?
    @State private var openGroup: MusicCatalogRow?
    @State private var oldServer = false
    @State private var openPlaylist: SearchPlaylistRef?
    @State private var keepQuery: String?

    init(prompt: String, scope: MusicScope = .mine, @ViewBuilder content: @escaping () -> Content) {
        self.prompt = prompt
        self.content = content
        _scope = State(initialValue: scope)
    }

    var body: some View {
        let app = AppModel.shared
        let q = query.trimmingCharacters(in: .whitespaces)
        Group {
            if q.isEmpty {
                content()
            } else {
                ScrollView {
                    if !oldServer && app.activeURL != nil {
                        RemoteMusicSearchResults(query: q, mine: scope == .mine, playlists: app.playlists + app.sharedPlaylists,
                            onGroup: { keepQuery = query; openGroup = $0 },
                            onPlaylist: { keepQuery = query; openPlaylist = SearchPlaylistRef(id: $0.id) },
                            onSong: { keepQuery = query }, onLegacy: { oldServer = true })
                    } else {
                        MusicSearchResults(query: q, library: scope == .mine ? app.myLibrary : app.library,
                                           playlists: app.playlists + app.sharedPlaylists,
                                           onArtist: { keepQuery = query; openArtist = ArtistRef(name: $0) },
                                           onAlbum: { keepQuery = query; openAlbum = $0 },
                                           onPlaylist: { keepQuery = query; openPlaylist = SearchPlaylistRef(id: $0.id) },
                                           onSong: { keepQuery = query })
                    }
                }
                .scrollDismissesKeyboard(.immediately)
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt)
        .searchScopes($scope, activation: .onSearchPresentation) {
            ForEach(MusicScope.allCases, id: \.self) { Text($0.rawValue).tag($0) }
        }
        // Al volver de un resultado, el buscador sigue con lo que se había escrito (como en Apple Music).
        .onChange(of: query) { _, new in
            if new.isEmpty, let k = keepQuery { keepQuery = nil; query = k }
        }
        .navigationDestination(item: $openArtist) { ArtistView(name: $0.name) }
        .navigationDestination(item: $openAlbum) { AlbumView(album: $0) }
        .navigationDestination(item: $openPlaylist) { PlaylistView(id: $0.id) }
        .navigationDestination(item: $openGroup) { row in
            if row.kind == "artist" { MusicCatalogArtistView(row: row) }
            else { MusicCatalogAlbumView(row: row) }
        }
        .onChange(of: "\(app.api.baseURL)|\(app.api.token)") { _, _ in oldServer = false }
    }
}
