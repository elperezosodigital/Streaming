import SwiftUI

// MARK: Top 100 de Apple Music y Spotify (Explorar)

private func chartColors(_ source: String) -> [Color] {
    source == "spotify"
        ? [Color(red: 0.12, green: 0.84, blue: 0.38), Color(red: 0.04, green: 0.37, blue: 0.16)]
        : [Color(red: 0.98, green: 0.18, blue: 0.28), Color(red: 0.66, green: 0.09, blue: 0.24)]
}
private func sourceName(_ source: String) -> String { source == "spotify" ? "Spotify" : "Apple Music" }

/// Filas "Top 100" (Global y Costa Rica) y "Top 100 por género" en Explorar.
struct ChartRows: View {
    let charts: [Api.ChartSummary]
    var body: some View {
        let main = charts.filter { $0.genre == nil }
        let genres = charts.filter { $0.genre != nil }
        if !main.isEmpty { Row(title: "Top 100") { ForEach(main) { ChartCard(chart: $0) } } }
        if !genres.isEmpty { Row(title: "Top 100 por género") { ForEach(genres) { ChartCard(chart: $0) } } }
    }
}

struct ChartCard: View {
    let chart: Api.ChartSummary
    var body: some View {
        let pal = AppModel.shared.palette
        NavigationLink { ChartView(summary: chart) } label: {
            VStack(alignment: .leading, spacing: 5) {
                ZStack(alignment: .bottomLeading) {
                    LinearGradient(colors: chartColors(chart.source), startPoint: .topLeading, endPoint: .bottomTrailing)
                    if let c = chart.cover, let url = URL(string: c) {
                        AsyncImage(url: url) { img in img.resizable().scaledToFill().opacity(0.45) } placeholder: { Color.clear }
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(sourceName(chart.source).uppercased()).font(.caption2.weight(.semibold))
                        Text(chart.genre ?? chart.title.replacingOccurrences(of: "Top 100 ", with: "")).font(.title3.weight(.heavy)).lineLimit(2)
                    }
                    .foregroundStyle(.white).shadow(radius: 2).padding(10)
                }
                .frame(width: 140, height: 140)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                Text(chart.genre.map { "Top \(chart.count): \($0)" } ?? chart.title).font(.subheadline.weight(.medium)).lineLimit(1).foregroundStyle(pal.fg)
                Text("\(chart.inLibrary) de \(chart.count) ya están").font(.caption).foregroundStyle(pal.muted).lineLimit(1)
            }
            .frame(width: 140)
        }
    }
}

/// Una lista completa: lo que está en TicoVibes se toca; lo demás dice si ya está en Pedidos.
struct ChartView: View {
    let summary: Api.ChartSummary
    @State private var list: Api.ChartList?
    @State private var failed = false

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let songs = list?.songs ?? []
        let here: [MediaItem] = songs.compactMap { $0.id.flatMap { app.library.item($0) } }
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(sourceName(summary.source) + (summary.genre != nil && summary.source == "apple" ? " · Costa Rica" : "")).font(.caption).foregroundStyle(pal.muted)
                    Text(summary.genre.map { "Top \(summary.count): \($0)" } ?? summary.title).font(.title.weight(.bold)).foregroundStyle(pal.fg)
                    if let l = list {
                        Text("Actualizada el \(Date(timeIntervalSince1970: l.updatedAt / 1000).formatted(.dateTime.day().month(.wide))) · \(here.count) en TicoVibes")
                            .font(.subheadline).foregroundStyle(pal.muted)
                    }
                }
                .padding(.horizontal)
                HStack(spacing: 10) {
                    Button { AudioPlayer.shared.play(here) } label: { Label("Reproducir", systemImage: "play.fill") }
                        .buttonStyle(TicoButtonStyle(palette: pal))
                    Button { AudioPlayer.shared.play(here, shuffle: true) } label: { Label("Aleatorio", systemImage: "shuffle") }
                        .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                }
                .disabled(here.isEmpty)
                .padding(.horizontal)
                if list == nil {
                    if failed { Text("No se pudo cargar la lista.").foregroundStyle(pal.muted).padding() }
                    else { ProgressView().frame(maxWidth: .infinity).padding(.top, 30) }
                }
                LazyVStack(spacing: 0) {
                    ForEach(songs, id: \.rank) { s in
                        let item = s.id.flatMap { app.library.item($0) }
                        Button {
                            if let item, let i = here.firstIndex(of: item) { AudioPlayer.shared.play(here, startAt: i) }
                        } label: { row(s, item: item) }
                        .buttonStyle(.plain)
                        .disabled(item == nil)
                        Divider().overlay(pal.muted.opacity(0.2)).padding(.leading, 60)
                    }
                }
            }
            .padding(.vertical)
        }
        .task { await load() }
        .refreshable { await load() }
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
    }

    private func load() async {
        do { list = try await AppModel.shared.api.chart(summary.id); failed = false } catch { failed = list == nil }
    }

    private func row(_ s: Api.ChartSong, item: MediaItem?) -> some View {
        let app = AppModel.shared
        let pal = app.palette
        let isCurrent = item != nil && AudioPlayer.shared.current?.id == item?.id
        return HStack(spacing: 12) {
            Text("\(s.rank)").font(.callout.monospacedDigit()).foregroundStyle(pal.muted).frame(width: 30)
            ServerImage(url: item.map { app.api.artURL($0.id) } ?? s.art.flatMap(URL.init(string:)), icon: "music.note")
                .frame(width: 44, height: 44).clipShape(RoundedRectangle(cornerRadius: 5))
            VStack(alignment: .leading, spacing: 2) {
                Text(s.title).foregroundStyle(isCurrent ? pal.accent : pal.fg).lineLimit(1)
                Text(s.artist).font(.caption).foregroundStyle(pal.muted).lineLimit(1)
            }
            Spacer()
            if item == nil {
                Text(s.requested == true ? "En pedidos" : "No está").font(.caption).foregroundStyle(pal.muted)
            }
        }
        .padding(.horizontal).padding(.vertical, 7)
        .opacity(item == nil ? 0.6 : 1)
        .contentShape(Rectangle())
    }
}
