import Observation
import SwiftUI

/// Letras guardadas en memoria mientras la app está abierta: así no se piden otra vez al volver a una canción.
@MainActor
@Observable
final class LyricsStore {
    static let shared = LyricsStore()
    private(set) var cache: [String: Api.Lyrics?] = [:]
    private(set) var loading: Set<String> = []

    func lyrics(for id: String) -> Api.Lyrics? { cache[id] ?? nil }
    func isLoading(_ id: String) -> Bool { loading.contains(id) }
    /// true = ya se sabe que esta canción no tiene letra.
    func missing(_ id: String) -> Bool { if case .some(.none) = cache[id] { return true }; return false }

    func load(_ id: String) async {
        if cache.keys.contains(id) || loading.contains(id) { return }
        loading.insert(id)
        defer { loading.remove(id) }
        do { let l = try await AppModel.shared.api.lyrics(id); cache[id] = .some(l) }
        catch ApiError.notFound { cache[id] = .some(nil) }
        catch { /* sin conexión: se vuelve a intentar la próxima vez */ }
    }
}

/// La letra a pantalla completa, como Apple Music: letras grandes y gruesas a la izquierda, la línea que suena
/// se ilumina palabra por palabra y sube sola; las demás quedan tenues y un poco borrosas. Tocar una línea
/// salta a ese momento de la canción. Si se desliza con el dedo, deja de seguir la canción unos segundos.
struct LyricsView: View {
    let songId: String
    @State private var userScrolledAt: Date = .distantPast

