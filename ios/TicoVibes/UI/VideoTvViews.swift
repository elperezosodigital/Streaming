import AVFoundation
import AVKit
import SwiftUI

/*
 * Video y TV en vivo (2026-12), igual que Android (VideoTvUi.kt): guía de programación, canales propios 24/7,
 * ver varios canales a la vez, grabar TV, trivia con los celulares, filas de Inicio del administrador (y las de
 * temporada), escenas compartidas, feed de clips y las opciones del perfil (modo cine, realce de diálogos,
 * clips, Trakt y Letterboxd).
 */

func hourLabel(_ ms: Double) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "es_CR")
    f.dateFormat = "h:mm a"
    return f.string(from: Date(timeIntervalSince1970: ms / 1000))
}

// MARK: Canales propios 24/7

/// Entra al canal: el server dice qué pasa ahora y desde qué segundo; al terminar sigue solo con lo que toca.
@MainActor
func playOwnChannel(_ id: String) async -> String? {
    let app = AppModel.shared, api = AppModel.shared.api
    do {
        let on = try await api.ownChannelNow(id)
        guard let item = try await app.selectedVideo(on.itemId, using: api) else { return "No se encontró lo que pasa en este canal" }
        AudioPlayer.shared.pause()
        app.watchingStart = on.offset
        app.watchingCanal = id
        app.watching = item
        return nil
    } catch {
        return (error as? ApiError)?.errorDescription ?? "No se pudo conectar con el servidor"
    }
}

struct OwnChannelCard: View {
    let channel: Api.OwnChannel
    var width: CGFloat = 220
    @State private var notice: String?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        Button { Task { notice = await playOwnChannel(channel.id) } } label: {
            VStack(alignment: .leading, spacing: 4) {
                ServerImage(url: channel.poster.map { app.api.url($0) }, title: channel.name, icon: "tv")
                    .frame(width: width, height: width * 9 / 16).clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay(alignment: .topLeading) {
                        Text("24/7").font(.system(size: 10, weight: .black)).foregroundStyle(.white)
                            .padding(.horizontal, 5).padding(.vertical, 1).background(pal.accent, in: RoundedRectangle(cornerRadius: 3)).padding(6)
                    }
                    .overlay(alignment: .bottomLeading) {
                        Text(channel.name).font(.headline.weight(.black)).foregroundStyle(.white).lineLimit(1).shadow(radius: 3).padding(8)
                    }
                if let n = channel.now { Text("Ahora: \(n.title)").font(.caption).foregroundStyle(pal.fg).lineLimit(1) }
                if let n = channel.next { Text("\(hourLabel(n.start)): \(n.title)").font(.caption).foregroundStyle(pal.muted).lineLimit(1) }
            }
            .frame(width: width, alignment: .leading)
        }
        .buttonStyle(.plain)
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) { Button("Listo", role: .cancel) {} }
    }
}

struct OwnChannelsRow: View {
    let channels: [Api.OwnChannel]
    var title = "Canales TicoVibes"
    var body: some View {
        if !channels.isEmpty {
            Row(title: title) { ForEach(channels) { OwnChannelCard(channel: $0) } }
        }
    }
}

// MARK: Botones de «En vivo»: guía, ver varios, grabaciones y trivia

struct LiveExtras: View {
    let channels: [TvChannel]
    @State private var own: [Api.OwnChannel] = []
    @State private var sheet: String?

