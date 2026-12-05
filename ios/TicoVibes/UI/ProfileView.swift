import SwiftUI

struct ProfileView: View {
    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        List {
            if let u = app.user {
                Section {
                    HStack(spacing: 14) {
                        ProfileBubble(user: u, size: 56)
                        VStack(alignment: .leading) {
                            Text(u.isAdmin == true ? "Administrador" : "Usuario").font(.caption).foregroundStyle(pal.muted)
                            Text(app.serverText).font(.caption).foregroundStyle(pal.muted)
                        }
                    }
                }
                .listRowBackground(pal.panel)
            }

            Section {
                NavigationLink {
                    DownloadsView()
                } label: {
                    HStack {
                        Label("Descargas", systemImage: "arrow.down.circle").foregroundStyle(pal.fg)
                        Spacer()
                        Text(bytesText(DownloadManager.shared.usedBytes)).foregroundStyle(pal.muted)
                    }
                }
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
                Picker("Con wifi", selection: Binding(get: { app.preferredQuality }, set: { app.preferredQuality = $0 })) {
                    ForEach(VideoQuality.allCases) { Text($0.label).tag($0) }
                }
                Picker("Con datos móviles", selection: Binding(get: { app.cellularQuality }, set: { app.cellularQuality = $0 })) {
                    ForEach(VideoQuality.allCases) { Text($0.label).tag($0) }
                }
            } header: {
                Text("Calidad de video")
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
