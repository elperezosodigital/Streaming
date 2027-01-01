import SwiftUI

// Música con la distribución de Apple Music: Biblioteca (Artistas, Álbumes, Canciones),
// "Agregado recientemente", álbum con carátula grande y botones Reproducir / Aleatorio,
// mini reproductor abajo y pantalla grande de "Reproduciendo".

enum MusicList: String, Hashable, CaseIterable {
    case playlists = "Playlists", artists = "Artistas", albums = "Álbumes", songs = "Canciones", atmos = "Dolby Atmos", downloaded = "Descargadas"
    var icon: String {
        switch self {
        case .playlists: return "music.note.list"
        case .artists: return "music.mic"
        case .albums: return "square.stack"
        case .songs: return "music.note"
        case .atmos: return "dot.radiowaves.left.and.right"
        case .downloaded: return "arrow.down.circle"
        }
    }
}

enum MusicScope: String, Hashable, CaseIterable { case all = "TicoVibes", mine = "Mi biblioteca" }

/// Música: Artistas, Álbumes y Canciones muestran SOLO la biblioteca de cada usuario
/// (se agrega con "Agregar a mi biblioteca" en cada álbum). El buscador busca en todo TicoVibes
/// o en "Mi biblioteca", como en Apple Music.
struct MusicHomeView: View {
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let lib = app.library
        let mine = app.myLibrary
        // El buscador (y sus resultados) es el mismo en Música y en cada sección: MusicSearch.swift.
        MusicSearchHost(prompt: "Artistas, álbumes o canciones", scope: .all) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ConnectionBanner().padding(.bottom, 8)
                    // «Seguir donde ibas en …» y lo fijado arriba (playlists, álbumes, artistas).
                    if lib.hasMusic { MusicaHomeTop() }
                    if !lib.hasMusic && app.isWaiting {
                        if app.loading { ProgressView().frame(maxWidth: .infinity).padding(.vertical, 40) }
                    } else if !lib.hasMusic {
                        Text("Todavía no hay música. Cuando agregues una biblioteca de música en la PC, aparecerá aquí.")
                            .foregroundStyle(pal.muted).padding()
                        requestsLink(pal, lib)
                    } else {
                        ForEach(MusicList.allCases.filter { $0 != .atmos || lib.isPartial || !mine.atmosAlbums.isEmpty }, id: \.self) { list in
                            NavigationLink(value: list) {
                                HStack(spacing: 14) {
                                    Image(systemName: list.icon).font(.title3).foregroundStyle(pal.accent).frame(width: 30)
                                    Text(list.rawValue).font(.title3).foregroundStyle(pal.fg)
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

                        listenLink(pal, "Podcasts", "mic") { PodcastsView() }
                        listenLink(pal, "Audiolibros", "book.closed") { AudiobooksView() }
                        listenLink(pal, "Filas anteriores", "clock.arrow.circlepath") { QueuesView() }
                        listenLink(pal, "Fiesta y karaoke", "music.mic.circle") { FiestaView() }
                        listenLink(pal, "Mi semana", "calendar") { PeriodView(kind: "semana") }
                        listenLink(pal, "Mi mes", "calendar.badge.clock") { PeriodView(kind: "mes") }
                        listenLink(pal, "Un día como hoy", "gift") { OnThisDayView() }
                        listenLink(pal, "Adivina la canción", "questionmark.circle") { AdivinaView() }
                        listenLink(pal, "Mis aparatos", "hifispeaker.2") { AparatosSheet() }
                        requestsLink(pal, lib)

                        // Debajo de la lista va todo lo que era Explorar (pedido de Hernan, 2026-12-12).
                        // Aleatorio y Descargar todo están dentro de cada sección.
                        ExploreSections(musicOnly: true).padding(.top, 18)
                    }
                }
            }
            // Bajar para actualizar (lo tenían Explorar y Biblioteca; se perdió en el rediseño).
            .refreshable { await app.refresh() }
        }
        .hidesMiniPlayerAtBottom()
        .navigationTitle("Música")
        .profileButton()
        .ticoScreen()
    }

    private func listenLink<D: View>(_ pal: TicoPalette, _ title: String, _ icon: String, @ViewBuilder _ dest: @escaping () -> D) -> some View {
        NavigationLink { dest() } label: {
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
        .padding(.horizontal)
    }

    private func requestsLink(_ pal: TicoPalette, _ lib: Library) -> some View {
        NavigationLink { RequestsView() } label: {
            HStack(spacing: 14) {
                Image(systemName: "text.badge.plus").font(.title3).foregroundStyle(pal.accent).frame(width: 30)
                Text("Hacer un pedido").font(.title3).foregroundStyle(pal.fg)
                Spacer()
                if lib.requestsPending > 0 {
                    Text("\(lib.requestsPending)").font(.caption.weight(.bold)).foregroundStyle(pal.onAccent)
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(pal.accent, in: RoundedRectangle(cornerRadius: 4))
                }
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(pal.muted)
            }
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal)
    }
}