    var body: some View {
        let pal = AppModel.shared.palette
        let hasGuide = channels.contains { $0.now != nil || $0.next != nil } || !own.isEmpty
        let multi = channels.filter(\.always).count >= 2
        let rec = channels.contains { $0.grabable == true }
        VStack(alignment: .leading, spacing: 10) {
            OwnChannelsRow(channels: own).padding(.top, 8)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    if hasGuide { extraButton("Guía", "calendar", "guia") }
                    if multi { extraButton("Ver varios", "square.grid.2x2", "varios") }
                    if rec { extraButton("Grabaciones", "record.circle", "grabar") }
                    extraButton("Trivia", "questionmark.bubble", "trivia")
                }
                .padding(.horizontal)
            }
        }
        .foregroundStyle(pal.fg)
        .task { own = (try? await AppModel.shared.api.ownChannels()) ?? [] }
        .sheet(isPresented: Binding(get: { sheet != nil }, set: { if !$0 { sheet = nil } })) {
            NavigationStack {
                Group {
                    switch sheet ?? "" {
                    case "guia": GuideSheet(channels: channels)
                    case "varios": MultiPickSheet(channels: channels.filter(\.always))
                    case "grabar": RecordingsSheet()
                    default: TriviaSheet()
                    }
                }
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { sheet = nil } } }
            }
        }
    }

    private func extraButton(_ title: String, _ icon: String, _ key: String) -> some View {
        let pal = AppModel.shared.palette
        return Button { sheet = key } label: {
            Label(title, systemImage: icon).font(.subheadline.weight(.semibold))
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(pal.panel, in: RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
    }
}

/// Guía de programación: una fila por canal, cada programa tan ancho como dura (las próximas 6 horas).
struct GuideSheet: View {
    let channels: [TvChannel]
    @State private var guide: Api.Guide?
    @State private var error: String?
    @State private var playing: LivePlayback?

    var body: some View {
        let pal = AppModel.shared.palette
        let names = Dictionary(channels.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        let perMin: CGFloat = 3
        Group {
            if let error { Text(error).foregroundStyle(.red).padding() }
            else if let g = guide {
                let rows = g.channels + (g.propios ?? [])
                if rows.isEmpty {
                    Text("Todavía no hay guía. El administrador la pone en la web: Bibliotecas › TV, canales y filas de Inicio.")
                        .foregroundStyle(pal.muted).padding()
                } else {
                    ScrollView([.horizontal, .vertical]) {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 0) {
                                Spacer().frame(width: 96)
                                ForEach(Array(stride(from: g.from, to: g.to, by: 1_800_000)), id: \.self) { t in
                                    Text(hourLabel(t)).font(.caption).foregroundStyle(pal.muted).frame(width: perMin * 30, alignment: .leading)
                                }
                            }
                            ForEach(rows, id: \.id) { row in
                                HStack(spacing: 0) {
                                    Text(row.name ?? names[row.id] ?? "Canal").font(.caption.weight(.bold)).lineLimit(2).frame(width: 96, alignment: .leading)
                                    ForEach(segments(row, g)) { seg in
                                        let p = seg.program
                                        Spacer().frame(width: seg.gap * perMin)
                                        let live = p.start <= Date().timeIntervalSince1970 * 1000 && p.stop > Date().timeIntervalSince1970 * 1000
                                        Button { open(row) } label: {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(p.title).font(.caption.weight(.semibold)).lineLimit(1)
                                                Text("\(hourLabel(p.start)) a \(hourLabel(p.stop))").font(.caption2).foregroundStyle(pal.muted).lineLimit(1)
                                            }
                                            .padding(.horizontal, 6).frame(width: max(8, seg.width * perMin - 2), height: 46, alignment: .leading)
                                            .background(live ? pal.accent.opacity(0.35) : pal.panel, in: RoundedRectangle(cornerRadius: 4))
                                        }
                                        .buttonStyle(.plain)
                                        .padding(.trailing, 2)
                                    }
                                }
                            }
                        }
                        .padding()
                    }
                }
            } else { ProgressView().padding() }
        }
        .navigationTitle("Guía")
        .task {
            do { guide = try await AppModel.shared.api.tvGuide(hours: 6) } catch { self.error = "No se pudo traer la guía" }
        }
        .fullScreenCover(item: $playing) { LivePlayerView(playback: $0) }
    }

    /// Un programa con el hueco antes (en minutos) y lo que dura dentro de la grilla.
    struct Segment: Identifiable { let id: Int; let program: TvProgram; let gap: CGFloat; let width: CGFloat }

    private func segments(_ row: Api.GuideRow, _ g: Api.Guide) -> [Segment] {
        var out: [Segment] = []
        var cursor = g.from
        for (i, p) in row.programs.enumerated() {
            let start = max(p.start, cursor), stop = min(p.stop, g.to)
            guard stop > start else { continue }
            out.append(Segment(id: i, program: p, gap: CGFloat((start - cursor) / 60_000), width: CGFloat((stop - start) / 60_000)))
            cursor = stop
        }
        return out
    }

    private func open(_ row: Api.GuideRow) {
        Task {
            if row.name != nil { _ = await playOwnChannel(row.id); return }
            guard let v = try? await AppModel.shared.api.tvLive(row.id), v.live else { return }
            if v.type == "hls", let s = v.url, let u = URL(string: s), u.scheme == "https" {
                AudioPlayer.shared.pause()
                playing = LivePlayback(id: row.id, name: names(row.id), hls: u, youtube: nil)
            } else if v.type == "youtube", let vid = v.videoId {
                AudioPlayer.shared.pause()
                playing = LivePlayback(id: row.id, name: names(row.id), hls: nil, youtube: vid)
            }
        }
    }

    private func names(_ id: String) -> String { channels.first { $0.id == id }?.name ?? "Canal" }
}

