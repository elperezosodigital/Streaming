import SwiftUI
import AVKit
import WebKit

/// Netflix 2/3 en el iPhone: calificar, tráileres y filas «Porque viste…». Igual que Android (Descubrir.kt).

/// Tres botones: No es para mí · Me gusta · ¡Me encanta! Tocar el elegido lo quita.
struct RateButtons: View {
    let id: String
    var compact = false
    /// Color de los íconos sin elegir (blanco sobre la portada).
    var tint: Color? = nil
    var body: some View {
        let app = AppModel.shared
        let v = app.ratings[id] ?? 0
        HStack(spacing: compact ? 4 : 8) {
            ForEach([(-1, "hand.thumbsdown", "No es para mí"), (1, "hand.thumbsup", "Me gusta"), (2, "hands.clap", "¡Me encanta!")], id: \.0) { val, icon, label in
                Button { app.rate(id, val) } label: {
                    VStack(spacing: 3) {
                        Image(systemName: v == val ? icon + ".fill" : icon).font(.title3)
                        if !compact { Text(label).font(.caption2).lineLimit(1) }
                    }
                    .frame(minWidth: compact ? 36 : 78, minHeight: 40)
                    .foregroundStyle(v == val ? app.palette.accent : (tint ?? app.palette.fg))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(label)
                .accessibilityAddTraits(v == val ? .isSelected : [])
            }
        }
    }
}

/// Lo que hace falta para mostrar un tráiler.
struct TrailerRef: Identifiable, Hashable {
    let id: String
    let name: String
    let local: Bool
    let youtube: String?
    init?(movie m: MediaItem) {
        guard m.trailerExt != nil || m.trailerKey != nil else { return nil }
        id = m.id; name = m.title; local = m.trailerExt != nil; youtube = m.trailerKey
    }
    init?(show s: Show) {
        guard let k = s.trailerKey else { return nil }
        id = s.id; name = s.name; local = false; youtube = k
    }
    init?(_ t: TVTitle) {
        if let m = t.movie { self.init(movie: m) } else if let s = t.show { self.init(show: s) } else { return nil }
    }
}

/// Botón «Tráiler»: el propio y el de YouTube se ven dentro de TicoVibes, a pantalla completa.
struct TrailerButton: View {
    let trailer: TrailerRef?
    var hero = false
    @State private var showing: TrailerRef?
    var body: some View {
        if let t = trailer {
            let b = Button { showing = t } label: { Label("Tráiler", systemImage: "play.rectangle").lineLimit(1) }
            Group {
                if hero { b.buttonStyle(HeroButtonStyle(primary: false)) } else { b.buttonStyle(TicoButtonStyle(palette: AppModel.shared.palette, filled: false)) }
            }
            .fullScreenCover(item: $showing) { t in
                Group {
                    if t.local { VideoPlayer(player: AVPlayer(url: AppModel.shared.api.trailerURL(t.id))) }
                    else if let k = t.youtube { YouTubeEmbed(key: k, muted: false).background(Color.black) }
                }
                    .ignoresSafeArea()
                    .overlay(alignment: .topTrailing) {
                        Button { showing = nil } label: { Image(systemName: "xmark.circle.fill").font(.largeTitle).symbolRenderingMode(.hierarchical) }
                            .foregroundStyle(.white).padding()
                    }
                    .onAppear { try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback) }
            }
        }
    }
}

