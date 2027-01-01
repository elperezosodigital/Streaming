import SwiftUI

// Pantallas de lo nuevo de la música (iguales a Android: ui/MusicaUi.kt, y a la web: musica.js).

private func plural(_ n: Int, _ one: String, _ many: String) -> String { "\(n) \(n == 1 ? one : many)" }
private let meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"]
private let letrasDia = ["D", "L", "K", "M", "J", "V", "S"]
private func dayOf(_ iso: String) -> DateComponents? {
    let p = iso.split(separator: "-").compactMap { Int($0) }
    guard p.count == 3 else { return nil }
    var c = DateComponents(year: p[0], month: p[1], day: p[2])
    if let d = Calendar.current.date(from: c) { c.weekday = Calendar.current.component(.weekday, from: d) }
    return c
}
private func dayText(_ iso: String) -> String {
    guard let c = dayOf(iso), let d = c.day, let m = c.month else { return iso }
    return "\(d) de \(meses[m - 1])"
}
@MainActor private func playSongs(_ ids: [String]) { AppModel.shared.withSongs(ids) { AudioPlayer.shared.play($0) } }

/// Un renglón de menú como los de Música (ícono, texto y flecha).
struct MusicaLinkRow: View {
    let title: String
    let icon: String
    var body: some View {
        let pal = AppModel.shared.palette
        HStack(spacing: 14) {
            Image(systemName: icon).font(.title3).foregroundStyle(pal.accent).frame(width: 30)
            Text(title).font(.title3).foregroundStyle(pal.fg)
            Spacer()
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(pal.muted)
        }
        .padding(.vertical, 12)
        .contentShape(Rectangle())
    }
}

// MARK: Arriba de Música: «Seguir donde ibas» y lo fijado

struct MusicaHomeTop: View {
    var body: some View {
        let pal = AppModel.shared.palette
        let cloud = CloudQueue.shared
        let store = MusicaStore.shared
        VStack(alignment: .leading, spacing: 12) {
            if let c = cloud.offer {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Seguir donde ibas en \(c.device ?? "otro aparato")").font(.headline).foregroundStyle(pal.fg)
                    Text("\(c.title ?? "Música")\(c.artist.map { " — \($0)" } ?? "") · \(formatTime(c.position ?? 0)) · \(plural(c.count ?? c.ids.count, "canción", "canciones")) en la fila")
                        .font(.footnote).foregroundStyle(pal.muted)
                    HStack(spacing: 10) {
                        Button { cloud.resume(c) } label: { Label("Seguir aquí", systemImage: "play.fill") }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: true))
                            .disabled(cloud.resuming)
                        Button { cloud.dismiss() } label: { Text("Ahora no") }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    }
                    if let error = cloud.resumeError {
                        Text(error).font(.caption).foregroundStyle(pal.muted)
                    }
                }
                .overlay(alignment: .topTrailing) { if cloud.resuming { ProgressView().padding(4) } }
                .padding(14)
                .background(pal.panel, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .padding(.horizontal)
            }
            if !store.pins.isEmpty {
                Text("Fijados").font(.title3.weight(.bold)).foregroundStyle(pal.fg).padding(.horizontal)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(alignment: .top, spacing: 12) {
                        ForEach(store.pins) { PinCard(pin: $0) }
                    }
                    .padding(.horizontal)
                }
            }
        }
        .padding(.bottom, 6)
        .task {
            await cloud.check()
            await store.loadPins()
        }
    }
}

/// Una tarjeta de lo fijado: se abre su pantalla.
struct PinCard: View {
    let pin: MusicPin
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let album = pin.type == "album" ? app.library.albums.first { $0.cover.webAlbumKey == pin.id } : nil
        NavigationLink {
            switch pin.type {
            case "album": if let album { AlbumView(album: album) } else if app.library.isPartial { CatalogGroupLookup(pin: pin) } else { Text("Ese álbum ya no está.").foregroundStyle(pal.muted).ticoScreen() }
            case "artista": ArtistView(name: pin.id)
            case "playlist": PlaylistView(id: pin.id)
            default: SmartPlaylistView(id: pin.id)
            }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Group {
                    if let album { ServerImage(url: app.api.artURL(album.cover.id), title: album.title, icon: "music.note") }
                    else if pin.type == "playlist", let p = (app.playlists + app.sharedPlaylists).first(where: { $0.id == pin.id }) { PlaylistCover(playlist: p) }
                    else {
                        ZStack {
                            pal.panel
                            if pin.type == "artista" { Text(String(pin.name.prefix(1)).uppercased()).font(.largeTitle.bold()).foregroundStyle(pal.muted) }
                            else { Image(systemName: "gearshape.2").font(.largeTitle).foregroundStyle(pal.muted) }
                        }
                    }
                }
                .frame(width: 130, height: 130)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                Text(pin.name).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(1)
                Text(pin.type == "album" ? "Álbum" : pin.type == "artista" ? "Artista" : pin.type == "playlist" ? "Playlist" : "Playlist inteligente")
                    .font(.caption).foregroundStyle(pal.muted)
            }
            .frame(width: 130)
        }
        .buttonStyle(.plain)
    }
}