/// Lo que se ve cuando el usuario todavía no agregó nada a su biblioteca.
struct EmptyMyLibrary: View {
    var body: some View {
        let pal = AppModel.shared.palette
        VStack(spacing: 8) {
            Image(systemName: "music.note.house").font(.largeTitle).foregroundStyle(pal.muted)
            Text("Su biblioteca está vacía").font(.headline).foregroundStyle(pal.fg)
            Text("Busque en TicoVibes y toque “Agregar a mi biblioteca” en los álbumes que le gusten.")
                .font(.subheadline).foregroundStyle(pal.muted).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 24)
    }
}

struct AlbumGrid: View {
    let albums: [Album]
    /// Si se da, el álbum se abre con esto en vez de un enlace (lo usa el buscador).
    var onTap: ((Album) -> Void)? = nil
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        // 2 columnas en el iPhone; más en iPad y Mac.
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 230), spacing: 16)], spacing: 18) {
            ForEach(albums) { a in
                let label = VStack(alignment: .leading, spacing: 4) {
                    ServerImage(url: app.api.artURL(a.cover.id), title: a.title, icon: "music.note")
                        .aspectRatio(1, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    Text(a.title).font(.subheadline).foregroundStyle(pal.fg).lineLimit(1)
                    HStack(spacing: 5) {
                        if a.isAtmos { AtmosBadge(compact: true) }
                        Text(a.artist).font(.subheadline).foregroundStyle(pal.muted).lineLimit(1)
                    }
                }
                Group {
                    if let onTap {
                        Button { onTap(a) } label: { label }.buttonStyle(.plain)
                    } else {
                        NavigationLink(value: a) { label }.buttonStyle(.plain)
                    }
                }
                .contextMenu { albumMenu(a) }
            }
        }
        .padding(.horizontal)
    }
}

struct AlbumsView: View {
    let title: String
    let albums: [Album]
    /// Ya no se usa: el buscador es el mismo de Música (MusicSearchHost) y busca en todo TicoVibes o en Mi biblioteca.
    var allAlbums: [Album] = []
    var root = true
    var mine = false
    var body: some View {
        let v = MusicSearchHost(prompt: "Artistas, álbumes o canciones") {
          ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading) {
                    if mine && AppModel.shared.library.isPartial { MySongsButtons(atmos: title == "Dolby Atmos").padding(.horizontal) }
                    else if mine && !albums.isEmpty { SectionButtons(items: albums.flatMap(\.tracks)).padding(.horizontal) }
                    Button { Task { await playAlbumShuffle(mine: mine) } } label: { Label("Álbumes completos al azar", systemImage: "square.stack") }
                        .buttonStyle(TicoButtonStyle(palette: AppModel.shared.palette, filled: false))
                        .padding(.horizontal)
                    NativeCatalogGrid<MusicCatalogRow, Album>(view: "albums", revision: mine ? AppModel.shared.mySongs.hashValue : 0, legacy: albums, legacyID: { $0.id },
                        mine: mine, atmos: title == "Dolby Atmos", allowAway: true, cardWidth: 150,
                        remoteCard: { row in MusicCatalogAlbumCard(row: row) },
                        legacyCard: { album in
                            NavigationLink(value: album) {
                                VStack(alignment: .leading, spacing: 4) {
                                    ServerImage(url: AppModel.shared.api.artURL(album.cover.id), title: album.title, icon: "music.note").aspectRatio(1, contentMode: .fit)
                                    Text(album.title).lineLimit(1)
                                    Text(album.artist).font(.caption).foregroundStyle(AppModel.shared.palette.muted).lineLimit(1)
                                }
                            }.buttonStyle(.plain)
                        })
                }.padding(.vertical)
            }
            // Índice A–Z al costado, como en Apple Music (solo en las listas de Música).
            // El catálogo remoto usa controles de página, no un índice de elementos no descargados.
          }
        }
            .navigationTitle(title)
            .ticoScreen()
        if root { v.mediaDestinations() } else { v }
    }
}

