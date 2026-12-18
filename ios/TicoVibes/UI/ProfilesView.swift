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
                    Text(isLoginForm ? "Iniciar sesión" : "¿Quién está viendo?").font(.largeTitle.weight(.bold)).foregroundStyle(pal.fg).padding(.top, 40)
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
                    case .loginForm:
                        LoginForm()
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
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(ThemeBackground())
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Servidor") { AppModel.shared.changeServer() }.foregroundStyle(pal.muted)
                }
            }
            .fullScreenCover(item: $selected) { u in PinSheet(user: u) }
        }
        .task { await load() }
    }

    private var isLoginForm: Bool { if case .loginForm? = kind { return true } else { return false } }

    private func load() async {
        error = nil
        await AppModel.shared.pickRoute()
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
        VStack(spacing: 8) {
            Avatar(user: user, size: size)
            Text(user.name).font(.headline).foregroundStyle(AppModel.shared.palette.fg)
            if user.hasPin == true { Image(systemName: "lock.fill").font(.caption2).foregroundStyle(AppModel.shared.palette.muted) }
        }
    }
}

/// Pantalla de clave como la de HRE: tarjeta centrada con el logo del tema, puntos y teclado numérico.
/// Foto de perfil, o la inicial sobre el color del usuario si no tiene.
struct Avatar: View {
    let user: UserProfile
    var size: CGFloat = 96
    var circle = false

    var body: some View {
        let pal = Themes.byId(user.theme)
        let shape = RoundedRectangle(cornerRadius: circle ? size / 2 : size * 0.22, style: .continuous)
        let initial = Text(String(user.name.prefix(1)).uppercased())
            .font(.system(size: size * 0.42, weight: .bold))
            .foregroundStyle(pal.onAccent)
            .frame(width: size, height: size)
            .background(userColor(pal), in: shape)
        if let url = AppModel.shared.api.avatarURL(user.avatar) {
            AsyncImage(url: url) { phase in
                if case let .success(img) = phase { img.resizable().scaledToFill() } else { initial }
            }
            .frame(width: size, height: size)
            .clipShape(shape)
        } else {
            initial
        }
    }