/// Un álbum o artista del que solo se sabe el nombre (fijado, o «Ir al artista»): busca su grupo y lo abre.
struct CatalogGroupLookup: View {
    let pin: MusicPin
    @State private var row: MusicCatalogRow?
    @State private var failure: String?
    @State private var retry = 0
    var body: some View {
        let app = AppModel.shared
        ZStack {
            if let row {
                if row.kind == "artist" { MusicCatalogArtistView(row: row) } else { MusicCatalogAlbumView(row: row) }
            } else if let failure {
                VStack(spacing: 12) {
                    Text(failure).foregroundStyle(app.palette.muted)
                    Button("Reintentar") { retry += 1 }.buttonStyle(TicoButtonStyle(palette: app.palette, filled: false))
                }.padding()
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .navigationTitle(pin.name)
        .ticoScreen()
        .task(id: "\(app.api.baseURL)|\(app.api.token)|\(pin.key)|\(retry)") {
            row = nil; failure = nil
            let api = app.api
            do {
                let found = try await api.catalogGroup(pin: pin)
                guard !Task.isCancelled, app.api.baseURL == api.baseURL, app.api.token == api.token else { return }
                if let found { row = found }
                else { failure = pin.type == "artista" ? "Ese artista ya no está." : "Ese álbum ya no está." }
            } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
    }
}

/// «Fijar arriba» / «Quitar de arriba» (hasta 6, como en Spotify).
struct PinButton: View {
    let pin: MusicPin
    @State private var error: String?
    var body: some View {
        let pal = AppModel.shared.palette
        let store = MusicaStore.shared
        let on = store.isPinned(pin)
        Button { Task { await store.togglePin(pin); error = store.error; store.error = nil } } label: {
            Label(on ? "Quitar de arriba" : "Fijar arriba", systemImage: on ? "pin.slash" : "pin")
        }
        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
        .task { if store.pins.isEmpty { await store.loadPins() } }
        .alert("No se pudo", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) { Button("OK") {} } message: { Text(error ?? "") }
    }
}

// MARK: Filas anteriores

struct QueuesView: View {
    @State private var data: CloudQueues?
    @State private var failed = false
    var body: some View {
        let pal = AppModel.shared.palette
        List {
            Text("Lo que venías escuchando, en este y en tus otros aparatos (las últimas 10 filas).")
                .font(.footnote).foregroundStyle(pal.muted).listRowBackground(pal.bg)
            if let c = data?.cola {
                Section("La de ahora") { row(c, nil) }.listRowBackground(pal.bg)
            }
            if let list = data?.colas, !list.isEmpty {
                Section("Antes") { ForEach(Array(list.enumerated()), id: \.offset) { i, c in row(c, i) } }.listRowBackground(pal.bg)
            }
            if data != nil && data?.cola == nil && (data?.colas.isEmpty ?? true) {
                Text("Todavía no hay filas guardadas. Ponga música y aquí aparece.").foregroundStyle(pal.muted).listRowBackground(pal.bg)
            }
            if failed { Text("No se pudo cargar.").foregroundStyle(pal.muted).listRowBackground(pal.bg) }
        }
        .listStyle(.plain)
        .task { await load() }
        .refreshable { await load() }
        .navigationTitle("Filas anteriores")
        .ticoScreen()
    }

    private func load() async {
        do { data = try await AppModel.shared.api.cloudQueues(device: CloudQueue.shared.deviceId); failed = false } catch { failed = true }
    }

    private func row(_ c: CloudQueueState, _ i: Int?) -> some View {
        let app = AppModel.shared
        let pal = app.palette
        let cur = c.ids.indices.contains(c.index) ? c.ids[c.index] : c.ids.first
        return Button {
            let client = app.api
            Task {
                if let i, let back = try? await client.restoreCloudQueue(i, device: CloudQueue.shared.deviceId) {
                    guard app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                    CloudQueue.shared.resume(back)
                } else if i == nil, app.api.baseURL == client.baseURL, app.api.token == client.token {
                    CloudQueue.shared.resume(c)
                }
            }
        } label: {
            HStack(spacing: 12) {
                ServerImage(url: cur.map { app.api.artURL($0) }, title: c.title ?? "", icon: "music.note")
                    .frame(width: 48, height: 48).clipShape(RoundedRectangle(cornerRadius: 6))
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(c.title ?? "Música")\(c.artist.map { " — \($0)" } ?? "")").foregroundStyle(pal.fg).lineLimit(1)
                    Text("\(plural(c.count ?? c.ids.count, "canción", "canciones")) · \(c.device ?? "") · \(Date(timeIntervalSince1970: (c.at ?? 0) / 1000).formatted(date: .abbreviated, time: .shortened))")
                        .font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                }
                Spacer()
                Text(i == nil ? "Seguir" : "Volver a esta").font(.caption.weight(.semibold)).foregroundStyle(pal.accent)
            }
        }
    }
}

// MARK: «⋯» en Reproduciendo: calificar, posponer, excluir; marcador en libros y podcasts

struct NowPlayingMoreMenu: View {
    /// La letra está abierta: el menú trae también Traducir y Pronunciación (pedido de Hernan, 2026-12-31).
    var lyrics = false
    @State private var message: String?
    @State private var bookmarkAt: Double?
    var body: some View {
        let player = AudioPlayer.shared
        let pal = AppModel.shared.palette
        let api = AppModel.shared.api
        Group {
            if let song = player.current, song.isListen {
                Button { bookmarkAt = player.position } label: {
                    Image(systemName: "bookmark").font(.title3).foregroundStyle(pal.fg.opacity(0.7)).frame(width: 44, height: 44)
                }
                .accessibilityLabel("Marcador con nota")
            } else if let song = player.current, song.isAudio {
                Menu {
                    if lyrics {
                        lyricsToggle("Traducir", "globe", "traduccion", song.id)
                        lyricsToggle("Pronunciación", "character.book.closed", "pronunciacion", song.id)
                        Divider()
                    }
                    Button { act { _ = try await api.rate(song.id, 2); return "Guardado: me encanta." } } label: { Label("Me encanta", systemImage: "heart.fill") }
                    Button { act { _ = try await api.rate(song.id, 1); return "Guardado: me gusta." } } label: { Label("Me gusta", systemImage: "hand.thumbsup") }
                    Button { act { _ = try await api.rate(song.id, -1); return "Guardado: no me gusta." } } label: { Label("No me gusta", systemImage: "hand.thumbsdown") }
                    Divider()
                    Button { act { try await api.snooze(song.id); return "Pospuesta: no sale en tus mezclas ni en el autoplay por 30 días." } } label: {
                        Label("Posponer 30 días", systemImage: "moon.zzz")
                    }
                    Button { act { try await api.excludePlay(song.id); return "Esta escucha ya no cuenta para tus gustos ni tu resumen." } } label: {
                        Label("Excluir esta escucha de mis gustos", systemImage: "eye.slash")
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3).foregroundStyle(pal.fg.opacity(0.7)).frame(width: 44, height: 44)
                }
                .accessibilityLabel("Más")
            }
        }
        .alert("Listo", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) { Button("OK") {} } message: { Text(message ?? "") }
        .sheet(isPresented: Binding(get: { bookmarkAt != nil }, set: { if !$0 { bookmarkAt = nil } })) {
            if let t = bookmarkAt, let item = player.current { BookmarkSheet(item: item, at: t) }
        }
    }

    /// Con marquita cuando está prendido; tocarlo otra vez lo apaga.
    private func lyricsToggle(_ title: String, _ icon: String, _ mode: String, _ songId: String) -> some View {
        let x = LyricsExtras.shared
        return Toggle(isOn: Binding(get: { x.mode == mode }, set: { _ in Task { await x.toggle(mode, songId: songId) } })) {
            Label(title, systemImage: icon)
        }
        .disabled(x.busy)
    }

    private func act(_ f: @escaping () async throws -> String) {
        Task { do { message = try await f() } catch { message = error.localizedDescription } }
    }
}

struct BookmarkSheet: View {
    let item: MediaItem
    let at: Double
    @State private var note = ""
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            Form {
                Section {
                    Text("\(item.title) · en \(formatTime(at))").foregroundStyle(pal.muted)
                    TextField("Nota (opcional): qué pasa aquí, una frase que le gustó…", text: $note, axis: .vertical).lineLimit(3...6)
                    if let error { Text(error).foregroundStyle(pal.accent) }
                }
                .listRowBackground(pal.panel)
                Section("Marcadores de esto") {
                    BookmarkRows(key: item.listenKey) { bm in
                        dismiss()
                        let p = AudioPlayer.shared
                        if let t = bm.track, let i = p.queue.firstIndex(where: { $0.listenKey == bm.key && $0.listenTrack == t }), p.current?.listenTrack != t {
                            p.play(p.queue, startAt: i)
                        }
                        p.seek(to: bm.t)
                    }
                }
                .listRowBackground(pal.panel)
            }
            .navigationTitle("Marcador")
            .navigationBarTitleDisplayMode(.inline)
            .ticoScreen()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") {
                        Task {
                            do {
                                _ = try await AppModel.shared.api.addBookmark(key: item.listenKey, t: at, track: item.listenTrack, note: note, title: item.title)
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                        }
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Los marcadores de un libro o episodio (o todos los de un podcast con `prefix`).
struct BookmarkRows: View {
    var key: String? = nil
    var prefix: String? = nil
    let play: (ListenBookmark) -> Void
    @State private var list: [ListenBookmark] = []
    @State private var loaded = false
    @State private var editing: ListenBookmark?
    @State private var noteText = ""
    var body: some View {
        let pal = AppModel.shared.palette
        Group {
            // Esta fila siempre está: de ella cuelgan la carga y la ventana de la nota (en un Group vacío .task no corre).
            Text(!loaded ? "Cargando marcadores…" : list.isEmpty ? "Todavía no hay marcadores."
                 : "Deslice un marcador para borrarlo o ponerle una nota.")
                .font(.footnote).foregroundStyle(pal.muted)
                .task { await load() }
                .alert("Nota del marcador", isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) {
                    TextField("Nota", text: $noteText)
                    Button("Cancelar", role: .cancel) {}
                    Button("Guardar") {
                        guard let bm = editing else { return }
                        Task {
                            if let out = try? await AppModel.shared.api.editBookmark(bm.id, note: noteText), let i = list.firstIndex(where: { $0.id == bm.id }) { list[i] = out }
                        }
                    }
                }
            ForEach(list) { bm in
                Button { play(bm) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(formatTime(bm.t)) · \(bm.title ?? "")").foregroundStyle(pal.fg).lineLimit(1)
                        if let n = bm.note, !n.isEmpty { Text(n).font(.caption).foregroundStyle(pal.muted) }
                    }
                }
                .swipeActions {
                    Button(role: .destructive) { Task { try? await AppModel.shared.api.deleteBookmark(bm.id); list.removeAll { $0.id == bm.id } } } label: { Label("Borrar", systemImage: "trash") }
                    Button { noteText = bm.note ?? ""; editing = bm } label: { Label("Nota", systemImage: "pencil") }
                }
            }
        }
    }
    private func load() async {
        let all = (try? await AppModel.shared.api.bookmarks(key: key)) ?? []
        list = prefix.map { p in all.filter { $0.key.hasPrefix(p) } } ?? all
        loaded = true
    }
}

// MARK: Meta diaria y podcasts guardados en el server

struct ListenGoalCard: View {
    @State private var goal: ListenGoal?
    private let options = [0, 10, 15, 20, 30, 45, 60, 90, 120]
    var body: some View {
        let pal = AppModel.shared.palette
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                if let g = goal, g.goal > 0 {
                    Text(g.doneToday ? "✓ Meta de hoy cumplida" : "Hoy: \(g.today) de \(g.goal) minutos").font(.headline).foregroundStyle(pal.fg)
                } else {
                    Text("Meta diaria").font(.headline).foregroundStyle(pal.fg)
                }
                Spacer()
                Menu {
                    ForEach(options, id: \.self) { m in
                        Button(m == 0 ? "Sin meta" : "\(m) minutos al día") { Task { goal = try? await AppModel.shared.api.setListenGoal(m) } }
                    }
                } label: { Text(goal.map { $0.goal > 0 ? "\($0.goal) min" : "Sin meta" } ?? "…").foregroundStyle(pal.accent) }
            }
            if let g = goal, g.goal > 0 {
                Text(g.streak > 0 ? "🔥 \(plural(g.streak, "día", "días")) seguidos" : "Empiece su racha hoy").font(.footnote).foregroundStyle(pal.muted)
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        RoundedRectangle(cornerRadius: 3).fill(pal.bg)
                        RoundedRectangle(cornerRadius: 3).fill(pal.accent).frame(width: geo.size.width * min(1, Double(g.today) / Double(max(1, g.goal))))
                    }
                }
                .frame(height: 8)
                HStack(spacing: 6) {
                    ForEach(g.week, id: \.date) { d in
                        Text(dayOf(d.date)?.weekday.map { letrasDia[$0 - 1] } ?? "")
                            .font(.caption.weight(.bold)).frame(width: 28, height: 28)
                            .foregroundStyle(d.done ? pal.onAccent : pal.muted)
                            .background(d.done ? pal.accent : pal.bg, in: RoundedRectangle(cornerRadius: 4))
                    }
                }
            } else {
                Text("Póngase una meta de minutos al día escuchando libros o podcasts y lleve la racha.").font(.footnote).foregroundStyle(pal.muted)
            }
        }
        .padding(12)
        .background(pal.panel, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .task { goal = try? await AppModel.shared.api.listenGoal() }
    }
}

