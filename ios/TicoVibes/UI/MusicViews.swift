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
    @State private var query = ""
    @State private var scope: MusicScope = .all
    // Lo que se abre desde el buscador. Va en el estado de esta pantalla (no en enlaces dentro de los
    // resultados): al tocar un resultado iOS cierra el buscador, los resultados desaparecen y el enlace se perdía.
    @State private var openArtist: ArtistRef?
    @State private var openAlbum: Album?
    @State private var keepQuery: String?
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let lib = app.library
        let mine = app.myLibrary
        let q = query.trimmingCharacters(in: .whitespaces)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if q.isEmpty { ConnectionBanner().padding(.bottom, 8) }
                if !q.isEmpty {
                    MusicSearchResults(query: q, library: scope == .mine ? mine : lib,
                                       onArtist: { keepQuery = query; openArtist = ArtistRef(name: $0) },
                                       onAlbum: { keepQuery = query; openAlbum = $0 },
                                       onSong: { keepQuery = query })
                } else if lib.music.isEmpty {
                    Text("Todavía no hay música. Cuando agregues una biblioteca de música en la PC, aparecerá aquí.")
                        .foregroundStyle(pal.muted).padding()
                    requestsLink(pal, lib)
                } else {
                    ForEach(MusicList.allCases.filter { $0 != .atmos || !mine.atmosAlbums.isEmpty }, id: \.self) { list in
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

                    requestsLink(pal, lib)

                    // Debajo de la lista va todo lo que era Explorar (pedido de Hernan, 2026-12-12).
                    // Aleatorio y Descargar todo están dentro de cada sección.
                    ExploreSections(musicOnly: true).padding(.top, 18)
                }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Artistas, álbumes o canciones")
        .searchScopes($scope, activation: .onSearchPresentation) {
            ForEach(MusicScope.allCases, id: \.self) { Text($0.rawValue).tag($0) }
        }
        // Al volver de un resultado, el buscador sigue con lo que se había escrito (como en Apple Music).
        .onChange(of: query) { _, new in
            if new.isEmpty, let k = keepQuery { keepQuery = nil; query = k }
        }
        .navigationDestination(item: $openArtist) { ArtistView(name: $0.name) }
        .navigationDestination(item: $openAlbum) { AlbumView(album: $0) }
        // Bajar para actualizar (lo tenían Explorar y Biblioteca; se perdió en el rediseño).
        .refreshable { await app.refresh() }
        .hidesMiniPlayerAtBottom()
        .navigationTitle("Música")
        .profileButton()
        .ticoScreen()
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

/// Resultados del buscador de Música, como en Apple Music: Artistas, Álbumes y Canciones.
/// No distingue mayúsculas ni tildes ("cancion" encuentra "Canción").
struct MusicSearchResults: View {
    let query: String
    let library: Library
    var onArtist: (String) -> Void = { _ in }
    var onAlbum: (Album) -> Void = { _ in }
    var onSong: () -> Void = {}
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let lib = library
        let hit: (String) -> Bool = { $0.localizedStandardContains(query) }
        let artists = Array(lib.artists.filter(hit).prefix(8))
        let albums = Array(lib.albums.filter { hit($0.title) || hit($0.artist) }
            .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }.prefix(12))
        let songs = Array(lib.songs.filter { hit($0.title) || hit($0.songArtist) || hit($0.albumName) }.prefix(60))
        VStack(alignment: .leading, spacing: 0) {
            if artists.isEmpty && albums.isEmpty && songs.isEmpty {
                Text("Nada coincide con “\(query)”.").foregroundStyle(pal.muted).padding()
            }
            if !artists.isEmpty {
                sectionTitle("Artistas", pal)
                ForEach(artists, id: \.self) { name in
                    Button { onArtist(name) } label: {
                        HStack(spacing: 12) {
                            let first = lib.albums(by: name).first
                            ServerImage(url: first.map { app.api.artURL($0.cover.id) }, title: "", icon: "music.mic")
                                .frame(width: 48, height: 48).clipShape(Circle())
                            Text(name).foregroundStyle(pal.fg).lineLimit(1)
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(pal.muted)
                        }
                        .padding(.vertical, 6)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal)
                    Divider().overlay(pal.panel).padding(.leading, 76)
                }
            }
            if !albums.isEmpty {
                sectionTitle("Álbumes", pal)
                AlbumGrid(albums: albums, onTap: onAlbum)
            }
            if !songs.isEmpty {
                sectionTitle("Canciones", pal)
                LazyVStack(spacing: 0) {
                    ForEach(Array(songs.enumerated()), id: \.element.id) { i, s in
                        Button { onSong(); AudioPlayer.shared.play(songs, startAt: i) } label: {
                            SongRow(song: s, showArt: true).padding(.vertical, 6)
                        }
                        .buttonStyle(.plain)
                        .contextMenu { queueMenu(s) }
                        Divider().overlay(pal.panel).padding(.leading, 58)
                    }
                }
                .padding(.horizontal)
            }
        }
        .padding(.bottom, 20)
    }

    private func sectionTitle(_ text: String, _ pal: TicoPalette) -> some View {
        Text(text).font(.title2.weight(.bold)).foregroundStyle(pal.fg)
            .padding(.horizontal).padding(.top, 16).padding(.bottom, 8)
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
                if let onTap {
                    Button { onTap(a) } label: { label }.buttonStyle(.plain)
                } else {
                    NavigationLink(value: a) { label }.buttonStyle(.plain)
                }
            }
        }
        .padding(.horizontal)
    }
}

