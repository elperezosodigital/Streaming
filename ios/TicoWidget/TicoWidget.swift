import AppIntents
import SwiftUI
import WidgetKit

// Widget "Reproduciendo" para la pantalla de inicio y la de bloqueo, y botón de música para el
// Centro de control. Los botones ejecutan los intents compartidos dentro de la app.

struct NowPlayingEntry: TimelineEntry {
    let date: Date
    let snap: NowPlayingSnapshot
    let artwork: UIImage?
}

struct NowPlayingProvider: TimelineProvider {
    func placeholder(in context: Context) -> NowPlayingEntry {
        NowPlayingEntry(date: .now, snap: NowPlayingSnapshot(title: "Canción", artist: "Artista", album: "Álbum", isPlaying: true,
                                                             hasArtwork: false, themeId: "volcan", updatedAt: .now), artwork: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (NowPlayingEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : current())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<NowPlayingEntry>) -> Void) {
        completion(Timeline(entries: [current()], policy: .never))
    }

    private func current() -> NowPlayingEntry {
        let snap = SharedState.load()
        var img: UIImage?
        if snap.hasArtwork, let url = SharedState.artworkURL, let data = try? Data(contentsOf: url) {
            img = UIImage(data: data)
        }
        return NowPlayingEntry(date: .now, snap: snap, artwork: img)
    }
}

struct NowPlayingWidgetView: View {
    let entry: NowPlayingEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let pal = Themes.byId(entry.snap.themeId)
        Group {
            switch family {
            case .accessoryRectangular: lockScreen
            case .systemMedium: medium(pal)
            default: small(pal)
            }
        }
        .containerBackground(for: .widget) {
            LinearGradient(colors: [pal.panel, pal.bg], startPoint: .top, endPoint: .bottom)
        }
        .widgetURL(URL(string: "ticovibes://ahora"))
    }

    private var art: some View {
        Group {
            if let img = entry.artwork { Image(uiImage: img).resizable().scaledToFill() }
            else {
                ZStack {
                    Themes.byId(entry.snap.themeId).accent.opacity(0.35)
                    Image(systemName: "music.note").font(.title2).foregroundStyle(.white.opacity(0.8))
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func controls(_ pal: TicoPalette, size: CGFloat) -> some View {
        HStack(spacing: size * 0.9) {
            Button(intent: PreviousTrackIntent()) { Image(systemName: "backward.fill") }
            Button(intent: TogglePlaybackIntent()) {
                Image(systemName: entry.snap.isPlaying ? "pause.fill" : "play.fill").font(.system(size: size * 1.3))
            }
            Button(intent: NextTrackIntent()) { Image(systemName: "forward.fill") }
        }
        .font(.system(size: size))
        .buttonStyle(.plain)
        .foregroundStyle(pal.fg)
    }

    private var emptyText: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("TicoVibes").font(.headline)
            Text("Pon música en la app").font(.caption).opacity(0.7)
        }
    }

    private func small(_ pal: TicoPalette) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if entry.snap.isEmpty {
                emptyText.foregroundStyle(pal.fg)
                Spacer()
                Button(intent: TogglePlaybackIntent()) { Image(systemName: "play.fill") }.buttonStyle(.plain).foregroundStyle(pal.accent)
            } else {
                art.frame(width: 54, height: 54)
                Text(entry.snap.title).font(.caption.weight(.semibold)).lineLimit(1).foregroundStyle(pal.fg)
                Text(entry.snap.artist).font(.caption2).lineLimit(1).foregroundStyle(pal.muted)
                Spacer(minLength: 0)
                controls(pal, size: 16).frame(maxWidth: .infinity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func medium(_ pal: TicoPalette) -> some View {
        HStack(spacing: 14) {
            art.frame(width: 120, height: 120)
            VStack(alignment: .leading, spacing: 4) {
                if entry.snap.isEmpty {
                    emptyText.foregroundStyle(pal.fg)
                } else {
                    Text(entry.snap.title).font(.headline).lineLimit(2).foregroundStyle(pal.fg)
                    Text(entry.snap.artist).font(.subheadline).lineLimit(1).foregroundStyle(pal.muted)
                    Text(entry.snap.album).font(.caption).lineLimit(1).foregroundStyle(pal.muted)
                }
                Spacer(minLength: 0)
                controls(pal, size: 20)
            }
            Spacer(minLength: 0)
        }
    }

    private var lockScreen: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(entry.snap.isEmpty ? "TicoVibes" : entry.snap.title).font(.headline).lineLimit(1)
                Text(entry.snap.isEmpty ? "Sin música" : entry.snap.artist).font(.caption).lineLimit(1)
            }
            Spacer(minLength: 0)
            Button(intent: TogglePlaybackIntent()) {
                Image(systemName: entry.snap.isPlaying ? "pause.fill" : "play.fill").font(.title3)
            }
            .buttonStyle(.plain)
        }
    }
}

struct NowPlayingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TicoNowPlaying", provider: NowPlayingProvider()) { entry in
            NowPlayingWidgetView(entry: entry)
        }
        .configurationDisplayName("Reproduciendo")
        .description("Lo que suena en TicoVibes, con pausa y siguiente.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

/// Botón del Centro de control (y del botón de Acción): pausa o sigue la música.
struct PlayPauseControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "TicoPlayPause") {
            let snap = SharedState.load()
            ControlWidgetButton(action: TogglePlaybackIntent()) {
                Label(snap.isEmpty ? "TicoVibes" : snap.title,
                      systemImage: snap.isPlaying ? "pause.fill" : "play.fill")
            }
        }
        .displayName("Música TicoVibes")
        .description("Pausa o sigue la música.")
    }
}

@main
struct TicoWidgets: WidgetBundle {
    var body: some Widget {
        NowPlayingWidget()
        PlayPauseControl()
    }
}
