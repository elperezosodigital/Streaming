import SwiftUI
import AVKit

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
    var youtubeURL: URL? { youtube.flatMap { URL(string: "https://www.youtube.com/watch?v=\($0)") } }
}

/// Botón «Tráiler»: el propio se ve aquí mismo; el de YouTube abre la app de YouTube (o Safari).
struct TrailerButton: View {
    let trailer: TrailerRef?
    var hero = false
    @State private var showing: TrailerRef?
    @Environment(\.openURL) private var openURL
    var body: some View {
        if let t = trailer {
            let b = Button {
                if t.local { showing = t } else if let u = t.youtubeURL { openURL(u) }
            } label: { Label("Tráiler", systemImage: "play.rectangle").lineLimit(1) }
            Group {
                if hero { b.buttonStyle(HeroButtonStyle(primary: false)) } else { b.buttonStyle(TicoButtonStyle(palette: AppModel.shared.palette, filled: false)) }
            }
            .fullScreenCover(item: $showing) { t in
                VideoPlayer(player: AVPlayer(url: AppModel.shared.api.trailerURL(t.id)))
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

/// En la portada el tráiler propio se reproduce solo, sin sonido, después de 3 segundos (como Netflix).
struct HeroTrailer: View {
    let trailer: TrailerRef?
    @State private var player: AVPlayer?
    @State private var muted = true
    var body: some View {
        ZStack(alignment: .topTrailing) {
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
            player?.pause(); player = nil; muted = true
            guard let t = trailer, t.local, !UIAccessibility.isReduceMotionEnabled, !AppModel.shared.away else { return }
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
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
        .onDisappear { player?.pause(); player = nil }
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

/// Edad recomendada para mostrar junto al año: «Todo público», «13+».
func ageLabel(_ age: Int?) -> String? { age.map { $0 == 0 ? "Todo público" : "\($0)+" } }
