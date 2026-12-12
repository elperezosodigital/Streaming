import PhotosUI
import SwiftUI

struct ProfileView: View {
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        List {
            if let u = app.user {
                ProfilePhotoSection(user: u).listRowBackground(pal.panel)
                if u.isAdmin == true {
                    LibrariesAdminSection().listRowBackground(pal.panel).foregroundStyle(pal.fg)
                }
            }

            Section {
                NavigationLink { ResumenView() } label: {
                    Label("Tu \(String(Calendar.current.component(.year, from: Date()))) en TicoVibes", systemImage: "sparkles")
                        .foregroundStyle(pal.fg)
                }
            } footer: {
                Text("Tus canciones, artistas y momentos del año, hasta hoy.")
            }
            .listRowBackground(pal.panel)

            Section("Tu tema") {
                ForEach(Themes.all) { t in
                    Button { app.choose(theme: t) } label: {
                        HStack(spacing: 12) {
                            HStack(spacing: 0) {
                                ForEach(0..<4, id: \.self) { i in t.cards[i].frame(width: 11) }
                            }
                            .frame(height: 40)
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(t.name).foregroundStyle(pal.fg)
                                Text(t.description).font(.caption).foregroundStyle(pal.muted)
                            }
                            Spacer()
                            if t == pal { Image(systemName: "checkmark").foregroundStyle(pal.accent) }
                        }
                    }
                }
            }
            .listRowBackground(pal.panel)

            Section {
                HStack {
                    Text("Nombre").foregroundStyle(pal.fg)
                    TextField("iPhone", text: Binding(get: { app.deviceName }, set: { app.deviceName = $0 }))
                        .multilineTextAlignment(.trailing).foregroundStyle(pal.muted)
                }
                Picker("Calidad con wifi", selection: Binding(get: { app.preferredQuality }, set: { app.preferredQuality = $0 })) {
                    ForEach(VideoQuality.allCases) { Text($0.label).tag($0) }
                }
                Picker("Calidad con datos móviles", selection: Binding(get: { app.cellularQuality }, set: { app.cellularQuality = $0 })) {
                    ForEach(VideoQuality.allCases) { Text($0.label).tag($0) }
                }
                Toggle("Descargar videos con datos móviles", isOn: Binding(get: { DownloadManager.shared.allowCellular },
                                                                         set: { DownloadManager.shared.allowCellular = $0 }))
                    .tint(pal.accent)
                NavigationLink {
                    SoundSettingsView()
                } label: {
                    Label("Sonido: crossfade, autoplay y ecualizador", systemImage: "slider.vertical.3")
                }
            } header: {
                Text("Este aparato")
            } footer: {
                Text("Original manda el archivo tal cual cuando el iPhone lo puede leer (mp4, mov). Los MKV y las calidades más bajas los convierte la PC mientras ves.")
            }
            .listRowBackground(pal.panel)
            .foregroundStyle(pal.fg)

            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text("“Oye Siri, pon música en TicoVibes”")
                    Text("“Oye Siri, pon el álbum … en TicoVibes”")
                    Text("“Oye Siri, siguiente canción en TicoVibes”")
                    Text("“Oye Siri, continuar viendo en TicoVibes”")
                }
                .font(.callout).foregroundStyle(pal.fg)
            } header: {
                Text("Siri")
            } footer: {
                Text("También aparecen en la app Atajos. Siri tiene que estar en español.")
            }
            .listRowBackground(pal.panel)

            AlexaSection().listRowBackground(pal.panel)

            Section {
                Button("Cambiar de usuario") { app.signOut() }
                Button("Cambiar de servidor") { app.changeServer() }
            }
            .listRowBackground(pal.panel)
        }
        .navigationTitle(app.user?.name ?? "Perfil")
        .ticoScreen()
    }
}

/// Alexa: dice si este perfil ya tiene un Echo vinculado y, si no, cómo hacerlo con un código.
struct AlexaSection: View {
    @State private var status: Api.AlexaStatus?
    @State private var code: String?
    @State private var busy = false
    @State private var error: String?
    @State private var hidden = false

