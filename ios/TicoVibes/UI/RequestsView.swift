import SwiftUI

/// "Pedidos": cada usuario pide álbumes, canciones, artistas, películas o series; el administrador los marca como agregados o no.
struct RequestsView: View {
    @State private var list: [MusicRequest] = []
    @State private var loading = true
    @State private var error: String?
    @State private var showForm = false
    @State private var showIdentify = false
    @State private var answering: MusicRequest?
    @State private var editing: MusicRequest?
    /// Filtro del administrador: ver solo los pedidos de una persona ("" = todos).
    @State private var person = ""

    /// Quiénes han pedido algo, por orden alfabético. La lista viene con lo más nuevo primero.
    private var people: [(id: String, name: String, count: Int)] {
        Dictionary(grouping: list) { $0.userId ?? "" }
            .map { (id: $0.key, name: $0.value[0].userName ?? "Sin nombre", count: $0.value.count) }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let isAdmin = app.user?.isAdmin == true
        let people = isAdmin ? self.people : []
        // Si a esa persona ya no le quedan pedidos, se vuelven a ver todos.
        let chosen = people.contains { $0.id == person } ? person : ""
        let shown = chosen.isEmpty ? list : list.filter { $0.userId == chosen }
        List {
            Section {
                Button { showIdentify = true } label: { Label("Identificar y pedir", systemImage: "magnifyingglass.circle.fill").foregroundStyle(pal.accent) }
                Button { showForm = true } label: { Label("Pedir a mano", systemImage: "plus.circle").foregroundStyle(pal.accent) }
            } footer: {
                Text(isAdmin ? "Aquí ves los pedidos de todos. Toca uno para responder o desliza para editar el nombre. Lo que ya está en la biblioteca pasa solo a Agregados."
                     : "Busca la canción, película o serie en internet, toca la correcta y te avisamos aquí cuando esté. Toca un pedido pendiente para corregir el nombre.")
            }
            .listRowBackground(pal.panel)

            if people.count > 1 {
                Section {
                    Picker(selection: Binding(get: { chosen }, set: { person = $0 })) {
                        Text("Todos (\(list.count))").tag("")
                        ForEach(people, id: \.id) { p in Text("\(p.name) (\(p.count))").tag(p.id) }
                    } label: {
                        Label("Pedidos de", systemImage: "person.crop.circle").foregroundStyle(pal.fg)
                    }
                    .pickerStyle(.menu)
                    .tint(pal.accent)
                }
                .listRowBackground(pal.panel)
            }

            if let error { Text(error).foregroundStyle(pal.muted).listRowBackground(pal.bg) }
            ForEach(["pendiente", "agregado", "rechazado"], id: \.self) { status in
                let items = shown.filter { $0.status == status }
                if !items.isEmpty {
                    Section(status == "pendiente" ? "Pendientes" : status == "agregado" ? "Agregados" : "No se pudieron agregar") {
                        ForEach(items) { r in
                            Button { if isAdmin { answering = r } else if r.status == "pendiente" { editing = r } } label: { RequestRow(request: r, showUser: isAdmin) }
                                .buttonStyle(.plain)
                                .swipeActions {
                                    if isAdmin || r.status == "pendiente" {
                                        Button("Borrar", role: .destructive) { delete(r) }
                                        Button("Editar") { editing = r }.tint(.blue)
                                    }
                                    if isAdmin && r.status == "pendiente" {
                                        Button("Agregado") { update(r, "agregado", nil) }.tint(.green)
                                    }
                                }
                        }
                    }
                    .listRowBackground(pal.panel)
                }
            }
            if !loading && list.isEmpty && error == nil {
                Text("Todavía no hay pedidos.").foregroundStyle(pal.muted).listRowBackground(pal.bg)
            }
        }
        .navigationTitle("Pedidos")
        .ticoScreen()
        .refreshable { await load() }
        .task { await load() }
        .sheet(isPresented: $showForm) { RequestForm { r in list.insert(r, at: 0); person = "" } }
        .sheet(isPresented: $showIdentify, onDismiss: { Task { await load() } }) { IdentifySheet() }
        .sheet(item: $answering) { r in AnswerSheet(request: r) { status, note in update(r, status, note) } }
        .sheet(item: $editing) { r in
            EditRequestSheet(request: r) { new in
                if let i = list.firstIndex(where: { $0.id == new.id }) { list[i] = new }
                Task { await AppModel.shared.refresh() }
            }
        }
    }

