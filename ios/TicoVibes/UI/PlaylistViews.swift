import SwiftUI

// Playlists de cada usuario, como en Apple Music: Biblioteca → Música → Playlists.
// Se crean con "Nueva playlist" o desde el menú de cualquier canción ("Agregar a una playlist…")
// y desde el botón "Agregar a una playlist" de cada álbum. Lo agregado también entra a "Mi biblioteca".

/// Portada de una playlist: las carátulas de 4 álbumes distintos en cuadrícula (o una sola si hay menos).
struct PlaylistCover: View {
    let playlist: Playlist
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let covers = coverIds(app)
        Group {
            if covers.count >= 4 {
                Grid(horizontalSpacing: 0, verticalSpacing: 0) {
                    GridRow { tile(covers[0], app); tile(covers[1], app) }
                    GridRow { tile(covers[2], app); tile(covers[3], app) }
                }
            } else if let first = covers.first {
                ServerImage(url: app.api.artURL(first), icon: "music.note.list")
            } else {
                ZStack {
                    LinearGradient(colors: [pal.panel, pal.bg], startPoint: .topLeading, endPoint: .bottomTrailing)
                    Image(systemName: "music.note.list").font(.title).foregroundStyle(pal.muted)
                }
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
    }

    private func tile(_ id: String, _ app: AppModel) -> some View {
        ServerImage(url: app.api.artURL(id), icon: "music.note")
            .aspectRatio(1, contentMode: .fill)
            .clipped()
    }

    private func coverIds(_ app: AppModel) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        // No materializar toda la playlist solo para pintar cuatro carátulas.
        for id in playlist.songs {
            guard let song = app.library.item(id), song.isAudio,
                  seen.insert(song.albumKey).inserted else { continue }
            out.append(song.id)
            if out.count == 4 { break }
        }
        // En Inicio acotado los IDs siguen siendo válidos para la ruta de arte autorizada.
        return out.isEmpty ? Array(playlist.songs.prefix(1)) : out
    }
}

struct PlaylistsView: View {
    @State private var importing = false
    @State private var askName = false
    @State private var newName = ""
    @State private var open: PlaylistRef?
    private struct AllSelection: Equatable {
        let url: URL
        let token: String
        let ids: [String]
    }
    private struct PrepareTask: Equatable {
        let selection: AllSelection
        let attempt: Int
    }
    @State private var prepare: AllSelection?
    @State private var prepared: AllSelection?
    @State private var preparedSongs: [MediaItem] = []
    @State private var prepareError: String?
    @State private var prepareAttempt = 0

