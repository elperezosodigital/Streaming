import SwiftUI

/// Botón de Escuchar juntos en Reproduciendo (arriba, junto al temporizador).
struct JamButton: View {
    @State private var open = false
    var body: some View {
        let jam = JamClient.shared
        let pal = AppModel.shared.palette
        Button { open = true } label: {
            Image(systemName: jam.code == nil ? "person.2" : "person.2.fill").font(.title3)
                .foregroundStyle(jam.code == nil ? pal.fg.opacity(0.7) : pal.accent)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("Escuchar juntos")
        .sheet(isPresented: $open) {
            NavigationStack {
                JamSheet()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { open = false } } }
            }
            .presentationDetents([.medium, .large])
        }
    }
}

extension JamClient {
    /// Un amigo tiene una sesión abierta, o ya se está en una. Con la hoja abierta el
    /// botón se queda: si se quitara al terminar la sesión, se llevaría la hoja con él.
    var showsHeaderButton: Bool { code != nil || !friends.isEmpty || headerSheetOpen }
}

/// Botón junto a la foto del perfil para unirse con un toque a la sesión de un amigo.
struct JamHeaderButton: View {
    @State private var open = false
    var body: some View {
        let jam = JamClient.shared
        Button { jam.headerSheetOpen = true; open = true } label: {
            Image(systemName: "person.2.wave.2.fill").foregroundStyle(AppModel.shared.palette.accent)
        }
        .accessibilityLabel(jam.code != nil ? "Escuchando juntos" : "Escuchar juntos con \(jam.friends.first?.hostName ?? "un amigo")")
        .sheet(isPresented: $open) {
            NavigationStack {
                JamSheet()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { open = false } } }
            }
            .presentationDetents([.medium, .large])
            .onDisappear { jam.headerSheetOpen = false }
        }
    }
}

/// Escuchar juntos: empezar una sesión, unirse con el código o ver quién está.
struct JamSheet: View {
    @State private var openSessions: [Api.JamState] = []
    @State private var codeText = ""
    @State private var busy = false

    var body: some View {
        let jam = JamClient.shared
        let pal = AppModel.shared.palette
        Form {
            if let code = jam.code {
                Section {
                    VStack(spacing: 6) {
                        Text("Código").font(.caption).foregroundStyle(pal.muted)
                        Text(code).font(.system(size: 44, weight: .bold, design: .rounded).monospacedDigit()).tracking(8).foregroundStyle(pal.accent)
                        Text("Tus amigos abren Escuchar juntos y tocan esta sesión o escriben el código. Todos oyen lo mismo; cualquiera puede pausar, saltar o agregar canciones.")
                            .font(.footnote).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                Section("Escuchando") {
                    ForEach(jam.state?.members ?? [], id: \.userId) { m in
                        Label(m.name + (m.userId == jam.state?.hostId ? " · la empezó" : ""), systemImage: "person.fill")
                    }
                }
                if let d = jam.drift {
                    Section {
                        Text(abs(d) < 0.15 ? "En sincronía con los demás."
                             : "Este aparato va \(String(format: "%.1f", abs(d)).replacingOccurrences(of: ".", with: ",")) s \(d > 0 ? "adelante" : "atrás"); se está acomodando solo.")
                            .font(.footnote)
                    }
                }
                Section {
                    Slider(value: Binding(get: { AudioPlayer.shared.appVolume }, set: { AudioPlayer.shared.setAppVolume($0) }), in: 0...1) {
                        Text("Volumen de la música")
                    } minimumValueLabel: { Image(systemName: "speaker.fill") } maximumValueLabel: { Image(systemName: "speaker.wave.3.fill") }
                        .tint(pal.accent)
                } header: { Text("Volumen de la música") } footer: { Text("Solo cambia lo que oyes tú, no lo que oyen los demás.") }
                Section {
                    Button(role: .destructive) { Task { await jam.leave(all: jam.isHost) } } label: {
                        Text(jam.isHost ? "Terminar la sesión para todos" : "Salir de la sesión")
                    }
                }
            } else {
                Section {
                    Text("Escuchen la misma música al mismo tiempo, cada quien en su aparato (como Jam de Spotify o SharePlay).")
                        .font(.footnote).foregroundStyle(pal.muted)
                    Button {
                        busy = true
                        Task { await jam.start(); busy = false }
                    } label: { Label("Empezar con lo que estoy oyendo", systemImage: "play.circle") }
                        .disabled(busy || AudioPlayer.shared.current?.isAudio != true || AudioPlayer.shared.isRadio)
                }
                if !openSessions.isEmpty {
                    Section("Sesiones abiertas por tus amigos") {
                        ForEach(openSessions, id: \.code) { s in
                            Button {
                                Task { await jam.join(s.code) }
                            } label: {
                                Label("Unirse a \(s.hostName ?? "otra persona") (\(s.code))", systemImage: "person.2.wave.2")
                            }
                        }
                    }
                }
                Section("Unirse con el código") {
                    HStack {
                        TextField("4 números", text: $codeText).keyboardType(.numberPad)
                        Button("Unirse") { Task { await jam.join(codeText) } }
                            .disabled(codeText.count != 4)
                    }
                }
            }
            if let e = jam.error {
                Section { Text(e).foregroundStyle(.red).font(.footnote) }
            }
        }
        .navigationTitle("Escuchar juntos")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            jam.error = nil
            openSessions = await jam.openSessions()
        }
    }
}

/// Ver juntos: ver la misma película o el mismo episodio con otras personas, cada una en su pantalla.
/// Se abre desde el reproductor de video (empezar con lo que se ve) o desde TV (unirse con el código).
struct VerJuntosSheet: View {
    var model: VideoModel? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var openSessions: [Api.JamState] = []
    @State private var codeText = ""
    @State private var busy = false

