import PhotosUI
import SwiftUI
import UserNotifications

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
                NavigationLink { FriendsView() } label: {
                    Label("Amigos", systemImage: "person.2.fill").foregroundStyle(pal.fg)
                }
            } footer: {
                Text("Solo tus amigos ven tus playlists compartidas, lo que escuchas y lo que ves.")
            }
            .listRowBackground(pal.panel)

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

            VideoPrefsSection().listRowBackground(pal.panel).foregroundStyle(pal.fg)
            // Modo cine, realce de diálogos, pestaña Clips, mis escenas, Trakt y Letterboxd (VideoTvViews.swift).
            VideoTvSection().listRowBackground(pal.panel).foregroundStyle(pal.fg)

            if app.user != nil && !app.away { TvApproveSection().listRowBackground(pal.panel).foregroundStyle(pal.fg) }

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
                Toggle("Descargas inteligentes", isOn: Binding(get: { DownloadManager.shared.smart },
                                                              set: { DownloadManager.shared.smart = $0 }))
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

            AvisosSection().listRowBackground(pal.panel)

            DevicesSection().listRowBackground(pal.panel)

            LocutorSection().listRowBackground(pal.panel)

            AlexaSection().listRowBackground(pal.panel)

            ScrobbleSection().listRowBackground(pal.panel)

            Section {
                NavigationLink { DiagView() } label: { Label("Registro de fallas", systemImage: "ladybug") }
            } footer: {
                Text("Aquí queda anotado por qué se cortó la música.")
            }
            .listRowBackground(pal.panel).foregroundStyle(pal.fg)

            Section {
                Button("Cerrar sesión") { app.signOut() }
                Button("Cambiar de servidor") { app.changeServer() }
            }
            .listRowBackground(pal.panel)
        }
        .navigationTitle(app.user?.name ?? "Perfil")
        .ticoScreen()
    }
}

/// Avisos al celular: qué quiere recibir esta persona y los últimos que le llegaron. Igual en Android.
struct AvisosSection: View {
    @State private var prefs: Api.AvisoPrefs?
    @State private var recent: [Api.Aviso] = []
    @State private var allowed = true
    @State private var msg: String?
    @State private var hidden = false

