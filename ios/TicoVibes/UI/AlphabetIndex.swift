import SwiftUI

// Índice A–Z al costado derecho de Artistas, Álbumes y Canciones, como en Apple Music
// (pedido de Hernan, 2026-12-18): se toca una letra o se arrastra el dedo por la columna y la lista salta.

enum IndexLetters {
    static let all: [String] = (65...90).map { String(UnicodeScalar($0)!) } + ["#"]

    /// La letra de un nombre: sin tildes y en mayúscula; números y símbolos van a «#».
    static func letter(_ name: String) -> String {
        let s = name.trimmingCharacters(in: .whitespaces).folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        guard let c = s.first.map({ String($0).uppercased() }), all.dropLast().contains(c) else { return "#" }
        return c
    }

    /// Letra -> id del primer elemento con esa letra (en el orden de la lista).
    static func targets<T>(_ list: [T], name: (T) -> String, id: (T) -> AnyHashable) -> [String: AnyHashable] {
        var out: [String: AnyHashable] = [:]
        for x in list {
            let l = letter(name(x))
            if out[l] == nil { out[l] = id(x) }
        }
        return out
    }
}

struct AlphabetIndex: View {
    /// Letra -> id del elemento al que se salta.
    let targets: [String: AnyHashable]
    let onJump: (AnyHashable) -> Void
    @State private var current: String?
    private let rowHeight: CGFloat = 15

    var body: some View {
        let pal = AppModel.shared.palette
        let letters = IndexLetters.all
        VStack(spacing: 0) {
            ForEach(letters, id: \.self) { l in
                Text(l)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(targets[l] == nil ? pal.muted.opacity(0.5) : pal.accent)
                    .frame(width: 20, height: rowHeight)
            }
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { v in
                    let i = min(max(Int((v.location.y - 6) / rowHeight), 0), letters.count - 1)
                    let l = letters[i]
                    guard l != current else { return }
                    current = l
                    if let id = target(from: i) {
                        onJump(id)
                        UISelectionFeedbackGenerator().selectionChanged()
                    }
                }
                .onEnded { _ in current = nil }
        )
        .accessibilityElement()
        .accessibilityLabel("Índice de letras")
        .accessibilityAdjustableAction { dir in
            let have = letters.filter { targets[$0] != nil }
            guard !have.isEmpty else { return }
            let pos = current.flatMap { have.firstIndex(of: $0) } ?? -1
            let next = dir == .increment ? min(pos + 1, have.count - 1) : max(pos - 1, 0)
            current = have[next]
            if let id = targets[have[next]] { onJump(id) }
        }
    }

    /// Si la letra no tiene nada, la siguiente que sí tenga (o la anterior, al final).
    private func target(from i: Int) -> AnyHashable? {
        let letters = IndexLetters.all
        for j in i..<letters.count { if let t = targets[letters[j]] { return t } }
        for j in stride(from: i - 1, through: 0, by: -1) { if let t = targets[letters[j]] { return t } }
        return nil
    }
}

extension View {
    /// Pone el índice A–Z al costado derecho (solo si la lista es larga) y salta con el ScrollViewProxy.
    @ViewBuilder
    func alphabetIndex(_ targets: [String: AnyHashable], count: Int, proxy: ScrollViewProxy) -> some View {
        if count >= 20 {
            overlay(alignment: .trailing) {
                AlphabetIndex(targets: targets) { id in proxy.scrollTo(id, anchor: .top) }
                    .padding(.trailing, 2)
            }
        } else {
            self
        }
    }
}
