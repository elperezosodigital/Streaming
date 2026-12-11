import SwiftUI

/// Primera vez: dirección del servidor (la PC con Windows).
struct ConnectView: View {
    @State private var text = AppModel.shared.serverText
    @State private var checking = false
    @State private var error: String?

    var body: some View {
        let pal = AppModel.shared.palette
        ScrollView {
            VStack(spacing: 22) {
                Image("Logo").resizable().scaledToFit().frame(width: 140, height: 140)
                    .clipShape(Circle())
                    .padding(.top, 50)
                Text("TicoVibes").font(.largeTitle.weight(.bold)).foregroundStyle(pal.fg)
                Text("Escribe la dirección de tu servidor. En la casa sirve la IP de la PC (por ejemplo 192.168.1.10). Fuera de la casa, tu dominio (por ejemplo ticovibes.tudominio.com) o la dirección de Tailscale.")
                    .font(.callout).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                TextField("192.168.1.10 o https://pc.tu-red.ts.net", text: $text)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .padding(14)
                    .background(pal.panel, in: RoundedRectangle(cornerRadius: 8))
                    .foregroundStyle(pal.fg)
                    .onSubmit(connect)
                if let error { Text(error).font(.callout).foregroundStyle(.red).multilineTextAlignment(.center) }
                Button(action: connect) {
                    if checking { ProgressView().tint(pal.onAccent) } else { Text("Conectar") }
                }
                .buttonStyle(TicoButtonStyle(palette: pal))
                .disabled(checking)
            }
            .padding(24)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(ThemeBackground())
    }

    private func connect() {
        guard let url = Api.normalize(text) else { error = ApiError.badURL.errorDescription; return }
        checking = true
        error = nil
        Task {
            defer { checking = false }
            do {
                _ = try await Api(baseURL: url, token: "").serverKind()
                AppModel.shared.serverText = text
                AppModel.shared.markConnected()
            } catch {
                self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
            }
        }
    }
}