    private func load() async {
        do { list = try await AppModel.shared.api.requests(); error = nil }
        catch { self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
        loading = false
    }

    private func update(_ r: MusicRequest, _ status: String, _ note: String?) {
        Task {
            if let new = try? await AppModel.shared.api.updateRequest(r.id, status: status, adminNote: note),
               let i = list.firstIndex(where: { $0.id == r.id }) { list[i] = new }
            await AppModel.shared.refresh()
        }
    }

    private func delete(_ r: MusicRequest) {
        Task {
            if (try? await AppModel.shared.api.deleteRequest(r.id)) != nil { list.removeAll { $0.id == r.id } }
        }
    }
}

struct RequestRow: View {
    let request: MusicRequest
    var showUser = false
    var body: some View {
        let pal = AppModel.shared.palette
        HStack(alignment: .top, spacing: 12) {
            if let img = request.image, let url = URL(string: img) {
                ServerImage(url: url, icon: request.isVideo ? "film" : "music.note")
                    .frame(width: 40, height: request.isVideo ? 60 : 40)
                    .clipShape(RoundedRectangle(cornerRadius: 4))
            } else {
                Image(systemName: Self.icon(request.kind))
                    .foregroundStyle(pal.accent).frame(width: 24).padding(.top, 2)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(request.displayTitle).foregroundStyle(pal.fg)
                Text([request.kindLabel, showUser ? request.userName : nil].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(pal.muted)
                if let n = request.note, !n.isEmpty { Text("“\(n)”").font(.caption).foregroundStyle(pal.muted) }
                if let a = request.adminNote, !a.isEmpty { Text(a).font(.caption).foregroundStyle(pal.fg.opacity(0.85)) }
            }
            Spacer()
            Image(systemName: request.status == "agregado" ? "checkmark.circle.fill" : request.status == "rechazado" ? "xmark.circle" : "clock")
                .foregroundStyle(request.status == "agregado" ? pal.accent : pal.muted)
        }
    }
}

extension RequestRow {
    static func icon(_ kind: String) -> String {
        switch kind {
        case "album": return "square.stack"
        case "cancion": return "music.note"
        case "pelicula": return "film"
        case "serie": return "tv"
        default: return "music.mic"
        }
    }
}

/// Identificar: se escribe lo que uno se acuerda, TicoVibes lo busca en internet y se toca el correcto para pedirlo.
struct IdentifySheet: View {
    @State private var type: String
    @State private var query: String
    @Environment(\.dismiss) private var dismiss
    @State private var results: [IdentifyResult] = []
    @State private var searching = false
    @State private var searched = false
    @State private var error: String?
    @State private var asked: Set<String> = []
    @State private var sending: Set<String> = []
    @State private var related: [IdentifyResult] = []
    @State private var heard: String?
    @State private var listening: String?   // "cancion" | "dialogo" | "pensando"
    @State private var dialogueReady = false

    private let types = ["cancion", "pelicula", "serie"]
    private func label(_ t: String) -> String { t == "cancion" ? "Canción" : t == "pelicula" ? "Película" : "Serie" }

    init(type: String = "cancion", query: String = "") {
        _type = State(initialValue: type)
        _query = State(initialValue: query)
    }

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            List {
                Section {
                    Picker("Qué buscas", selection: $type) {
                        ForEach(types, id: \.self) { Text(label($0)).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    HStack {
                        TextField(placeholder, text: $query)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .submitLabel(.search).onSubmit { search() }
                        if searching { ProgressView() } else {
                            Button("Buscar") { search() }.disabled(query.trimmingCharacters(in: .whitespaces).count < 2)
                        }
                    }
                    if type == "cancion" || dialogueReady {
                        Button { listen() } label: {
                            Label(listenLabel, systemImage: listening == nil ? "mic.fill" : "waveform")
                                .foregroundStyle(pal.accent)
                        }
                        .disabled(listening != nil)
                    }
                } footer: {
                    Text(type == "cancion" ? "Escribe lo que te acuerdes, o toca Escuchar con el teléfono cerca de la música."
                         : dialogueReady ? "Escribe el nombre, o graba el diálogo con el teléfono cerca de la tele. Solo acierta con frases conocidas."
                         : "Escribe el nombre en español o en inglés.")
                }
                .listRowBackground(pal.panel)

                if let heard { Text(heard).font(.callout).foregroundStyle(pal.muted).listRowBackground(pal.bg) }

                if let error { Text(error).foregroundStyle(Color(hex: 0xFF6B6B)).listRowBackground(pal.bg) }
                if searched && !searching && results.isEmpty && error == nil {
                    Text("No encontré nada con eso. Prueba con otras palabras o pídelo a mano.").foregroundStyle(pal.muted).listRowBackground(pal.bg)
                }
                if !results.isEmpty {
                    Section("Toca el correcto") {
                        ForEach(results) { r in row(r, pal) }
                    }
                    .listRowBackground(pal.panel)
                }
                if !related.isEmpty {
                    Section("🎬 Sale en una banda sonora. ¿Buscabas esto?") {
                        ForEach(related) { r in row(r, pal) }
                    }
                    .listRowBackground(pal.panel)
                }
            }
            .scrollContentBackground(.hidden)
            .background(ThemeBackground())
            .navigationTitle("Identificar y pedir")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { dismiss() } } }
            .onChange(of: type) { _, _ in results = []; related = []; heard = nil; searched = false; error = nil; if query.count >= 2 { search() } }
            .task {
                if query.count >= 2 { search() }
                dialogueReady = await AppModel.shared.api.identifyCapabilities().dialogue
            }
        }
        .presentationDetents([.large])
    }