struct AlbumsView: View {
    let title: String
    let albums: [Album]
    /// Todo TicoVibes, para el selector "TicoVibes | Mi biblioteca" del buscador.
    var allAlbums: [Album] = []
    var root = true
    var mine = false
    @State private var query = ""
    @State private var scope: MusicScope = .mine
    var body: some View {
        let pal = AppModel.shared.palette
        let q = query.trimmingCharacters(in: .whitespaces)
        let searchAll = !q.isEmpty && scope == .all && !allAlbums.isEmpty
        let base = searchAll ? allAlbums : albums
        // No distingue mayúsculas ni tildes, igual que el buscador de Música.
        let shown = q.isEmpty ? base : base.filter { $0.title.localizedStandardContains(q) || $0.artist.localizedStandardContains(q) }
        let v = ScrollView {
            if !q.isEmpty && shown.isEmpty { Text("Nada coincide con “\(q)”.").foregroundStyle(pal.muted).padding().frame(maxWidth: .infinity) }
            else if mine && shown.isEmpty { EmptyMyLibrary().padding().frame(maxWidth: .infinity) }
            else {
                VStack(alignment: .leading) {
                    if mine && !searchAll { SectionButtons(items: shown.flatMap(\.tracks)).padding(.horizontal) }
                    AlbumGrid(albums: shown)
                }
                .padding(.vertical)
            }
        }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar álbumes")
            .searchScopes($scope, activation: .onSearchPresentation) {
                ForEach(MusicScope.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .navigationTitle(title)
            .ticoScreen()
        if root { v.mediaDestinations() } else { v }
    }
}

struct ArtistsView: View {
    @State private var query = ""
    @State private var scope: MusicScope = .mine
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let mine = app.myLibrary
        let q = query.trimmingCharacters(in: .whitespaces)
        // "TicoVibes" busca en todo el servidor; "Mi biblioteca", solo en lo que el usuario agregó.
        let lib = !q.isEmpty && scope == .all ? app.library : mine
        let artists = q.isEmpty ? lib.artists : lib.artists.filter { $0.localizedStandardContains(q) }
        List {
            if q.isEmpty && !mine.music.isEmpty { SectionButtons(items: mine.music).listRowBackground(pal.bg) }
            ForEach(artists, id: \.self) { name in
                NavigationLink(value: ArtistRef(name: name)) {
                    HStack(spacing: 12) {
                        let first = lib.albums(by: name).first
                        ServerImage(url: first.map { app.api.artURL($0.cover.id) }, title: "", icon: "music.mic")
                            .frame(width: 48, height: 48).clipShape(Circle())
                        Text(name).foregroundStyle(pal.fg)
                    }
                }
                .listRowBackground(pal.bg)
            }
        }
        .listStyle(.plain)
        .overlay {
            if !q.isEmpty && artists.isEmpty { Text("Nada coincide con “\(q)”.").foregroundStyle(pal.muted).padding() }
            else if artists.isEmpty { EmptyMyLibrary().padding() }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar artistas")
        .searchScopes($scope, activation: .onSearchPresentation) {
            ForEach(MusicScope.allCases, id: \.self) { Text($0.rawValue).tag($0) }
        }
        .navigationTitle("Artistas")
        .ticoScreen()
    }
}

struct ArtistView: View {
    let name: String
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
                AlbumGrid(albums: albums)
            }
            .padding(.top)
        }
        .navigationTitle(name)
        .ticoScreen()
    }
}