/// Elegir 2 canales (4 en el iPad) para verlos a la vez.
struct MultiPickSheet: View {
    let channels: [TvChannel]
    @State private var picked: [String] = []
    @State private var busy = false
    @State private var showing: [LivePlayback]?
    @State private var notice: String?

    private var max: Int { UIDevice.current.userInterfaceIdiom == .pad ? 4 : 2 }

    var body: some View {
        let pal = AppModel.shared.palette
        List {
            Section {
                ForEach(channels) { c in
                    Button {
                        if let i = picked.firstIndex(of: c.id) { picked.remove(at: i) } else if picked.count < max { picked.append(c.id) }
                    } label: {
                        HStack {
                            Image(systemName: picked.contains(c.id) ? "checkmark.square.fill" : "square").foregroundStyle(picked.contains(c.id) ? pal.accent : pal.muted)
                            Text(c.label).foregroundStyle(pal.fg)
                            Spacer()
                            if let n = c.now { Text(n.title).font(.caption).foregroundStyle(pal.muted).lineLimit(1) }
                        }
                    }
                }
            } footer: {
                Text(max == 2 ? "Elija 2 canales. Se oye el que toque." : "Elija 2 o 4 canales. Se oye el que toque.")
            }
            Section {
                Button(busy ? "Conectando…" : "Ver \(picked.count) canales") { start() }
                    .buttonStyle(TicoButtonStyle(palette: pal))
                    .disabled(!(picked.count == 2 || picked.count == 4) || busy)
                    .listRowBackground(Color.clear)
            }
        }
        .navigationTitle("Ver varios canales")
        .fullScreenCover(item: Binding(get: { showing.map { MultiBox(list: $0) } }, set: { if $0 == nil { showing = nil } })) { MultiLiveView(list: $0.list) }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) { Button("Listo", role: .cancel) {} }
    }

    private func start() {
        busy = true
        Task {
            defer { busy = false }
            var out: [LivePlayback] = []
            for id in picked {
                guard let c = channels.first(where: { $0.id == id }), let v = try? await AppModel.shared.api.tvLive(id),
                      v.live, v.type == "hls", let s = v.url, let u = URL(string: s), u.scheme == "https" else { continue }
                out.append(LivePlayback(id: c.id, name: c.name, hls: u, youtube: nil))
            }
            if out.count == 3 { out.removeLast() }
            if out.count < 2 { notice = "Hacen falta al menos 2 canales al aire"; return }
            AudioPlayer.shared.pause()
            showing = out
        }
    }
}

struct MultiBox: Identifiable { let list: [LivePlayback]; var id: String { list.map(\.id).joined(separator: ",") } }

/// Varios canales en cuadrícula. Solo se oye el marcado (borde dorado); tocar otro cambia el sonido.
struct MultiLiveView: View {
    let list: [LivePlayback]
    @Environment(\.dismiss) private var dismiss
    @State private var players: [AVPlayer] = []
    @State private var active = 0