struct ArtistsView: View {
    var body: some View {
        let app = AppModel.shared
        let mine = app.myLibrary
        MusicSearchHost(prompt: "Artistas, álbumes o canciones") {
            ScrollView {
                VStack(alignment: .leading) {
                    if app.library.isPartial { MySongsButtons().padding(.horizontal) }
                    else if !mine.music.isEmpty { SectionButtons(items: mine.music).padding(.horizontal) }
                    NativeCatalogGrid<MusicCatalogRow, String>(view: "artists", revision: app.mySongs.hashValue, legacy: mine.artists, legacyID: { $0 },
                        mine: true, allowAway: true, cardWidth: 120,
                        remoteCard: { row in
                            NavigationLink(destination: MusicCatalogArtistView(row: row)) {
                                VStack {
                                    ServerImage(url: app.api.artURL(row.coverId), title: row.label, icon: "music.mic")
                                        .aspectRatio(1, contentMode: .fit).clipShape(Circle())
                                    Text(row.label).lineLimit(1)
                                }
                            }.buttonStyle(.plain)
                        }, legacyCard: { name in
                            NavigationLink(value: ArtistRef(name: name)) {
                                VStack {
                                    ServerImage(url: mine.albums(by: name).first.map { app.api.artURL($0.cover.id) }, title: name, icon: "music.mic")
                                        .aspectRatio(1, contentMode: .fit).clipShape(Circle())
                                    Text(name).lineLimit(1)
                                }
                            }.buttonStyle(.plain).contextMenu { artistMenu(name) }
                        })
                }.padding(.vertical)
            }
        }
        .navigationTitle("Artistas")
        .ticoScreen()
    }
}

struct MusicCatalogAlbumCard: View {
    let row: MusicCatalogRow
    var body: some View {
        let app = AppModel.shared
        NavigationLink(destination: MusicCatalogAlbumView(row: row)) {
            VStack(alignment: .leading, spacing: 4) {
                ServerImage(url: app.api.artURL(row.coverId), title: row.label, icon: "music.note")
                    .aspectRatio(1, contentMode: .fit).clipShape(RoundedRectangle(cornerRadius: 8))
                Text(row.label).lineLimit(1)
                HStack {
                    if row.atmos == true { AtmosBadge(compact: true) }
                    Text(row.artist ?? "").font(.caption).foregroundStyle(app.palette.muted).lineLimit(1)
                }
            }
        }.buttonStyle(.plain)
    }
}

struct MusicCatalogAlbumView: View {
    let row: MusicCatalogRow
    @State private var album: Album?
    @State private var failure: String?
    @State private var retry = 0
    var body: some View {
        let app = AppModel.shared
        Group {
            if let album { AlbumView(album: album) }
            else if let failure {
                VStack { Text(failure); Button("Reintentar") { retry += 1 } }
            } else { ProgressView() }
        }
        .navigationTitle(row.label)
        .task(id: "\(app.api.baseURL)|\(app.api.token)|\(row.id)|\(retry)") {
            failure = nil; album = nil
            let api = app.api
            do {
                let tracks = try await api.catalogTracks(row.id)
                try Task.checkCancellation()
                guard app.api.baseURL == api.baseURL, app.api.token == api.token else { return }
                guard let first = tracks.first else { throw CatalogPageError.invalid }
                album = Album(id: first.albumKey, title: row.label, artist: row.artist ?? first.artistName, year: row.year, tracks: tracks)
            } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
    }
}

struct MusicCatalogArtistView: View {
    let row: MusicCatalogRow
    @State private var failure: String?
    @State private var busy = false
    var body: some View {
        let app = AppModel.shared
        ScrollView {
            VStack {
                HStack {
                    Button("Reproducir") { play(shuffle: false) }.disabled(busy)
                    Button("Aleatorio") { play(shuffle: true) }.disabled(busy)
                }.buttonStyle(TicoButtonStyle(palette: app.palette, filled: false)).padding(.horizontal)
                PinButton(pin: MusicPin(type: "artista", id: row.label, name: row.label)).padding(.horizontal)
                if busy { ProgressView() }
                if let failure { Text(failure) }
                NativeCatalogGrid<MusicCatalogRow, Album>(view: "albums", revision: 0, legacy: [], legacyID: { $0.id },
                    group: row.id, allowAway: true, cardWidth: 150,
                    remoteCard: { MusicCatalogAlbumCard(row: $0) }, legacyCard: { Text($0.title) })
            }
        }.navigationTitle(row.label).ticoScreen()
    }
    private func play(shuffle: Bool) {
        let app = AppModel.shared
        let api = app.api
        busy = true; failure = nil
        Task {
            defer { busy = false }
            do {
                let tracks = try await api.catalogTracks(row.id)
                guard app.api.baseURL == api.baseURL, app.api.token == api.token else { return }
                AudioPlayer.shared.play(tracks, shuffle: shuffle)
            } catch { failure = error.localizedDescription }
        }
    }
}

/// La página de un artista por su nombre. Con el catálogo por páginas, primero busca su grupo.
struct ArtistView: View {
    let name: String
    var body: some View {
        if AppModel.shared.library.isPartial {
            CatalogGroupLookup(pin: MusicPin(type: "artista", id: name, name: name))
        } else { LocalArtistView(name: name) }
    }
}

private struct LocalArtistView: View {
    let name: String
    // Los álbumes se abren con estado propio, no con NavigationLink(value:). Cuando esta página se abre desde el
    // buscador (navigationDestination(item:)), un enlace por valor encima la mezcla con la pila: iOS sacaba el
    // álbum recién abierto o dejaba otro arriba (video de Hernan 2026-12-14, DJ Kendo → INFINITO VOL.02).
    @State private var openAlbum: Album?
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let albums = app.library.albums(by: name)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 12) {
                    Button { AudioPlayer.shared.play(albums.flatMap(\.tracks)) } label: { Label("Reproducir", systemImage: "play.fill") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    Button { AudioPlayer.shared.play(albums.flatMap(\.tracks), shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                }
                .padding(.horizontal)
                PinButton(pin: MusicPin(type: "artista", id: name, name: name)).padding(.horizontal)
                AlbumGrid(albums: albums, onTap: { openAlbum = $0 })
            }
            .padding(.top)
        }
        .navigationDestination(item: $openAlbum) { AlbumView(album: $0) }
        .navigationTitle(name)
        .ticoScreen()
    }
}