struct SongsView: View {
    @State private var query = ""
    @State private var scope: MusicScope = .mine
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let q = query.trimmingCharacters(in: .whitespaces)
        let searchAll = !q.isEmpty && scope == .all
        let base = searchAll ? app.library.songs : app.myLibrary.songs
        let songs = q.isEmpty ? base : base.filter { $0.title.localizedStandardContains(q) || $0.songArtist.localizedStandardContains(q) || $0.albumName.localizedStandardContains(q) }
        List {
            if !songs.isEmpty && !searchAll { SectionButtons(items: songs).listRowBackground(pal.bg) }
            ForEach(Array(songs.enumerated()), id: \.element.id) { i, s in
                Button { AudioPlayer.shared.play(songs, startAt: i) } label: { SongRow(song: s, showArt: true) }
                    .listRowBackground(pal.bg)
                    .contextMenu { queueMenu(s) }
            }
        }
        .listStyle(.plain)
        .overlay {
            if !q.isEmpty && songs.isEmpty { Text("Nada coincide con “\(q)”.").foregroundStyle(pal.muted).padding() }
            else if songs.isEmpty { EmptyMyLibrary().padding() }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar canciones")
        .searchScopes($scope, activation: .onSearchPresentation) {
            ForEach(MusicScope.allCases, id: \.self) { Text($0.rawValue).tag($0) }
        }
        .navigationTitle("Canciones")
        .ticoScreen()
    }
}

@MainActor @ViewBuilder
func queueMenu(_ s: MediaItem) -> some View {
    Button { AudioPlayer.shared.playNext(s) } label: { Label("Reproducir después", systemImage: "text.insert") }
    Button { AudioPlayer.shared.addToQueue(s) } label: { Label("Agregar a la cola", systemImage: "text.append") }
    Button { AppModel.shared.playlistPick = PlaylistPick(songs: [s.id]) } label: { Label("Agregar a una playlist…", systemImage: "text.badge.plus") }
    downloadMenu(s)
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
                NavigationLink(value: ArtistRef(name: album.artist)) {
                    Text(album.artist).font(.title3).foregroundStyle(pal.accent)
                }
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
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
    }
}

// MARK: Mini reproductor y "Reproduciendo"

struct MiniPlayer: View {
    var body: some View {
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
                // Arriba: temporizador para dormir (luna) y Sonido (crossfade, autoplay y ecualizador).
                ZStack {
                    Capsule().fill(pal.fg.opacity(0.35)).frame(width: 40, height: 5)
                    HStack {
                        SleepTimerMenu()
                        if !player.isRadio { JamButton() }
                        Spacer()
                        if !player.isRadio {
                            Button { showSound = true } label: {
                                Image(systemName: "slider.vertical.3").font(.title3).foregroundStyle(pal.fg.opacity(0.7))
                                    .frame(width: 44, height: 44)
                            }
                            .accessibilityLabel("Sonido")
                        }
                    }
                }
                .padding(.top, 2)
                let lyricsMode = showLyrics && !showQueue && !player.isRadio && player.current != nil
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
                        if !song.isRadio { NowPlayingLibraryButtons(song: song) }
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
