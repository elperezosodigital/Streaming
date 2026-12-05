import SwiftUI

/// Los 5 temas de TicoVibes, iguales a la web y a la app de Android. Cada usuario elige el suyo.
struct TicoPalette: Identifiable, Equatable {
    let id: String
    let name: String
    let description: String
    let bg: Color
    let panel: Color
    let fg: Color
    let muted: Color
    let accent: Color
    let onAccent: Color
    let highlight: Color
    let cards: [Color]

    static func == (a: TicoPalette, b: TicoPalette) -> Bool { a.id == b.id }
}

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: 1)
    }
}

enum Themes {
    static let carreta = TicoPalette(
        id: "carreta", name: "La rueda de carreta", description: "Rojo, naranja y madera, como las carretas de Sarchí",
        bg: Color(hex: 0x1C0D08), panel: Color(hex: 0x2A140C), fg: Color(hex: 0xFBE9D0), muted: Color(hex: 0xC9A98A),
        accent: Color(hex: 0xF2A541), onAccent: Color(hex: 0x3A0D06), highlight: Color(hex: 0xF6E7C8),
        cards: [0xC8102E, 0x1D4E9E, 0x8B5A2B, 0xF2A541, 0x5E3A1A, 0x9E0C22].map { Color(hex: $0) })
    static let volcan = TicoPalette(
        id: "volcan", name: "Volcán al amanecer", description: "Azul noche, dorado y los colores de la bandera",
        bg: Color(hex: 0x0A1328), panel: Color(hex: 0x0F1D3D), fg: Color(hex: 0xE8EDF7), muted: Color(hex: 0x9FB0CF),
        accent: Color(hex: 0xCE1126), onAccent: .white, highlight: Color(hex: 0xF5A623),
        cards: [0xCE1126, 0x002B7F, 0x3A4A6B, 0xF5A623, 0x14213D, 0x5A4A8A].map { Color(hex: $0) })
    static let guaria = TicoPalette(
        id: "guaria", name: "Guaria Morada", description: "Morado y lila de la flor nacional, con verde hoja",
        bg: Color(hex: 0x160B1F), panel: Color(hex: 0x22112F), fg: Color(hex: 0xF1E6F8), muted: Color(hex: 0xB9A3C9),
        accent: Color(hex: 0x9B4FD1), onAccent: .white, highlight: Color(hex: 0xFFD166),
        cards: [0x6B2C91, 0x2D6A4F, 0xC77DFF, 0x4A1F66, 0x8E44C4, 0x1B4332].map { Color(hex: $0) })
    static let yiguirro = TicoPalette(
        id: "yiguirro", name: "El yigüirro que canta", description: "Café, crema y verde montaña, cálido y cercano",
        bg: Color(hex: 0x1D1A14), panel: Color(hex: 0x29241B), fg: Color(hex: 0xEFE4D0), muted: Color(hex: 0xB8A88C),
        accent: Color(hex: 0xD98E04), onAccent: Color(hex: 0x1D1A14), highlight: Color(hex: 0xE8D5B5),
        cards: [0x8C6239, 0x3E5C3A, 0xD98E04, 0x5B4630, 0x577553, 0x6E4B2A].map { Color(hex: $0) })
    static let ola = TicoPalette(
        id: "ola", name: "La ola del Pacífico", description: "Turquesa, coral y atardecer de playa",
        bg: Color(hex: 0x06222C), panel: Color(hex: 0x0A3240), fg: Color(hex: 0xE6F6F8), muted: Color(hex: 0x94C3CC),
        accent: Color(hex: 0xFF6B6B), onAccent: .white, highlight: Color(hex: 0xFFD166),
        cards: [0x0FA3B1, 0xFF6B6B, 0xFFD166, 0x0B5D6E, 0x073B4C, 0xE05A5A].map { Color(hex: $0) })

    static let all = [volcan, carreta, guaria, yiguirro, ola]

    /// El mismo predeterminado que la web.
    static func byId(_ id: String?) -> TicoPalette { all.first { $0.id == id } ?? volcan }
}