    var body: some View {
        GeometryReader { geo in
            let wide = geo.size.width > geo.size.height
            let cols = list.count == 4 || wide ? 2 : 1
            let rows = Int((Double(list.count) / Double(cols)).rounded(.up))
            ZStack(alignment: .topLeading) {
                Color.black.ignoresSafeArea()
                VStack(spacing: 3) {
                    ForEach(0..<rows, id: \.self) { r in
                        HStack(spacing: 3) {
                            ForEach(0..<cols, id: \.self) { c in
                                let i = r * cols + c
                                if i < players.count {
                                    PlayerLayerView(player: players[i])
                                        .overlay(alignment: .topLeading) {
                                            Text(list[i].name).font(.caption.weight(.semibold)).foregroundStyle(.white)
                                                .padding(.horizontal, 8).padding(.vertical, 3).background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 4)).padding(8)
                                        }
                                        .overlay(Rectangle().stroke(i == active ? Color(red: 0.88, green: 0.69, blue: 0.25) : .clear, lineWidth: 3))
                                        .contentShape(Rectangle())
                                        .onTapGesture { select(i) }
                                }
                            }
                        }
                    }
                }
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.headline).foregroundStyle(.white)
                        .frame(width: 40, height: 40).background(.black.opacity(0.55), in: RoundedRectangle(cornerRadius: 8))
                }
                .accessibilityLabel("Cerrar")
                .padding()
            }
        }
        .onAppear {
            guard players.isEmpty else { return }
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
            players = list.compactMap { $0.hls }.map { AVPlayer(url: $0) }
            for p in players { p.play() }
            select(0)
        }
        .onDisappear { players.forEach { $0.pause() }; players = [] }
        .statusBarHidden()
    }

    private func select(_ i: Int) {
        active = i
        for (k, p) in players.enumerated() { p.isMuted = k != i }
    }
}

/// Grabar TV: lo programado y lo hecho, y el formulario para programar.
struct RecordingsSheet: View {
    @State private var data: Api.Recordings?
    @State private var channel = ""
    @State private var title = ""
    @State private var start = Date().addingTimeInterval(300)
    @State private var minutes = 60
    @State private var notice: String?
    @State private var saving = false

    var body: some View {
        let pal = AppModel.shared.palette
        List {
            if let d = data {
                if !d.ffmpeg { Text("El server necesita ffmpeg para grabar.").foregroundStyle(.red) }
                if d.channels.isEmpty {
                    Text("El administrador todavía no marcó canales que se puedan grabar.").foregroundStyle(pal.muted)
                } else {
                    Section("Programar una grabación") {
                        Picker("Canal", selection: $channel) {
                            Text("Elija…").tag("")
                            ForEach(d.channels, id: \.id) { Text($0.name).tag($0.id) }
                        }
                        TextField("Nombre (opcional)", text: $title)
                        DatePicker("Empieza", selection: $start, in: Date()...Date().addingTimeInterval(14 * 86_400))
                        Picker("Dura", selection: $minutes) {
                            Text("30 min").tag(30); Text("1 hora").tag(60); Text("1 h 30").tag(90); Text("2 horas").tag(120); Text("3 horas").tag(180)
                        }
                        Button(saving ? "Guardando…" : "Programar") { save() }
                            .disabled(channel.isEmpty || saving)
                    }
                }
                Section {
                    if d.recordings.isEmpty { Text("Todavía no hay grabaciones.").foregroundStyle(pal.muted) }
                    ForEach(d.recordings) { r in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(r.title) · \(r.channelName)").font(.subheadline.weight(.semibold))
                                Text("\(day(r.start)), \(hourLabel(r.start)) a \(hourLabel(r.end)) · \(status(r))").font(.caption).foregroundStyle(pal.muted)
                            }
                            Spacer()
                            if r.status == "programada" || r.status == "grabando" {
                                Button(r.status == "grabando" ? "Detener" : "Cancelar", role: .destructive) { cancel(r) }.buttonStyle(.borderless)
                            }
                        }
                    }
                } header: { Text("Grabaciones") } footer: { Text("Al terminar, cada grabación aparece en la biblioteca «Grabaciones de TV».") }
            } else { ProgressView() }
        }
        .navigationTitle("Grabar TV")
        .task { await reload() }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) { Button("Listo", role: .cancel) {} }
    }

    private func reload() async { data = try? await AppModel.shared.api.recordings() }

    private func save() {
        saving = true
        let s = max(start.timeIntervalSince1970, Date().timeIntervalSince1970) * 1000
        Task {
            defer { saving = false }
            do {
                try await AppModel.shared.api.record(channelId: channel, start: s, end: s + Double(minutes) * 60_000, title: title)
                title = ""
                notice = "Grabación programada"
                await reload()
            } catch { notice = (error as? ApiError)?.errorDescription ?? "No se pudo programar" }
        }
    }

    private func cancel(_ r: Api.Recording) {
        Task { try? await AppModel.shared.api.cancelRecording(r.id); await reload() }
    }

    private func day(_ ms: Double) -> String {
        let f = DateFormatter(); f.locale = Locale(identifier: "es_CR"); f.dateFormat = "EEE d MMM"
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    private func status(_ r: Api.Recording) -> String {
        switch r.status {
        case "programada": return "Programada"
        case "grabando": return "Grabando ahora"
        case "lista": return "Lista"
        case "cancelada": return "Cancelada"
        default: return "No se pudo" + (r.error.map { ": \($0)" } ?? "")
        }
    }
}

