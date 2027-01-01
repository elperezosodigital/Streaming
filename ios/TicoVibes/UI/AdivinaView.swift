import AVFoundation
import SwiftUI

/// Adivina la canción: suenan 10 segundos de una canción de la familia y hay 4 opciones. Solo o en grupo con un código
/// (la tele o la compu muestra el juego y cada quien contesta desde su celular). Más rápido, más puntos.
/// Igual que en Android (AdivinaUi.kt) y la web.
struct AdivinaView: View {
    @State private var rounds = 10
    @State private var from = "familia"
    @State private var codeText = ""
    @State private var game: String?
    @State private var error: String?

    var body: some View {
        let pal = AppModel.shared.palette
        Group {
            if let game {
                AdivinaGame(code: game) { self.game = nil }
            } else {
                Form {
                    Section {
                        Text("Suenan 10 segundos de una canción de TicoVibes y hay 4 opciones. Más rápido, más puntos.")
                            .font(.footnote).foregroundStyle(pal.muted)
                        Picker("Rondas", selection: $rounds) { ForEach([5, 10, 15, 20], id: \.self) { Text("\($0) rondas").tag($0) } }
                        Picker("Música", selection: $from) {
                            Text("La música de la familia").tag("familia")
                            Text("Mi biblioteca").tag("mia")
                        }
                        Button("Jugar solo") { create("solo") }.buttonStyle(TicoButtonStyle(palette: pal))
                        Button("Partida en grupo (esta pantalla muestra el juego)") { create("grupo") }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                        Button("Partida en grupo (y yo juego)") { create("grupo", plays: true) }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    } header: { Text("Nueva partida") }
                    .listRowBackground(pal.panel)
                    Section {
                        TextField("Código (4 números)", text: $codeText).keyboardType(.numberPad)
                        Button("Unirme") {
                            if codeText.count == 4, codeText.allSatisfy(\.isNumber) { game = codeText } else { error = "El código tiene 4 números." }
                        }
                        .buttonStyle(TicoButtonStyle(palette: pal))
                    } header: { Text("Unirme a una partida") } footer: { Text("Escriba el código que sale en la tele y conteste desde aquí.") }
                    .listRowBackground(pal.panel)
                    if let error { Section { Text(error).foregroundStyle(.red) }.listRowBackground(pal.panel) }
                }
                .foregroundStyle(pal.fg)
            }
        }
        .navigationTitle("Adivina la canción")
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
    }

    private func create(_ mode: String, plays: Bool = false) {
        Task {
            do { game = try await AppModel.shared.api.adivinaCreate(mode: mode, rounds: rounds, from: from, plays: plays).code; error = nil }
            catch { self.error = error.localizedDescription }
        }
    }
}

private struct AdivinaGame: View {
    let code: String
    let close: () -> Void
    @State private var v: Api.Adivina?
    @State private var error: String?
    @State private var clip: AVPlayer?
    @State private var clipFor = ""
    @State private var roundEnd = Date()

    private var api: Api { AppModel.shared.api }

