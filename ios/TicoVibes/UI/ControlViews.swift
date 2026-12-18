import SwiftUI

/// Reportar un problema, mis aparatos y el correo semanal. Igual que Android (ui/Control.kt).

extension Api {
    struct ReportKind: Identifiable, Hashable { let id: String; let label: String }
    static let reportKinds: [ReportKind] = [
        .init(id: "subtitulos", label: "Subtítulos malos o desfasados"),
        .init(id: "audio", label: "Audio malo o en otro idioma"),
        .init(id: "video", label: "El video se ve mal o se traba"),
        .init(id: "titulo", label: "Título, portada o información equivocada"),
        .init(id: "episodio", label: "Episodio equivocado o en desorden"),
        .init(id: "otro", label: "Otro problema"),
    ]
    struct DeviceSession: Decodable, Identifiable, Hashable {
        let id: String
        let device: String
        var createdAt: Double? = nil
        var lastSeen: Double? = nil
        var current: Bool? = nil
    }
    struct MeExtras: Decodable { var email: String? = nil; var boletin: Bool? = nil; var calidadMaxima: String? = nil }
}

/// Botón «Reportar un problema» en la ficha de una película o serie: le llega al administrador.
struct ReportButton: View {
    let id: String
    let title: String
    @State private var open = false
    var body: some View {
        let pal = AppModel.shared.palette
        Button { open = true } label: { Label("Reportar un problema", systemImage: "flag") }
            .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
            .sheet(isPresented: $open) { ReportSheet(id: id, title: title) }
    }
}

struct ReportSheet: View {
    let id: String
    let title: String
    @Environment(\.dismiss) private var dismiss
    @State private var kind = "subtitulos"
    @State private var note = ""
    @State private var msg: String?
    @State private var sending = false
    @State private var sent = false

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            Form {
                Section {
                    Picker("¿Qué problema tiene?", selection: $kind) {
                        ForEach(Api.reportKinds) { Text($0.label).tag($0.id) }
                    }
                    .pickerStyle(.inline)
                } header: { Text(title) }
                .listRowBackground(pal.panel).foregroundStyle(pal.fg)
                Section {
                    TextField("Cuéntale al administrador qué pasa (opcional)", text: $note, axis: .vertical).lineLimit(3...6)
                } footer: {
                    if sent { Text("Reporte enviado. El administrador lo va a revisar.") }
                    else if let msg { Text(msg) }
                }
                .listRowBackground(pal.panel).foregroundStyle(pal.fg)
            }
            .scrollContentBackground(.hidden)
            .background(pal.bg)
            .navigationTitle("Reportar un problema")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(sent ? "Cerrar" : "Cancelar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Enviar") { Task { await send() } }.disabled(sending || sent)
                }
            }
        }
    }

    private func send() async {
        sending = true
        defer { sending = false }
        do {
            try await AppModel.shared.api.report(itemId: id, kind: kind, note: note)
            sent = true
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            dismiss()
        } catch { msg = error.localizedDescription }
    }
}

/// Perfil: los aparatos donde la cuenta sigue abierta (se pueden cerrar a distancia) y el correo de los domingos.
struct DevicesSection: View {
    @State private var sessions: [Api.DeviceSession] = []
    @State private var extras: Api.MeExtras?
    @State private var msg: String?

    var body: some View {
        let pal = AppModel.shared.palette
        Section {
            ForEach(sessions) { s in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(s.device).foregroundStyle(pal.fg)
                        Text(s.current == true ? "Este aparato" : "Última vez \(when(s.lastSeen))").font(.caption).foregroundStyle(pal.muted)
                    }
                    Spacer()
                    if s.current != true {
                        Button("Cerrar sesión") { Task { await close(s) } }.font(.callout).foregroundStyle(pal.accent).buttonStyle(.borderless)
                    }
                }
            }
            if let e = extras, e.email != nil {
                Toggle("Correo de los domingos con lo nuevo", isOn: Binding(get: { e.boletin != false }, set: { on in
                    extras?.boletin = on
                    Task { try? await AppModel.shared.api.setBoletin(on) }
                })).tint(pal.accent).foregroundStyle(pal.fg)
            }
            if let msg { Text(msg).font(.caption).foregroundStyle(pal.muted) }
        } header: {
            Text("Mis aparatos")
        } footer: {
            Text("Aquí están los aparatos donde tu cuenta sigue abierta. Si no reconoces uno, ciérralo y cambia tu PIN.")
        }
        .task { await load() }
    }

    private func when(_ ms: Double?) -> String {
        guard let ms else { return "desconocida" }
        let f = RelativeDateTimeFormatter()
        f.locale = Locale(identifier: "es")
        return f.localizedString(for: Date(timeIntervalSince1970: ms / 1000), relativeTo: Date())
    }

    private func load() async {
        let api = AppModel.shared.api
        if let s = try? await api.sessions() { sessions = s }
        extras = try? await api.meExtras()
    }

    private func close(_ s: Api.DeviceSession) async {
        do { try await AppModel.shared.api.closeSession(s.id); sessions.removeAll { $0.id == s.id } }
        catch { msg = error.localizedDescription }
    }
}
