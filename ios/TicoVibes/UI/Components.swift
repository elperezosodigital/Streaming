import SwiftUI

/// Botón rectangular con esquinas suaves (Hernan no quiere botones tipo pastilla).
struct TicoButtonStyle: ButtonStyle {
    let palette: TicoPalette
    var filled = true

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .padding(.horizontal, 18).padding(.vertical, 12)
            .frame(maxWidth: .infinity)
            .foregroundStyle(filled ? palette.onAccent : palette.accent)
            .background(filled ? palette.accent : palette.panel, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

/// Imagen del servidor (carátula, póster, fondo) con un relleno de color si no hay.
struct ServerImage: View {
    let url: URL?
    var title: String = ""
    var icon: String = "film"
    var contentMode: ContentMode = .fill

    var body: some View {
        let pal = AppModel.shared.palette
        AsyncImage(url: url, transaction: Transaction(animation: .easeOut(duration: 0.2))) { phase in
            switch phase {
            case let .success(img):
                // La imagen se dibuja encima de un espacio flexible: así una imagen ancha (2,4:1) llena su
                // lugar recortada y no empuja la pantalla hacia los lados.
                Color.clear
                    .overlay { img.resizable().aspectRatio(contentMode: contentMode).allowsHitTesting(false) }
                    .clipped()
                    // clipped() recorta el dibujo pero no los toques: sin esto, lo que sobra de la imagen (invisible)
                    // tapa lo de al lado. La portada de TV se comía los toques de Inicio · Series · Películas.
                    .contentShape(Rectangle())
            default:
                ZStack {
                    LinearGradient(colors: [color(for: title, pal), pal.panel], startPoint: .topLeading, endPoint: .bottomTrailing)
                    VStack(spacing: 6) {
                        Image(systemName: icon).font(.title2)
                        if !title.isEmpty { Text(title).font(.caption.weight(.semibold)).multilineTextAlignment(.center).lineLimit(3) }
                    }
                    .foregroundStyle(pal.fg.opacity(0.85))
                    .padding(8)
                }
            }
        }
    }
}

func color(for text: String, _ pal: TicoPalette) -> Color {
    let sum = text.unicodeScalars.reduce(0) { $0 + Int($1.value) }
    return pal.cards[sum % pal.cards.count]
}

/// Póster vertical 2:3 con título debajo y barrita de progreso.
struct PosterCard: View {
    let item: MediaItem?
    let title: String
    var subtitle: String? = nil
    let url: URL?
    var width: CGFloat = 120
    var progress: Double = 0
    var aspect: CGFloat = 2.0 / 3.0
    /// Insignias (4K, HDR, Dolby Vision, Atmos, Nuevo); si no se dan, las del elemento.
    var badges: [String]? = nil

    var body: some View {
        let pal = AppModel.shared.palette
        VStack(alignment: .leading, spacing: 5) {
            ServerImage(url: url, title: title)
                .frame(width: width, height: width / aspect)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(alignment: .bottomLeading) {
                    BadgeStrip(badges: badges ?? item?.badges ?? []).padding(.leading, 5).padding(.bottom, 12)
                }
                .overlay(alignment: .bottom) {
                    if progress > 0 {
                        GeometryReader { g in
                            ZStack(alignment: .leading) {
                                Rectangle().fill(.black.opacity(0.5))
                                Rectangle().fill(pal.accent).frame(width: g.size.width * progress)
                            }
                        }
                        .frame(height: 4)
                        .clipShape(RoundedRectangle(cornerRadius: 2))
                        .padding(6)
                    }
                }
            Text(title).font(.subheadline.weight(.medium)).lineLimit(1).foregroundStyle(pal.fg)
            if let subtitle { Text(subtitle).font(.caption).foregroundStyle(pal.muted).lineLimit(1) }
        }
        .frame(width: width)
    }
}

/// Insignias del póster: rectángulos pequeños (sin forma de pastilla), igual que en la web y Android.
struct BadgeStrip: View {
    let badges: [String]
    var short = true
    var body: some View {
        if !badges.isEmpty {
            HStack(spacing: 3) {
                ForEach(badges, id: \.self) { b in
                    Text(short && b == "Dolby Vision" ? "DV" : b)
                        .font(.system(size: 10, weight: .black)).foregroundStyle(.white).lineLimit(1)
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(BadgeStrip.color(b), in: RoundedRectangle(cornerRadius: 3))
                }
            }
        }
    }
    static func color(_ b: String) -> Color {
        switch b {
        case "4K": return Color(red: 0.12, green: 0.35, blue: 0.66)
        case "HDR": return Color(red: 0.54, green: 0.35, blue: 0)
        case "Dolby Vision": return Color(red: 0.36, green: 0.18, blue: 0.55)
        case "Atmos": return Color(red: 0.05, green: 0.42, blue: 0.36)
        case "Nuevo": return Color(red: 0.8, green: 0.1, blue: 0.15)
        default: return .black.opacity(0.7)
        }
    }
}

struct SectionTitle: View {
    let text: String
    var body: some View {
        Text(text).font(.title2.weight(.bold)).foregroundStyle(AppModel.shared.palette.fg)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Fondo del tema actual.
struct ThemeBackground: View {
    var body: some View { AppModel.shared.palette.bg.ignoresSafeArea() }
}

extension View {
    /// Fondo, colores de navegación y mini reproductor comunes a cada pestaña.
    func ticoScreen() -> some View {
        let pal = AppModel.shared.palette
        return self
            .scrollContentBackground(.hidden)
            // Siempre de borde a borde: si la pantalla solo tiene un mensaje corto (cargando, vacío o error),
            // el ScrollView se encoge al ancho del texto y quedaban franjas negras a los lados.
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(ThemeBackground())
            .toolbarBackground(pal.bg, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
    }
}

/// Texto de tiempo en minutos: "1 h 52 min"
func durationText(_ seconds: Double) -> String? {
    guard seconds > 0 else { return nil }
    let m = Int(seconds / 60)
    return m >= 60 ? "\(m / 60) h \(m % 60) min" : "\(m) min"
}

/// Sello "Dolby Atmos" (rectangular, como en Apple Music).
struct AtmosBadge: View {
    var compact = false
    var body: some View {
        let pal = AppModel.shared.palette
        HStack(spacing: 3) {
            Image(systemName: "dot.radiowaves.left.and.right")
            if !compact { Text("Dolby Atmos") }
        }
        .font(.system(size: compact ? 9 : 11, weight: .bold))
        .foregroundStyle(pal.muted)
        .padding(.horizontal, 5).padding(.vertical, 2)
        .overlay(RoundedRectangle(cornerRadius: 3).stroke(pal.muted, lineWidth: 1))
        .accessibilityLabel("Dolby Atmos")
    }
}