struct PodcastAutoToggle: View {
    let feedId: String
    @State private var on = true
    @State private var saved = 0
    @State private var ready = false
    var body: some View {
        let pal = AppModel.shared.palette
        Toggle(isOn: Binding(get: { on }, set: { v in on = v; Task { try? await AppModel.shared.api.setPodcastAuto(feedId, v) } })) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Guardar el episodio nuevo en el server").foregroundStyle(pal.fg)
                Text(saved > 0 ? "\(plural(saved, "episodio guardado", "episodios guardados")): suenan sin esperar." : "Así suena sin esperar, aunque el internet falle.")
                    .font(.caption).foregroundStyle(pal.muted)
            }
        }
        .tint(pal.accent)
        .disabled(!ready)
        .task {
            if let f = (try? await AppModel.shared.api.podcastAutos())?.first(where: { $0.id == feedId }) {
                on = f.auto ?? true
                saved = f.downloaded?.count ?? 0
            }
            ready = true
        }
    }
}

// MARK: Resumen de la semana, el mes y «un día como hoy»

struct ResumenTabs: View {
    var body: some View {
        let pal = AppModel.shared.palette
        HStack(spacing: 8) {
            NavigationLink { PeriodView(kind: "semana") } label: { Text("La semana") }
            NavigationLink { PeriodView(kind: "mes") } label: { Text("El mes") }
            NavigationLink { OnThisDayView() } label: { Text("Un día como hoy") }
        }
        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
        .font(.footnote)
    }
}