    var body: some View {
        let pal = AppModel.shared.palette
        if !hidden {
            Section {
                if let prefs {
                    Toggle("Cuando llega algo que pedí", isOn: binding(\.pedidos, prefs)).tint(pal.accent).foregroundStyle(pal.fg)
                    Toggle("Episodios nuevos de mis series", isOn: binding(\.episodios, prefs)).tint(pal.accent).foregroundStyle(pal.fg)
                    if !allowed {
                        Text("Los avisos están apagados para TicoVibes en este iPhone.").font(.callout).foregroundStyle(pal.muted)
                        Button("Abrir Ajustes") {
                            if let u = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(u) }
                        }.foregroundStyle(pal.accent)
                    }
                    Button("Mandarme un aviso de prueba") { Task { await test() } }.foregroundStyle(pal.accent)
                    ForEach(recent.prefix(5)) { a in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(a.title).font(.callout.weight(.semibold)).foregroundStyle(pal.fg)
                            Text(a.body).font(.caption).foregroundStyle(pal.muted)
                            Text(Date(timeIntervalSince1970: a.at / 1000), style: .relative).font(.caption2).foregroundStyle(pal.muted)
                        }
                    }
                } else {
                    Text("Revisando…").font(.callout).foregroundStyle(pal.muted)
                }
                if let msg { Text(msg).font(.caption).foregroundStyle(pal.muted) }
            } header: {
                Text("Avisos")
            } footer: {
                Text("Te avisa cuando llega algo que pediste o sale un episodio nuevo de una serie que estás viendo o que te gusta.")
            }
            .task { await load() }
        }
    }

    private func binding(_ key: WritableKeyPath<Api.AvisoPrefs, Bool>, _ current: Api.AvisoPrefs) -> Binding<Bool> {
        Binding(get: { prefs?[keyPath: key] ?? current[keyPath: key] }, set: { v in
            var next = prefs ?? current
            next[keyPath: key] = v
            prefs = next
            Task { if let saved = try? await AppModel.shared.api.saveAvisoPrefs(next) { prefs = saved } }
        })
    }

    private func load() async {
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        allowed = status != .denied
        do {
            let box = try await AppModel.shared.api.avisos()
            prefs = box.prefs
            recent = box.avisos.sorted { $0.at > $1.at }
        } catch ApiError.notFound {
            hidden = true // servidor viejo sin avisos
        } catch {
            msg = "No se pudo revisar los avisos."
        }
    }

    private func test() async {
        do {
            try await AppModel.shared.api.testAviso()
            msg = "Listo: te debería llegar en unos segundos."
            await AvisosManager.shared.checkInbox()
            await load()
        } catch {
            msg = (error as? ApiError)?.errorDescription ?? error.localizedDescription
        }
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
                    Text(user.isAdmin == true ? "Administrador" : (user.kids ?? 0) > 0 ? "Perfil infantil · hasta \(user.kids!) años" : "Usuario").font(.caption).foregroundStyle(pal.muted)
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

/// «Películas y series»: idioma del audio, subtítulos y cómo se ven, siguiente episodio y saltar intros.
/// Se guarda en el perfil del servidor (vale igual en la web, Android y la Fire TV).
struct VideoPrefsSection: View {
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let p = app.videoPrefs
        func bind<T>(_ key: WritableKeyPath<VideoPrefs, T>) -> Binding<T> {
            Binding(get: { app.videoPrefs[keyPath: key] }, set: { var n = app.videoPrefs; n[keyPath: key] = $0; app.saveVideoPrefs(n) })
        }
        let st = SubtitleStyle(p)
        return Section {
            Picker("Idioma del audio", selection: bind(\.audioLang)) {
                Text("El original").tag("")
                Text("Español").tag("es"); Text("Inglés").tag("en"); Text("Portugués").tag("pt"); Text("Francés").tag("fr")
                Text("Italiano").tag("it"); Text("Japonés").tag("ja"); Text("Coreano").tag("ko")
            }
            Picker("Subtítulos", selection: bind(\.subLang)) {
                Text("Si el audio no es español").tag("auto")
                Text("Siempre en español").tag("es"); Text("Siempre en inglés").tag("en"); Text("Sin subtítulos").tag("off")
            }
            Picker("Tamaño de la letra", selection: bind(\.subSize)) {
                Text("Pequeña").tag("s"); Text("Normal").tag("m"); Text("Grande").tag("l"); Text("Muy grande").tag("xl")
            }
            Picker("Color de la letra", selection: bind(\.subColor)) {
                Text("Blanca").tag("white"); Text("Amarilla").tag("yellow"); Text("Celeste").tag("cyan"); Text("Verde").tag("green")
            }
            Picker("Fondo", selection: bind(\.subBg)) {
                Text("Sombra").tag("shadow"); Text("Caja oscura").tag("box"); Text("Nada").tag("none")
            }
            Text("Así se ven tus subtítulos")
                .font(.system(size: st.size, weight: .semibold))
                .foregroundStyle(st.color)
                .shadow(color: st.shadow ? .black : .clear, radius: 2)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Color.black.opacity(st.box ? 0.75 : 0), in: RoundedRectangle(cornerRadius: 6))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
                .background(LinearGradient(colors: [Color(red: 0.2, green: 0.2, blue: 0.33), Color(red: 0.33, green: 0.2, blue: 0.2)],
                                           startPoint: .topLeading, endPoint: .bottomTrailing), in: RoundedRectangle(cornerRadius: 8))
            Toggle("Siguiente episodio solo", isOn: bind(\.autoNext)).tint(pal.accent)
            Toggle("Saltar las intros solo", isOn: bind(\.autoSkipIntro)).tint(pal.accent)
            Toggle("Subtítulos solo diálogos (sin [música], (risas), ♪…)", isOn: bind(\.soloDialogos)).tint(pal.accent)
        } header: {
            Text("Películas y series")
        } footer: {
            Text("En los créditos sale el siguiente episodio con una cuenta de 10 segundos. Se guarda en tu perfil: vale para la web, Android y la Fire TV.")
        }
    }
}

