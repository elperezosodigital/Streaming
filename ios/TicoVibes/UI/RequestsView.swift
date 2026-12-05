import SwiftUI

/// "Pedidos": cada usuario pide álbumes, canciones o artistas; el administrador los marca como agregados o no.
struct RequestsView: View {
    @State private var list: [MusicRequest] = []
    @State private var loading = true
    @State private var error: String?
    @State private var showForm = false
    @State private var answering: MusicRequest?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let isAdmin = app.user?.isAdmin == true
        List {
            Section {
                Button { showForm = true } label: { Label("Pedir música", systemImage: "plus.circle.fill").foregroundStyle(pal.accent) }
            } footer: {
                Text(isAdmin ? "Aquí ves los pedidos de todos. Toca uno para responder." : "Pide lo que quieres oír y te avisamos aquí cuando esté.")
            }
            .listRowBackground(pal.panel)

            if let error { Text(error).foregroundStyle(pal.muted).listRowBackground(pal.bg) }
            ForEach(["pendiente", "agregado", "rechazado"], id: \.self) { status in
                let items = list.filter { $0.status == status }
                if !items.isEmpty {
                    Section(status == "pendiente" ? "Pendientes" : status == "agregado" ? "Agregados" : "No se pudieron agregar") {
                        ForEach(items) { r in
                            Button { if isAdmin { answering = r } } label: { RequestRow(request: r, showUser: isAdmin) }
                                .buttonStyle(.plain)
                                .swipeActions {
                                    if isAdmin || r.status == "pendiente" {
                                        Button("Borrar", role: .destructive) { delete(r) }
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
        .sheet(isPresented: $showForm) { RequestForm { r in list.insert(r, at: 0) } }
        .sheet(item: $answering) { r in AnswerSheet(request: r) { status, note in update(r, status, note) } }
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
            Image(systemName: request.kind == "album" ? "square.stack" : request.kind == "cancion" ? "music.note" : "music.mic")
                .foregroundStyle(pal.accent).frame(width: 24).padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                Text(request.title.map { "\($0) · \(request.artist)" } ?? request.artist).foregroundStyle(pal.fg)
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
                }
                .pickerStyle(.segmented)
                .listRowBackground(pal.panel)
                Section {
                    TextField("Artista", text: $artist)
                    if kind != "artista" { TextField(kind == "album" ? "Nombre del álbum" : "Nombre de la canción", text: $title) }
                    TextField("Nota (opcional)", text: $note, axis: .vertical)
                }
                .listRowBackground(pal.panel)
                if let error { Text(error).foregroundStyle(Color(hex: 0xFF6B6B)).listRowBackground(pal.bg) }
            }
            .scrollContentBackground(.hidden)
            .background(ThemeBackground())
            .navigationTitle("Pedir música")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Pedir") { send() }
                        .disabled(sending || artist.trimmingCharacters(in: .whitespaces).isEmpty || (kind != "artista" && title.isEmpty))
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func send() {
        sending = true
        Task {
            defer { sending = false }
            do {
                let r = try await AppModel.shared.api.createRequest(kind: kind, artist: artist, title: kind == "artista" ? nil : title, note: note)
                onCreated(r)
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