struct PeriodView: View {
    let kind: String
    @State private var back = 0
    @State private var data: PeriodSummary?
    @State private var failed = false
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let r = data {
                    Text(r.title).font(.title.bold()).foregroundStyle(pal.fg)
                    HStack(spacing: 10) {
                        Button { back += 1 } label: { Label(kind == "mes" ? "Mes anterior" : "Semana anterior", systemImage: "chevron.left") }
                        if back > 0 { Button { back -= 1 } label: { Label(kind == "mes" ? "Mes siguiente" : "Semana siguiente", systemImage: "chevron.right") } }
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    if !r.complete { Text(kind == "mes" ? "Este mes todavía no termina." : "Esta semana todavía no termina.").font(.footnote).foregroundStyle(pal.muted) }
                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                        stat(r.minutes, "minutos", pal); stat(r.plays, "reproducciones", pal)
                        stat(r.songs, "canciones distintas", pal); stat(r.artists, "artistas", pal)
                    }
                    let maxM = max(1, r.days.map(\.minutes).max() ?? 1)
                    HStack(alignment: .bottom, spacing: 3) {
                        ForEach(r.days, id: \.date) { d in
                            VStack(spacing: 3) {
                                Spacer(minLength: 0)
                                RoundedRectangle(cornerRadius: 2).fill(pal.accent).frame(height: max(2, 100 * CGFloat(d.minutes) / CGFloat(maxM)))
                                Text(kind == "mes" ? "\(dayOf(d.date)?.day ?? 0)" : (dayOf(d.date)?.weekday.map { letrasDia[$0 - 1] } ?? ""))
                                    .font(.system(size: 9)).foregroundStyle(pal.muted)
                            }
                        }
                    }
                    .frame(height: 120)
                    if let b = r.bestDay, b.minutes > 0 { Text("El día que más escuchó: \(dayText(b.date)) (\(b.minutes) min).").font(.footnote).foregroundStyle(pal.muted) }
                    if r.plays == 0 {
                        Text("No hubo música en este tiempo.").foregroundStyle(pal.muted)
                    } else {
                        Text("Lo que más sonó").font(.title3.bold()).foregroundStyle(pal.fg)
                        Button { playSongs(r.topSongs.map(\.id)) } label: { Label("Escuchar el top", systemImage: "play.fill") }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: true))
                        TopSongRows(songs: r.topSongs)
                        if !r.topArtists.isEmpty {
                            Text("Artistas").font(.title3.bold()).foregroundStyle(pal.fg)
                            ForEach(r.topArtists, id: \.name) { a in
                                Text("\(a.name) · \(plural(a.plays, "vez", "veces"))").foregroundStyle(pal.fg)
                            }
                        }
                        if !r.topAlbums.isEmpty {
                            Text("Álbumes").font(.title3.bold()).foregroundStyle(pal.fg)
                            ForEach(r.topAlbums, id: \.name) { a in
                                Text("\(a.name) — \(a.artist ?? "") · \(plural(a.plays, "vez", "veces"))").foregroundStyle(pal.fg)
                            }
                        }
                    }
                } else if failed {
                    Text("No se pudo cargar.").foregroundStyle(pal.muted)
                } else {
                    ProgressView().tint(pal.accent).frame(maxWidth: .infinity)
                }
            }
            .padding()
        }
        .navigationTitle(kind == "mes" ? "Mi mes" : "Mi semana")
        .ticoScreen()
        .task(id: back) {
            do { data = try await app.api.periodSummary(kind: kind, back: back); failed = false } catch { failed = true }
        }
    }
    private func stat(_ n: Int, _ label: String, _ pal: TicoPalette) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(n.formatted()).font(.title.bold()).foregroundStyle(pal.fg)
            Text(label).font(.caption).foregroundStyle(pal.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(pal.panel, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

struct TopSongRows: View {
    let songs: [PeriodSong]
    var body: some View {
        let pal = AppModel.shared.palette
        VStack(spacing: 0) {
            ForEach(Array(songs.enumerated()), id: \.offset) { i, s in
                Button { playSongs(songs.dropFirst(i).map(\.id)) } label: {
                    HStack(spacing: 10) {
                        ServerImage(url: AppModel.shared.api.artURL(s.id), title: s.title, icon: "music.note").frame(width: 40, height: 40)
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                        VStack(alignment: .leading) {
                            Text("\(i + 1). \(s.title)").foregroundStyle(pal.fg).lineLimit(1)
                            Text(s.artist ?? "").font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                        }
                        Spacer()
                        Text(plural(s.plays, "vez", "veces")).font(.caption).foregroundStyle(pal.muted)
                    }
                    .padding(.vertical, 6)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct OnThisDayView: View {
    @State private var data: OnThisDay?
    @State private var failed = false
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let r = data {
                    Text("Un día como hoy · \(dayText(r.date))").font(.title.bold()).foregroundStyle(pal.fg)
                    if r.years.isEmpty && r.albums.isEmpty { Text("Todavía no hay recuerdos de esta fecha. ¡Vuelva el otro año!").foregroundStyle(pal.muted) }
                    ForEach(r.years, id: \.year) { y in
                        Text("Hace \(plural(y.ago, "año", "años")) (\(String(y.year)))").font(.title3.bold()).foregroundStyle(pal.fg)
                        Text("Escuchó \(plural(y.minutes, "minuto", "minutos")) ese día.").font(.footnote).foregroundStyle(pal.muted)
                        if !y.songs.isEmpty {
                            Button { playSongs(y.songs.map(\.id)) } label: { Label("Escuchar lo de ese día", systemImage: "play.fill") }
                                .buttonStyle(TicoButtonStyle(palette: pal, filled: true))
                            TopSongRows(songs: y.songs)
                        }
                    }
                    if !r.albums.isEmpty {
                        Text("🎂 Álbumes que cumplen años hoy").font(.title3.bold()).foregroundStyle(pal.fg)
                        ForEach(r.albums, id: \.album) { a in
                            Button { playSongs(a.songs) } label: {
                                HStack(spacing: 12) {
                                    ServerImage(url: app.api.artURL(a.cover), title: a.album, icon: "music.note").frame(width: 56, height: 56)
                                        .clipShape(RoundedRectangle(cornerRadius: 6))
                                    VStack(alignment: .leading) {
                                        Text(a.album).foregroundStyle(pal.fg).lineLimit(1)
                                        Text("\(a.artist) · cumple \(plural(a.years, "año", "años"))").font(.caption).foregroundStyle(pal.muted)
                                    }
                                    Spacer()
                                    Image(systemName: "play.fill").foregroundStyle(pal.accent)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                } else if failed {
                    Text("No se pudo cargar.").foregroundStyle(pal.muted)
                } else {
                    ProgressView().tint(pal.accent).frame(maxWidth: .infinity)
                }
            }
            .padding()
        }
        .navigationTitle("Un día como hoy")
        .ticoScreen()
        .task { do { data = try await app.api.onThisDay() } catch { failed = true } }
    }
}

// MARK: Álbumes completos al azar

@MainActor
func playAlbumShuffle(mine: Bool) async {
    guard let ids = try? await AppModel.shared.api.albumShuffle(mine: mine) else { return }
    playSongs(ids)
}

// MARK: Playlists inteligentes

/// Renglones para la lista de Playlists: las inteligentes y el botón para crear una.
struct SmartPlaylistRows: View {
    @State private var creating = false
    var body: some View {
        let pal = AppModel.shared.palette
        let store = MusicaStore.shared
        Section {
            Button { creating = true } label: {
                HStack(spacing: 14) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 6, style: .continuous).fill(pal.panel)
                        Image(systemName: "gearshape.2").font(.title2.weight(.semibold)).foregroundStyle(pal.accent)
                    }
                    .frame(width: 60, height: 60)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Nueva playlist inteligente…").font(.headline).foregroundStyle(pal.accent)
                        Text("Con reglas: género, año, BPM, tono, calificación… se actualiza sola").font(.caption).foregroundStyle(pal.muted)
                    }
                }
            }
            ForEach(store.smart) { p in
                NavigationLink { SmartPlaylistView(id: p.id) } label: {
                    HStack(spacing: 14) {
                        ZStack { RoundedRectangle(cornerRadius: 6, style: .continuous).fill(pal.panel); Image(systemName: "gearshape.2").foregroundStyle(pal.muted) }
                            .frame(width: 60, height: 60)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(p.name).foregroundStyle(pal.fg).lineLimit(1)
                            Text(plural(p.count ?? 0, "canción", "canciones")).font(.caption).foregroundStyle(pal.muted)
                        }
                    }
                }
            }
        }
        .listRowBackground(pal.bg)
        .task { await store.loadSmart() }
        .sheet(isPresented: $creating) { SmartEditorView(original: nil) { _ in Task { await store.loadSmart() } } }
    }
}

struct SmartPlaylistView: View {
    let id: String
    @State private var data: Api.SmartDetail?
    @State private var failed = false
    @State private var resolved: [MediaItem] = []
    @State private var loadedScope: String?
    @State private var retry = 0
    @State private var editing = false
    @State private var askDelete = false
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let store = MusicaStore.shared
        let client = app.api
        let scope = "\(client.baseURL)|\(client.token)|\(id)|\(retry)"
        let current = loadedScope == scope ? data : nil
        List {
            if let d = current {
                let songs = resolved
                VStack(alignment: .leading, spacing: 8) {
                    Text(d.playlist.name).font(.title2.bold()).foregroundStyle(pal.fg)
                    if let o = store.smartOptions {
                        Text("\(d.playlist.match == "any" ? "Cualquiera de estas" : "Todas estas"): \(d.playlist.rules.map { o.text($0) }.joined(separator: " · ")). Se actualiza sola.")
                            .font(.footnote).foregroundStyle(pal.muted)
                    }
                    HStack(spacing: 10) {
                        Button { AudioPlayer.shared.play(songs) } label: { Label("Reproducir", systemImage: "play.fill") }
                        Button { AudioPlayer.shared.play(songs, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    .disabled(songs.isEmpty)
                    PinButton(pin: MusicPin(type: "inteligente", id: d.playlist.id, name: d.playlist.name))
                }
                .listRowBackground(pal.bg)
                if songs.isEmpty { Text("Ninguna canción cumple las reglas por ahora.").foregroundStyle(pal.muted).listRowBackground(pal.bg) }
                ForEach(Array(songs.enumerated()), id: \.offset) { i, s in
                    Button { AudioPlayer.shared.play(songs, startAt: i) } label: { SongRow(song: s, showArt: true) }
                        .listRowBackground(pal.bg)
                        .contextMenu { queueMenu(s) }
                }
            } else if loadedScope == scope && failed {
                Text("No se pudo cargar la playlist.").foregroundStyle(pal.muted).listRowBackground(pal.bg)
                Button("Reintentar") { retry += 1 }.listRowBackground(pal.bg)
            } else {
                ProgressView("Cargando canciones…").listRowBackground(pal.bg)
            }
        }
        .listStyle(.plain)
        .toolbar {
            if let d = current {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button { editing = true } label: { Label("Cambiar reglas", systemImage: "slider.horizontal.3") }
                        Button(role: .destructive) { askDelete = true } label: { Label("Borrar", systemImage: "trash") }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .sheet(isPresented: $editing) { SmartEditorView(original: d.playlist) { _ in Task { await load(using: client, scope: scope) } } }
                }
            }
        }
        .confirmationDialog("¿Borrar esta playlist inteligente?", isPresented: $askDelete, titleVisibility: .visible) {
            Button("Borrar", role: .destructive) {
                Task { try? await app.api.deleteSmart(id); await store.loadSmart(); dismiss() }
            }
        }
        .hidesMiniPlayerAtBottom()
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
        .task(id: scope) { await load(using: client, scope: scope); if store.smartOptions == nil { await store.loadSmart() } }
    }
    private func load(using client: Api, scope: String) async {
        let app = AppModel.shared
        loadedScope = nil; data = nil; resolved = []; failed = false
        do {
            let detail = try await client.smartPlaylist(id)
            let rows = try await client.selectedAudio(detail.songs, from: app.library)
            try Task.checkCancellation()
            guard app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
            data = detail; resolved = rows
        } catch {
            guard !Task.isCancelled, app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
            failed = true
        }
        loadedScope = scope
    }
}

struct SmartEditorView: View {
    let original: SmartPlaylist?
    var onSave: (SmartPlaylist) -> Void
    @State private var p = SmartPlaylist(id: "", name: "", match: "all", rules: [SmartRule(field: "genero", op: "es", value: .text(""))], sort: "azar", limit: 100)
    @State private var texts: [[String]] = [[""]]
    @State private var preview = ""
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let pal = AppModel.shared.palette
        let opts = MusicaStore.shared.smartOptions
        NavigationStack {
            Form {
                Section { TextField("Nombre (ej.: Rock de los 80 sin escuchar)", text: $p.name) }.listRowBackground(pal.panel)
                Section {
                    Picker("Canciones que cumplan", selection: $p.match) {
                        Text("todas las reglas").tag("all")
                        Text("cualquiera de las reglas").tag("any")
                    }
                    if let opts {
                        ForEach(p.rules.indices, id: \.self) { i in ruleRow(i, opts) }
                        Button { p.rules.append(SmartRule(field: "genero", op: "es", value: .text(""))); texts.append([""]); refresh() } label: {
                            Label("Otra regla", systemImage: "plus")
                        }
                    } else { ProgressView() }
                } header: { Text("Reglas") }
                .listRowBackground(pal.panel)
                Section {
                    if let opts {
                        Picker("Orden", selection: $p.sort) { ForEach(opts.sorts, id: \.id) { Text($0.label).tag($0.id) } }
                    }
                    Stepper("Máximo \(p.limit) canciones", value: $p.limit, in: 10...500, step: 10)
                    if !preview.isEmpty { Text(preview).foregroundStyle(pal.muted) }
                    if let error { Text(error).foregroundStyle(pal.accent) }
                }
                .listRowBackground(pal.panel)
            }
            .navigationTitle(original == nil ? "Playlist inteligente nueva" : "Cambiar reglas")
            .navigationBarTitleDisplayMode(.inline)
            .ticoScreen()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") {
                        Task {
                            do {
                                let saved = try await AppModel.shared.api.saveSmart(built(), isNew: original == nil)
                                await MusicaStore.shared.loadSmart()
                                onSave(saved)
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                        }
                    }
                }
            }
            .onChange(of: p.match) { _, _ in refresh() }
            .onChange(of: p.sort) { _, _ in refresh() }
            .onChange(of: p.limit) { _, _ in refresh() }
            .task {
                if MusicaStore.shared.smartOptions == nil { await MusicaStore.shared.loadSmart() }
                if let o = original {
                    p = o
                    texts = o.rules.map { r in
                        switch r.value {
                        case let .range(a, b): return [String(Int(a)), String(Int(b))]
                        case .empty: return []
                        default: return [r.value.label]
                        }
                    }
                }
                refresh()
            }
        }
    }

    private func inputOf(_ r: SmartRule, _ o: SmartOptions) -> String {
        o.fields.first { $0.id == r.field }?.ops.first { $0.id == r.op }?.input ?? "texto"
    }

    @ViewBuilder
    private func ruleRow(_ i: Int, _ o: SmartOptions) -> some View {
        let r = p.rules[i]
        let field = o.fields.first { $0.id == r.field }
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Picker("", selection: Binding(get: { p.rules[i].field }, set: { v in
                    p.rules[i].field = v
                    p.rules[i].op = o.fields.first { $0.id == v }?.ops.first?.id ?? "es"
                    texts[i] = [""]
                    refresh()
                })) { ForEach(o.fields, id: \.id) { Text($0.label).tag($0.id) } }
                .labelsHidden()
                Picker("", selection: Binding(get: { p.rules[i].op }, set: { v in p.rules[i].op = v; refresh() })) {
                    ForEach(field?.ops ?? [], id: \.id) { Text($0.label).tag($0.id) }
                }
                .labelsHidden()
                Spacer()
                if p.rules.count > 1 {
                    Button(role: .destructive) { p.rules.remove(at: i); texts.remove(at: i); refresh() } label: { Image(systemName: "xmark") }
                        .buttonStyle(.borderless)
                }
            }
            let kind = inputOf(p.rules[i], o)
            if kind == "rango" {
                HStack {
                    TextField("desde", text: textBinding(i, 0)).keyboardType(.numberPad)
                    Text("y")
                    TextField("hasta", text: textBinding(i, 1)).keyboardType(.numberPad)
                }
            } else if kind != "nada" {
                TextField(r.field == "tono" ? "Ej.: Am" : r.field == "genero" ? "Ej.: Rock" : "Número", text: textBinding(i, 0))
                    .keyboardType(kind == "numero" ? .numberPad : .default)
            }
        }
    }

    private func textBinding(_ i: Int, _ k: Int) -> Binding<String> {
        Binding(get: { texts.indices.contains(i) && texts[i].indices.contains(k) ? texts[i][k] : "" }, set: { v in
            while texts.count <= i { texts.append([]) }
            while texts[i].count <= k { texts[i].append("") }
            texts[i][k] = v
            refresh()
        })
    }

    /// La playlist con los datos escritos en cada regla.
    private func built() -> SmartPlaylist {
        var out = p
        guard let o = MusicaStore.shared.smartOptions else { return out }
        for i in out.rules.indices {
            let t = texts.indices.contains(i) ? texts[i] : []
            switch inputOf(out.rules[i], o) {
            case "nada": out.rules[i].value = .empty
            case "rango": out.rules[i].value = .range(Double(t.first ?? "") ?? 0, Double(t.dropFirst().first ?? "") ?? 0)
            case "numero": out.rules[i].value = Double(t.first ?? "").map { RuleValue.number($0) } ?? RuleValue.empty
            default: out.rules[i].value = .text(t.first ?? "")
            }
        }
        if out.name.trimmingCharacters(in: .whitespaces).isEmpty { out.name = "prueba" }
        return out
    }

    @State private var refreshTask: Task<Void, Never>?
    private func refresh() {
        refreshTask?.cancel()
        refreshTask = Task {
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            if let n = try? await AppModel.shared.api.trySmart(built()) { preview = "Ahora tendría \(plural(n, "canción", "canciones"))." }
            else { preview = "Escriba el dato de cada regla para ver cuántas canciones salen." }
        }
    }
}