    var body: some View {
        let pal = AppModel.shared.palette
        // Ojo: la sección siempre se dibuja (aunque sea con "Revisando…"). Una vista vacía dentro
        // de una List nunca aparece, y entonces su .task no corre y nunca se pregunta al servidor.
        if !hidden {
                Section {
                    if let status {
                    if status.linked > 0 {
                        Label(status.linked == 1 ? "Tienes un Echo vinculado a tu perfil." : "Tienes \(status.linked) Echo vinculados a tu perfil.",
                              systemImage: "checkmark.circle.fill")
                            .foregroundStyle(pal.fg)
                        Text("Cuando le pides una serie, sigue donde tú ibas.").font(.callout).foregroundStyle(pal.muted)
                    } else {
                        Text("Ningún Echo usa tu perfil todavía. Vincúlalo para que Alexa siga tus series donde tú ibas.")
                            .font(.callout).foregroundStyle(pal.fg)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("1. Toca “Sacar código”.")
                            Text("2. Dile a tu Echo: “Alexa, pídele a tico vibes vincular el código …”")
                            Text("3. El código sirve 10 minutos y una sola vez.")
                        }
                        .font(.callout).foregroundStyle(pal.muted)
                    }
                    if let code {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(code.map(String.init).joined(separator: " "))
                                .font(.system(size: 40, weight: .bold, design: .rounded)).monospacedDigit()
                                .foregroundStyle(pal.fg)
                            Text("“Alexa, pídele a tico vibes vincular el código \(code)”")
                                .font(.callout.weight(.semibold)).foregroundStyle(pal.fg)
                        }
                        .padding(.vertical, 4)
                    }
                    Button(status.linked > 0 ? "Vincular otro Echo" : "Sacar código") { Task { await getCode() } }
                        .foregroundStyle(pal.accent).disabled(busy)
                    if code != nil {
                        Button("Ya se lo dije: revisar") { Task { await load() } }.foregroundStyle(pal.accent)
                    }
                    if status.linked > 0 {
                        Button("Desvincular", role: .destructive) { Task { await unlink() } }
                    }
                    } else if error == nil {
                        Text("Revisando…").font(.callout).foregroundStyle(pal.muted)
                    }
                    if let error { Text(error).font(.caption).foregroundStyle(Color(hex: 0xFF6B6B)) }
                } header: {
                    Text("Alexa")
                }
                .task { await load() }
        }
    }

    private func load() async {
        do {
            let s = try await AppModel.shared.api.alexaStatus()
            if let old = status, s.linked > old.linked { code = nil }
            status = s; error = nil
            hidden = s.enabled == false // el servidor no tiene voiceToken: Alexa no está prendida
        } catch ApiError.unauthorized {
            hidden = true
        } catch {
            // Servidor viejo sin Alexa (404) o sin conexión: se explica en vez de esconder sin decir nada.
            self.error = "No se pudo revisar Alexa. Si el servidor está al día y conectado, vuelve a abrir esta pantalla."
        }
    }

    private func getCode() async {
        busy = true
        defer { busy = false }
        do {
            let s = try await AppModel.shared.api.alexaCode()
            code = s.code; error = nil
        } catch {
            self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
        }
    }

    private func unlink() async {
        if let s = try? await AppModel.shared.api.alexaUnlink() { status?.linked = s.linked; code = nil }
    }
}

/// Foto de perfil con "Cambiar foto" y "Quitar foto".
struct ProfilePhotoSection: View {
    let user: UserProfile
    @State private var pick: PhotosPickerItem?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        Section {
            HStack(spacing: 16) {
                ZStack {
                    Avatar(user: user, size: 72, circle: true)
                    if busy { ProgressView().tint(.white) }
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(user.isAdmin == true ? "Administrador" : "Usuario").font(.caption).foregroundStyle(pal.muted)
                    Text(app.serverText).font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                    HStack(spacing: 14) {
                        PhotosPicker(selection: $pick, matching: .images) {
                            Text("Cambiar foto").font(.callout.weight(.semibold)).foregroundStyle(pal.accent)
                        }
                        if user.avatar != nil {
                            Button("Quitar foto") { remove() }.font(.callout).foregroundStyle(pal.muted)
                        }
                    }
                    .buttonStyle(.borderless)
                    .padding(.top, 4)
                }
            }
            if let error { Text(error).font(.caption).foregroundStyle(Color(hex: 0xFF6B6B)) }
        }
        .onChange(of: pick) { _, item in
            guard let item else { return }
            Task { await upload(item) }
        }
    }

    private func upload(_ item: PhotosPickerItem) async {
        busy = true
        defer { busy = false; pick = nil }
        do {
            guard let data = try await item.loadTransferable(type: Data.self), let img = UIImage(data: data),
                  let jpeg = squareJPEG(img, side: 512) else { error = "No se pudo leer la foto."; return }
            AppModel.shared.updateUser(try await AppModel.shared.api.uploadAvatar(jpeg))
            error = nil
        } catch {
            self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
        }
    }

    private func remove() {
        busy = true
        Task {
            defer { busy = false }
            if let u = try? await AppModel.shared.api.removeAvatar() { AppModel.shared.updateUser(u) }
        }
    }
}

/// Recorta al cuadrado del centro y lo deja en 512 px, como la web.
func squareJPEG(_ img: UIImage, side: CGFloat) -> Data? {
    let s = min(img.size.width, img.size.height)
    let rect = CGRect(x: (img.size.width - s) / 2, y: (img.size.height - s) / 2, width: s, height: s)
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = 1
    let out = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: fmt).image { _ in
        img.draw(in: CGRect(x: -rect.minX * side / s, y: -rect.minY * side / s,
                            width: img.size.width * side / s, height: img.size.height * side / s))
    }
    return out.jpegData(compressionQuality: 0.85)
}