    private func uniqueLocalSongs(_ ids: [String], app: AppModel) -> [MediaItem] {
        var seen = Set<String>()
        return ids.compactMap { id in
            guard seen.insert(id).inserted, let row = app.library.item(id), row.isAudio else { return nil }
            return row
        }
    }

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        // Las que están en una carpeta se ven dentro de la carpeta.
        let inFolders = Set(MusicaStore.shared.folders.flatMap(\.playlists))
        let list = app.playlists.filter { !inFolders.contains($0.id) }
        let client = app.api
        let ids = app.playlists.flatMap(\.songs)
        let selection = AllSelection(url: client.baseURL, token: client.token, ids: ids)
        // El buscador es el mismo de Música (MusicSearch.swift): con algo escrito muestra sus resultados.
        MusicSearchHost(prompt: "Artistas, álbumes o canciones") {
        List {
            Group {
                // Aleatorio y Descargar todo con las canciones de todas sus playlists.
                let all = uniqueLocalSongs(ids, app: app)
                // Las acciones globales siguen disponibles, pero solo una acción explícita
                // resuelve el conjunto seleccionado; abrir la lista no descarga todas las canciones.
                if !all.isEmpty && all.count == Set(ids).count {
                    SectionButtons(items: all).listRowBackground(pal.bg)
                } else if prepared == selection, !preparedSongs.isEmpty {
                    SectionButtons(items: preparedSongs).listRowBackground(pal.bg)
                    if preparedSongs.count < Set(ids).count {
                        Text("Algunas canciones ya no están disponibles.").font(.caption).foregroundStyle(pal.muted).listRowBackground(pal.bg)
                    }
                } else if !ids.isEmpty {
                    if prepare == selection && prepared != selection && prepareError == nil {
                        ProgressView("Preparando canciones…").listRowBackground(pal.bg)
                    } else {
                        Button("Preparar aleatorio y descargas de mis playlists") {
                            prepared = nil; preparedSongs = []; prepareError = nil
                            prepare = nil
                            // El contador permite repetir la petición aun con la misma selección.
                            prepare = selection
                            prepareAttempt += 1
                        }.listRowBackground(pal.bg)
                        if let prepareError, prepare == selection {
                            Text(prepareError).font(.caption).foregroundStyle(pal.muted).listRowBackground(pal.bg)
                        }
                    }
                }
                Button { newName = ""; askName = true } label: {
                    HStack(spacing: 14) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 6, style: .continuous).fill(pal.panel)
                            Image(systemName: "plus").font(.title2.weight(.semibold)).foregroundStyle(pal.accent)
                        }
                        .frame(width: 60, height: 60)
                        Text("Nueva playlist…").font(.headline).foregroundStyle(pal.accent)
                    }
                }
                .listRowBackground(pal.bg)
                // Traer una playlist de Spotify, Apple Music, YouTube Music, etc.
                Button { importing = true } label: {
                    HStack(spacing: 14) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 6, style: .continuous).fill(pal.panel)
                            Image(systemName: "square.and.arrow.down").font(.title2.weight(.semibold)).foregroundStyle(pal.accent)
                        }
                        .frame(width: 60, height: 60)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Importar playlist…").font(.headline).foregroundStyle(pal.accent)
                            Text("Spotify, Apple Music, YouTube Music y más").font(.caption).foregroundStyle(pal.muted)
                        }
                    }
                }
                .listRowBackground(pal.bg)
                DescribePlaylistRow().listRowBackground(pal.bg) // IaViews.swift
            }
            // Carpetas de playlists y playlists inteligentes (con reglas, se actualizan solas).
            PlaylistFolderRows()
            SmartPlaylistRows()
            ForEach(list) { p in
                NavigationLink(value: PlaylistRef(id: p.id)) {
                    HStack(spacing: 14) {
                        PlaylistCover(playlist: p).frame(width: 60, height: 60)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 5) {
                                if p.shared == true { Image(systemName: "person.2.fill").font(.caption).foregroundStyle(pal.accent) }
                                Text(p.name).foregroundStyle(pal.fg).lineLimit(1)
                            }
                            Text(songCount(p.songs.count)).font(.caption).foregroundStyle(pal.muted)
                        }
                    }
                }
                .contextMenu { playlistMenu(p) }
                .listRowBackground(pal.bg)
            }
            .onDelete { idx in
                let ids = idx.map { list[$0].id }
                Task { for id in ids { await app.deletePlaylist(id) } }
            }
            // Las que otras personas de la casa compartieron: cualquiera les agrega canciones.
            let shared = app.sharedPlaylists
            if !shared.isEmpty {
                Section {
                    ForEach(shared) { p in
                        NavigationLink(value: PlaylistRef(id: p.id)) {
                            HStack(spacing: 14) {
                                PlaylistCover(playlist: p).frame(width: 60, height: 60)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(p.name).foregroundStyle(pal.fg).lineLimit(1)
                                    Text("De \(p.ownerName ?? "otra persona") · \(songCount(p.songs.count))").font(.caption).foregroundStyle(pal.muted)
                                }
                            }
                        }
                        .contextMenu { playlistMenu(p) }
                        .listRowBackground(pal.bg)
                    }
                } header: {
                    Label("Compartidas por tus amigos", systemImage: "person.2.fill").foregroundStyle(pal.muted)
                }
            }
        }
        .listStyle(.plain)
        .overlay {
            if app.playlists.isEmpty && app.sharedPlaylists.isEmpty {
                VStack(spacing: 8) {
                    Image(systemName: "music.note.list").font(.largeTitle).foregroundStyle(pal.muted)
                    Text("Todavía no tiene playlists").font(.headline).foregroundStyle(pal.fg)
                    Text("Toque “Nueva playlist…”, o mantenga presionada una canción y elija “Agregar a una playlist…”.")
                        .font(.subheadline).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                }
                .padding(.horizontal, 30)
            }
        }
        }
        .alert("Nueva playlist", isPresented: $askName) {
            TextField("Nombre", text: $newName)
            Button("Cancelar", role: .cancel) {}
            Button("Crear") {
                let name = newName.trimmingCharacters(in: .whitespaces)
                guard !name.isEmpty else { return }
                Task { if let p = await app.createPlaylist(name: name) { open = PlaylistRef(id: p.id) } }
            }
        }
        .sheet(isPresented: $importing) { ImportPlaylistSheet { open = PlaylistRef(id: $0) } }
        .navigationDestination(item: $open) { PlaylistView(id: $0.id) }
        .task(id: selection) {
            // Al cambiar cuenta, ruta o membresía se descarta cualquier preparación previa.
            if prepare != selection { prepare = nil; prepared = nil; preparedSongs = []; prepareError = nil }
        }
        .task(id: PrepareTask(selection: selection, attempt: prepareAttempt)) {
            guard let selected = prepare, selected == selection else { return }
            do {
                var seen = Set<String>()
                let unique = selected.ids.filter { seen.insert($0).inserted }
                let rows = try await client.catalogDetails(unique).filter(\.isAudio)
                try Task.checkCancellation()
                guard app.api.baseURL == selected.url, app.api.token == selected.token,
                      app.playlists.flatMap(\.songs) == selected.ids, prepare == selected else { return }
                preparedSongs = rows
                prepared = selected
                if rows.isEmpty { prepareError = "No hay canciones disponibles." }
            } catch {
                guard !Task.isCancelled, app.api.baseURL == selected.url, app.api.token == selected.token,
                      app.playlists.flatMap(\.songs) == selected.ids, prepare == selected else { return }
                prepareError = error.localizedDescription
                prepared = selected
            }
        }
        .navigationTitle("Playlists")
        .ticoScreen()
    }
}