/// En la portada el tráiler (propio o de YouTube) se reproduce solo, sin sonido, después de 3 segundos (como Netflix).
struct HeroTrailer: View {
    let trailer: TrailerRef?
    @State private var player: AVPlayer?
    @State private var muted = true
    @State private var showYouTube = false
    var body: some View {
        ZStack(alignment: .topTrailing) {
            if showYouTube, let k = trailer?.youtube {
                YouTubeEmbed(key: k, muted: true).allowsHitTesting(false)
            }
            if let player {
                MutedPlayerLayer(player: player).allowsHitTesting(false)
                Button { muted.toggle(); player.isMuted = muted } label: {
                    Image(systemName: muted ? "speaker.slash.fill" : "speaker.wave.2.fill")
                        .font(.footnote.weight(.bold)).foregroundStyle(.white)
                        .frame(width: 34, height: 34).background(.black.opacity(0.45), in: Circle())
                }
                .padding(10)
                .accessibilityLabel(muted ? "Activar sonido" : "Silenciar")
            }
        }
        .task(id: trailer?.id) {
            player?.pause(); player = nil; muted = true; showYouTube = false
            guard let t = trailer, !UIAccessibility.isReduceMotionEnabled, !AppModel.shared.away else { return }
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            if !t.local {
                // El de YouTube suena sin sonido y se quita a los 2,5 minutos (no se sabe cuándo termina).
                showYouTube = true
                try? await Task.sleep(for: .seconds(150))
                showYouTube = false
                return
            }
            let p = AVPlayer(url: AppModel.shared.api.trailerURL(t.id))
            p.isMuted = true
            p.preventsDisplaySleepDuringVideoPlayback = false
            p.play()
            player = p
            // Al terminar vuelve la imagen.
            for await _ in NotificationCenter.default.notifications(named: AVPlayerItem.didPlayToEndTimeNotification, object: p.currentItem) {
                player = nil; break
            }
        }
        .onDisappear { player?.pause(); player = nil; showYouTube = false }
    }
}

/// Capa de video sin controles.
struct MutedPlayerLayer: UIViewRepresentable {
    let player: AVPlayer
    func makeUIView(context: Context) -> PlayerUIView { let v = PlayerUIView(); v.layer2.player = player; v.layer2.videoGravity = .resizeAspectFill; return v }
    func updateUIView(_ v: PlayerUIView, context: Context) { v.layer2.player = player }
    final class PlayerUIView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var layer2: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}

/// Tráiler de YouTube dentro de TicoVibes, con el reproductor incrustado (la forma permitida por YouTube).
/// Va dentro de una página pequeña con dirección https; si no, YouTube muestra «Error 153». Igual que Android.
struct YouTubeEmbed: UIViewRepresentable {
    let key: String
    let muted: Bool
    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        let w = WKWebView(frame: .zero, configuration: cfg)
        w.isOpaque = false
        w.backgroundColor = .black
        w.scrollView.isScrollEnabled = false
        w.navigationDelegate = context.coordinator
        let id = key.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        let q = muted ? "autoplay=1&mute=1&controls=0&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3"
                      : "autoplay=1&playsinline=1&rel=0&modestbranding=1"
        let html = """
        <!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{border:0;width:100%;height:100%}
        .cover{position:absolute;top:50%;left:50%;width:max(100vw,177.78vh);height:max(100vh,56.25vw);transform:translate(-50%,-50%)}</style>
        </head><body><iframe class="\(muted ? "cover" : "")" src="https://www.youtube.com/embed/\(id)?\(q)" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe></body></html>
        """
        w.loadHTMLString(html, baseURL: URL(string: "https://ticovibes.app/"))
        return w
    }
    func updateUIView(_ w: WKWebView, context: Context) {}
    static func dismantleUIView(_ w: WKWebView, coordinator: Coordinator) { w.loadHTMLString("", baseURL: nil) }
    func makeCoordinator() -> Coordinator { Coordinator() }
    /// Los enlaces del reproductor (logo, «ver en YouTube») no se abren aquí.
    final class Coordinator: NSObject, WKNavigationDelegate {
        func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
            a.navigationType == .linkActivated ? .cancel : .allow
        }
    }
}

/// Edad recomendada para mostrar junto al año: «Todo público», «13+».
func ageLabel(_ age: Int?) -> String? { age.map { $0 == 0 ? "Todo público" : "\($0)+" } }