struct SongsView: View {
    var body: some View {
        let app = AppModel.shared
        let songs = app.myLibrary.songs
        MusicSearchHost(prompt: "Artistas, álbumes o canciones") {
            ScrollView {
                VStack {
                    if app.library.isPartial { MySongsButtons().padding(.horizontal) }
                    else if !songs.isEmpty { SectionButtons(items: songs).padding(.horizontal) }
                    NativeCatalogGrid<MediaItem, MediaItem>(view: "music", revision: app.mySongs.hashValue,
                        legacy: songs, legacyID: { $0.id }, mine: true, allowAway: true, singleColumn: true,
                        pageCard: { song, page in
                            AnyView(Button { AudioPlayer.shared.play(page, startAt: page.firstIndex(where: { $0.id == song.id }) ?? 0) } label: {
                                SongRow(song: song, showArt: true)
                            }.buttonStyle(.plain).contextMenu { queueMenu(song) })
                        }, remoteCard: { SongRow(song: $0, showArt: true) }, legacyCard: { song in
                            Button { AudioPlayer.shared.play(songs, startAt: songs.firstIndex(where: { $0.id == song.id }) ?? 0) } label: {
                                SongRow(song: song, showArt: true)
                            }.buttonStyle(.plain).contextMenu { queueMenu(song) }
                        })
                }.padding(.vertical)
            }
        }
        .navigationTitle("Canciones")
        .ticoScreen()
    }
}

/// Menú de una canción (mantener presionado): el mismo de Apple Music, ver songMenu en MusicSearch.swift.
@MainActor @ViewBuilder
func queueMenu(_ s: MediaItem) -> some View {
    songMenu(s)
}

struct SongRow: View {
    let song: MediaItem
    var number: Int? = nil
    var showArt = false

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let isCurrent = AudioPlayer.shared.current?.id == song.id
        HStack(spacing: 12) {
            if showArt {
                ServerImage(url: app.api.artURL(song.id), icon: "music.note")
                    .frame(width: 46, height: 46).clipShape(RoundedRectangle(cornerRadius: 5))
            } else {
                Group {
                    if isCurrent { Image(systemName: "waveform").foregroundStyle(pal.accent) }
                    else { Text(number.map(String.init) ?? "").foregroundStyle(pal.muted) }
                }
                .font(.callout.monospacedDigit()).frame(width: 26)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(song.title).foregroundStyle(isCurrent ? pal.accent : pal.fg).lineLimit(1)
                if showArt { Text(song.songArtist).font(.caption).foregroundStyle(pal.muted).lineLimit(1) }
            }
            Spacer()
            if song.isAtmos { AtmosBadge(compact: true) }
            DownloadIcon(item: song)
            if let d = song.duration, d > 0 { Text(formatTime(d)).font(.caption.monospacedDigit()).foregroundStyle(pal.muted) }
        }
        .contentShape(Rectangle())
    }
}

