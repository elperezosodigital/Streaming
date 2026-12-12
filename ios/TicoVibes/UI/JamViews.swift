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
                        Text("Las demás personas de la casa abren Escuchar juntos y tocan esta sesión o escriben el código. Todos oyen lo mismo; cualquiera puede pausar, saltar o agregar canciones.")
                            .font(.footnote).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                Section("Escuchando") {
                    ForEach(jam.state?.members ?? [], id: \.userId) { m in
                        Label(m.name + (m.userId == jam.state?.hostId ? " · la empezó" : ""), systemImage: "person.fill")
                    }
                }
                Section {
                    Button(role: .destructive) { Task { await jam.leave() } } label: {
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
                    Section("Sesiones abiertas en la casa") {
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