// MARK: Carpetas de playlists

/// Las carpetas en la lista de Playlists (cada una abre sus playlists).
struct PlaylistFolderRows: View {
    @State private var askName = false
    @State private var newName = ""
    var body: some View {
        let pal = AppModel.shared.palette
        let store = MusicaStore.shared
        Section {
            ForEach(store.folders) { f in
                NavigationLink { PlaylistFolderView(folderId: f.id) } label: {
                    HStack(spacing: 14) {
                        ZStack { RoundedRectangle(cornerRadius: 6, style: .continuous).fill(pal.panel); Image(systemName: "folder.fill").foregroundStyle(pal.accent) }
                            .frame(width: 60, height: 60)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(f.name).foregroundStyle(pal.fg).lineLimit(1)
                            Text(plural(f.playlists.count, "playlist", "playlists")).font(.caption).foregroundStyle(pal.muted)
                        }
                    }
                }
            }
            Button { newName = ""; askName = true } label: { Label("Nueva carpeta…", systemImage: "folder.badge.plus").foregroundStyle(pal.accent) }
        }
        .listRowBackground(pal.bg)
        .task { await store.loadFolders() }
        .alert("Nueva carpeta", isPresented: $askName) {
            TextField("Nombre", text: $newName)
            Button("Cancelar", role: .cancel) {}
            Button("Crear") {
                let name = newName.trimmingCharacters(in: .whitespaces)
                if !name.isEmpty { Task { await store.createFolder(name) } }
            }
        }
    }
}