// MARK: Trivia (la tele muestra el código; los celulares contestan)

struct TriviaSheet: View {
    @State private var game: Api.Trivia?
    @State private var code = ""
    @State private var busy = false
    @State private var notice: String?

    var body: some View {
        let pal = AppModel.shared.palette
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let g = game { board(g, pal) } else { start(pal) }
            }
            .padding()
        }
        .foregroundStyle(pal.fg)
        .navigationTitle("Trivia")
        .task(id: game?.code) {
            guard let c = game?.code else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                if Task.isCancelled { return }
                if let g = try? await AppModel.shared.api.trivia(c) { game = g }
            }
        }
        .onDisappear { if let g = game, !g.isHost { let c = g.code; Task { await AppModel.shared.api.triviaLeave(c) } } }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) { Button("Listo", role: .cancel) {} }
    }

    private func act(_ f: @escaping () async throws -> Api.Trivia) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { game = try await f() } catch { notice = (error as? ApiError)?.errorDescription ?? "No se pudo" }
        }
    }

    @ViewBuilder private func start(_ pal: TicoPalette) -> some View {
        let api = AppModel.shared.api
        Text("Preguntas de las películas y series de TicoVibes (año, director, reparto, de qué trata). La tele muestra el código y cada quien contesta desde su celular.")
            .foregroundStyle(pal.muted)
        Text("¿Ya hay un juego en la tele? Ponga el código:").font(.headline)
        HStack {
            TextField("1234", text: $code).keyboardType(.numberPad).textFieldStyle(.roundedBorder).frame(width: 120)
                .onChange(of: code) { _, v in code = String(v.filter(\.isNumber).prefix(4)) }
            Button("Entrar") { let c = code; act { try await api.triviaJoin(c) } }
                .buttonStyle(TicoButtonStyle(palette: pal)).frame(width: 140).disabled(code.count != 4)
        }
        Button("Armar un juego en esta pantalla") { act { try await api.triviaCreate(count: 10) } }
            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
    }

    @ViewBuilder private func board(_ g: Api.Trivia, _ pal: TicoPalette) -> some View {
        let api = AppModel.shared.api
        switch g.state {
        case "espera":
            Text("Código").foregroundStyle(pal.muted).frame(maxWidth: .infinity)
            Text(g.code).font(.system(size: 52, weight: .black, design: .monospaced)).foregroundStyle(pal.accent).frame(maxWidth: .infinity)
            Text(g.isHost ? "En el celular: TicoVibes › En vivo › Trivia › ponga este código." : "Esperando a que \(g.hostName) empiece…")
                .foregroundStyle(pal.muted).frame(maxWidth: .infinity).multilineTextAlignment(.center)
            Text(g.players.isEmpty ? "Todavía no ha entrado nadie." : "Jugando: " + g.players.map(\.name).joined(separator: ", "))
            if g.isHost {
                Button("Empezar (\(g.total) preguntas)") { act { try await api.triviaControl(g.code, "empezar") } }
                    .buttonStyle(TicoButtonStyle(palette: pal)).disabled(g.players.isEmpty)
            }
        case "pregunta", "respuesta":
            if let q = g.question {
                Text("Pregunta \(g.index + 1) de \(g.total)" + (g.timeLeft.map { " · quedan \($0) s" } ?? "")).foregroundStyle(pal.muted)
                Text(q.text).font(.title3.weight(.bold))
                if let d = q.detail { Text(d).foregroundStyle(pal.muted).lineLimit(6) }
                ForEach(Array(q.options.enumerated()), id: \.offset) { i, opt in
                    let right = q.answer == i
                    let mine = g.me.answered == i
                    let can = !g.isHost && g.me.joined && g.state == "pregunta" && g.me.answered == nil
                    Button { if can { act { try await api.triviaAnswer(g.code, q: g.index, choice: i) } } } label: {
                        HStack {
                            Text(["A", "B", "C", "D"][min(i, 3)]).font(.headline.weight(.black)).frame(width: 26)
                            Text(opt).multilineTextAlignment(.leading)
                            Spacer()
                        }
                        .padding(14)
                        .background(q.answer != nil && right ? Color.green.opacity(0.6) : q.answer != nil && mine ? Color.red.opacity(0.6) : mine ? pal.accent : pal.panel,
                                    in: RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(.plain)
                }
                if !g.isHost, g.me.answered != nil, g.state == "pregunta" { Text("Listo, ya contestó. Esperando a los demás…").foregroundStyle(pal.muted) }
                Text("Contestaron \(g.players.filter(\.answered).count) de \(g.players.count)").foregroundStyle(pal.muted)
                if g.state == "respuesta" { scores(g, pal) }
                if g.isHost {
                    Button(g.state == "pregunta" ? "Cerrar la pregunta" : g.index + 1 >= g.total ? "Ver resultados" : "Siguiente pregunta") {
                        act { try await api.triviaControl(g.code, "siguiente") }
                    }
                    .buttonStyle(TicoButtonStyle(palette: pal))
                }
            }
        default:
            Text("¡Terminó!").font(.largeTitle.weight(.black))
            if let w = g.players.first { Text("Ganó \(w.name) con \(w.score) puntos").font(.title3).foregroundStyle(pal.accent) }
            scores(g, pal)
            if g.isHost {
                Button("Otra ronda") { act { try await api.triviaControl(g.code, "otra") } }.buttonStyle(TicoButtonStyle(palette: pal))
            }
        }
    }

    private func scores(_ g: Api.Trivia, _ pal: TicoPalette) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(g.players.enumerated()), id: \.offset) { i, p in
                HStack {
                    Text("\(i + 1). \(p.name)" + (p.me ? " (usted)" : "")).fontWeight(p.me ? .bold : .regular)
                    Spacer()
                    if let ok = p.ok { Text(ok ? "✓" : "✗").foregroundStyle(ok ? Color.green : Color.red) }
                    Text("\(p.score)").bold()
                }
            }
        }
    }
}

