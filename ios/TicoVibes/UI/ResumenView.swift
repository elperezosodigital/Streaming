import SwiftUI

/// Tu año en TicoVibes: el resumen anual de lo que escuchó cada persona, con los colores de su tema.
struct ResumenView: View {
    @State var year: Int = Calendar.current.component(.year, from: Date())
    @State private var data: Resumen?
    @State private var error: String?

    private static let meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"]

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        ScrollView {
            VStack(spacing: 18) {
                if let r = data {
                    content(r, pal: pal, name: app.user?.name ?? "")
                } else if let error {
                    Text(error).foregroundStyle(pal.muted).padding(.top, 60)
                } else {
                    ProgressView("Armando tu resumen…").tint(pal.accent).foregroundStyle(pal.muted).padding(.top, 60)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity) // que ocupe todo el ancho aunque solo haya un mensaje
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationTitle("Tu \(String(year))")
        .ticoScreen()
        .task(id: year) {
            data = nil
            do { data = try await app.api.resumen(year: year) } catch { self.error = "No se pudo cargar tu resumen." }
        }
    }

    @ViewBuilder
    private func content(_ r: Resumen, pal: TicoPalette, name: String) -> some View {
        let app = AppModel.shared
        card(pal) {
            Image("Logo").resizable().scaledToFit().frame(width: 84, height: 84).clipShape(RoundedRectangle(cornerRadius: 20))
            kicker(r.complete ? "Tu año completo" : "Tu año hasta hoy", pal)
            Text("\(name), este fue tu \(String(r.year))").font(.largeTitle.bold()).multilineTextAlignment(.center).foregroundStyle(pal.fg)
            if r.plays == 0 {
                Text("Todavía no has escuchado música este año en TicoVibes. Dale play y aquí se va armando tu resumen.")
                    .multilineTextAlignment(.center).foregroundStyle(pal.muted)
            }
            // La semana, el mes y «un día como hoy» (también en Música).
            ResumenTabs()
            if r.years.count > 1 {
                HStack(spacing: 14) {
                    ForEach(r.years, id: \.self) { y in
                        Button(String(y)) { year = y }
                            .fontWeight(y == r.year ? .bold : .regular)
                            .foregroundStyle(y == r.year ? pal.accent : pal.muted)
                    }
                }
            }
        }
        if r.plays > 0 {
            card(pal) {
                kicker("Escuchaste", pal)
                Text(r.minutes.formatted()).font(.system(size: 72, weight: .heavy, design: .rounded)).foregroundStyle(pal.accent)
                Text("minutos de música").font(.title2.bold()).foregroundStyle(pal.fg)
                Text("\(r.plays.formatted()) reproducciones de \(r.songs) canciones, \(r.artists) artistas y \(r.albums) álbumes.")
                    .multilineTextAlignment(.center).foregroundStyle(pal.muted)
                if let h = r.house, h.people > 1, h.listenedMoreThan > 0 {
                    note("Escuchaste más que \(h.listenedMoreThan) de tus \(h.people - 1) amigos.", pal)
                }
            }
            if let f = r.firstSong {
                card(pal) {
                    kicker("Así arrancó tu año", pal)
                    art(f.id, size: 180)
                    Text(f.title).font(.title2.bold()).foregroundStyle(pal.fg)
                    Text(f.artist).foregroundStyle(pal.muted)
                }
            }
            if let a = r.topArtists.first {
                card(pal) {
                    kicker("Tu artista del año", pal)
                    if let c = a.cover { art(c, size: 200) }
                    Text(a.name).font(.largeTitle.bold()).foregroundStyle(pal.accent).multilineTextAlignment(.center)
                    Text("\(a.minutes.formatted()) minutos · \(a.plays) reproducciones").foregroundStyle(pal.muted)
                    if r.house?.topFan == true { note("Ninguno de tus amigos escuchó a \(a.name) tanto como tú.", pal) }
                }
            }
            if r.topArtists.count > 1 {
                card(pal) {
                    kicker("Tus artistas", pal)
                    list(r.topArtists.map { ($0.name, "\($0.minutes) min", $0.cover) }, pal)
                }
            }
            card(pal) {
                kicker("Tus canciones", pal)
                list(r.topSongs.map { ($0.title, "\($0.artist) · \($0.plays) \($0.plays == 1 ? "vez" : "veces")", Optional($0.id)) }, pal)
                let songs = r.topSongs.compactMap { app.library.item($0.id) }
                if !songs.isEmpty {
                    Button { AudioPlayer.shared.play(songs) } label: { Label("Escuchar tu top", systemImage: "play.fill") }
                        .buttonStyle(TicoButtonStyle(palette: pal))
                }
            }
            if !r.topAlbums.isEmpty {
                card(pal) {
                    kicker("Discos de cabecera", pal)
                    list(r.topAlbums.map { ($0.name, "\($0.artist ?? "") · \($0.minutes) min", $0.cover) }, pal)
                }
            }
            if !r.topGenres.isEmpty {
                card(pal) {
                    kicker("Tus géneros", pal)
                    ForEach(r.topGenres, id: \.self) { g in
                        HStack {
                            Text(g.name).foregroundStyle(pal.fg).frame(width: 110, alignment: .leading)
                            GeometryReader { geo in
                                RoundedRectangle(cornerRadius: 3).fill(pal.accent)
                                    .frame(width: max(8, geo.size.width * CGFloat(g.share) / 100), height: 12)
                                    .frame(maxHeight: .infinity)
                            }
                            .frame(height: 18)
                            Text("\(g.share)%").foregroundStyle(pal.muted).frame(width: 44, alignment: .trailing)
                        }
                    }
                }
            }
            card(pal) {
                let top = r.months.firstIndex(of: r.months.max() ?? 0) ?? 0
                kicker("Tus momentos", pal)
                Text("Tu mes fue \(Self.meses[top])").font(.title2.bold()).foregroundStyle(pal.fg)
                HStack(alignment: .bottom, spacing: 4) {
                    ForEach(0..<12, id: \.self) { i in
                        VStack(spacing: 4) {
                            RoundedRectangle(cornerRadius: 3).fill(i == top ? pal.accent : pal.muted.opacity(0.3))
                                .frame(height: max(3, 110 * CGFloat(r.months[i]) / CGFloat(max(1, r.months.max() ?? 1))))
                            Text(String(Self.meses[i].prefix(1)).uppercased()).font(.caption2).foregroundStyle(pal.muted)
                        }
                    }
                }
                .frame(height: 130)
                if let t = r.favoriteTime { fact("En la \(t.part)", "sobre todo a las \(hour(t.hour))", pal) }
                if let d = r.bestDay { fact(fecha(d.date), "tu día con más música: \(d.minutes) min", pal) }
                if r.streak > 1 { fact("\(r.streak) días seguidos", "tu racha más larga escuchando", pal) }
            }
            if r.station != nil || r.video != nil {
                card(pal) {
                    kicker("Además", pal)
                    if let s = r.station { fact(s.name, "tu emisora: la pusiste \(s.times) \(s.times == 1 ? "vez" : "veces")", pal) }
                    if let v = r.video, v.movies > 0 { fact("\(v.movies) \(v.movies == 1 ? "película" : "películas")", "vistas completas", pal) }
                    if let s = r.video?.topShow { fact(s.name, "tu serie del año · \(r.video?.episodes ?? 0) episodios terminados", pal) }
                }
            }
            if let s = r.style {
                card(pal) {
                    kicker("Tu estilo", pal)
                    Text(s.name).font(.largeTitle.bold()).foregroundStyle(pal.accent).multilineTextAlignment(.center)
                    Text(s.text).multilineTextAlignment(.center).foregroundStyle(pal.muted)
                }
            }
        }
    }

    // MARK: Piezas

    private func card<C: View>(_ pal: TicoPalette, @ViewBuilder _ inner: () -> C) -> some View {
        VStack(spacing: 10) { inner() }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 26).padding(.horizontal, 18)
            .background(pal.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(alignment: .top) {
                // Franja con los colores del tema, como en la web.
                HStack(spacing: 0) { ForEach(0..<pal.cards.count, id: \.self) { pal.cards[$0] } }
                    .frame(height: 5).clipShape(RoundedRectangle(cornerRadius: 2))
                    .padding(.horizontal, 16)
            }
    }
    private func kicker(_ t: String, _ pal: TicoPalette) -> some View {
        Text(t.uppercased()).font(.caption.weight(.bold)).tracking(1.6).foregroundStyle(pal.highlight)
    }
    private func note(_ t: String, _ pal: TicoPalette) -> some View {
        Text(t).font(.callout).foregroundStyle(pal.fg).padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(pal.bg.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
            .overlay(alignment: .leading) { Rectangle().fill(pal.accent).frame(width: 4) }
    }
    private func art(_ id: String, size: CGFloat) -> some View {
        ServerImage(url: AppModel.shared.api.artURL(id), icon: "music.note")
            .frame(width: size, height: size).clipShape(RoundedRectangle(cornerRadius: 12))
    }
    private func list(_ rows: [(String, String, String?)], _ pal: TicoPalette) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                HStack(spacing: 12) {
                    Text("\(i + 1)").font(.title3.bold()).foregroundStyle(pal.accent).frame(width: 28)
                    if let c = row.2 { art(c, size: 44) }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.0).foregroundStyle(pal.fg).lineLimit(1)
                        Text(row.1).font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                    }
                    Spacer()
                }
                .padding(.vertical, 6)
                Divider().overlay(pal.muted.opacity(0.2))
            }
        }
    }
    private func fact(_ title: String, _ sub: String, _ pal: TicoPalette) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.headline).foregroundStyle(pal.fg)
            Text(sub).font(.callout).foregroundStyle(pal.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(pal.bg.opacity(0.6), in: RoundedRectangle(cornerRadius: 10))
    }
    private func hour(_ h: Int) -> String { "\((h + 11) % 12 + 1):00 \(h < 12 ? "a. m." : "p. m.")" }
    private func fecha(_ iso: String) -> String {
        let p = iso.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return iso }
        return "\(p[2]) de \(Self.meses[p[1] - 1])"
    }
}
