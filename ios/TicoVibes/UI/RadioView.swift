import SwiftUI
import WebKit

/// Radio en vivo, como en la maqueta: buscador "Buscar emisora" y secciones Favoritas (corazón por usuario),
/// Escuchadas recientemente, Por país (abre la lista de ese país), Destacadas y Mis emisoras.
/// Suenan con el reproductor de la música: siguen con la pantalla apagada y se ven en la pantalla de bloqueo.
struct RadioView: View {
    @State private var stations: [Station]?
    @State private var featured: [Station] = []
    @State private var countries: [Api.Country] = []
    @State private var mine = Api.MyRadio(favorites: [], recent: [])
    @State private var found: [Station]?
    @State private var error: String?
    @State private var query = ""

    var body: some View {
        let pal = AppModel.shared.palette
        let q = query.trimmingCharacters(in: .whitespaces)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if !q.isEmpty {
                    if let found {
                        if found.isEmpty { Text("Ninguna emisora coincide con “\(q)”.").foregroundStyle(pal.muted).padding() }
                        else { StationGrid(stations: found, favorites: favIds, onFavorite: toggle) }
                    } else { ProgressView().frame(maxWidth: .infinity).padding(.top, 40) }
                } else if let list = stations {
                    if !mine.favorites.isEmpty {
                        title("Favoritas", pal)
                        StationRow(stations: mine.favorites, favorites: favIds, onFavorite: toggle)
                    }
                    if !mine.recent.isEmpty {
                        title("Escuchadas recientemente", pal)
                        StationRow(stations: mine.recent, favorites: favIds, onFavorite: toggle)
                    }
                    if !countries.isEmpty {
                        title("Por país", pal)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10)], spacing: 10) {
                            ForEach(countries, id: \.code) { c in
                                NavigationLink { CountryStationsView(country: c, favorites: favIds, onFavorite: toggle) } label: {
                                    HStack {
                                        Text(flag(c.code)).font(.title2)
                                        Text(c.name).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(1)
                                        Spacer()
                                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(pal.muted)
                                    }
                                    .padding(12)
                                    .background(pal.panel, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal)
                    }
                    if !featured.isEmpty {
                        title("Destacadas", pal)
                        StationRow(stations: featured, favorites: favIds, onFavorite: toggle)
                    }
                    title("Mis emisoras", pal)
                    if list.isEmpty {
                        Text("Todavía no hay emisoras. El administrador las agrega en la web, en la sección Radio.")
                            .foregroundStyle(pal.muted).padding(.horizontal)
                    } else {
                        StationGrid(stations: list, favorites: favIds, onFavorite: toggle)
                    }
                } else if let error {
                    Text(error).foregroundStyle(pal.muted).padding()
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                }
            }
            .padding(.bottom, 24)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity) // de borde a borde aunque solo haya un mensaje
        .background(pal.bg)
        .hidesMiniPlayerAtBottom()
        .navigationTitle("Radio")
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Buscar emisora")
        .profileButton()
        .refreshable { await load() }
        .task { await load() }
        .task(id: q) {
            found = nil
            guard !q.isEmpty else { return }
            try? await Task.sleep(for: .milliseconds(300))
            if Task.isCancelled { return }
            let r = (try? await AppModel.shared.api.radioFind(q)) ?? []
            if !Task.isCancelled { found = r }
        }
    }

    private var favIds: Set<String> { Set(mine.favorites.map(\.id)) }

    private func toggle(_ s: Station) {
        let on = !favIds.contains(s.id)
        Task { if let r = try? await AppModel.shared.api.favoriteStation(s.id, on: on) { mine = r } }
    }

    private func title(_ text: String, _ pal: TicoPalette) -> some View {
        Text(text).font(.title2.weight(.bold)).foregroundStyle(pal.fg)
            .padding(.horizontal).padding(.top, 18).padding(.bottom, 10)
    }

    private func load() async {
        let api = AppModel.shared.api
        do { stations = try await api.radio(); error = nil }
        catch { if stations == nil { self.error = "No se pudieron cargar las emisoras." } }
        if let r = try? await api.myRadio() { mine = r }
        if let c = try? await api.radioCountries() { countries = c }
        if let f = try? await api.radioFeatured() { featured = f }
    }
}

/// Bandera a partir del código del país (CR → 🇨🇷).
func flag(_ code: String) -> String {
    code.uppercased().unicodeScalars.compactMap { UnicodeScalar(127397 + $0.value) }.map(String.init).joined()
}

/// Emisoras de un país (Costa Rica sale de la lista del servidor; las demás, del directorio de radios).
struct CountryStationsView: View {
    let country: Api.Country
    @State var favorites: Set<String>
    let onFavorite: (Station) -> Void
    @State private var stations: [Station]?
    var body: some View {
        let pal = AppModel.shared.palette
        ScrollView {
            if let stations {
                if stations.isEmpty { Text("No se encontraron emisoras.").foregroundStyle(pal.muted).padding().frame(maxWidth: .infinity) }
                else {
                    StationGrid(stations: stations, favorites: favorites) { s in
                        if favorites.contains(s.id) { favorites.remove(s.id) } else { favorites.insert(s.id) }
                        onFavorite(s)
                    }
                    .padding(.top)
                }
            } else { ProgressView().padding(.top, 60).frame(maxWidth: .infinity) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity) // de borde a borde aunque solo haya un mensaje
        .background(pal.bg)
        .navigationTitle(flag(country.code) + " " + country.name)
        .task { stations = (try? await AppModel.shared.api.radioCountry(country.code)) ?? [] }
    }
}

/// Fila que se desliza de lado.
struct StationRow: View {
    let stations: [Station]
    let favorites: Set<String>
    let onFavorite: (Station) -> Void
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            LazyHStack(alignment: .top, spacing: 14) {
                ForEach(stations) { s in
                    StationCard(station: s, all: stations, fav: favorites.contains(s.id), onFavorite: onFavorite).frame(width: 150)
                }
            }
            .padding(.horizontal)
        }
    }
}