struct PlaylistView: View {
    let id: String
    @State private var askName = false
    @State private var newName = ""
    @State private var askDelete = false
    private struct Selection: Equatable {
        let url: URL
        let token: String
        let ids: [String]
        let retry: Int
    }
    @State private var resolvedFor: Selection?
    @State private var remoteSongs: [MediaItem] = []
    @State private var failure: String?
    @State private var retry = 0
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        if let p = app.playlists.first(where: { $0.id == id }) ?? app.sharedPlaylists.first(where: { $0.id == id }) {
            let own = app.playlists.contains { $0.id == id }
            let client = app.api
            let selection = Selection(url: client.baseURL, token: client.token, ids: p.songs, retry: retry)
            let local = app.songs(of: p).filter(\.isAudio)
            let completeLocal = local.map(\.id) == p.songs
            let resolved = resolvedFor == selection
            let songs = completeLocal ? local : (resolved ? remoteSongs : [])
            let completeOrder = songs.map(\.id) == p.songs
            let total = songs.reduce(0.0) { $0 + ($1.duration ?? 0) }
            List {
                VStack(spacing: 6) {
                    PlaylistCover(playlist: p)
                        .frame(maxWidth: 240)
                        .shadow(color: .black.opacity(0.4), radius: 16, y: 8)
                        .padding(.top, 8).padding(.bottom, 10)
                    Text(p.name).font(.title2.weight(.bold)).foregroundStyle(pal.fg).multilineTextAlignment(.center)
                    if !own {
                        Label("Playlist de \(p.ownerName ?? "otra persona") · todos pueden agregar", systemImage: "person.2.fill")
                            .font(.caption).foregroundStyle(pal.accent)
                    } else if p.shared == true {
                        Label("Compartida con tus amigos", systemImage: "person.2.fill").font(.caption).foregroundStyle(pal.accent)
                    }
                    Text([songCount(songs.count), durationText(total)].compactMap { $0 }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(pal.muted)
                    if let pend = p.pending, !pend.isEmpty {
                        Label(pendingText(pend.count, from: p.importedFrom),
                              systemImage: "hourglass")
                            .font(.caption).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                    }
                    if resolved && !completeOrder && !songs.isEmpty {
                        Text("Algunas canciones no están disponibles.").font(.caption).foregroundStyle(pal.muted)
                    }
                    if resolved, let failure, !songs.isEmpty {
                        Text(failure).font(.caption).foregroundStyle(pal.muted)
                        Button("Reintentar") { retry += 1 }
                    }
                    if !songs.isEmpty {
                        HStack(spacing: 14) {
                            Button { AudioPlayer.shared.play(songs) } label: { Label("Reproducir", systemImage: "play.fill") }
                                .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                            Button { AudioPlayer.shared.play(songs, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                                .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                            DownloadAllButton(items: songs)
                        }
                        .padding(.top, 12)
                    } else if !p.songs.isEmpty && !completeLocal {
                        if resolved, let failure {
                            Text(failure).font(.subheadline).foregroundStyle(pal.muted)
                            Button("Reintentar") { retry += 1 }
                        } else if !resolved {
                            ProgressView("Cargando canciones…")
                        } else {
                            Text("No hay canciones disponibles en esta playlist.").foregroundStyle(pal.muted)
                        }
                    } else {
                        Text("Esta playlist está vacía. Mantenga presionada una canción y elija “Agregar a una playlist…”, o use el botón de cada álbum.")
                            .font(.subheadline).foregroundStyle(pal.muted).multilineTextAlignment(.center).padding(.top, 12)
                    }
                }
                .frame(maxWidth: .infinity)
                .listRowBackground(pal.bg)
                .listRowSeparator(.hidden)

                ForEach(Array(songs.enumerated()), id: \.offset) { i, s in
                    Button { AudioPlayer.shared.play(songs, startAt: i) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            SongRow(song: s, showArt: true)
                            // En las compartidas: quién la agregó (como en Spotify).
                            if p.shared == true, let who = p.addedByName?[s.id], who != app.user?.name {
                                Text("Agregada por \(who)").font(.caption2).foregroundStyle(pal.muted).padding(.leading, 58)
                            }
                        }
                    }
                        .listRowBackground(pal.bg)
                        .contextMenu {
                            queueMenu(s)
                            Button(role: .destructive) { Task { await app.changePlaylist(p.id, remove: [s.id]) } } label: {
                                Label("Quitar de esta playlist", systemImage: "minus.circle")
                            }
                        }
                }
                .onDelete { idx in
                    let ids = idx.map { songs[$0].id }
                    Task { await app.changePlaylist(p.id, remove: ids) }
                }
                .onMove { from, to in
                    // Una respuesta incompleta (p. ej. permisos revocados) no debe borrar IDs.
                    guard completeOrder else { return }
                    var order = songs.map(\.id)
                    order.move(fromOffsets: from, toOffset: to)
                    Task { await app.changePlaylist(p.id, order: order) }
                }
            }
            .listStyle(.plain)
            .task(id: selection) {
                resolvedFor = nil; remoteSongs = []; failure = nil
                guard !completeLocal else { return }
                do {
                    let rows = try await client.catalogDetails(p.songs).filter(\.isAudio)
                    try Task.checkCancellation()
                    guard app.api.baseURL == client.baseURL, app.api.token == client.token,
                          (app.playlists + app.sharedPlaylists).first(where: { $0.id == id })?.songs == p.songs else { return }
                    remoteSongs = rows
                    resolvedFor = selection
                } catch {
                    guard !Task.isCancelled, app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                    // Un fallo de red no provoca una descarga completa del catálogo.
                    // Los datos locales se conservan solo en el caso explícito de un servidor antiguo o desconexión.
                    switch error {
                    case CatalogPageError.legacy, ApiError.notFound, ApiError.server(400, _), ApiError.offline(_):
                        remoteSongs = local
                    default: remoteSongs = []
                    }
                    failure = error.localizedDescription
                    resolvedFor = selection
                }
            }
            .toolbar {
                if own { ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button { Task { await app.changePlaylist(p.id, shared: !(p.shared ?? false)) } } label: {
                            p.shared == true ? Label("Dejar de compartir", systemImage: "person.2.slash")
                                : Label("Compartir con mis amigos", systemImage: "person.2")
                        }
                        Button { newName = p.name; askName = true } label: { Label("Cambiar nombre", systemImage: "pencil") }
                        MoveToFolderMenu(playlistId: p.id)
                        let pin = MusicPin(type: "playlist", id: p.id, name: p.name)
                        Button { Task { await MusicaStore.shared.togglePin(pin) } } label: {
                            MusicaStore.shared.isPinned(pin) ? Label("Quitar de arriba", systemImage: "pin.slash") : Label("Fijar arriba", systemImage: "pin")
                        }
                        Button(role: .destructive) { askDelete = true } label: { Label("Borrar playlist", systemImage: "trash") }
                    } label: { Image(systemName: "ellipsis.circle") }
                } }
                if songs.count > 1 && completeOrder { ToolbarItem(placement: .primaryAction) { EditButton() } }
            }
            .alert("Cambiar nombre", isPresented: $askName) {
                TextField("Nombre", text: $newName)
                Button("Cancelar", role: .cancel) {}
                Button("Guardar") {
                    let name = newName.trimmingCharacters(in: .whitespaces)
                    if !name.isEmpty && name != p.name { Task { await app.changePlaylist(p.id, name: name) } }
                }
            }
            .confirmationDialog("¿Borrar la playlist “\(p.name)”?", isPresented: $askDelete, titleVisibility: .visible) {
                Button("Borrar playlist", role: .destructive) {
                    dismiss()
                    Task { await app.deletePlaylist(p.id) }
                }
            } message: { Text("Las canciones siguen en su biblioteca.") }
            .hidesMiniPlayerAtBottom()
            .navigationBarTitleDisplayMode(.inline)
            .ticoScreen()
        } else {
            Text("Esta playlist ya no existe.").foregroundStyle(pal.muted).ticoScreen()
        }
    }
}