struct PlaylistFolderView: View {
    let folderId: String
    @State private var askName = false
    @State private var newName = ""
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let store = MusicaStore.shared
        let f = store.folders.first { $0.id == folderId }
        let list = (f?.playlists ?? []).compactMap { id in app.playlists.first { $0.id == id } }
        List {
            if list.isEmpty { Text("Vacía. Abra una playlist y toque ⋯ → «Mover a carpeta».").foregroundStyle(pal.muted).listRowBackground(pal.bg) }
            ForEach(list) { p in
                NavigationLink { PlaylistView(id: p.id) } label: {
                    HStack(spacing: 14) {
                        PlaylistCover(playlist: p).frame(width: 60, height: 60)
                        Text(p.name).foregroundStyle(pal.fg).lineLimit(1)
                    }
                }
                .listRowBackground(pal.bg)
            }
        }
        .listStyle(.plain)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button { newName = f?.name ?? ""; askName = true } label: { Label("Cambiar nombre", systemImage: "pencil") }
                    Button(role: .destructive) {
                        Task { if let fs = try? await app.api.deleteFolder(folderId) { store.folders = fs }; dismiss() }
                    } label: { Label("Borrar carpeta (las playlists quedan sueltas)", systemImage: "trash") }
                } label: { Image(systemName: "ellipsis.circle") }
            }
        }
        .alert("Cambiar nombre", isPresented: $askName) {
            TextField("Nombre", text: $newName)
            Button("Cancelar", role: .cancel) {}
            Button("Guardar") {
                let name = newName.trimmingCharacters(in: .whitespaces)
                if !name.isEmpty { Task { if let fs = try? await app.api.changeFolder(folderId, name: name) { store.folders = fs } } }
            }
        }
        .navigationTitle(f?.name ?? "Carpeta")
        .ticoScreen()
    }
}

