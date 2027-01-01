import SwiftUI

/// Botón de «Mis aparatos» en Reproduciendo (como el de Spotify Connect).
struct AparatosButton: View {
    @State private var open = false
    var body: some View {
        let ap = Aparatos.shared
        let pal = AppModel.shared.palette
        Button { open = true } label: {
            Image(systemName: ap.group != nil ? "hifispeaker.2.fill" : "hifispeaker.2").font(.title3)
                .foregroundStyle(ap.group != nil ? pal.accent : pal.fg.opacity(0.7))
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("Mis aparatos")
        .sheet(isPresented: $open) { AparatosSheetNav(open: $open) }
    }
}

struct AparatosSheetNav: View {
    @Binding var open: Bool
    var body: some View {
        NavigationStack {
            AparatosSheet()
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { open = false } } }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Barra «Sonando en <aparato>» arriba del mini reproductor, cuando suena música en otro aparato mío.
struct SonandoEnBar: View {
    let device: Api.Aparato
    @State private var open = false
    var body: some View {
        let pal = AppModel.shared.palette
        let st = device.state
        HStack(spacing: 10) {
            Image(systemName: aparatoIcon(device.kind)).foregroundStyle(pal.accent)
            VStack(alignment: .leading, spacing: 1) {
                Text("Sonando en \(device.name)").font(.caption.weight(.semibold)).foregroundStyle(pal.accent).lineLimit(1)
                Text([st?.title, st?.artist].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.caption2).foregroundStyle(pal.muted).lineLimit(1)
            }
            Spacer()
            Button { Task { await Aparatos.shared.command(device, ["action": st?.playing == true ? "pause" : "resume"]) } } label: {
                Image(systemName: st?.playing == true ? "pause.fill" : "play.fill")
            }
            .frame(width: 36, height: 36)
            .accessibilityLabel(st?.playing == true ? "Pausa" : "Reproducir")
        }
        .foregroundStyle(pal.fg)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .padding(.horizontal, 8).padding(.bottom, 4)
        .contentShape(Rectangle())
        .onTapGesture { open = true }
        .sheet(isPresented: $open) { AparatosSheetNav(open: $open) }
    }
}

func aparatoIcon(_ kind: String?) -> String {
    switch kind {
    case "tv": return "tv"
    case "web", "computadora": return "laptopcomputer"
    case "reloj": return "applewatch"
    default: return "iphone"
    }
}

/// Mis aparatos: lo que suena en cada uno, controlarlos, pasar la música y los grupos de varios cuartos.
struct AparatosSheet: View {
    @State private var expanded: String?
    @State private var newGroup = false
    @State private var delay: Double = 0
    @State private var editingName = ""