/// Hoja para elegir a qué playlist van una o varias canciones (o crear una nueva con ellas).
struct PlaylistPickerSheet: View {
    let songs: [String]
    @State private var askName = false
    @State private var newName = ""
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        NavigationStack {
            List {
                Button { newName = ""; askName = true } label: {
                    HStack(spacing: 14) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 6, style: .continuous).fill(pal.panel)
                            Image(systemName: "plus").font(.title3.weight(.semibold)).foregroundStyle(pal.accent)
                        }
                        .frame(width: 48, height: 48)
                        Text("Nueva playlist…").foregroundStyle(pal.accent)
                    }
                }
                .listRowBackground(pal.bg)
                if let code = JamClient.shared.code {
                    Button {
                        Task { await JamClient.shared.add(songs); dismiss() }
                    } label: {
                        Label("Agregar a Escuchar juntos (\(code))", systemImage: "person.2.wave.2.fill").foregroundStyle(pal.accent)
                    }
                    .listRowBackground(pal.bg)
                }
                ForEach(app.playlists + app.sharedPlaylists) { p in
                    let has = songs.allSatisfy { p.songs.contains($0) }
                    Button {
                        busy = true
                        Task { await app.changePlaylist(p.id, add: songs); dismiss() }
                    } label: {
                        HStack(spacing: 14) {
                            PlaylistCover(playlist: p).frame(width: 48, height: 48)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.name).foregroundStyle(pal.fg).lineLimit(1)
                                Text(has ? "Ya está aquí" : songCount(p.songs.count)).font(.caption).foregroundStyle(pal.muted)
                            }
                            Spacer()
                            if has { Image(systemName: "checkmark").foregroundStyle(pal.accent) }
                        }
                    }
                    .disabled(has || busy)
                    .listRowBackground(pal.bg)
                }
            }
            .listStyle(.plain)
            .navigationTitle(songs.count == 1 ? "Agregar a una playlist" : "Agregar \(songs.count) canciones")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } } }
            .alert("Nueva playlist", isPresented: $askName) {
                TextField("Nombre", text: $newName)
                Button("Cancelar", role: .cancel) {}
                Button("Crear") {
                    let name = newName.trimmingCharacters(in: .whitespaces)
                    guard !name.isEmpty else { return }
                    busy = true
                    Task { await app.createPlaylist(name: name, songs: songs); dismiss() }
                }
            }
            .ticoScreen()
        }
        .presentationDetents([.medium, .large])
    }
}