/// Perfil → «Entrar en una tele»: se escribe el código de 6 letras que muestra la Fire TV (o la web en la tele)
/// y la tele queda con la sesión de esta persona. Igual que en Android y la web.
struct TvApproveSection: View {
    @State private var code = ""
    @State private var message: String?
    @State private var busy = false
    var body: some View {
        let pal = AppModel.shared.palette
        Section {
            TextField("Código de la tele (ABC123)", text: Binding(get: { code }, set: {
                code = String($0.uppercased().filter { $0.isLetter || $0.isNumber }.prefix(6))
            }))
            .textInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            Button(busy ? "Aprobando…" : "Aprobar") { approve() }
                .buttonStyle(TicoButtonStyle(palette: pal))
                .disabled(busy || code.count < 6)
            if let message { Text(message).font(.caption).foregroundStyle(pal.muted) }
        } header: {
            Text("Entrar en una tele")
        } footer: {
            Text("En la tele toque «Entrar con un código» y escriba aquí las 6 letras que salen. El código vence a los 10 minutos.")
        }
    }

    private func approve() {
        busy = true
        let api = AppModel.shared.api, c = code
        Task {
            do {
                let device = try await api.approveTvCode(c)
                message = "Listo: \(device) quedó con su sesión."
                code = ""
            } catch ApiError.notFound {
                message = "Ese código no existe o ya venció"
            } catch {
                message = (error as? ApiError)?.errorDescription ?? error.localizedDescription
            }
            busy = false
        }
    }
}

/// Last.fm y ListenBrainz: enviar lo que escucha esta persona (scrobbling). Igual en Android y la web.
struct ScrobbleSection: View {
    @State private var st: Api.ScrobbleStatus?
    @State private var lbToken = ""
    @State private var error: String?
    @State private var busy = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        let pal = AppModel.shared.palette
        Section {
            if let st {
                // Last.fm
                if st.lastfm.connected {
                    Label("Last.fm: conectado como \(st.lastfm.name ?? "")", systemImage: "checkmark.circle.fill")
                    Button("Desconectar Last.fm", role: .destructive) { run { try await AppModel.shared.api.scrobbleDisconnect("lastfm") } }
                } else if st.lastfm.available == true {
                    Button("Conectar con Last.fm") {
                        Task {
                            do { if let u = try await AppModel.shared.api.lastfmConnect() { openURL(u) }; await load() }
                            catch { self.error = error.localizedDescription }
                        }
                    }
                    .foregroundStyle(pal.accent)
                    if st.lastfm.waiting == true {
                        Text("Toque «Permitir» en Last.fm y después vuelva aquí.").font(.footnote).foregroundStyle(pal.muted)
                        Button("Ya lo autoricé") { run { try await AppModel.shared.api.lastfmDone() } }.foregroundStyle(pal.accent)
                    }
                } else {
                    Text("Last.fm: el administrador todavía no puso la clave de Last.fm en la web (Ajustes).").font(.footnote).foregroundStyle(pal.muted)
                }
                // ListenBrainz
                if st.listenbrainz.connected {
                    Label("ListenBrainz: conectado como \(st.listenbrainz.name ?? "")", systemImage: "checkmark.circle.fill")
                    Button("Desconectar ListenBrainz", role: .destructive) { run { try await AppModel.shared.api.scrobbleDisconnect("listenbrainz") } }
                } else {
                    TextField("Token de ListenBrainz", text: $lbToken).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Conectar ListenBrainz") { run { try await AppModel.shared.api.listenbrainzSet(lbToken) } }
                        .foregroundStyle(pal.accent).disabled(lbToken.count < 20 || busy)
                }
                if let n = st.sent, n > 0 { Text("Canciones enviadas: \(n)").font(.footnote).foregroundStyle(pal.muted) }
            } else if error == nil {
                Text("Revisando…").font(.callout).foregroundStyle(pal.muted)
            }
            if let error { Text(error).font(.caption).foregroundStyle(Color(hex: 0xFF6B6B)) }
        } header: {
            Text("Last.fm y ListenBrainz")
        } footer: {
            Text("Lo que escuche en TicoVibes (web, iPhone, Android o la tele) se anota en su perfil. El token de ListenBrainz está en listenbrainz.org → su perfil → «User token».")
        }
        .foregroundStyle(pal.fg)
        .task { await load() }
    }

    private func load() async {
        do { st = try await AppModel.shared.api.scrobble(); error = nil }
        catch { self.error = "No se pudo revisar Last.fm: \(error.localizedDescription)" }
    }

    private func run(_ f: @escaping () async throws -> Api.ScrobbleStatus) {
        busy = true
        Task {
            defer { busy = false }
            do { st = try await f(); error = nil; lbToken = "" } catch { self.error = error.localizedDescription }
        }
    }
}