    var body: some View {
        let store = LyricsStore.shared
        let pal = AppModel.shared.palette
        Group {
            if let l = store.lyrics(for: songId) {
                if !l.synced.isEmpty { synced(l) }
                else { plain(l.plain ?? "", source: l.source) }
            } else if store.isLoading(songId) {
                ProgressView().tint(pal.fg).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VStack(spacing: 10) {
                    Image(systemName: "quote.bubble").font(.system(size: 40))
                    Text("Esta canción no tiene letra todavía.").font(.headline)
                    Text("Ponga un archivo .lrc con el mismo nombre junto a la canción y aparecerá aquí.")
                        .font(.footnote).multilineTextAlignment(.center)
                }
                .foregroundStyle(pal.fg.opacity(0.6))
                .padding(.horizontal, 30)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: songId) { await store.load(songId) }
    }

    private func synced(_ l: Api.Lyrics) -> some View {
        let lines = l.synced
        let player = AudioPlayer.shared
        return TimelineView(.animation(minimumInterval: 1.0 / 20)) { _ in
            let ms = player.preciseTime * 1000
            let cur = max(0, (lines.lastIndex { $0.t <= ms }) ?? -1)
            // Antes de la primera línea (la intro) todavía no se ilumina nada.
            let started = (lines.first?.t ?? 0) <= ms
            ScrollViewReader { proxy in
                ScrollView(showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 26) {
                        if let first = lines.first, first.t > 4000 {
                            Dots(progress: started ? 1 : ms / first.t).id(-1)
                        }
                        ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
                            LyricLineView(line: line, next: lines[safe: i + 1]?.t, ms: ms,
                                          state: !started ? .future : i == cur ? .current : i < cur ? .past : .future,
                                          distance: abs(i - cur),
                                          sub: LyricsExtras.shared.sub(songId, i, original: line.text))
                                .id(i)
                                .onTapGesture { player.seek(to: line.t / 1000 + 0.01) }
                        }
                        Text((l.source == "archivo" ? "Letra de su archivo .lrc" : "Letra: \(l.source ?? "")")
                             + (l.wordsFrom == "estimado" ? " · palabras con tiempo aproximado" : l.wordsFrom == "whisper" ? " · palabras medidas con whisper" : ""))
                            .font(.caption).foregroundStyle(AppModel.shared.palette.fg.opacity(0.45))
                            .padding(.top, 20)
                    }
                    .padding(.top, 30)
                    .padding(.bottom, 320)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .onScrollPhaseChange { _, phase in
                    if phase == .interacting || phase == .decelerating { userScrolledAt = .now }
                }
                .onChange(of: cur) { _, c in
                    guard Date.now.timeIntervalSince(userScrolledAt) > 3 else { return }
                    withAnimation(.spring(duration: 0.6)) { proxy.scrollTo(c, anchor: UnitPoint(x: 0, y: 0.22)) }
                }
                .onAppear { proxy.scrollTo(cur, anchor: UnitPoint(x: 0, y: 0.22)) }
            }
        }
        .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.08),
                                     .init(color: .black, location: 0.85), .init(color: .clear, location: 1)],
                             startPoint: .top, endPoint: .bottom))
    }

    private func plain(_ text: String, source: String?) -> some View {
        let pal = AppModel.shared.palette
        let extras = LyricsExtras.shared
        let lines = text.components(separatedBy: "\n")
        return ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 18) {
                if extras.mode == nil {
                    Text(text).font(.system(size: 26, weight: .bold)).foregroundStyle(pal.fg.opacity(0.85))
                } else {
                    // Con traducción o pronunciación: cada línea con lo suyo debajo.
                    ForEach(Array(lines.enumerated()), id: \.offset) { i, l in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(l).font(.system(size: 24, weight: .bold)).foregroundStyle(pal.fg.opacity(0.85))
                            if let sub = extras.sub(songId, i, original: l) { Text(sub).font(.system(size: 17, weight: .semibold)).foregroundStyle(pal.accent) }
                        }
                    }
                }
                Text("Letra sin tiempos · \(source ?? "")").font(.caption).foregroundStyle(pal.fg.opacity(0.45))
            }
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct LyricLineView: View {
    enum Phase { case past, current, future }
    let line: Api.LyricLine
    let next: Double?
    let ms: Double
    let state: Phase
    let distance: Int
    /// La traducción o la pronunciación de la línea (si se pidió).
    var sub: String? = nil

    var body: some View {
        let fg = AppModel.shared.palette.fg
        VStack(alignment: .leading, spacing: 4) {
        Group {
            if line.text.trimmingCharacters(in: .whitespaces).isEmpty {
                // Parte sin canto (solo música): tres puntos que se van llenando.
                Dots(progress: state == .current ? min(1, (ms - line.t) / max(1, (next ?? line.t + 4000) - line.t)) : state == .past ? 1 : 0)
            } else if state == .current {
                let k = filledChars(line: line, next: next, ms: ms)
                let text = line.text
                let cut = text.index(text.startIndex, offsetBy: min(k, text.count))
                Text({
                    var lit = AttributedString(String(text[..<cut])); lit.foregroundColor = fg
                    var rest = AttributedString(String(text[cut...])); rest.foregroundColor = fg.opacity(0.35)
                    return lit + rest
                }())
            } else {
                Text(line.text).foregroundStyle(fg.opacity(state == .past ? 0.4 : 0.3))
            }
        }
        .font(.system(size: 30, weight: .heavy))
        .lineSpacing(2)
        if let sub { Text(sub).font(.system(size: 19, weight: .semibold)).foregroundStyle(AppModel.shared.palette.accent.opacity(state == .current ? 1 : 0.6)) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .blur(radius: state == .current ? 0 : min(2.2, Double(distance) * 0.6))
        .scaleEffect(state == .current ? 1 : 0.97, anchor: .leading)
        .animation(.easeOut(duration: 0.35), value: state)
        .contentShape(Rectangle())
    }
}

/// Los "• • •" de Apple Music en las partes sin letra.
private struct Dots: View {
    let progress: Double
    var body: some View {
        let fg = AppModel.shared.palette.fg
        HStack(spacing: 10) {
            ForEach(0..<3) { i in
                Circle().fill(fg.opacity(progress * 3 > Double(i) + 0.5 ? 1 : 0.3)).frame(width: 12, height: 12)
            }
        }
        .scaleEffect(progress > 0 && progress < 1 ? 1.1 : 1, anchor: .leading)
        .animation(.easeInOut(duration: 0.3), value: progress > 0 && progress < 1)
        .padding(.vertical, 6)
    }
}

/// Cuántas letras de la línea ya se iluminaron. Si el .lrc trae el tiempo de cada palabra, se usa;
/// si no, el tiempo de la línea se reparte entre sus letras (sin pasar de un ritmo de canto normal).
/// Es la misma cuenta que usa la app de Android y la tele.
func filledChars(line: Api.LyricLine, next: Double?, ms pos: Double) -> Int {
    let text = line.text
    let n = text.count
    if n == 0 { return 0 }
    if let words = line.words, !words.isEmpty {
        var start = 0
        for (i, w) in words.enumerated() {
            let at = text.firstIndex(of: w.w, from: start) ?? start
            let end = at + w.w.count
            let wEnd = i + 1 < words.count ? words[i + 1].t : (next ?? w.t + 600)
            if pos < w.t { return min(start, n) }
            if pos < wEnd { return min(end, max(at, at + Int((pos - w.t) / max(1, wEnd - w.t) * Double(w.w.count)))) }
            start = end
        }
        return n
    }
    let span = max(1, (next ?? line.t + 4000) - line.t)
    let sing = min(span * 0.9, Double(n) * 110 + 600)
    let f = min(1, max(0, (pos - line.t) / sing))
    return Int(f * Double(n))
}

private extension String {
    /// Posición (en letras) de `s` a partir de la letra `from`, o nil.
    func firstIndex(of s: String, from: Int) -> Int? {
        guard from <= count, let start = index(startIndex, offsetBy: from, limitedBy: endIndex),
              let r = self[start...].range(of: s) else { return nil }
        return distance(from: startIndex, to: r.lowerBound)
    }
}

private extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