    var body: some View {
        let ap = Aparatos.shared
        let pal = AppModel.shared.palette
        Form {
            if let e = ap.error {
                Section { Text(e).foregroundStyle(.red).font(.footnote) }.listRowBackground(pal.panel)
            }
            Section {
                ForEach(ap.devices.filter { $0.id != ap.myId }) { d in deviceRow(d) }
                if ap.devices.filter({ $0.id != ap.myId }).isEmpty {
                    Text("No hay otros aparatos tuyos abiertos ahora. Abre TicoVibes en la tele, la compu u otro celular con tu misma cuenta.")
                        .font(.footnote).foregroundStyle(pal.muted)
                }
            } header: { Text("Mis aparatos") }
            .listRowBackground(pal.panel)

            Section {
                ForEach(ap.groups) { g in groupRow(g) }
                Button("Nuevo grupo") { newGroup = true }
                    .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    .disabled(ap.devices.count < 2)
            } header: { Text("Grupos (varios cuartos)") } footer: {
                Text("Un grupo suena la misma canción a la vez en todos sus aparatos, sincronizados por la hora del servidor.")
            }
            .listRowBackground(pal.panel)

            Section {
                HStack {
                    TextField("Nombre de este aparato", text: $editingName)
                        .onSubmit { saveName() }
                    Button("Guardar") { saveName() }.foregroundStyle(pal.accent)
                }
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Retraso")
                        Spacer()
                        Text("\(Int(delay)) ms").foregroundStyle(pal.muted).monospacedDigit()
                    }
                    Slider(value: $delay, in: -500...1000, step: 10, onEditingChanged: { editing in
                        if !editing { Task { await ap.setDelay(Int(delay)) } }
                    })
                    .tint(pal.accent)
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Volumen de TicoVibes aquí")
                    Slider(value: Binding(get: { AudioPlayer.shared.appVolume }, set: { AudioPlayer.shared.setAppVolume($0) }), in: 0...1)
                        .tint(pal.accent)
                }
            } header: { Text("Este aparato") } footer: {
                Text("Si en un grupo este aparato se oye atrasado (pasa con parlantes Bluetooth), súbale el retraso hasta que suene parejo con los demás.")
            }
            .listRowBackground(pal.panel)
        }
        .foregroundStyle(pal.fg)
        .navigationTitle("Mis aparatos")
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
        .task {
            editingName = AppModel.shared.deviceName
            await ap.refresh()
            delay = ap.delayMs
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                await ap.refresh()
            }
        }
        .onDisappear { saveName() }
        .sheet(isPresented: $newGroup) { NavigationStack { NewGroupView(open: $newGroup) } }
    }

    private func saveName() {
        let n = editingName.trimmingCharacters(in: .whitespaces)
        guard !n.isEmpty, n != AppModel.shared.deviceName else { return }
        AppModel.shared.deviceName = String(n.prefix(40))
        Task { await Aparatos.shared.heartbeat() }
    }

    @ViewBuilder
    private func deviceRow(_ d: Api.Aparato) -> some View {
        let ap = Aparatos.shared
        let pal = AppModel.shared.palette
        let st = d.state
        let player = AudioPlayer.shared
        VStack(alignment: .leading, spacing: 10) {
            Button { withAnimation { expanded = expanded == d.id ? nil : d.id } } label: {
                HStack(spacing: 12) {
                    Image(systemName: aparatoIcon(d.kind)).font(.title3).foregroundStyle(st?.playing == true ? pal.accent : pal.muted).frame(width: 30)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(d.name).font(.body.weight(.semibold))
                        if let t = st?.title, !t.isEmpty {
                            Text((st?.playing == true ? "Sonando: " : "En pausa: ") + t + ((st?.artist ?? "").isEmpty ? "" : " · \(st!.artist!)"))
                                .font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                        } else {
                            Text("Sin música").font(.caption).foregroundStyle(pal.muted)
                        }
                    }
                    Spacer()
                    Image(systemName: expanded == d.id ? "chevron.up" : "chevron.down").foregroundStyle(pal.muted)
                }
            }
            .buttonStyle(.plain)
            if expanded == d.id {
                HStack(spacing: 24) {
                    Button { Task { await ap.command(d, ["action": "previous"]) } } label: { Image(systemName: "backward.fill") }
                    Button { Task { await ap.command(d, ["action": st?.playing == true ? "pause" : "resume"]) } } label: {
                        Image(systemName: st?.playing == true ? "pause.fill" : "play.fill").font(.title2)
                    }
                    Button { Task { await ap.command(d, ["action": "next"]) } } label: { Image(systemName: "forward.fill") }
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity)
                HStack {
                    Image(systemName: "speaker.fill").foregroundStyle(pal.muted)
                    Slider(value: Binding(get: { st?.volume ?? 1 }, set: { v in Task { await ap.command(d, ["action": "volume", "v": v]) } }), in: 0...1)
                        .tint(pal.accent)
                    Image(systemName: "speaker.wave.3.fill").foregroundStyle(pal.muted)
                }
                HStack(spacing: 10) {
                    if st?.id != nil {
                        Button("Pasar aquí") { Task { await ap.transfer(from: d.id, to: ap.myId) } }
                            .buttonStyle(TicoButtonStyle(palette: pal))
                    }
                    if player.current?.isAudio == true {
                        Button("Pasar allá") { Task { await ap.transfer(from: ap.myId, to: d.id) } }
                            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    }
                }
                let lib = AppModel.shared.library
                let q = st?.queue ?? []
                if !q.isEmpty {
                    Text("Fila").font(.caption.weight(.semibold)).foregroundStyle(pal.muted)
                    ForEach(Array(q.enumerated().prefix(30)), id: \.offset) { i, id in
                        Button {
                            Task { await ap.command(d, ["action": "jump", "index": i]) }
                        } label: {
                            HStack {
                                Text(lib.item(id)?.title ?? "Canción").lineLimit(1)
                                    .foregroundStyle(i == st?.index ? pal.accent : pal.fg)
                                Spacer()
                                Text(lib.item(id)?.songArtist ?? "").font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                    if let cur = player.current, cur.isAudio {
                        Button("Agregar «\(cur.title)» a su fila") { Task { await ap.command(d, ["action": "add", "ids": [cur.id]]) } }
                            .font(.footnote)
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .resolves(Array((st?.queue ?? []).prefix(30)))
    }

    @ViewBuilder
    private func groupRow(_ g: Api.Grupo) -> some View {
        let ap = Aparatos.shared
        let pal = AppModel.shared.palette
        let lib = AppModel.shared.library
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(g.name).font(.body.weight(.semibold))
                    Text(g.members.map { $0.name + ($0.online == false ? " (apagado)" : "") }.joined(separator: ", "))
                        .font(.caption).foregroundStyle(pal.muted).lineLimit(2)
                    if let cur = g.current {
                        Text((g.playing ? "Sonando: " : "En pausa: ") + (lib.item(cur)?.title ?? "Canción"))
                            .font(.caption).foregroundStyle(g.playing ? pal.accent : pal.muted).lineLimit(1)
                    }
                }
                Spacer()
                if ap.group?.id == g.id { Image(systemName: "checkmark").foregroundStyle(pal.accent) }
            }
            .resolves([g.current].compactMap { $0 })
            HStack(spacing: 10) {
                Button("Poner lo de aquí") { Task { await ap.playHere(on: g) } }
                    .buttonStyle(TicoButtonStyle(palette: pal))
                Button(g.playing ? "Pausa" : "Seguir") { Task { await ap.groupAction(g, g.playing ? "pause" : "resume") } }
                    .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    .disabled(g.queue.isEmpty)
                Button { Task { await ap.groupAction(g, "next") } } label: { Image(systemName: "forward.fill") }
                    .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    .frame(width: 60)
                    .disabled(g.queue.isEmpty)
            }
            Button("Borrar grupo", role: .destructive) { Task { await ap.deleteGroup(g) } }.font(.footnote)
        }
        .padding(.vertical, 4)
    }
}

/// Crear un grupo: un nombre y los aparatos que suenan juntos.
private struct NewGroupView: View {
    @Binding var open: Bool
    @State private var name = "Toda la casa"
    @State private var picked: Set<String> = []

    var body: some View {
        let ap = Aparatos.shared
        let pal = AppModel.shared.palette
        Form {
            Section { TextField("Nombre", text: $name) }.listRowBackground(pal.panel)
            Section {
                ForEach(ap.devices) { d in
                    Toggle(isOn: Binding(get: { picked.contains(d.id) }, set: { on in if on { picked.insert(d.id) } else { picked.remove(d.id) } })) {
                        Label(d.name + (d.id == ap.myId ? " (este)" : ""), systemImage: aparatoIcon(d.kind))
                    }
                    .tint(pal.accent)
                }
            } header: { Text("Aparatos") } footer: { Text("Escoja al menos dos.") }
            .listRowBackground(pal.panel)
        }
        .foregroundStyle(pal.fg)
        .navigationTitle("Nuevo grupo")
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
        .onAppear { picked = Set(ap.devices.map(\.id)) }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { open = false } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Crear") { Task { await ap.createGroup(name: name, members: Array(picked)); open = false } }
                    .disabled(picked.count < 2)
            }
        }
    }
}
