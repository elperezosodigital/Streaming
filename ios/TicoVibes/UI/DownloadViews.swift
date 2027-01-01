import SwiftUI

// Botones y pantalla de descargas sin conexión.

/// Círculo de progreso pequeño.
struct ProgressRing: View {
    let value: Double
    var size: CGFloat = 22
    var body: some View {
        let pal = AppModel.shared.palette
        ZStack {
            Circle().stroke(pal.muted.opacity(0.35), lineWidth: 2.5)
            Circle().trim(from: 0, to: max(0.03, value)).stroke(pal.accent, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                .rotationEffect(.degrees(-90))
            RoundedRectangle(cornerRadius: 1.5).fill(pal.accent).frame(width: size * 0.3, height: size * 0.3)
        }
        .frame(width: size, height: size)
    }
}

/// Texto del estado de una descarga.
@MainActor func downloadStatusText(_ s: DownloadState?) -> String? {
    switch s {
    case .preparing(let p)?: return p > 0 ? "La PC la está preparando… \(Int(p * 100)) %" : "La PC la está preparando…"
    case .downloading(let p)?: return "Descargando… \(Int(p * 100)) %"
    case .done?: return "Descargado"
    case .failed(let m)?: return "Se reintentará sola · \(m)"
    case nil: return nil
    }
}

func qualityMenuLabel(_ q: VideoQuality, _ item: MediaItem) -> String {
    switch q {
    case .original:
        let size = item.size.map { " · " + bytesText(Int64($0)) } ?? ""
        return "Original\(item.resolutionLabel.map { " (\($0))" } ?? "")\(size)"
    case .q1080: return "1080p · más o menos 4 GB por película"
    case .q720: return "720p · más o menos 2 GB"
    case .q480: return "480p · más o menos 0,8 GB"
    }
}

/// Botón grande para la ficha de una película o episodio.
struct DownloadButton: View {
    let item: MediaItem
    var body: some View {
        let dm = DownloadManager.shared
        let pal = AppModel.shared.palette
        let state = dm.state(item.id)
        VStack(alignment: .leading, spacing: 6) {
            switch state {
            case nil, .failed?:
                Menu {
                    Section("Calidad de la descarga") {
                        ForEach(VideoQuality.allCases) { q in
                            Button(qualityMenuLabel(q, item)) { dm.download(item, quality: q) }
                        }
                    }
                } label: {
                    Label("Descargar", systemImage: "arrow.down.circle")
                        .font(.body.weight(.semibold)).frame(maxWidth: .infinity).padding(.vertical, 12)
                        .foregroundStyle(pal.accent)
                        .background(pal.panel, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
            case .preparing?, .downloading?:
                HStack(spacing: 12) {
                    if case .downloading(let p)? = state { ProgressRing(value: p) } else { ProgressView().tint(pal.accent) }
                    Text(downloadStatusText(state) ?? "").font(.callout).foregroundStyle(pal.fg)
                    Spacer()
                    Button("Cancelar") { dm.remove(item.id) }
                        .buttonStyle(.borderless).foregroundStyle(pal.muted)
                }
                .padding(12)
                .background(pal.panel, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            case .done?:
                HStack {
                    Label("Descargado", systemImage: "checkmark.circle.fill").foregroundStyle(pal.accent)
                    if let r = dm.records[item.id] { Text(bytesText(r.size)).font(.caption).foregroundStyle(pal.muted) }
                    Spacer()
                    Button(role: .destructive) { dm.remove(item.id) } label: { Text("Borrar") }
                }
                .padding(12)
                .background(pal.panel, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            if case .failed? = state { Text(downloadStatusText(state) ?? "").font(.caption).foregroundStyle(pal.muted) }
        }
    }
}

/// Ícono pequeño para filas (episodios, canciones). Mientras baja, tocarlo la detiene.
struct DownloadIcon: View {
    let item: MediaItem
    var body: some View {
        let dm = DownloadManager.shared
        let pal = AppModel.shared.palette
        switch dm.state(item.id) {
        case .done?:
            Image(systemName: "arrow.down.circle.fill").foregroundStyle(pal.accent).font(.callout)
        case .downloading(let p)?:
            Button { dm.remove(item.id) } label: { ProgressRing(value: p, size: 18).padding(6).contentShape(Rectangle()) }
                .buttonStyle(.borderless)
                .accessibilityLabel("Detener descarga")
        case .preparing?:
            Button { dm.remove(item.id) } label: {
                ZStack {
                    ProgressView().controlSize(.mini).tint(pal.accent)
                    RoundedRectangle(cornerRadius: 1).fill(pal.accent).frame(width: 5, height: 5)
                }
                .frame(width: 18, height: 18).padding(6).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Detener descarga")
        case .failed?:
            // Falló, pero se vuelve a intentar sola; tocarla la reintenta ya.
            Button { dm.retryFailed() } label: {
                Image(systemName: "arrow.clockwise.circle").foregroundStyle(pal.muted).font(.callout)
                    .padding(6).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Reintentar descarga")
        case nil:
            EmptyView()
        }
    }
}

/// Opciones de descarga para el menú contextual de una fila.
@MainActor @ViewBuilder
func downloadMenu(_ item: MediaItem) -> some View {
    let dm = DownloadManager.shared
    if dm.state(item.id) == nil || { if case .failed? = dm.state(item.id) { return true } else { return false } }() {
        if item.isAudio {
            Button { dm.download(item, quality: .original) } label: { Label("Descargar", systemImage: "arrow.down.circle") }
        } else {
            Menu {
                ForEach(VideoQuality.allCases) { q in Button(qualityMenuLabel(q, item)) { dm.download(item, quality: q) } }
            } label: { Label("Descargar", systemImage: "arrow.down.circle") }
        }
    } else {
        if dm.isActive(item.id) {
            Button(role: .destructive) { dm.remove(item.id) } label: { Label("Detener descarga", systemImage: "stop.circle") }
        } else {
            Button(role: .destructive) { dm.remove(item.id) } label: { Label("Quitar descarga", systemImage: "trash") }
        }
    }
}

/// Descargar varios (álbum, temporada) de una vez.
struct DownloadAllButton: View {
    let items: [MediaItem]
    var asksQuality = false

    var body: some View {
        let dm = DownloadManager.shared
        let pal = AppModel.shared.palette
        let done = items.filter { dm.isDownloaded($0.id) }.count
        let busy = items.contains { dm.isActive($0.id) }
        Group {
            if done == items.count && !items.isEmpty {
                Menu {
                    Button(role: .destructive) { items.forEach { dm.remove($0.id) } } label: { Label("Quitar descargas", systemImage: "trash") }
                } label: { Image(systemName: "arrow.down.circle.fill").foregroundStyle(pal.accent) }
            } else if busy {
                Menu {
                    Button(role: .destructive) { dm.stop(items) } label: { Label("Detener descargas", systemImage: "stop.circle") }
                } label: { ProgressRing(value: Double(done) / Double(max(1, items.count)), size: 26) }
                .accessibilityLabel("Detener descargas")
            } else if asksQuality {
                Menu {
                    Section("Calidad de la descarga") {
                        ForEach(VideoQuality.allCases) { q in Button(q.label) { dm.download(items, quality: q) } }
                    }
                } label: { Image(systemName: "arrow.down.circle").foregroundStyle(pal.accent) }
            } else {
                Button { dm.download(items, quality: .original) } label: { Image(systemName: "arrow.down.circle").foregroundStyle(pal.accent) }
            }
        }
        .font(.title2)
        .accessibilityLabel("Descargar")
    }
}

/// Aleatorio (sin fin) y Descargar todo, arriba de cada sección de Música (Playlists, Artistas, Álbumes,
/// Canciones, Dolby Atmos, Descargadas). El segundo dice «Descargando N %» mientras baja y «Descargado» al terminar.
/// Igual que Android (SectionButtons en Music.kt).
struct SectionButtons: View {
    let items: [MediaItem]
    var canDownload = true

    var body: some View {
        let dm = DownloadManager.shared
        let pal = AppModel.shared.palette
        let done = items.filter { dm.isDownloaded($0.id) }.count
        let busy = items.contains { dm.isActive($0.id) }
        HStack(spacing: 12) {
            Button { AudioPlayer.shared.play(items, shuffle: true, endless: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
            if canDownload {
                if done == items.count {
                    NavigationLink { DownloadsView() } label: { Label("Descargado", systemImage: "arrow.down.circle.fill") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                } else if busy {
                    Button { dm.stop(items) } label: { Label("Descargando \(done * 100 / max(1, items.count)) %", systemImage: "stop.circle") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                        .accessibilityHint("Toque para detener")
                } else {
                    Button { dm.download(items.filter { !dm.isDownloaded($0.id) }, quality: .original) } label: { Label("Descargar todo", systemImage: "arrow.down.circle") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                }
            }
        }
    }
}

/// Aleatorio y Descargar todo de Mi biblioteca cuando el catálogo no está entero en el aparato: se sabe cuáles
/// canciones son por su id y solo se piden al tocar. Aleatorio toma 300 al azar; Descargar todo, todas.
struct MySongsButtons: View {
    var atmos = false
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        let app = AppModel.shared
        let dm = DownloadManager.shared
        let pal = app.palette
        let lib = app.library
        // Las que el servidor ya contestó que no existen no cuentan (si no, nunca diría «Descargado»).
        let ids = app.mySongs.filter { !(lib.memory?.isSettled($0) == true && lib.item($0) == nil) }
        if !ids.isEmpty {
            let done = ids.reduce(0) { $0 + (dm.isDownloaded($1) ? 1 : 0) }
            let active = ids.contains { dm.isActive($0) }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 12) {
                    Button { run(sample: true) { AudioPlayer.shared.play($0, shuffle: true, endless: true) } } label: { Label("Aleatorio", systemImage: "shuffle") }
                    if !atmos && done == ids.count {
                        NavigationLink { DownloadsView() } label: { Label("Descargado", systemImage: "arrow.down.circle.fill") }
                    } else if !atmos && active {
                        Button { dm.stop(ids: Array(ids)) } label: { Label("Descargando \(done * 100 / max(1, ids.count)) %", systemImage: "stop.circle") }
                            .accessibilityHint("Toque para detener")
                    } else {
                        Button { run(sample: false) { songs in dm.download(songs.filter { !dm.isDownloaded($0.id) }, quality: .original) } } label: {
                            Label("Descargar todo", systemImage: "arrow.down.circle")
                        }
                    }
                }
                .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                .disabled(busy)
                if let failure { Text(failure).font(.caption).foregroundStyle(pal.muted) }
            }
        }
    }

    private func run(sample: Bool, _ use: @escaping @MainActor ([MediaItem]) -> Void) {
        let app = AppModel.shared
        let client = app.api
        busy = true; failure = nil
        Task {
            defer { busy = false }
            do {
                let songs: [MediaItem]
                if atmos { songs = try await client.catalogAtmosSongs() }
                else {
                    let ids = sample ? Array(app.mySongs.shuffled().prefix(300)) : Array(app.mySongs)
                    songs = try await app.resolvedSongs(ids)
                }
                guard app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                if songs.isEmpty { failure = "No hay canciones disponibles." } else { use(songs) }
            } catch is CancellationError {
            } catch { failure = error.localizedDescription }
        }
    }
}

/// Música → Descargadas: las canciones que están en este aparato (se oyen sin internet).
struct DownloadedSongsView: View {
    var body: some View {
        let pal = AppModel.shared.palette
        let songs = DownloadManager.shared.done.map(\.item).filter { $0.isAudio }
        List {
            if !songs.isEmpty { SectionButtons(items: songs, canDownload: false).listRowBackground(pal.bg) }
            ForEach(Array(songs.enumerated()), id: \.element.id) { i, s in
                Button { AudioPlayer.shared.play(songs, startAt: i) } label: { SongRow(song: s, showArt: true) }
                    .listRowBackground(pal.bg)
                    .contextMenu { queueMenu(s) }
            }
        }
        .listStyle(.plain)
        .overlay {
            if songs.isEmpty {
                VStack(spacing: 8) {
                    Image(systemName: "arrow.down.circle").font(.largeTitle).foregroundStyle(pal.muted)
                    Text("Nada descargado todavía").font(.headline).foregroundStyle(pal.fg)
                    Text("Toque Descargar en un álbum, una playlist o una canción para escucharla sin internet.")
                        .font(.subheadline).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                }
                .padding(.horizontal, 30)
            }
        }
        .navigationTitle("Descargadas")
        .ticoScreen()
    }
}

/// Pantalla "Descargas": lo guardado, lo que va en camino, espacio y ajustes.
struct DownloadsView: View {
    @State private var confirmAll = false

    var body: some View {
        let dm = DownloadManager.shared
        let app = AppModel.shared
        let pal = app.palette
        let done = dm.done
        let movies = done.filter { $0.item.isVideo && !$0.item.isEpisode }
        let episodes = done.filter { $0.item.isEpisode }
        let songs = done.filter { $0.item.isAudio }
        List {
            Section {
                HStack {
                    VStack(alignment: .leading) {
                        Text("Usado por TicoVibes").font(.caption).foregroundStyle(pal.muted)
                        Text(bytesText(dm.usedBytes)).font(.title3.weight(.semibold)).foregroundStyle(pal.fg)
                    }
                    Spacer()
                    VStack(alignment: .trailing) {
                        Text("Libre en el aparato").font(.caption).foregroundStyle(pal.muted)
                        Text(bytesText(DownloadManager.freeBytes)).font(.title3.weight(.semibold)).foregroundStyle(pal.fg)
                    }
                }
                Toggle("Descargar videos con datos móviles", isOn: Binding(get: { dm.allowCellular }, set: { dm.allowCellular = $0 }))
                    .foregroundStyle(pal.fg)
                Toggle("Descargas inteligentes (al terminar un episodio, se borra y baja el siguiente)", isOn: Binding(get: { dm.smart }, set: { dm.smart = $0 }))
                    .foregroundStyle(pal.fg)
                Picker("Calidad para temporadas", selection: Binding(get: { dm.defaultQuality }, set: { dm.defaultQuality = $0 })) {
                    ForEach(VideoQuality.allCases) { Text($0.label).tag($0) }
                }
                .foregroundStyle(pal.fg)
            } footer: {
                Text("Las películas se descargan solo en la casa o por Tailscale. La música también por internet.")
            }
            .listRowBackground(pal.panel)

            if !dm.active.isEmpty {
                Section("En camino") {
                    ForEach(dm.active) { r in row(r) }
                        .onDelete { idx in let list = dm.active; idx.forEach { dm.remove(list[$0].id) } }
                }
                .listRowBackground(pal.panel)
            }
            if !movies.isEmpty { section("Películas", movies) }
            if !episodes.isEmpty { section("Episodios", episodes) }
            if !songs.isEmpty { section("Música", songs) }

            if done.isEmpty && dm.active.isEmpty {
                Text("Todavía no has descargado nada. Busca el botón Descargar en una película, un episodio o un álbum.")
                    .foregroundStyle(pal.muted).listRowBackground(pal.bg)
            } else {
                Section {
                    Button("Borrar todas las descargas", role: .destructive) { confirmAll = true }
                }
                .listRowBackground(pal.panel)
            }
        }
        .navigationTitle("Descargas")
        .ticoScreen()
        .confirmationDialog("¿Borrar todas las descargas?", isPresented: $confirmAll, titleVisibility: .visible) {
            Button("Borrar todo", role: .destructive) { dm.removeAll() }
        }
    }

    private func section(_ title: String, _ list: [DownloadRecord]) -> some View {
        let dm = DownloadManager.shared
        return Section(title) {
            ForEach(list) { r in
                Button { play(r) } label: { row(r) }.buttonStyle(.plain)
            }
            .onDelete { idx in idx.forEach { dm.remove(list[$0].id) } }
        }
        .listRowBackground(AppModel.shared.palette.panel)
    }

    private func row(_ r: DownloadRecord) -> some View {
        let app = AppModel.shared
        let pal = app.palette
        let state = DownloadManager.shared.state(r.id)
        let it = r.item
        return HStack(spacing: 12) {
            ServerImage(url: app.api.artURL(it.id), title: "", icon: it.isAudio ? "music.note" : "film")
                .frame(width: it.isAudio ? 44 : 70, height: it.isAudio ? 44 : 40)
                .clipShape(RoundedRectangle(cornerRadius: 5))
            VStack(alignment: .leading, spacing: 2) {
                Text(it.isEpisode ? "\(it.showName ?? "") · \(it.episodeLabel)" : it.title).foregroundStyle(pal.fg).lineLimit(1)
                Text(state == .done ? [qualityName(r.quality), bytesText(r.size)].joined(separator: " · ") : downloadStatusText(state) ?? "")
                    .font(.caption).foregroundStyle(pal.muted).lineLimit(2)
            }
            Spacer()
            DownloadIcon(item: it)
        }
    }

    private func qualityName(_ q: String) -> String {
        q == "audio" ? "Música" : (VideoQuality(rawValue: q)?.label ?? q)
    }

    private func play(_ r: DownloadRecord) {
        if r.item.isAudio {
            let songs = DownloadManager.shared.done.filter { $0.item.isAudio }.map(\.item)
            AudioPlayer.shared.play(songs, startAt: songs.firstIndex(of: r.item) ?? 0)
        } else {
            AppModel.shared.watching = r.item
        }
    }
}