/// Importar una playlist: se pega el enlace (o la lista) y el servidor la arma con lo que hay; lo que falta se pide.
struct ImportPlaylistSheet: View {
    var opened: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var url = ""
    @State private var text = ""
    @State private var name = ""
    @State private var pedir = true
    @State private var busy = false
    @State private var message: String?
    @State private var result: Api.ImportResult?

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            Form {
                Section {
                    TextField("https://open.spotify.com/playlist/…", text: $url)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                } header: { Text("Enlace de la playlist") } footer: {
                    Text("Spotify, Apple Music, YouTube Music, Amazon Music, TIDAL, Deezer, SoundCloud, Pandora, Qobuz o Audiomack. Debe ser pública.")
                }
                Section {
                    TextEditor(text: $text).frame(minHeight: 110).font(.callout)
                } header: { Text("O pegue la lista de canciones") } footer: {
                    Text("Una por línea («Artista - Canción») o el CSV que exportan tunemymusic.com o soundiiz.com, por si el enlace no funciona.")
                }
                Section {
                    TextField("Nombre (opcional)", text: $name)
                    Toggle("Pedir las canciones que falten", isOn: $pedir)
                }
                if let message {
                    Section { Text(message).foregroundStyle(result == nil ? .red : pal.fg) }
                }
            }
            .navigationTitle("Importar playlist")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cerrar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() }
                    else if let r = result { Button("Abrir") { dismiss(); opened(r.playlist.id) } }
                    else { Button("Importar") { Task { await run() } }.disabled(url.trimmingCharacters(in: .whitespaces).isEmpty && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) }
                }
            }
        }
    }

    private func run() async {
        busy = true; message = "Leyendo la playlist y buscando cada canción…"
        defer { busy = false }
        let u = url.trimmingCharacters(in: .whitespaces)
        do {
            let r = try await AppModel.shared.importPlaylist(url: u, text: u.isEmpty ? text : "", name: name.trimmingCharacters(in: .whitespaces), pedir: pedir)
            result = r
            var m = "\(r.found) de \(r.total) canciones ya estaban en TicoVibes."
            if r.missing > 0 {
                m += r.missing == 1 ? " Falta 1" : " Faltan \(r.missing)"
                if r.requested > 0 { m += " (\(r.requested) quedaron pedidas)" }
                m += "; se agregan solas cuando lleguen."
            } else { m += " ¡Están todas!" }
            message = m
        } catch ApiError.notFound {
            message = "No encontré esa playlist. Revise que sea pública, o pegue la lista de canciones."
        } catch {
            message = error.localizedDescription
        }
    }
}

func pendingText(_ n: Int, from: String?) -> String {
    let what = n == 1 ? "1 canción todavía no está" : "\(n) canciones todavía no están"
    let src = from.map { " (de \($0))" } ?? ""
    return what + " en TicoVibes" + src + ": se agregan solas cuando lleguen."
}

func songCount(_ n: Int) -> String { n == 1 ? "1 canción" : "\(n) canciones" }