    private var listenLabel: String {
        switch listening {
        case "cancion": return "Escuchando…"
        case "dialogo": return "Grabando 12 segundos…"
        case "pensando": return "Pasando el diálogo a texto…"
        default: return type == "cancion" ? "Escuchar canción" : "Grabar diálogo"
        }
    }

    /// Canción: Shazam la reconoce y se busca para pedirla. Película o serie: se graba el diálogo y lo revisa el server.
    private func listen() {
        error = nil; heard = nil
        let t = type
        if t == "cancion" {
            listening = "cancion"
            Task {
                defer { listening = nil }
                do {
                    guard let song = try await AudioIdentify.listenSong() else {
                        error = "Shazam no reconoció la canción. Acércate a la música y prueba otra vez."; return
                    }
                    heard = "Shazam: «\(song.title)» de \(song.artist)"
                    query = song.artist.isEmpty ? song.title : "\(song.artist) - \(song.title)"
                    search()
                } catch { self.error = error.localizedDescription }
            }
        } else {
            listening = "dialogo"
            Task {
                defer { listening = nil }
                do {
                    let file = try await AudioIdentify.recordDialogue()
                    listening = "pensando"
                    let out = try await AppModel.shared.api.identifyAudio(file: file, type: t)
                    heard = out.text.isEmpty ? nil : "Se entendió: «\(out.text)»"
                    results = out.results; related = []; searched = true
                    if let note = out.note { error = note }
                } catch { self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
            }
        }
    }

    private var placeholder: String {
        type == "cancion" ? "Ej.: Debi Nova - Gran Ola" : type == "pelicula" ? "Ej.: Coco" : "Ej.: La Casa de Papel"
    }

    @ViewBuilder private func row(_ r: IdentifyResult, _ pal: TicoPalette) -> some View {
        let video = r.type != "cancion"
        HStack(alignment: .top, spacing: 12) {
            ServerImage(url: r.image.flatMap { URL(string: $0) }, icon: video ? "film" : "music.note")
                .frame(width: 52, height: video ? 78 : 52)
                .clipShape(RoundedRectangle(cornerRadius: 4))
            VStack(alignment: .leading, spacing: 3) {
                Text(r.title).foregroundStyle(pal.fg).font(.body.weight(.semibold))
                Text((video ? [r.year, r.original] : [r.artist, r.album, r.year]).compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(pal.muted)
                if let o = r.overview { Text(o).font(.caption).foregroundStyle(pal.muted).lineLimit(2) }
                if r.have == true { Text("Ya está en TicoVibes").font(.caption.weight(.bold)).foregroundStyle(.green) }
                HStack(spacing: 10) {
                    askButton(r, kind: r.type, label: "Pedir", pal)
                    if r.type == "cancion", let album = r.album, album != r.title {
                        askButton(r, kind: "album", label: "Pedir álbum", pal)
                    }
                }
                .padding(.top, 4)
            }
        }
        .padding(.vertical, 4)
    }

    private func askButton(_ r: IdentifyResult, kind: String, label: String, _ pal: TicoPalette) -> some View {
        let key = "\(kind)|\(r.id)"
        let done = asked.contains(key)
        return Button { ask(r, kind: kind, key: key) } label: {
            Text(done ? "Pedido ✓" : label).font(.subheadline.weight(.semibold))
                .padding(.horizontal, 12).padding(.vertical, 6)
                .foregroundStyle(done ? pal.muted : pal.onAccent)
                .background(done ? pal.panel : pal.accent, in: RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.borderless)
        .disabled(done || sending.contains(key))
    }

    private func search() {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard q.count >= 2 else { return }
        searching = true; error = nil
        let t = type
        Task {
            defer { searching = false; searched = true }
            do {
                let found = try await AppModel.shared.api.identify(type: t, query: q)
                if t == type { results = found.results; related = found.related ?? [] }
            } catch { results = []; related = []; self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
        }
    }

    private func ask(_ r: IdentifyResult, kind: String, key: String) {
        sending.insert(key)
        Task {
            defer { sending.remove(key) }
            do {
                if kind == "album" {
                    _ = try await AppModel.shared.api.createRequest(kind: "album", artist: r.artist ?? "", title: r.album, note: nil,
                                                                    year: r.year, image: r.image)
                } else {
                    _ = try await AppModel.shared.api.createRequest(kind: kind, artist: r.artist ?? "", title: r.title, note: nil,
                                                                    year: r.year, image: r.image, extId: r.extId)
                }
                asked.insert(key)
                await AppModel.shared.refresh()
            } catch { self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
        }
    }
}

struct RequestForm: View {
    let onCreated: (MusicRequest) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var kind = "album"
    @State private var artist = ""
    @State private var title = ""
    @State private var note = ""
    @State private var error: String?
    @State private var sending = false

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            Form {
                Picker("Qué pides", selection: $kind) {
                    Text("Álbum").tag("album"); Text("Canción").tag("cancion"); Text("Artista").tag("artista")
                    Text("Película").tag("pelicula"); Text("Serie").tag("serie")
                }
                .pickerStyle(.segmented)
                .listRowBackground(pal.panel)
                Section {
                    if !isVideo { TextField("Artista", text: $artist) }
                    if kind != "artista" {
                        TextField(kind == "album" ? "Nombre del álbum" : kind == "cancion" ? "Nombre de la canción"
                                  : kind == "pelicula" ? "Nombre de la película" : "Nombre de la serie", text: $title)
                    }
                    TextField("Nota (opcional)", text: $note, axis: .vertical)
                }
                .listRowBackground(pal.panel)
                if let error { Text(error).foregroundStyle(Color(hex: 0xFF6B6B)).listRowBackground(pal.bg) }
            }
            .scrollContentBackground(.hidden)
            .background(ThemeBackground())
            .navigationTitle("Pedir a mano")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Pedir") { send() }
                        .disabled(sending || (!isVideo && artist.trimmingCharacters(in: .whitespaces).isEmpty) || (kind != "artista" && title.isEmpty))
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var isVideo: Bool { kind == "pelicula" || kind == "serie" }

    private func send() {
        sending = true
        Task {
            defer { sending = false }
            do {
                let r = try await AppModel.shared.api.createRequest(kind: kind, artist: isVideo ? "" : artist, title: kind == "artista" ? nil : title, note: note)
                onCreated(r)
                dismiss()
            } catch { self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
        }
    }
}

/// Corregir artista, nombre o año de un pedido para que coincida con cómo quedó en la biblioteca.
/// Si coincide, el server lo devuelve ya como «agregado».
struct EditRequestSheet: View {
    let request: MusicRequest
    let onSaved: (MusicRequest) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var artist = ""
    @State private var title = ""
    @State private var year = ""
    @State private var error: String?
    @State private var sending = false

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            Form {
                Section {
                    if !request.isVideo { TextField("Artista", text: $artist) }
                    if request.kind != "artista" { TextField("Nombre", text: $title) }
                    if request.isVideo { TextField("Año", text: $year).keyboardType(.numberPad) }
                } footer: {
                    Text("Escríbelo igual que en la biblioteca: si coincide, pasa solo a Agregado.")
                }
                .listRowBackground(pal.panel)
                if let error { Text(error).foregroundStyle(Color(hex: 0xFF6B6B)).listRowBackground(pal.bg) }
            }
            .scrollContentBackground(.hidden)
            .background(ThemeBackground())
            .navigationTitle("Editar pedido")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") { save() }
                        .disabled(sending || (request.kind == "artista" ? artist : title).trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .presentationDetents([.medium])
        .onAppear { artist = request.artist; title = request.title ?? ""; year = request.year ?? "" }
    }

    private func save() {
        sending = true
        Task {
            defer { sending = false }
            do {
                let new = try await AppModel.shared.api.editRequest(request.id,
                    artist: request.isVideo ? nil : artist,
                    title: request.kind == "artista" ? nil : title,
                    year: request.isVideo ? year : nil)
                onSaved(new)
                dismiss()
            } catch { self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription }
        }
    }
}

/// El administrador responde un pedido.
struct AnswerSheet: View {
    let request: MusicRequest
    let onAnswer: (String, String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            Form {
                RequestRow(request: request, showUser: true).listRowBackground(pal.panel)
                TextField("Respuesta (opcional)", text: $note, axis: .vertical).listRowBackground(pal.panel)
                Section {
                    Button { onAnswer("agregado", note); dismiss() } label: { Label("Ya está agregado", systemImage: "checkmark.circle") }
                    Button { onAnswer("rechazado", note); dismiss() } label: { Label("No se pudo agregar", systemImage: "xmark.circle") }
                    if request.status != "pendiente" {
                        Button { onAnswer("pendiente", note); dismiss() } label: { Label("Volver a pendiente", systemImage: "clock") }
                    }
                }
                .listRowBackground(pal.panel)
            }
            .scrollContentBackground(.hidden)
            .background(ThemeBackground())
            .navigationTitle("Responder")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cerrar") { dismiss() } } }
        }
        .presentationDetents([.medium])
        .onAppear { note = request.adminNote ?? "" }
    }
}