/// En el menú ⋯ de una playlist: moverla a una carpeta.
struct MoveToFolderMenu: View {
    let playlistId: String
    @State private var askName = false
    @State private var newName = ""
    var body: some View {
        let store = MusicaStore.shared
        let cur = store.folder(of: playlistId)
        Menu {
            ForEach(store.folders) { f in
                Button { Task { await store.move(playlistId, to: f) } } label: {
                    if cur?.id == f.id { Label(f.name, systemImage: "checkmark") } else { Text(f.name) }
                }
            }
            if cur != nil { Button("Sin carpeta") { Task { await store.move(playlistId, to: nil) } } }
            Button { newName = ""; askName = true } label: { Label("Carpeta nueva…", systemImage: "folder.badge.plus") }
        } label: { Label("Mover a carpeta", systemImage: "folder") }
        .task { if store.folders.isEmpty { await store.loadFolders() } }
        .alert("Carpeta nueva", isPresented: $askName) {
            TextField("Nombre", text: $newName)
            Button("Cancelar", role: .cancel) {}
            Button("Crear") {
                let name = newName.trimmingCharacters(in: .whitespaces)
                if !name.isEmpty { Task { await store.createFolder(name, with: playlistId) } }
            }
        }
    }
}

// MARK: Fiesta y karaoke (el celular pide canciones, manda emojis y sirve de micrófono)

struct FiestaView: View {
    @State private var list: FiestaList?
    @State private var state: FiestaState?
    @State private var code = ""
    @State private var error: String?
    @State private var query = ""
    @State private var hits: [MediaItem] = []
    @State private var message: String?
    @State private var loop = 0

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let mic = FiestaMic.shared
        List {
            if let s = state, s.ended != true {
                Section {
                    Text("La fiesta de \(s.hostName ?? "")").font(.title3.bold()).foregroundStyle(pal.fg)
                    let cur = s.current.flatMap { app.library.item($0) }
                    Text(s.current == nil ? "Esperando la primera canción…" : "Suena: \(cur?.title ?? "Canción")\(cur.map { " — \($0.songArtist)" } ?? "")")
                        .foregroundStyle(pal.fg)
                    if let singer = s.singer { Text("🎤 Está cantando: \(singer.name)").foregroundStyle(pal.accent) }
                    HStack(spacing: 6) {
                        ForEach(s.emojis ?? [], id: \.self) { e in
                            Button(e) { Task { try? await app.api.fiestaReact(s.code, e) } }
                                .font(.title2).frame(maxWidth: .infinity).padding(.vertical, 6)
                                .background(pal.panel, in: RoundedRectangle(cornerRadius: 6))
                                .buttonStyle(.plain)
                        }
                    }
                    Button { Task { if mic.on { mic.stop() } else { await mic.start(s.code) } } } label: {
                        Label(mic.on ? "Dejar de cantar" : "Cantar con este celular", systemImage: mic.on ? "stop.fill" : "mic.fill")
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal, filled: !mic.on))
                    SingPanel()
                    if let e = mic.error { Text(e).font(.caption).foregroundStyle(pal.accent) }
                }
                .listRowBackground(pal.bg)
                Section("Pedir canciones") {
                    TextField("Buscar una canción", text: $query).autocorrectionDisabled()
                    if query.count >= 2 {
                        ForEach(hits) { it in
                            Button { Task { await add(s.code, it) } } label: {
                                HStack {
                                    VStack(alignment: .leading) {
                                        Text(it.title).foregroundStyle(pal.fg).lineLimit(1)
                                        Text(it.songArtist).font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                                    }
                                    Spacer()
                                    Text("Pedir").foregroundStyle(pal.accent)
                                }
                            }
                        }
                    }
                    if let message { Text(message).font(.footnote).foregroundStyle(pal.muted) }
                }
                .listRowBackground(pal.bg)
                Section("Lo que sigue") {
                    let q = s.queue ?? []
                    let from = (s.index ?? 0) + 1
                    if from >= q.count { Text("No hay más canciones en la fila. ¡Pidan una!").foregroundStyle(pal.muted) }
                    ForEach(Array(q.enumerated()).filter { $0.offset >= from }, id: \.offset) { i, id in
                        let it = app.library.item(id)
                        let by = s.addedBy?[String(i)]
                        HStack {
                            VStack(alignment: .leading) {
                                Text(it?.title ?? "Canción").foregroundStyle(pal.fg).lineLimit(1)
                                Text("\(it?.songArtist ?? "") · pidió \(by ?? "?")").font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                            }
                            Spacer()
                            if by == app.user?.name {
                                Button { Task { if let v = try? await app.api.fiestaRemove(s.code, index: i) { state = v } } } label: { Image(systemName: "xmark") }
                                    .buttonStyle(.borderless)
                            }
                        }
                    }
                }
                .listRowBackground(pal.bg)
                // Con la misma cuenta de la tele no sale: salir terminaría la fiesta para todos.
                if s.isHost != true { Section {
                    Button(role: .destructive) {
                        Task { mic.stop(); await app.api.fiestaLeave(s.code); state = nil; loop += 1; await load() }
                    } label: { Text("Salir de la fiesta") }
                }
                .listRowBackground(pal.bg) }
            } else {
                Section {
                    Text("En el Fire TV abra Música → «Fiesta y karaoke» (o la página web de TicoVibes en la tele o la compu): sale un código QR. Sus amigos lo escanean y piden canciones sin cuenta; con esta app, el celular sirve de micrófono.")
                        .font(.footnote).foregroundStyle(pal.muted)
                    if state?.ended == true { Text("La fiesta terminó. ¡Gracias por venir!").foregroundStyle(pal.fg) }
                    HStack {
                        TextField("Código de 4 números", text: $code).keyboardType(.numberPad)
                        Button("Entrar") { Task { await join(code) } }.disabled(code.count != 4)
                    }
                    ForEach(list?.open ?? [], id: \.code) { f in
                        Button("Entrar a la fiesta de \(f.hostName)") { Task { await join(f.code) } }
                    }
                    if let error { Text(error).foregroundStyle(pal.accent) }
                }
                .listRowBackground(pal.bg)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .navigationTitle("Fiesta y karaoke")
        .ticoScreen()
        .resolves([state?.current].compactMap { $0 } + (state?.queue ?? []))
        .task { await load() }
        .task(id: loop) { await listen() }
        .task(id: query) { await search() }
        .onDisappear { loop += 1; FiestaMic.shared.stop() }
    }