struct AlbumView: View {
    let album: Album
    // Igual que en ArtistView: el artista se abre con estado propio para no mezclar con enlaces por valor.
    @State private var openArtist: ArtistRef?
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        ScrollView {
            VStack(spacing: 6) {
                ServerImage(url: app.api.artURL(album.cover.id), title: album.title, icon: "music.note")
                    .aspectRatio(1, contentMode: .fit)
                    .frame(maxWidth: 260)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .shadow(color: .black.opacity(0.4), radius: 16, y: 8)
                    .padding(.top, 8).padding(.bottom, 10)
                Text(album.title).font(.title2.weight(.bold)).foregroundStyle(pal.fg).multilineTextAlignment(.center)
                Button { openArtist = ArtistRef(name: album.artist) } label: {
                    Text(album.artist).font(.title3).foregroundStyle(pal.accent)
                }
                .buttonStyle(.plain)
                Text([album.year.map(String.init), "\(album.tracks.count) canciones", durationText(album.totalSeconds)]
                    .compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(pal.muted)
                if album.isAtmos { AtmosBadge().padding(.top, 2) }
                HStack(spacing: 14) {
                    Button { AudioPlayer.shared.play(album.tracks) } label: { Label("Reproducir", systemImage: "play.fill") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    Button { AudioPlayer.shared.play(album.tracks, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    DownloadAllButton(items: album.tracks)
                }
                .padding(.top, 12)
                let ids = album.tracks.map(\.id)
                let inMine = !ids.isEmpty && ids.allSatisfy { app.mySongs.contains($0) }
                Button {
                    Task { if inMine { await app.changeMyMusic(remove: ids) } else { await app.changeMyMusic(add: ids) } }
                } label: {
                    Label(inMine ? "En mi biblioteca" : "Agregar a mi biblioteca",
                          systemImage: inMine ? "checkmark" : "plus")
                }
                .buttonStyle(TicoButtonStyle(palette: pal, filled: !inMine))
                PinButton(pin: MusicPin(type: "album", id: album.cover.webAlbumKey, name: album.title))
                Button { app.playlistPick = PlaylistPick(songs: ids) } label: {
                    Label("Agregar a una playlist", systemImage: "text.badge.plus")
                }
                .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                .padding(.bottom, 12)

                LazyVStack(spacing: 0) {
                    ForEach(Array(album.tracks.enumerated()), id: \.element.id) { i, t in
                        Button { AudioPlayer.shared.play(album.tracks, startAt: i) } label: {
                            SongRow(song: t, number: t.track ?? i + 1).padding(.vertical, 11)
                        }
                        .buttonStyle(.plain)
                        .contextMenu { queueMenu(t) }
                        Divider().overlay(pal.panel).padding(.leading, 38)
                    }
                }
            }
            .padding(.horizontal)
            .padding(.bottom, 20)
        }
        .hidesMiniPlayerAtBottom()
        .navigationDestination(item: $openArtist) { ArtistView(name: $0.name) }
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
    }
}

// MARK: Mini reproductor y "Reproduciendo"

struct MiniPlayer: View {
    var body: some View {
        let player = AudioPlayer.shared
        VStack(spacing: 0) {
            // Suena música en otro aparato mío (y aquí no): «Sonando en <aparato>».
            if !player.isPlaying, let other = Aparatos.shared.playingElsewhere {
                SonandoEnBar(device: other)
            }
            player0
        }
    }

    @ViewBuilder
    private var player0: some View {
        let player = AudioPlayer.shared
        let pal = AppModel.shared.palette
        if let song = player.current {
            HStack(spacing: 12) {
                Group {
                    if let img = player.artwork {
                        if song.isRadio { ZStack { Color.white; Image(uiImage: img).resizable().scaledToFit().padding(3) } }
                        else { Image(uiImage: img).resizable().scaledToFill() }
                    }
                    else { ZStack { pal.panel; Image(systemName: song.isRadio ? "radio" : "music.note").foregroundStyle(pal.muted) } }
                }
                .frame(width: 44, height: 44)
                .clipShape(RoundedRectangle(cornerRadius: 6))
                VStack(alignment: .leading, spacing: 1) {
                    Text(song.title).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(1)
                    Text(song.isRadio ? "● En vivo · " + (player.liveTitle ?? song.songArtist) : song.songArtist)
                        .font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                }
                Spacer()
                Button { player.togglePlay() } label: {
                    Image(systemName: player.isPlaying ? "pause.fill" : "play.fill").font(.title2)
                }
                .frame(width: 40, height: 40)
                Button { player.next() } label: { Image(systemName: "forward.fill").font(.title3) }
                    .frame(width: 40, height: 40)
            }
            .foregroundStyle(pal.fg)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(pal.fg.opacity(0.08)))
            .padding(.horizontal, 8).padding(.bottom, 4)
            .contentShape(Rectangle())
            .onTapGesture { AppModel.shared.showNowPlaying = true }
        }
    }
}

struct NowPlayingView: View {
    @State private var scrub: Double?
    @State private var showQueue = false
    @State private var showSound = false
    /// Letra a pantalla completa (como Apple Music). Queda abierta para las canciones que siguen.
    @AppStorage("showLyrics") private var showLyrics = false
    @Environment(\.dismiss) private var dismiss

    private var lyricsMissing: Bool {
        guard let id = AudioPlayer.shared.current?.id else { return true }
        return LyricsStore.shared.missing(id)
    }

    var body: some View {
        let player = AudioPlayer.shared
        let pal = AppModel.shared.palette
        ZStack {
            LinearGradient(colors: [color(for: player.current?.albumName ?? "", pal).opacity(0.85), pal.bg],
                           startPoint: .top, endPoint: .bottom).ignoresSafeArea()
            VStack(spacing: 22) {
                let lyricsMode = showLyrics && !showQueue && !player.isRadio && !player.isListen && player.current != nil
                // Arriba: temporizador para dormir (luna) y Sonido (crossfade, autoplay y ecualizador).
                ZStack {
                    Capsule().fill(pal.fg.opacity(0.35)).frame(width: 40, height: 5)
                    HStack {
                        SleepTimerMenu()
                        if !player.isRadio && !player.isListen { JamButton() }
                        if !player.isRadio && !player.isListen { AparatosButton() }
                        Spacer()
                        // Calificar, posponer o excluir la canción; en libros y podcasts, un marcador con nota.
                        if !player.isRadio { NowPlayingMoreMenu(lyrics: lyricsMode) }
                        if !player.isRadio && !player.isListen {
                            Button { showSound = true } label: {
                                Image(systemName: "slider.vertical.3").font(.title3).foregroundStyle(pal.fg.opacity(0.7))
                                    .frame(width: 44, height: 44)
                            }
                            .accessibilityLabel("Sonido")
                        }
                    }
                }
                .padding(.top, 2)
                if lyricsMode, let song = player.current {
                    // Arriba la carátula chiquita con el nombre; la letra ocupa el resto de la pantalla.
                    HStack(spacing: 12) {
                        Group {
                            if let img = player.artwork { Image(uiImage: img).resizable().scaledToFill() }
                            else { ZStack { pal.panel; Image(systemName: "music.note").foregroundStyle(pal.muted) } }
                        }
                        .frame(width: 56, height: 56)
                        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .shadow(color: .black.opacity(0.35), radius: 8, y: 4)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(song.title).font(.headline).lineLimit(1)
                            Text(song.songArtist).font(.subheadline).foregroundStyle(pal.fg.opacity(0.7)).lineLimit(1)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        NowPlayingLibraryButtons(song: song)
                    }
                    LyricsExtrasNote(songId: song.id)
                    LyricsView(songId: song.id)
                        .frame(maxHeight: .infinity)
                        .transition(.opacity)
                    // Micrófono: bajar la voz para cantar encima (si el servidor tiene el karaoke instalado).
                    KaraokeBar(songId: song.id)
                } else if showQueue {
                    QueueList().transition(.opacity)
                } else {
                    Group {
                        if let img = player.artwork {
                            if player.isRadio { ZStack { Color.white; Image(uiImage: img).resizable().scaledToFit().padding(30) }.aspectRatio(1, contentMode: .fit) }
                            else { Image(uiImage: img).resizable().scaledToFit() }
                        }
                        else { ZStack { pal.panel; Image(systemName: player.isRadio ? "radio" : "music.note").font(.system(size: 80)).foregroundStyle(pal.muted) }.aspectRatio(1, contentMode: .fit) }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .shadow(color: .black.opacity(0.45), radius: 24, y: 12)
                    .scaleEffect(player.isPlaying ? 1 : 0.86)
                    .animation(.spring(duration: 0.4), value: player.isPlaying)
                    .frame(maxHeight: .infinity)
                }

                if let song = player.current, !lyricsMode {
                    HStack(alignment: .center, spacing: 14) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(song.title).font(.title3.weight(.bold)).lineLimit(1)
                            Text(song.isRadio ? (player.liveTitle ?? song.songArtist) : song.songArtist)
                                .font(.title3).foregroundStyle(pal.fg.opacity(0.7)).lineLimit(song.isRadio ? 2 : 1)
                            if song.isAtmos { AtmosBadge().padding(.top, 4) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if !song.notSong { NowPlayingLibraryButtons(song: song) }
                    }
                }

                if player.isRadio {
                    HStack(spacing: 8) {
                        Circle().fill(.red).frame(width: 9, height: 9).opacity(player.isPlaying ? 1 : 0.4)
                        Text(player.isPlaying ? "EN VIVO" : "EN PAUSA").font(.footnote.weight(.bold)).foregroundStyle(pal.fg.opacity(0.8))
                        Spacer()
                    }
                    .frame(height: 44)
                } else {
                VStack(spacing: 4) {
                    Slider(value: Binding(get: { scrub ?? player.position }, set: { scrub = $0 }),
                           in: 0...max(1, player.duration)) { editing in
                        if !editing, let s = scrub { player.seek(to: s); scrub = nil }
                    }
                    .tint(pal.fg)
                    HStack {
                        Text(formatTime(scrub ?? player.position))
                        Spacer()
                        Text("-" + formatTime(max(0, player.duration - (scrub ?? player.position))))
                    }
                    .font(.caption.monospacedDigit()).foregroundStyle(pal.fg.opacity(0.7))
                }
                }

                HStack {
                    Spacer()
                    Button { player.previous() } label: { Image(systemName: "backward.fill").font(.system(size: 34)) }
                    Spacer()
                    Button { player.togglePlay() } label: {
                        Image(systemName: player.isPlaying ? "pause.fill" : "play.fill").font(.system(size: 50))
                    }
                    .frame(width: 70)
                    Spacer()
                    Button { player.next() } label: { Image(systemName: "forward.fill").font(.system(size: 34)) }
                    Spacer()
                }

                VolumeSlider().frame(height: 30)

                HStack {
                    if player.isRadio {
                        Spacer()
                        AirPlayButton(tint: UIColor(pal.fg)).frame(width: 30, height: 30)
                        Spacer()
                    } else if player.isListen {
                        // Podcast o audiolibro: atrás 15 s, velocidad, AirPlay y adelante 30 s.
                        Button { player.seek(to: max(0, player.position - 15)) } label: { Image(systemName: "gobackward.15") }
                            .accessibilityLabel("Atrás 15 segundos")
                        Spacer()
                        Menu {
                            ForEach(Listen.speeds, id: \.self) { v in
                                Button { Listen.shared.setSpeed(v) } label: {
                                    if Listen.shared.speed == v { Label(speedText(v), systemImage: "checkmark") } else { Text(speedText(v)) }
                                }
                            }
                        } label: { Text(speedText(Listen.shared.speed)).font(.headline) }
                        .accessibilityLabel("Velocidad")
                        Spacer()
                        AirPlayButton(tint: UIColor(pal.fg)).frame(width: 30, height: 30)
                        Spacer()
                        Button { player.seek(to: min(player.duration, player.position + 30)) } label: { Image(systemName: "goforward.30") }
                            .accessibilityLabel("Adelante 30 segundos")
                    } else {
                    Button { withAnimation { showLyrics.toggle(); if showLyrics { showQueue = false } else { player.setKaraoke(false) } } } label: {
                        Image(systemName: lyricsMode ? "quote.bubble.fill" : "quote.bubble")
                            .foregroundStyle(lyricsMode ? pal.accent : pal.fg.opacity(lyricsMissing ? 0.3 : 0.7))
                    }
                    .accessibilityLabel("Letra")
                    Spacer()
                    Button { player.toggleShuffle() } label: {
                        Image(systemName: "shuffle").foregroundStyle(player.shuffled ? pal.accent : pal.fg.opacity(0.7))
                    }
                    Spacer()
                    AirPlayButton(tint: UIColor(pal.fg)).frame(width: 30, height: 30)
                    Spacer()
                    Button { player.cycleRepeat() } label: {
                        Image(systemName: player.repeatMode == .one ? "repeat.1" : "repeat")
                            .foregroundStyle(player.repeatMode == .off ? pal.fg.opacity(0.7) : pal.accent)
                    }
                    Spacer()
                    Button { withAnimation { showQueue.toggle(); if showQueue { showLyrics = false; player.setKaraoke(false) } } } label: {
                        Image(systemName: "list.bullet").foregroundStyle(showQueue ? pal.accent : pal.fg.opacity(0.7))
                    }
                    }
                }
                .font(.title3)
                .padding(.bottom, 10)
            }
            .foregroundStyle(pal.fg)
            .padding(.horizontal, 28)
            .frame(maxWidth: 620) // en iPad y Mac no se estira de lado a lado
        }
        .presentationDragIndicator(.hidden)
        .sheet(isPresented: $showSound) {
            NavigationStack {
                SoundSettingsView()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { showSound = false } } }
            }
        }
        .onChange(of: player.current == nil) { _, empty in if empty { dismiss() } }
        // La letra se pide apenas cambia la canción: así el botón ya sabe si hay o no.
        .task(id: player.current?.id) {
            if let s = player.current, !s.isRadio { await LyricsStore.shared.load(s.id) }
        }
    }
}

/// Botones de "Reproduciendo": agregar la canción a "Mi biblioteca" (ya agregada, el mismo botón la quita)
/// y, una vez agregada, descargarla al aparato.
struct NowPlayingLibraryButtons: View {
    let song: MediaItem
    @State private var askRemove = false
    @State private var busy = false