struct StationGrid: View {
    let stations: [Station]
    let favorites: Set<String>
    let onFavorite: (Station) -> Void
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 220), spacing: 16)], spacing: 18) {
            ForEach(stations) { s in
                StationCard(station: s, all: stations, fav: favorites.contains(s.id), onFavorite: onFavorite)
            }
        }
        .padding(.horizontal)
    }
}

struct StationCard: View {
    let station: Station
    let all: [Station]
    let fav: Bool
    let onFavorite: (Station) -> Void
    @State private var videoURL: String?
    @State private var videoError: String?
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let s = station
        Button {
            AudioPlayer.shared.play(all.map { MediaItem(station: $0) }, startAt: all.firstIndex(of: s) ?? 0)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                StationLogo(name: s.name, url: s.logo.map { app.api.url($0) })
                    .aspectRatio(1, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(alignment: .topLeading) {
                        if AudioPlayer.shared.current?.id == "radio:" + s.id { LiveBadge().padding(6) }
                    }
                    .overlay(alignment: .topTrailing) {
                        Button { onFavorite(s) } label: {
                            Image(systemName: fav ? "heart.fill" : "heart")
                                .font(.callout.weight(.semibold))
                                .foregroundStyle(fav ? Color.red : Color.white)
                                .frame(width: 32, height: 32)
                                .background(.black.opacity(0.45), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .padding(6)
                        .accessibilityLabel(fav ? "Quitar de favoritas" : "Agregar a favoritas")
                    }
                    .overlay(alignment: .bottomLeading) {
                        // «Video»: la emisora también transmite en video (se ve si está en vivo en ese momento).
                        if s.video == true {
                            Button { Task { await openVideo(s) } } label: {
                                Label("Video", systemImage: "video.fill")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 8).padding(.vertical, 4)
                                    .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 6))
                            }
                            .buttonStyle(.plain)
                            .padding(6)
                            .accessibilityLabel("Ver el video en vivo de \(s.name)")
                        }
                    }
                Text(s.name).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(2)
                Text(s.tagline).font(.caption).foregroundStyle(pal.muted).lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .fullScreenCover(isPresented: Binding(get: { videoURL != nil }, set: { if !$0 { videoURL = nil } })) {
            if let url = videoURL { RadioVideoView(name: s.name, embed: url) { videoURL = nil } }
        }
        .alert("Video en vivo", isPresented: Binding(get: { videoError != nil }, set: { if !$0 { videoError = nil } })) {
            Button("Escuchar el audio") {
                AudioPlayer.shared.play(all.map { MediaItem(station: $0) }, startAt: all.firstIndex(of: s) ?? 0)
            }
            Button("Cerrar", role: .cancel) {}
        } message: { Text(videoError ?? "") }
    }

    /// Abre el video si la emisora está transmitiendo ahora; pausa lo que estuviera sonando.
    private func openVideo(_ s: Station) async {
        do {
            let v = try await AppModel.shared.api.radioVideo(s.id)
            if v.live, let e = v.embed, e.hasPrefix("https://www.youtube.com/embed/") {
                AudioPlayer.shared.pause()
                videoURL = e
                await AppModel.shared.api.stationPlayed(s.id)
            } else {
                videoError = v.reason ?? "La emisora no está transmitiendo video en este momento"
            }
        } catch {
            videoError = "No se pudo revisar el video de la emisora"
        }
    }
}

/// Video en vivo de una emisora a pantalla completa, con el reproductor de YouTube incrustado
/// (la forma permitida de ver un video de YouTube dentro de otra app).
struct RadioVideoView: View {
    let name: String
    let embed: String
    let close: () -> Void
    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            YouTubeEmbed(embed: embed).ignoresSafeArea(edges: .bottom)
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.headline.weight(.bold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .background(.black.opacity(0.6), in: Circle())
            }
            .padding()
            .accessibilityLabel("Cerrar el video de \(name)")
        }
        .statusBarHidden()
    }
}

struct YouTubeEmbed: UIViewRepresentable {
    let embed: String
    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = [] // que arranque solo
        let w = WKWebView(frame: .zero, configuration: cfg)
        w.isOpaque = false
        w.backgroundColor = .black
        w.scrollView.isScrollEnabled = false
        // El reproductor de YouTube exige saber desde qué página se incrusta: por eso va dentro de
        // una página pequeña con dirección https (si no, muestra "Error 153").
        let src = embed.replacingOccurrences(of: "\"", with: "")
        let html = """
        <!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{border:0;width:100%;height:100%}</style>
        </head><body><iframe src="\(src)" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe></body></html>
        """
        w.loadHTMLString(html, baseURL: URL(string: "https://ticovibes.app/"))
        return w
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
    static func dismantleUIView(_ uiView: WKWebView, coordinator: ()) { uiView.loadHTMLString("", baseURL: nil) }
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