    private func load() async {
        list = try? await AppModel.shared.api.fiestas()
        if state == nil, let mine = list?.mine, mine.ended != true { state = mine; loop += 1 }
    }
    private func join(_ c: String) async {
        do { state = try await AppModel.shared.api.fiestaJoin(c); error = nil; loop += 1 } catch { self.error = error.localizedDescription }
    }
    /// Canciones para pedir. Con el Inicio acotado las busca el servidor; con un servidor anterior, aquí. Igual que Android.
    private func search() async {
        let q = query.trimmingCharacters(in: .whitespaces), app = AppModel.shared
        guard q.count >= 2 else { hits = []; return }
        guard app.library.isPartial else {
            hits = Array(app.library.music.filter { $0.title.localizedStandardContains(q) || $0.songArtist.localizedStandardContains(q) }.prefix(15))
            return
        }
        try? await Task.sleep(for: .milliseconds(250))
        if Task.isCancelled { return }
        let api = app.api
        let page: CatalogPage<MediaItem>? = try? await api.catalogPage("music", limit: 15, q: q)
        guard !Task.isCancelled, app.token == api.token else { return }
        hits = (page?.rows ?? []).filter(\.isAudio)
    }
    private func add(_ c: String, _ it: MediaItem) async {
        do { state = try await AppModel.shared.api.fiestaAdd(c, id: it.id); message = "«\(it.title)» va en la fila." } catch { message = error.localizedDescription }
    }
    /// Espera cambios de la fiesta (otra canción, la fila, quién canta) mientras esta pantalla está abierta.
    private func listen() async {
        while !Task.isCancelled, let s = state, s.ended != true {
            guard let v = try? await AppModel.shared.api.fiestaWait(s.code, version: s.version ?? -1) else {
                try? await Task.sleep(for: .seconds(3)); continue
            }
            if Task.isCancelled { return }
            state = v
            if v.ended == true { FiestaMic.shared.stop(); return }
        }
    }
}

/// Cómo va la voz: por dónde viaja, cuánto tarda en salir por el parlante y la guía de los audífonos. Igual que en Android.
private struct SingPanel: View {
    var body: some View {
        let mic = FiestaMic.shared
        let pal = AppModel.shared.palette
        if !mic.on {
            note("La voz sale por la tele, junto con la música sin voz. Con audífonos en este celular se canta a tiempo aunque el parlante sea Bluetooth.", pal.muted)
        } else {
            switch mic.link {
            case .connecting: note("Buscando la tele en el Wi-Fi…", pal.muted)
            case .server:
                note("La voz va por el servidor y sale con retraso. Para cantar directo: la fiesta abierta en la app del Fire TV, este celular en el mismo Wi-Fi y el permiso de Red local (Ajustes → TicoVibes).", pal.accent)
            case .direct: direct(mic, pal)
            }
        }
    }

    private func note(_ t: String, _ color: Color) -> some View { Text(t).font(.caption).foregroundStyle(color) }

    @ViewBuilder
    private func direct(_ mic: FiestaMic, _ pal: TicoPalette) -> some View {
        let ms = mic.lagMs >= 0 ? "\(mic.lagMs) ms" : "…"
        Text(mic.measured ? "Directo a la tele · la voz sale por el parlante \(ms) después" : "Directo a la tele · retraso sin medir (más o menos \(ms))")
            .font(.subheadline.bold()).foregroundStyle(pal.fg)
        if mic.measuring {
            note("Midiendo: van a sonar unos tonos. Tenga el celular cerca del parlante, sin hablar.", pal.muted)
        } else if mic.headphones && mic.guideOn {
            note("Cante con la música de los audífonos, no con la del parlante: va adelantada para que su voz salga a tiempo.", pal.muted)
        } else if mic.headphones {
            note("La guía está apagada: su voz sale por el parlante después de la música.", pal.muted)
        } else {
            note("Póngase audífonos en este celular para cantar a tiempo. Sin ellos, su voz sale por el parlante un poco después.", pal.muted)
        }
        if mic.measureFailed && !mic.measuring {
            note("No se pudo medir. Suba el volumen del parlante, acerque el celular y pruebe otra vez.", pal.accent)
        }
        if !mic.measuring {
            Button { mic.measure() } label: { Label(mic.measured ? "Medir otra vez el retraso" : "Medir el retraso del parlante", systemImage: "waveform") }
                .buttonStyle(TicoButtonStyle(palette: pal, filled: !mic.measured))
        }
        if mic.headphones {
            Toggle("Guía en los audífonos", isOn: Binding(get: { mic.guideOn }, set: { mic.guideOn = $0 })).tint(pal.accent).foregroundStyle(pal.fg)
            if mic.guideOn {
                Stepper(value: Binding(get: { mic.fine }, set: { mic.fine = $0 }), in: -300...300, step: 10) {
                    VStack(alignment: .leading) {
                        Text("Ajuste fino: \(mic.fine > 0 ? "+" : "")\(mic.fine) ms").foregroundStyle(pal.fg)
                        note("Si su voz sale tarde, toque +. Si sale antes, toque −.", pal.muted)
                    }
                }
            }
        }
    }
}

// MARK: Letra traducida y pronunciación

/// Lo que se muestra debajo de cada línea de la letra (traducción o pronunciación).
@MainActor
@Observable
final class LyricsExtras {
    static let shared = LyricsExtras()
    /// "traduccion" | "pronunciacion" | nil (apagado).
    var mode: String?
    var lines: [String: [String]] = [:]
    var note: String?
    var busy = false

    func sub(_ songId: String, _ i: Int, original: String) -> String? {
        guard let mode, let l = lines["\(songId)|\(mode)"], l.indices.contains(i), l[i] != original, !l[i].isEmpty else { return nil }
        return l[i]
    }
    func toggle(_ m: String, songId: String) async {
        if mode == m { mode = nil; note = nil; return }
        mode = m
        let key = "\(songId)|\(m)"
        if lines[key] != nil { return }
        busy = true
        defer { busy = false }
        do {
            let api = AppModel.shared.api
            let r = m == "traduccion" ? try await api.lyricsTranslation(songId) : try await api.lyricsPronunciation(songId)
            if r.found == true, let l = r.lines, !l.isEmpty {
                lines[key] = l
                note = m == "traduccion" ? "Traducida al \(r.to == "en" ? "inglés" : "español")\(r.source == "libre" ? " con LibreTranslate" : r.source == "deepl" ? " con DeepL" : "")."
                    : "Pronunciación del \(r.lang == "ko" ? "coreano" : "japonés")\(r.kanji == true ? ". Los kanji se dejan como están." : ".")"
            } else {
                mode = nil
                note = m == "traduccion" ? "No se pudo traducir." : "Esta letra no está en japonés ni en coreano: se lee tal cual."
            }
        } catch {
            mode = nil
            note = error.localizedDescription
        }
    }
}

/// Aviso chiquito sobre la letra («Traducida al español.»). Los botones están en el menú de los tres puntitos.
struct LyricsExtrasNote: View {
    let songId: String
    var body: some View {
        let pal = AppModel.shared.palette
        let x = LyricsExtras.shared
        VStack(alignment: .leading, spacing: 4) {
            if x.busy { ProgressView().tint(pal.fg) }
            else if let n = x.note { Text(n).font(.caption).foregroundStyle(pal.fg.opacity(0.6)) }
        }
        // Cambió la canción con la traducción o la pronunciación prendida: se pide la de esta.
        .task(id: songId) { if let m = x.mode { x.mode = nil; await x.toggle(m, songId: songId) } }
    }
}