    var body: some View {
        let vj = VerJuntos.shared
        let pal = AppModel.shared.palette
        Form {
            if let code = vj.code {
                Section {
                    VStack(spacing: 6) {
                        Text("Código").font(.caption).foregroundStyle(pal.muted)
                        Text(code).font(.system(size: 44, weight: .bold, design: .rounded).monospacedDigit()).tracking(8).foregroundStyle(pal.accent)
                        Text("Las demás personas abren TV → Ver juntos y escriben este código (también desde otra casa con Tailscale). Todos ven lo mismo al mismo tiempo; cualquiera puede pausar o adelantar.")
                            .font(.footnote).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                Section("Viendo") {
                    ForEach(vj.members, id: \.userId) { m in
                        Label(m.name + (m.userId == vj.state?.hostId ? " · la empezó" : ""), systemImage: "person.fill")
                    }
                }
                Section {
                    if let d = vj.drift {
                        Text(abs(d) < 0.3 ? "En sincronía con los demás."
                             : "Este aparato va \(String(format: "%.1f", abs(d)).replacingOccurrences(of: ".", with: ",")) s \(d > 0 ? "adelante" : "atrás"); se está acomodando solo.")
                            .font(.footnote)
                    }
                    Button("Sincronizar ahora") { vj.syncNow() }
                }
                Section {
                    Button(role: .destructive) { Task { await vj.leave(all: vj.isHost) } } label: {
                        Text(vj.isHost ? "Terminar Ver juntos para todos" : "Salir de Ver juntos")
                    }
                }
            } else {
                Section {
                    Text("Vean la misma película o serie al mismo tiempo, cada quien en su pantalla (como Teleparty o SharePlay).")
                        .font(.footnote).foregroundStyle(pal.muted)
                    if let model {
                        Button {
                            busy = true
                            Task { await vj.start(model); busy = false }
                        } label: { Label("Empezar con lo que estoy viendo", systemImage: "play.circle") }
                            .disabled(busy)
                    }
                }
                if !openSessions.isEmpty {
                    Section("Viendo ahora con tus amigos") {
                        ForEach(openSessions, id: \.code) { s in
                            Button {
                                Task { await vj.join(s.code); if vj.code != nil && model == nil { dismiss() } }
                            } label: {
                                let title = s.current.flatMap { AppModel.shared.library.item($0) }.map { $0.showName ?? $0.title } ?? "algo"
                                Label("Unirse a \(s.hostName ?? "otra persona"): \(title) (\(s.code))", systemImage: "person.2.wave.2")
                            }
                            .resolves([s.current].compactMap { $0 })
                        }
                    }
                }
                Section("Unirse con el código") {
                    HStack {
                        TextField("4 números", text: $codeText).keyboardType(.numberPad)
                            .onChange(of: codeText) { _, v in
                                // Igual que en Android: con los 4 números se une sola.
                                let d = String(v.filter(\.isNumber).prefix(4))
                                if d != v { codeText = d }
                                if d.count == 4, !busy {
                                    busy = true
                                    Task { await vj.join(d); busy = false; if vj.code != nil && model == nil { dismiss() } }
                                }
                            }
                        Button("Unirse") { Task { await vj.join(codeText); if vj.code != nil && model == nil { dismiss() } } }
                            .disabled(codeText.count != 4)
                    }
                }
            }
            if let e = vj.error {
                Section { Text(e).foregroundStyle(.red).font(.footnote) }
            }
        }
        .navigationTitle("Ver juntos")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            vj.error = nil
            openSessions = await vj.openSessions()
        }
    }
}
