import Foundation

/// Una línea de subtítulo (WebVTT, como lo entrega /api/subs/:id/:n).
struct Cue {
    let start: Double
    let end: Double
    let text: String
}

enum WebVTT {
    static func parse(_ text: String) -> [Cue] {
        var cues: [Cue] = []
        let blocks = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n\n")
        for block in blocks {
            let lines = block.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
            guard let i = lines.firstIndex(where: { $0.contains("-->") }) else { continue }
            let parts = lines[i].components(separatedBy: "-->")
            guard parts.count == 2,
                  let s = time(parts[0]),
                  let e = time(parts[1].trimmingCharacters(in: .whitespaces).components(separatedBy: " ").first ?? "") else { continue }
            let body = lines[(i + 1)...].joined(separator: "\n")
                .replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !body.isEmpty { cues.append(Cue(start: s, end: e, text: body)) }
        }
        return cues.sorted { $0.start < $1.start }
    }

    /// "01:02:03.500" o "02:03.500" -> segundos
    static func time(_ raw: String) -> Double? {
        let p = raw.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".").split(separator: ":")
        guard (2...3).contains(p.count) else { return nil }
        var total = 0.0
        for part in p {
            guard let v = Double(part) else { return nil }
            total = total * 60 + v
        }
        return total
    }

    static func cue(at t: Double, in cues: [Cue]) -> String? {
        // Búsqueda binaria del último que empieza antes de t.
        var lo = 0, hi = cues.count - 1, found = -1
        while lo <= hi {
            let mid = (lo + hi) / 2
            if cues[mid].start <= t { found = mid; lo = mid + 1 } else { hi = mid - 1 }
        }
        guard found >= 0 else { return nil }
        // Puede haber líneas que se solapan: miramos unas cuantas hacia atrás.
        let hits = cues[max(0, found - 3)...found].filter { $0.end >= t }
        return hits.isEmpty ? nil : hits.map(\.text).joined(separator: "\n")
    }
}
