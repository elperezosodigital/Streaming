import SwiftUI

/// Perfil → «Registro de fallas»: lo último que anotó la app (cortes de música) y botón para mandarlo al servidor.
struct DiagView: View {
    @State private var text = Diag.text
    @State private var status = ""
    @State private var sending = false

    private var app: AppModel { AppModel.shared }

    var body: some View {
        let pal = app.palette
        List {
            Section {
                Button("Enviar al servidor") { send() }.disabled(sending)
                Button("Borrar") { Diag.clear(); text = "" }
            } footer: {
                if !status.isEmpty { Text(status) }
            }
            .listRowBackground(pal.panel)
            Section(Diag.header) {
                Text(text.isEmpty ? "Todavía no hay nada anotado." : text)
                    .font(.caption2.monospaced()).foregroundStyle(pal.fg).textSelection(.enabled)
            }
            .listRowBackground(pal.panel)
        }
        .navigationTitle("Registro de fallas")
        .ticoScreen()
    }

    private func send() {
        sending = true
        status = "Enviando…"
        Task {
            do {
                try await app.api.sendLog(device: app.deviceName.isEmpty ? UIDevice.current.model : app.deviceName,
                                          version: Diag.version, text: Diag.header + "\n" + Diag.text)
                status = "✓ Enviado. Se ve en la página web: ⚙ → Registro de fallas de las apps."
            } catch { status = "⚠ No se pudo enviar: \(error.localizedDescription)" }
            sending = false
        }
    }
}
