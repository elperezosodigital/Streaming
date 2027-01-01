import SwiftUI

/// «Para ti»: mezclas que arma el servidor para cada persona (como Discover Weekly o los Mix diarios):
/// Mezcla diaria por género, Descubrimiento semanal, En repetición, Olvidadas y Lo nuevo para usted.
struct MixCover: View {
    let mix: Api.Mix
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let covers = Array((mix.cover ?? mix.songs).prefix(4))
        ZStack(alignment: .bottomLeading) {
            if covers.count >= 4 {
                Grid(horizontalSpacing: 0, verticalSpacing: 0) {
                    GridRow { tile(covers[0], app); tile(covers[1], app) }
                    GridRow { tile(covers[2], app); tile(covers[3], app) }
                }
            } else if let first = covers.first {
                ServerImage(url: app.api.artURL(first), icon: "music.note.list")
            } else {
                LinearGradient(colors: [pal.panel, pal.bg], startPoint: .topLeading, endPoint: .bottomTrailing)
            }
            LinearGradient(colors: [.clear, pal.accent.opacity(0.85)], startPoint: .center, endPoint: .bottom)
            Text(mix.name).font(.headline).foregroundStyle(.white).lineLimit(2).padding(10)
        }
        .aspectRatio(1, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func tile(_ id: String, _ app: AppModel) -> some View {
        ServerImage(url: app.api.artURL(id), icon: "music.note").aspectRatio(1, contentMode: .fill).clipped()
    }
}

/// Fila «Para ti» de Explorar / Música.
struct MixesRow: View {
    @State private var mixes: [Api.Mix] = []

    var body: some View {
        let pal = AppModel.shared.palette
        // ZStack y no Group: con el Group vacío, .task no corre y la fila nunca aparece.
        ZStack(alignment: .topLeading) {
            if !mixes.isEmpty {
                Row(title: "Para ti") {
                    ForEach(mixes) { m in
                        NavigationLink(value: m) {
                            VStack(alignment: .leading, spacing: 4) {
                                MixCover(mix: m).frame(width: 150)
                                Text(m.subtitle ?? "").font(.caption).foregroundStyle(pal.muted).lineLimit(2).frame(width: 150, alignment: .leading)
                            }
                        }
                    }
                }
            }
        }
        .task(id: "\(AppModel.shared.api.baseURL)|\(AppModel.shared.api.token)") {
            let client = AppModel.shared.api
            mixes = []
            if let rows = try? await client.mixes(), !Task.isCancelled,
               AppModel.shared.api.baseURL == client.baseURL, AppModel.shared.api.token == client.token { mixes = rows }
        }
    }
}

struct MixView: View {
    let mix: Api.Mix
    @State private var saved: Playlist?
    @State private var resolved: [MediaItem] = []
    @State private var loadedScope: String?
    @State private var failure: String?
    @State private var retry = 0

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let client = app.api
        let scope = "\(client.baseURL)|\(client.token)|\(mix.id)|\(retry)"
        let songs = loadedScope == scope ? resolved : []
        let total = songs.reduce(0.0) { $0 + ($1.duration ?? 0) }
        List {
            VStack(spacing: 6) {
                MixCover(mix: mix).frame(maxWidth: 240)
                    .shadow(color: .black.opacity(0.4), radius: 16, y: 8)
                    .padding(.top, 8).padding(.bottom, 10)
                Text("Para ti").font(.caption).foregroundStyle(pal.accent)
                Text(mix.name).font(.title2.weight(.bold)).foregroundStyle(pal.fg).multilineTextAlignment(.center)
                Text([mix.subtitle, "\(songs.count) canciones", total > 0 ? formatTime(total) : nil].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                if !songs.isEmpty {
                    HStack(spacing: 14) {
                        Button { AudioPlayer.shared.play(songs) } label: { Label("Reproducir", systemImage: "play.fill") }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                        Button { AudioPlayer.shared.play(songs, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    }
                    .padding(.top, 12)
                    Button {
                        Task {
                            let result = await app.createPlaylist(name: mix.name, songs: songs.map(\.id))
                            guard app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                            saved = result
                        }
                    } label: {
                        Label(saved == nil ? "Guardar como playlist" : "Guardada en Playlists", systemImage: saved == nil ? "plus" : "checkmark")
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    .disabled(saved != nil)
                } else if loadedScope != scope {
                    ProgressView("Cargando canciones…")
                } else if let failure {
                    Text(failure).font(.subheadline).foregroundStyle(pal.muted)
                    Button("Reintentar") { retry += 1 }
                } else {
                    Text("Esta mezcla ya cambió. Vuelva a Explorar para ver las de hoy.")
                        .font(.subheadline).foregroundStyle(pal.muted).padding(.top, 12)
                }
            }
            .frame(maxWidth: .infinity)
            .listRowBackground(pal.bg)
            .listRowSeparator(.hidden)

            ForEach(Array(songs.enumerated()), id: \.offset) { i, s in
                Button { AudioPlayer.shared.play(songs, startAt: i) } label: { SongRow(song: s, showArt: true) }
                    .listRowBackground(pal.bg)
                    .contextMenu { queueMenu(s) }
            }
        }
        .listStyle(.plain)
        .task(id: scope) {
            loadedScope = nil; failure = nil; resolved = []; saved = nil
            do {
                let rows = try await client.selectedAudio(mix.songs, from: app.library)
                try Task.checkCancellation()
                guard app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                resolved = rows
            } catch {
                guard !Task.isCancelled, app.api.baseURL == client.baseURL, app.api.token == client.token else { return }
                failure = error.localizedDescription
            }
            loadedScope = scope
        }
        .scrollContentBackground(.hidden)
        .background(pal.bg)
        .navigationBarTitleDisplayMode(.inline)
    }
}