    private func userColor(_ pal: TicoPalette) -> LinearGradient {
        let base = user.color.flatMap { UInt32($0.replacingOccurrences(of: "#", with: ""), radix: 16) }.map { Color(hex: $0) }
        return LinearGradient(colors: [base ?? pal.accent, pal.cards[1]], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

struct PinSheet: View {
    let user: UserProfile
    @Environment(\.dismiss) private var dismiss
    @State private var pin = ""
    @State private var error: String?
    @State private var busy = false
    @State private var shake = 0

    private let maxDigits = 8

    var body: some View {
        let pal = Themes.byId(user.theme)
        ZStack {
            Color(hex: 0x111111).ignoresSafeArea()
            ScrollView {
                card(pal)
                    .frame(maxWidth: 420)
                    .padding(.horizontal, 28)
                    .padding(.vertical, 24)
                    .frame(maxWidth: .infinity, minHeight: UIScreen.main.bounds.height - 120)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .overlay(alignment: .topLeading) {
            Button { dismiss() } label: {
                Image(systemName: "chevron.left").font(.title3.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.8))
                    .frame(width: 44, height: 44)
            }
            .padding(.leading, 12)
            .accessibilityLabel("Volver")
        }
    }

    private func card(_ pal: TicoPalette) -> some View {
        VStack(spacing: 0) {
            AsyncImage(url: AppModel.shared.api.baseURL.appendingPathComponent("skins/\(pal.id)/logo.webp")) { phase in
                if case let .success(img) = phase { img.resizable().scaledToFit() }
                else { Image("Logo").resizable().scaledToFit().clipShape(Circle()) }
            }
            .frame(width: 230, height: 230)
            .padding(.top, 14)

            HStack(spacing: 8) {
                Avatar(user: user, size: 40, circle: true)
                Text(user.name).font(.subheadline).foregroundStyle(.white.opacity(0.7))
            }
            .padding(.top, 10)
            Text("Ingrese su clave").font(.title3.weight(.bold)).foregroundStyle(.white).padding(.top, 4)

            HStack(spacing: 18) {
                ForEach(0..<max(6, pin.count), id: \.self) { i in
                    Circle()
                        .strokeBorder(.white.opacity(0.75), lineWidth: 2)
                        .background(Circle().fill(i < pin.count ? .white : .clear))
                        .frame(width: 22, height: 22)
                }
            }
            .padding(.top, 18)
            .modifier(Shake(times: CGFloat(shake)))
            .animation(.default, value: shake)

            Text(error ?? " ").font(.footnote).foregroundStyle(Color(hex: 0xFF6B6B)).padding(.top, 8)

            keypad(pal).padding(.top, 8)

            Text("Desarrollado por El Perezoso Digital")
                .font(.footnote).foregroundStyle(.white.opacity(0.55))
                .padding(.top, 18)
        }
        .padding(18)
        .background(Color(hex: 0x1C1C1E), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(.white.opacity(0.12), lineWidth: 1))
    }

    private func keypad(_ pal: TicoPalette) -> some View {
        let rows = [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"], ["ok", "0", "del"]]
        return VStack(spacing: 11) {
            ForEach(rows, id: \.self) { row in
                HStack(spacing: 11) {
                    ForEach(row, id: \.self) { key in
                        Button { press(key) } label: { keyLabel(key) }
                            .buttonStyle(KeyStyle(dark: key == "ok"))
                            .disabled(busy)
                            .accessibilityLabel(key == "ok" ? "Entrar" : key == "del" ? "Borrar" : key)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func keyLabel(_ key: String) -> some View {
        switch key {
        case "ok":
            if busy { ProgressView().tint(.white) } else { Image(systemName: "checkmark").font(.system(size: 26, weight: .bold)) }
        case "del": Image(systemName: "delete.left").font(.system(size: 24, weight: .medium))
        default: Text(key).font(.system(size: 30, weight: .medium))
        }
    }

    private func press(_ key: String) {
        error = nil
        switch key {
        case "del": if !pin.isEmpty { pin.removeLast() }
        case "ok": login()
        default:
            guard pin.count < maxDigits else { return }
            pin.append(key)
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
    }

    private func login() {
        guard !pin.isEmpty else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let r = try await AppModel.shared.api.login(userId: user.id, pin: pin)
                AppModel.shared.signedIn(r)
                dismiss()
            } catch {
                if case ApiError.unauthorized = error { self.error = "Clave incorrecta" }
                else { self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
                pin = ""
                shake += 1
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            }
        }
    }
}

/// Teclas blancas grandes con esquinas redondeadas (la de ✓ oscura), como en HRE.
private struct KeyStyle: ButtonStyle {
    let dark: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(dark ? Color.white : Color(hex: 0x1C1C1E))
            .frame(maxWidth: .infinity)
            .frame(height: 62)
            .background(dark ? Color(hex: 0x262628) : Color.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(.black.opacity(0.08)))
            .opacity(configuration.isPressed ? 0.7 : 1)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
    }
}

/// Sacudida de los puntos cuando la clave está mal.
private struct Shake: GeometryEffect {
    var times: CGFloat
    var animatableData: CGFloat {
        get { times }
        set { times = newValue }
    }
    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: 10 * sin(times * .pi * 6), y: 0))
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

/// Fuera de casa: usuario y contraseña (no se muestra la lista de perfiles ni las fotos).
struct LoginForm: View {
    @State private var name = ""
    @State private var password = ""
    @State private var code = ""
    /// El servidor pidió el código de dos pasos (al entrar desde fuera de casa).
    @State private var askCode = false
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        let pal = AppModel.shared.palette
        VStack(spacing: 14) {
            Text("Escribe tu correo y tu PIN de TicoVibes. ¿Todavía no tienes correo en TicoVibes? Escribe tu nombre de usuario.")
                .foregroundStyle(pal.muted).multilineTextAlignment(.center)
            TextField("Correo electrónico", text: $name)
                .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.username).keyboardType(.emailAddress)
                .padding(12).background(pal.panel, in: RoundedRectangle(cornerRadius: 8)).foregroundStyle(pal.fg)
            SecureField("PIN", text: $password)
                .textContentType(.password).keyboardType(.numberPad)
                .padding(12).background(pal.panel, in: RoundedRectangle(cornerRadius: 8)).foregroundStyle(pal.fg)
            if askCode {
                Text("Código de tu app autenticadora (o uno de respaldo)").font(.footnote).foregroundStyle(pal.muted)
                TextField("Código de 6 números", text: $code)
                    .textContentType(.oneTimeCode).keyboardType(.numberPad)
                    .padding(12).background(pal.panel, in: RoundedRectangle(cornerRadius: 8)).foregroundStyle(pal.fg)
            }
            if let error { Text(error).foregroundStyle(.red).font(.callout).multilineTextAlignment(.center) }
            Button("Entrar") {
                busy = true
                Task {
                    defer { busy = false }
                    do {
                        AppModel.shared.signedIn(try await AppModel.shared.api.login(name: name.trimmingCharacters(in: .whitespaces), password: password,
                                                                                     code: askCode ? code.trimmingCharacters(in: .whitespaces) : ""))
                    } catch let ApiError.needsCode(msg) {
                        askCode = true; code = ""; error = msg
                    } catch ApiError.unauthorized {
                        error = "Correo o PIN incorrectos"; password = ""
                    } catch {
                        self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
                    }
                }
            }
            .buttonStyle(TicoButtonStyle(palette: pal))
            .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty || (askCode && code.trimmingCharacters(in: .whitespaces).isEmpty))
            // Recuperar por correo se hace en la página web de TicoVibes (misma dirección del servidor).
            Link("¿Olvidaste tu contraseña?", destination: AppModel.shared.api.baseURL)
                .font(.footnote).foregroundStyle(pal.muted).underline()
        }
    }
}