    var body: some View {
        let pal = AppModel.shared.palette
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let error { Text(error).foregroundStyle(.red) }
                if let v { content(v) } else if error == nil { ProgressView().frame(maxWidth: .infinity) }
            }
            .padding()
        }
        .foregroundStyle(pal.fg)
        .task(id: code) { await loop() }
        .onDisappear { clip?.pause(); clip = nil }
    }

    private func loop() async {
        do {
            var cur = try await api.adivina(code)
            if cur.joined != true && cur.isHost != true { cur = try await api.adivinaAction(code, "unirse") }
            show(cur)
        } catch { self.error = error.localizedDescription; return }
        while !Task.isCancelled {
            guard let ver = v?.version else { return }
            do {
                let n = try await api.adivina(code, version: ver)
                if n.ended == true { error = "La partida terminó."; clip?.pause(); return }
                show(n)
            } catch { try? await Task.sleep(for: .seconds(2)) }
        }
    }

    private func show(_ n: Api.Adivina) {
        if let old = v?.version, let new = n.version, new < old { return }
        v = n
        if n.phase == "sonando" { roundEnd = Date().addingTimeInterval((n.leftMs ?? 0) / 1000) }
        // El fragmento suena en la tele (quien creó la partida) o, si juega solo, en este aparato.
        let plays = n.isHost == true || n.mode == "solo"
        let key = "\(n.code):\(n.round ?? -1)"
        if n.phase == "sonando", plays, clipFor != key, let path = n.clip {
            clipFor = key
            if AudioPlayer.shared.isPlaying { AudioPlayer.shared.pause() } // que no se mezcle con la música
            AudioPlayer.configureSession()
            try? AVAudioSession.sharedInstance().setActive(true)
            clip?.pause()
            let p = AVPlayer(url: api.adivinaClip(path))
            p.play()
            clip = p
        }
        if n.phase == "lobby" || n.phase == "final" { clip?.pause() }
    }

    private func send(_ action: String, _ body: [String: Any] = [:]) {
        Task {
            do { show(try await api.adivinaAction(code, action, body: body)) } catch { self.error = error.localizedDescription }
        }
    }

    @ViewBuilder
    private func content(_ v: Api.Adivina) -> some View {
        let pal = AppModel.shared.palette
        let host = v.isHost == true
        let players = v.players ?? []
        if v.mode == "grupo" {
            HStack {
                Text("Código").foregroundStyle(pal.muted)
                Text(v.code.map(String.init).joined(separator: " ")).font(.system(size: 34, weight: .bold, design: .rounded).monospacedDigit())
                    .foregroundStyle(pal.accent)
            }
        }
        switch v.phase {
        case "lobby":
            Text("Entren a TicoVibes en el celular → Música → Adivina la canción → Unirme, con el código \(v.code).")
                .font(.footnote).foregroundStyle(pal.muted)
            Text(players.isEmpty ? "Todavía no hay jugadores" : "Jugadores (\(players.count))").font(.headline)
            scores(players)
            if host {
                Button("Empezar") { send("empezar") }.buttonStyle(TicoButtonStyle(palette: pal)).disabled(players.isEmpty)
                if v.joined != true { Button("Yo también juego") { send("unirse") }.buttonStyle(TicoButtonStyle(palette: pal, filled: false)) }
            } else {
                Text("Esperando a que empiece…").foregroundStyle(pal.muted)
            }
        default:
            let open = v.phase != "sonando"
            HStack {
                Text("Ronda \((v.round ?? 0) + 1) de \(v.rounds ?? 0)").font(.headline)
                if !open {
                    TimelineView(.periodic(from: .now, by: 0.25)) { _ in
                        Text("· \(max(0, Int(ceil(roundEnd.timeIntervalSinceNow)))) s").foregroundStyle(pal.muted).monospacedDigit()
                    }
                }
            }
            ForEach(Array((v.options ?? []).enumerated()), id: \.offset) { i, label in
                let mine = v.mine?.choice == i
                let right = open && v.correct == i
                let wrong = open && mine && v.correct != i
                Button { send("responder", ["ronda": v.round ?? 0, "opcion": i]) } label: {
                    Text("\(["A", "B", "C", "D"][i]). \(label)")
                        .font(.body.weight(.semibold))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                        .foregroundStyle(right || wrong ? Color.white : pal.fg)
                        .background(right ? Color.green.opacity(0.8) : wrong ? Color.red.opacity(0.8) : mine ? pal.accent.opacity(0.35) : pal.panel,
                                    in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(open || v.joined != true || v.mine != nil)
            }
            if v.mine != nil && !open { Text("Respuesta enviada. Esperando a los demás…").foregroundStyle(pal.muted) }
            if open, let song = v.song {
                let it = AppModel.shared.library.item(song)
                HStack(spacing: 12) {
                    ServerImage(url: api.artURL(song), title: it?.title ?? "", icon: "music.note")
                        .frame(width: 64, height: 64).clipShape(RoundedRectangle(cornerRadius: 6))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(it?.title ?? (v.options ?? [])[safe: v.correct ?? 0] ?? "").font(.headline)
                        if let a = it?.songArtist { Text(a).foregroundStyle(pal.muted) }
                        if let m = v.mine { Text(m.ok ? "¡Bien! +\(m.points) puntos" : "Esta vez no").foregroundStyle(m.ok ? .green : .red) }
                    }
                }
                .resolves([song])
            }
            Text(v.phase == "final" ? "Resultado final" : "Puntos").font(.headline)
            scores(players)
            if host {
                if v.phase == "sonando" { Button("Cerrar la ronda") { send("siguiente") }.buttonStyle(TicoButtonStyle(palette: pal, filled: false)) }
                if v.phase == "resultado" { Button("Siguiente canción") { send("siguiente") }.buttonStyle(TicoButtonStyle(palette: pal)) }
                if v.phase == "final" { Button("Jugar otra vez") { Task { await api.adivinaLeave(code); close() } }.buttonStyle(TicoButtonStyle(palette: pal)) }
                if v.phase != "final" { Button("Terminar", role: .destructive) { Task { await api.adivinaLeave(code); close() } } }
            } else if v.phase == "final" {
                Button("Salir") { Task { await api.adivinaLeave(code); close() } }.buttonStyle(TicoButtonStyle(palette: pal))
            }
        }
        if v.phase == "lobby" && !host { Button("Salir") { Task { await api.adivinaLeave(code); close() } }.buttonStyle(TicoButtonStyle(palette: pal, filled: false)) }
    }

    private func scores(_ players: [Api.AdivinaPlayer]) -> some View {
        let pal = AppModel.shared.palette
        return VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(players.enumerated()), id: \.offset) { i, p in
                HStack {
                    Text("\(i + 1). \(p.name)").font(.body.weight(.semibold))
                    Text("\(p.score) pts").foregroundStyle(pal.muted).monospacedDigit()
                    if let l = p.last { Text(l.ok ? "✓ +\(l.points)" : "✗").foregroundStyle(l.ok ? .green : .red) }
                    else if v?.phase == "sonando" && p.answered == true { Text("· contestó").foregroundStyle(pal.muted) }
                }
            }
        }
    }
}