// MARK: Escenas

/// Guardar la escena marcada: una nota y con cuáles amigos compartirla. El server la corta (sin convertir si se puede).
struct SceneSaveSheet: View {
    let itemId: String
    let start: Double
    let end: Double
    var onDone: () -> Void
    @State private var note = ""
    @State private var friends: [UserProfile] = []
    @State private var picked: Set<String> = []
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        let pal = AppModel.shared.palette
        Form {
            Section { TextField("Una nota (opcional)", text: $note) } header: { Text("Escena de \(formatTime(end - start))") }
            Section {
                if friends.isEmpty { Text("Todavía no tiene amigos en TicoVibes: la escena queda solo para usted.").foregroundStyle(pal.muted) }
                ForEach(friends) { f in
                    Toggle(f.name, isOn: Binding(get: { picked.contains(f.id) }, set: { if $0 { picked.insert(f.id) } else { picked.remove(f.id) } }))
                        .tint(pal.accent)
                }
            } header: { Text("Compartir con") }
            if let error { Text(error).foregroundStyle(.red) }
        }
        .navigationTitle("Guardar escena")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { onDone() } }
            ToolbarItem(placement: .confirmationAction) { Button(saving ? "Guardando…" : "Guardar") { save() }.disabled(saving) }
        }
        .task {
            friends = (try? await AppModel.shared.api.friends().friends) ?? []
            picked = Set(friends.map(\.id))
        }
    }

    private func save() {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await AppModel.shared.api.saveScene(itemId: itemId, start: start, end: end, note: note, to: Array(picked))
                onDone()
            } catch { self.error = (error as? ApiError)?.errorDescription ?? "No se pudo guardar" }
        }
    }
}