    var body: some View {
        let app = AppModel.shared
        let dm = DownloadManager.shared
        let pal = app.palette
        let inMine = app.mySongs.contains(song.id)
        HStack(spacing: 6) {
            if inMine {
                switch dm.state(song.id) {
                case nil, .failed?:
                    Button { dm.download(song, quality: .original) } label: {
                        Image(systemName: "arrow.down.circle").font(.system(size: 28)).frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Descargar")
                case .done?:
                    Image(systemName: "arrow.down.circle.fill").font(.system(size: 28)).foregroundStyle(pal.accent)
                        .frame(width: 44, height: 44)
                        .accessibilityLabel("Descargada")
                case .preparing?, .downloading?:
                    Button { dm.remove(song.id) } label: {
                        Group {
                            if case .downloading(let p)? = dm.state(song.id) { ProgressRing(value: p, size: 26) }
                            else { ProgressView().tint(pal.accent) }
                        }
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel("Detener descarga")
                }
            }
            Button {
                if inMine { askRemove = true }
                else { busy = true; Task { await app.changeMyMusic(add: [song.id]); busy = false } }
            } label: {
                Image(systemName: inMine ? "minus.circle" : "plus.circle.fill")
                    .font(.system(size: 28)).frame(width: 44, height: 44)
                    .foregroundStyle(inMine ? pal.fg.opacity(0.8) : pal.accent)
            }
            .disabled(busy)
            .accessibilityLabel(inMine ? "Quitar de mi biblioteca" : "Agregar a mi biblioteca")
        }
        .buttonStyle(.plain)
        .foregroundStyle(pal.fg)
        .confirmationDialog("¿Quitar “\(song.title)” de su biblioteca?", isPresented: $askRemove, titleVisibility: .visible) {
            Button("Quitar de mi biblioteca", role: .destructive) {
                // Como en Apple Music: si se quita de la biblioteca, también se borra la descarga.
                dm.remove(song.id)
                busy = true
                Task { await app.changeMyMusic(remove: [song.id]); busy = false }
            }
        } message: {
            Text(dm.state(song.id) == nil ? "Puede volver a agregarla cuando quiera." : "También se borrará la descarga de este aparato.")
        }
    }
}

struct QueueList: View {
    var body: some View {
        let player = AudioPlayer.shared
        let pal = AppModel.shared.palette
        VStack(alignment: .leading, spacing: 8) {
            Text("A continuación").font(.headline)
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(Array(player.queue.enumerated()), id: \.offset) { i, s in
                        if i > player.index, i == player.autoplayStart {
                            HStack(spacing: 6) {
                                Image(systemName: "infinity")
                                Text("Autoplay · música parecida").font(.headline)
                                Spacer()
                            }
                            .padding(.top, 14).padding(.bottom, 4)
                        }
                        if i > player.index {
                            Button { player.jump(to: i) } label: { SongRow(song: s, showArt: true).padding(.vertical, 6) }
                                .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
        .foregroundStyle(pal.fg)
        .frame(maxHeight: .infinity)
    }
}

/// «1×», «1.5×»…
func speedText(_ v: Double) -> String { (v == v.rounded() ? String(Int(v)) : String(v)) + "×" }
