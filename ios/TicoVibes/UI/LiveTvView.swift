import SwiftUI
import AVKit

/// TV en vivo de Costa Rica (2026-12-12). Solo señales oficiales y gratis: la que cada canal publica en su
/// página (Quince UCR, Extra TV, Enlace, TV Sur…) o su canal de YouTube cuando está en vivo (Teletica,
/// Repretel, Multimedios, Trece…). Va arriba en la pestaña «En vivo» (antes Radio), con la radio debajo;
/// igual que Android (LiveTv.kt). La señal va directo del canal al iPhone: no pasa por el servidor.
struct LiveTvRows: View {
    let channels: [TvChannel]
    @State private var busy: String?
    @State private var playing: LivePlayback?
    @State private var notice: String?
    @State private var noticePage: URL?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        VStack(alignment: .leading, spacing: 8) {
            if !channels.isEmpty {
                Text("TV en vivo").font(.title2.weight(.bold)).foregroundStyle(pal.fg).padding(.horizontal).padding(.top, 18)
            }
            ForEach([("Al aire siempre", channels.filter(\.always)), ("Cuando transmiten", channels.filter { !$0.always })], id: \.0) { title, group in
                if !group.isEmpty {
                    Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(pal.muted).padding(.horizontal).padding(.top, 4)
                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(alignment: .top, spacing: 12) {
                            ForEach(group) { c in
                                Button { open(c) } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        ServerImage(url: app.api.tvLogoURL(c), title: c.name, icon: "tv")
                                            .frame(width: 120, height: 120)
                                            .clipShape(RoundedRectangle(cornerRadius: 10))
                                            .overlay(alignment: .topLeading) { if c.always { LiveBadge().padding(6) } }
                                            .overlay { if busy == c.id { ProgressView().tint(.white) } }
                                        Text(c.label).font(.subheadline).lineLimit(1).foregroundStyle(pal.fg)
                                        // Con guía (XMLTV): qué pasa ahora y qué sigue; sin guía, lo de siempre.
                                        if let n = c.now {
                                            Text("Ahora: \(n.title)").font(.caption).lineLimit(1).foregroundStyle(pal.fg)
                                            if let x = c.next { Text("\(hourLabel(x.start)): \(x.title)").font(.caption).lineLimit(1).foregroundStyle(pal.muted) }
                                        } else {
                                            Text(c.subtitle).font(.caption).lineLimit(1).foregroundStyle(pal.muted)
                                        }
                                    }
                                    .frame(width: 120)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal)
                    }
                }
            }
            if !channels.isEmpty {
                Text("Señales oficiales y gratis de cada canal. Teletica y Repretel no transmiten su señal completa por internet: aquí salen cuando están en vivo en YouTube.")
                    .font(.footnote).foregroundStyle(pal.muted).padding(.horizontal).padding(.top, 4)
            }
            // Canales TicoVibes 24/7, guía, ver varios, grabaciones y trivia (VideoTvViews.swift).
            LiveExtras(channels: channels)
        }
        .fullScreenCover(item: $playing) { p in LivePlayerView(playback: p) }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
            if let page = noticePage { Link("Abrir su página", destination: page) }
            Button("Listo", role: .cancel) {}
        }
    }

    private func open(_ c: TvChannel) {
        guard busy == nil else { return }
        busy = c.id
        Task {
            defer { busy = nil }
            do {
                let v = try await AppModel.shared.api.tvLive(c.id)
                if v.live, v.type == "hls", let s = v.url, let u = URL(string: s), u.scheme == "https" {
                    AudioPlayer.shared.pause() // la música o la radio se pausan mientras se ve el canal
                    playing = LivePlayback(id: c.id, name: c.name, hls: u, youtube: nil)
                } else if v.live, v.type == "youtube", let vid = v.videoId {
                    AudioPlayer.shared.pause()
                    playing = LivePlayback(id: c.id, name: c.name, hls: nil, youtube: vid)
                } else {
                    noticePage = v.homepage.flatMap(URL.init(string:))
                    notice = v.reason ?? "\(c.name) no está transmitiendo en este momento"
                }
            } catch {
                noticePage = nil
                notice = "No se pudo conectar con el servidor"
            }
        }
    }
}

struct LivePlayback: Identifiable {
    let id: String
    let name: String
    let hls: URL?
    let youtube: String?
}

/// Pantalla completa: la señal del canal con el reproductor del sistema, o YouTube incrustado.
struct LivePlayerView: View {
    let playback: LivePlayback
    @Environment(\.dismiss) private var dismiss
    @State private var player: AVPlayer?

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            if let p = player {
                SystemPlayer(player: p).ignoresSafeArea()
            } else if let y = playback.youtube {
                YouTubeEmbed(key: y, muted: false).ignoresSafeArea(edges: .horizontal)
            }
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.headline).foregroundStyle(.white)
                    .frame(width: 40, height: 40).background(.black.opacity(0.55), in: Circle())
            }
            .accessibilityLabel("Cerrar \(playback.name)")
            .padding()
        }
        .onAppear {
            if let u = playback.hls, player == nil {
                let p = AVPlayer(url: u)
                p.play()
                player = p
            }
        }
        .onDisappear { player?.pause(); player = nil }
        .statusBarHidden()
    }
}

/// AVPlayerViewController (controles, pantalla completa, AirPlay e imagen dentro de imagen).
private struct SystemPlayer: UIViewControllerRepresentable {
    let player: AVPlayer
    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let vc = AVPlayerViewController()
        vc.player = player
        vc.allowsPictureInPicturePlayback = true
        return vc
    }
    func updateUIViewController(_ vc: AVPlayerViewController, context: Context) { vc.player = player }
}