/// Tarjeta de una escena que mandó un amigo: se ve tal cual (máximo un minuto).
struct SceneCard: View {
    let scene: Api.Scene
    var width: CGFloat = 220
    @State private var playing: LivePlayback?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        Button {
            if let u = app.api.sceneURL(scene) { AudioPlayer.shared.pause(); playing = LivePlayback(id: scene.id, name: scene.title, hls: u, youtube: nil) }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                ServerImage(url: scene.poster.map { app.api.url($0) }, title: scene.title)
                    .frame(width: width, height: width * 9 / 16).clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay { Image(systemName: "play.circle.fill").font(.largeTitle).foregroundStyle(.white).shadow(radius: 4) }
                    .overlay(alignment: .bottomTrailing) { Text("\(scene.length) s").font(.caption2).foregroundStyle(.white).padding(6) }
                Text(scene.title).font(.subheadline).foregroundStyle(pal.fg).lineLimit(1)
                Text([scene.from.map { "De \($0)" }, scene.note].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(pal.muted).lineLimit(1)
            }
            .frame(width: width, alignment: .leading)
        }
        .buttonStyle(.plain)
        .fullScreenCover(item: $playing) { LivePlayerView(playback: $0) }
    }
}

struct ScenesRow: View {
    let scenes: [Api.Scene]
    var title = "Escenas compartidas"
    var body: some View {
        if !scenes.isEmpty { Row(title: title) { ForEach(scenes) { SceneCard(scene: $0) } } }
    }
}

// MARK: Feed vertical de clips (pestaña opcional)

/// Clips cortos (escenas de los amigos y pedazos de tráileres) a pantalla completa, deslizando hacia arriba.
struct ClipsFeedView: View {
    @State private var clips: [Api.Clip]?
    @State private var current: String?
    @State private var player = AVPlayer()
    @State private var loopObs: NSObjectProtocol?
    @State private var openError: String?
    @State private var opening = false

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        Group {
            if let list = clips {
                if list.isEmpty {
                    Text("Todavía no hay clips: aparecen las escenas que le compartan sus amigos y los tráileres de la biblioteca.")
                        .foregroundStyle(pal.muted).multilineTextAlignment(.center).padding(30)
                } else {
                    GeometryReader { geo in
                        ScrollView(.vertical) {
                            LazyVStack(spacing: 0) {
                                ForEach(list) { c in
                                    clipPage(c).frame(width: geo.size.width, height: geo.size.height).id(c.id)
                                }
                            }
                            .scrollTargetLayout()
                        }
                        .scrollTargetBehavior(.paging)
                        .scrollPosition(id: $current)
                        .ignoresSafeArea(edges: .top)
                    }
                    .background(Color.black)
                }
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .navigationTitle("Clips")
        .task {
            clips = (try? await app.api.clips()) ?? []
            current = clips?.first?.id
            playCurrent()
        }
        .onChange(of: current) { _, _ in playCurrent() }
        .onAppear { AudioPlayer.shared.pause(); if loopObs == nil { playCurrent() }; player.play() }
        .onDisappear {
            player.pause()
            if let loopObs { NotificationCenter.default.removeObserver(loopObs); self.loopObs = nil }
        }
        .alert("No se pudo abrir el video", isPresented: Binding(get: { openError != nil }, set: { if !$0 { openError = nil } })) {
            Button("Listo", role: .cancel) {}
        } message: { Text(openError ?? "") }
    }

    @ViewBuilder private func clipPage(_ c: Api.Clip) -> some View {
        let app = AppModel.shared
        ZStack(alignment: .bottomLeading) {
            if c.id == current { PlayerLayerView(player: player) } else { ServerImage(url: c.poster.map { app.api.url($0) }, title: c.title) }
            LinearGradient(colors: [.clear, .black.opacity(0.85)], startPoint: .center, endPoint: .bottom).allowsHitTesting(false)
            VStack(alignment: .leading, spacing: 4) {
                Text(c.kind == "escena" ? "ESCENA" : "TRÁILER").font(.caption2.weight(.bold)).tracking(1.5).foregroundStyle(.white.opacity(0.8))
                Text(c.title).font(.title2.weight(.black)).foregroundStyle(.white).lineLimit(2)
                if let s = c.sub { Text(s).foregroundStyle(.white.opacity(0.85)).lineLimit(2) }
                Button {
                    Task {
                        opening = true
                        defer { opening = false }
                        let api = app.api
                        do {
                            guard let item = try await app.selectedVideo(c.itemId, using: api) else {
                                openError = "El video ya no está disponible."; return
                            }
                            guard current == c.id else { return }
                            player.pause(); app.watching = item
                        } catch is CancellationError {} catch { openError = error.localizedDescription }
                    }
                } label: { Label("Ver completa", systemImage: "play.fill") }
                    .disabled(opening)
                    .buttonStyle(HeroButtonStyle(primary: true)).frame(width: 180).padding(.top, 6)
            }
            .padding(.horizontal, 18).padding(.bottom, 110)
        }
        .clipped()
    }

    private func playCurrent() {
        guard let list = clips, let c = list.first(where: { $0.id == current }) else { return }
        let it = AVPlayerItem(url: AppModel.shared.api.url(c.url))
        if let loopObs { NotificationCenter.default.removeObserver(loopObs) }
        let p = player
        loopObs = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: it, queue: .main) { _ in
            p.seek(to: .zero); p.play()
        }
        player.replaceCurrentItem(with: it)
        player.play()
    }
}

