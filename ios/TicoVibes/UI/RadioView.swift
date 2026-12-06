import SwiftUI

/// Radio en vivo: las emisoras que el administrador agregó en la web (sección Radio).
/// Suenan con el reproductor de la música: siguen con la pantalla apagada y se ven en la pantalla de bloqueo.
struct RadioView: View {
    @State private var stations: [Station]?
    @State private var error: String?
    @State private var query = ""

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let q = query.trimmingCharacters(in: .whitespaces).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        ScrollView {
            if let list = stations {
                let shown = q.isEmpty ? list : list.filter {
                    ([$0.name] + ($0.tags ?? [])).contains { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).contains(q) }
                }
                if list.isEmpty {
                    Text("Todavía no hay emisoras. El administrador las agrega en la web, en la sección Radio.")
                        .foregroundStyle(pal.muted).padding()
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 220), spacing: 16)], spacing: 18) {
                        ForEach(shown) { s in
                            Button {
                                let items = list.map { MediaItem(station: $0) }
                                AudioPlayer.shared.play(items, startAt: list.firstIndex(of: s) ?? 0)
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    StationLogo(name: s.name, url: s.logo.map { app.api.url($0) })
                                        .aspectRatio(1, contentMode: .fit)
                                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                        .overlay(alignment: .topTrailing) {
                                            if AudioPlayer.shared.current?.id == "radio:" + s.id { LiveBadge().padding(6) }
                                        }
                                    Text(s.name).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(2)
                                    Text(s.tagline).font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding()
                }
            } else if let error {
                Text(error).foregroundStyle(pal.muted).padding()
            } else {
                ProgressView().padding(.top, 60)
            }
        }
        .background(pal.bg)
        .navigationTitle("Radio en vivo")
        .searchable(text: $query, prompt: "Buscar emisoras")
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do { stations = try await AppModel.shared.api.radio(); error = nil }
        catch { if stations == nil { self.error = "No se pudieron cargar las emisoras." } }
    }
}

/// Logo de la emisora sobre fondo blanco (casi todos tienen transparencia).
struct StationLogo: View {
    let name: String
    let url: URL?
    var body: some View {
        let pal = AppModel.shared.palette
        AsyncImage(url: url) { phase in
            if case let .success(img) = phase {
                ZStack { Color.white; img.resizable().scaledToFit().padding(12) }
            } else {
                ZStack {
                    LinearGradient(colors: [color(for: name, pal), pal.panel], startPoint: .topLeading, endPoint: .bottomTrailing)
                    Image(systemName: "radio").font(.largeTitle).foregroundStyle(pal.fg.opacity(0.85))
                }
            }
        }
    }
}

struct LiveBadge: View {
    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(.red).frame(width: 7, height: 7)
            Text("EN VIVO").font(.caption2.weight(.bold))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 6).padding(.vertical, 3)
        .background(.black.opacity(0.65), in: RoundedRectangle(cornerRadius: 4))
    }
}
