import SwiftUI

/// "¿Quién está viendo?" con PIN, o crear el primer administrador si el servidor está recién instalado.
struct ProfilesView: View {
    @State private var kind: ServerKind?
    @State private var error: String?
    @State private var selected: UserProfile?

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            ScrollView {
                VStack(spacing: 28) {
                    Text("¿Quién está viendo?").font(.largeTitle.weight(.bold)).foregroundStyle(pal.fg).padding(.top, 40)
                    switch kind {
                    case .none:
                        if let error {
                            Text(error).foregroundStyle(pal.muted).multilineTextAlignment(.center)
                            Button("Reintentar") { Task { await load() } }.buttonStyle(TicoButtonStyle(palette: pal))
                        } else {
                            ProgressView().tint(pal.fg)
                        }
                    case .needsSetup:
                        SetupForm()
                    case let .profiles(users):
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 20)], spacing: 24) {
                            ForEach(users) { u in
                                Button { pick(u) } label: { ProfileBubble(user: u) }
                            }
                        }
                    }
                }
                .padding(24)
            }
            .background(ThemeBackground())
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Servidor") { AppModel.shared.changeServer() }.foregroundStyle(pal.muted)
                }
            }
            .sheet(item: $selected) { u in PinSheet(user: u) }
        }
        .task { await load() }
    }

    private func load() async {
        error = nil
        do { kind = try await AppModel.shared.api.serverKind() }
        catch { self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
    }

    private func pick(_ u: UserProfile) {
        if u.hasPin == true { selected = u; return }
        Task {
            if let r = try? await AppModel.shared.api.login(userId: u.id, pin: "") { AppModel.shared.signedIn(r) }
            else { selected = u }
        }
    }
}

struct ProfileBubble: View {
    let user: UserProfile
    var size: CGFloat = 96

    var body: some View {
        let pal = Themes.byId(user.theme)
        VStack(spacing: 8) {
            Text(String(user.name.prefix(1)).uppercased())
                .font(.system(size: size * 0.42, weight: .bold))
                .foregroundStyle(pal.onAccent)
                .frame(width: size, height: size)
                .background(LinearGradient(colors: [pal.accent, pal.cards[1]], startPoint: .topLeading, endPoint: .bottomTrailing),
                            in: RoundedRectangle(cornerRadius: size * 0.22, style: .continuous))
            Text(user.name).font(.headline).foregroundStyle(AppModel.shared.palette.fg)
            if user.hasPin == true { Image(systemName: "lock.fill").font(.caption2).foregroundStyle(AppModel.shared.palette.muted) }
        }
    }
}

struct PinSheet: View {
    let user: UserProfile
    @Environment(\.dismiss) private var dismiss
    @State private var pin = ""
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        let pal = AppModel.shared.palette
        VStack(spacing: 20) {
            ProfileBubble(user: user, size: 72).padding(.top, 30)
            Text("Escribe tu PIN").font(.title3.weight(.semibold)).foregroundStyle(pal.fg)
            SecureField("PIN", text: $pin)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .multilineTextAlignment(.center)
                .font(.title2.monospacedDigit())
                .padding(12)
                .background(pal.panel, in: RoundedRectangle(cornerRadius: 8))
                .foregroundStyle(pal.fg)
                .focused($focused)
                .frame(maxWidth: 220)
            if let error { Text(error).foregroundStyle(.red).font(.callout) }
            Button("Entrar") { login() }.buttonStyle(TicoButtonStyle(palette: pal)).frame(maxWidth: 220)
            Spacer()
        }
        .padding()
        .background(ThemeBackground())
        .presentationDetents([.medium])
        .onAppear { focused = true }
    }

    private func login() {
        Task {
            do {
                let r = try await AppModel.shared.api.login(userId: user.id, pin: pin)
                AppModel.shared.signedIn(r)
                dismiss()
            } catch {
                self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
                pin = ""
            }
        }
    }
}

struct SetupForm: View {
    @State private var name = ""
    @State private var pin = ""
    @State private var error: String?

    var body: some View {
        let pal = AppModel.shared.palette
        VStack(spacing: 14) {
            Text("El servidor todavía no tiene usuarios. Crea el tuyo; será el administrador.")
                .foregroundStyle(pal.muted).multilineTextAlignment(.center)
            TextField("Tu nombre", text: $name)
                .padding(12).background(pal.panel, in: RoundedRectangle(cornerRadius: 8)).foregroundStyle(pal.fg)
            SecureField("PIN (4 números o más)", text: $pin)
                .keyboardType(.numberPad)
                .padding(12).background(pal.panel, in: RoundedRectangle(cornerRadius: 8)).foregroundStyle(pal.fg)
            if let error { Text(error).foregroundStyle(.red).font(.callout) }
            Button("Crear y entrar") {
                Task {
                    do { AppModel.shared.signedIn(try await AppModel.shared.api.setup(name: name, pin: pin)) }
                    catch { self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
                }
            }
            .buttonStyle(TicoButtonStyle(palette: pal))
            .disabled(name.isEmpty || pin.count < 4)
        }
    }
}