// MARK: Perfil: modo cine, realce de diálogos, clips, mis escenas, Trakt y Letterboxd

struct VideoTvSection: View {
    @State private var mine: [Api.Scene] = []
    @State private var trakt: Api.TraktStatus?
    @State private var notice: String?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        func bind<T>(_ key: WritableKeyPath<VideoPrefs, T>) -> Binding<T> {
            Binding(get: { app.videoPrefs[keyPath: key] }, set: { var n = app.videoPrefs; n[keyPath: key] = $0; app.saveVideoPrefs(n) })
        }
        return Section {
            Toggle("Modo cine (tráilers antes de la película)", isOn: bind(\.cinema)).tint(pal.accent)
            if app.videoPrefs.cinema {
                Picker("Cuántos tráilers", selection: bind(\.cinemaCount)) { Text("1").tag(1); Text("2").tag(2); Text("3").tag(3) }
            }
            Toggle("Realce de diálogos y volumen parejo", isOn: bind(\.dialogBoost)).tint(pal.accent)
            Toggle("Pestaña «Clips»", isOn: bind(\.clipsFeed)).tint(pal.accent)
            if !mine.isEmpty {
                ForEach(mine) { s in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(s.title).lineLimit(1)
                            Text("\(s.length) s · " + (s.status == "lista" ? "Lista" : s.status == "error" ? "No se pudo cortar" : "Cortándose en el server…"))
                                .font(.caption).foregroundStyle(pal.muted)
                        }
                        Spacer()
                        Button("Borrar", role: .destructive) {
                            Task { try? await app.api.deleteScene(s.id); mine = (try? await app.api.scenes().mine) ?? mine.filter { $0.id != s.id } }
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            if let t = trakt, t.configured {
                if t.connected {
                    Text("Trakt: conectado" + (t.name.map { " como \($0)" } ?? "") + ". Lo que termina de ver se marca solo.").font(.callout)
                    Button("Mandar todo lo visto a Trakt") {
                        Task {
                            do { try await app.api.traktSync(); notice = "Listo: se mandó lo visto a Trakt" }
                            catch { notice = (error as? ApiError)?.errorDescription ?? "Trakt no respondió" }
                        }
                    }
                    Button("Desconectar Trakt", role: .destructive) { Task { trakt = try? await app.api.traktDisconnect() } }
                } else if let p = t.pending {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Entre a \(p.url) y ponga este código:").font(.callout)
                        Text(p.code).font(.system(.title, design: .monospaced).weight(.black)).foregroundStyle(pal.accent)
                    }
                    if let u = URL(string: p.url) { Link("Abrir Trakt", destination: u) }
                } else {
                    if let e = t.error { Text(e).foregroundStyle(.red) }
                    Button("Conectar Trakt") {
                        Task {
                            do { trakt = try await app.api.traktConnect() }
                            catch { notice = (error as? ApiError)?.errorDescription ?? "Trakt no respondió" }
                        }
                    }
                }
            }
            Link(destination: app.api.letterboxdURL) { Label("Bajar CSV para Letterboxd", systemImage: "arrow.down.doc") }
        } header: {
            Text("Cine, escenas y Trakt")
        } footer: {
            Text("El CSV trae sus películas vistas con fecha y calificación: impórtelo en letterboxd.com/import. Las escenas que guarde (máximo un minuto) solo las ven los amigos con quienes las comparta.")
        }
        .task {
            mine = (try? await app.api.scenes().mine) ?? []
            trakt = try? await app.api.trakt()
            // Mientras espera el código, se revisa cada 5 s si ya lo aprobó.
            while trakt?.pending != nil, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                if let t = try? await app.api.trakt() { trakt = t }
            }
        }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) { Button("Listo", role: .cancel) {} }
    }
}
