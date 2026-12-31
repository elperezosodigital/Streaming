import Observation
import SwiftUI

/// Estado del karaoke de cada canción (¿ya tiene la voz separada?, ¿cuánto falta?), como lo dice el servidor.
@MainActor
@Observable
final class KaraokeStore {
    static let shared = KaraokeStore()
    private(set) var status: [String: Api.KaraokeStatus] = [:]
    /// nil = todavía no se sabe; false = el servidor no tiene el karaoke instalado (no se muestra el micrófono).
    private(set) var available: Bool?
    @ObservationIgnored private var polling: [String: Task<Void, Never>] = [:]

    func isReady(_ id: String) -> Bool { status[id]?.state == "ready" }

    /// Pregunta cómo está (sin pedir nada). Se llama al abrir la letra.
    func check(_ id: String) async {
        var answer: Api.KaraokeStatus?
        // Si el servidor no contesta (cambio de red, por ejemplo), se insiste un par de veces.
        for wait in [0, 3, 10] {
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            if Task.isCancelled { return }
            answer = try? await AppModel.shared.api.karaokeStatus(id)
            if answer != nil { break }
        }
        guard let s = answer else { return }
        status[id] = s
        available = s.available
        if s.state == "queued" || s.state == "working" { follow(id) }
    }

    /// Pide al servidor que separe la voz (si falta) y sigue el avance hasta que esté.
    func prepare(_ id: String) {
        if isReady(id) || polling[id] != nil { return }
        polling[id] = Task {
            do {
                let s = try await AppModel.shared.api.karaokeRequest(id)
                status[id] = s; available = s.available
            } catch ApiError.server(503, _) {
                available = false
            } catch { }
            polling[id] = nil
            follow(id)
        }
    }

    /// Mientras se separa, pregunta cada 3 s; al quedar lista, el reproductor cambia solo a música + voz.
    private func follow(_ id: String) {
        guard polling[id] == nil, let st = status[id]?.state, st == "queued" || st == "working" else {
            if isReady(id) { AudioPlayer.shared.karaokeReady(id) }
            return
        }
        polling[id] = Task {
            defer { polling[id] = nil }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                // Si ya no se está cantando esta canción, se deja de preguntar (el servidor sigue igual).
                guard AudioPlayer.shared.karaokeOn, AudioPlayer.shared.current?.id == id else { return }
                guard let s = try? await AppModel.shared.api.karaokeStatus(id) else { continue }
                status[id] = s
                if s.state == "ready" { AudioPlayer.shared.karaokeReady(id); return }
                if s.state != "queued" && s.state != "working" { return }
            }
        }
    }
}

/// Barra del karaoke debajo de la letra: el micrófono prende o apaga el modo cantar; prendido, la barrita
/// baja o sube la voz del cantante (como Apple Music Sing). Mientras el servidor separa la voz, dice cuánto falta.
struct KaraokeBar: View {
    let songId: String

    var body: some View {
        let store = KaraokeStore.shared
        let player = AudioPlayer.shared
        let pal = AppModel.shared.palette
        let on = player.karaokeOn
        // ZStack y no Group: un Group vacío no existe en pantalla y su .task nunca corre, así que nunca se
        // preguntaba si hay karaoke y el micrófono no salía.
        ZStack {
            if store.available == true {
                HStack(spacing: 14) {
                    Button { player.setKaraoke(!on) } label: {
                        Image(systemName: "music.mic")
                            .font(.title2)
                            .foregroundStyle(on ? pal.accent : pal.fg.opacity(0.75))
                            .frame(width: 44, height: 44)
                            .background(on ? pal.fg.opacity(0.16) : .clear, in: Circle())
                    }
                    .accessibilityLabel(on ? "Apagar karaoke" : "Cantar (bajar la voz)")
                    if on && player.singing {
                        Image(systemName: "speaker.slash.fill").font(.caption).foregroundStyle(pal.fg.opacity(0.6))
                        Slider(value: Binding(get: { player.voiceLevel }, set: { player.setVoiceLevel($0) }), in: 0...1)
                            .tint(pal.fg)
                            .accessibilityLabel("Volumen de la voz")
                        Image(systemName: "person.wave.2.fill").font(.caption).foregroundStyle(pal.fg.opacity(0.6))
                    } else if on {
                        status(store.status[songId], pal: pal)
                        Spacer(minLength: 0)
                    } else {
                        Text("Cantar").font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg.opacity(0.6))
                        Spacer(minLength: 0)
                    }
                }
                .frame(height: 44)
                .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: player.singing)
        .task(id: songId) { await store.check(songId) }
    }

    @ViewBuilder
    private func status(_ s: Api.KaraokeStatus?, pal: TicoPalette) -> some View {
        let fg = pal.fg.opacity(0.75)
        switch s?.state {
        case "working":
            VStack(alignment: .leading, spacing: 4) {
                Text("Quitando la voz… \(Self.eta(s?.etaSec))").font(.footnote.weight(.semibold)).foregroundStyle(fg)
                ProgressView(value: s?.progress ?? 0).tint(pal.fg)
            }
        case "queued":
            Text(s?.waiting == true ? "Esperando a que la PC termine de convertir un video…"
                 : "En fila para quitar la voz (\(s?.position ?? 1)) \(Self.eta(s?.etaSec))")
                .font(.footnote.weight(.semibold)).foregroundStyle(fg)
        case "error":
            Text("No se pudo quitar la voz: \(s?.error ?? "")").font(.footnote).foregroundStyle(fg).lineLimit(2)
        default:
            HStack(spacing: 8) { ProgressView().tint(pal.fg); Text("Preparando karaoke…").font(.footnote.weight(.semibold)).foregroundStyle(fg) }
        }
    }

    private static func eta(_ s: Double?) -> String {
        guard let s, s > 0 else { return "" }
        return s < 60 ? "(menos de 1 min)" : "(~\(Int((s / 60).rounded())) min)"
    }
}
