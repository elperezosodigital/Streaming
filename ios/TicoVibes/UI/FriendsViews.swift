import SwiftUI

/// Ventana al entrar para quien todavía no tiene correo (o PIN). No se puede cerrar hasta guardarlos:
/// desde ahora se entra a TicoVibes con el correo y el PIN.
struct CompleteAccountView: View {
    @State private var email = ""
    @State private var pin = ""
    @State private var pin2 = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let me = app.user
        let needsEmail = me?.needsEmail ?? true
        let needsPin = me?.needsPin ?? false
        let minPin = me?.isAdmin == true ? 6 : 4
        NavigationStack {
            Form {
                Section {
                    if needsEmail {
                        TextField("tu@correo.com", text: $email)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .keyboardType(.emailAddress).textContentType(.emailAddress)
                    }
                    if needsPin {
                        SecureField("PIN nuevo (\(minPin) números o más)", text: $pin).keyboardType(.numberPad).textContentType(.newPassword)
                        SecureField("Repite el PIN", text: $pin2).keyboardType(.numberPad).textContentType(.newPassword)
                    }
                } footer: {
                    Text(needsEmail
                         ? "Desde ahora se entra a TicoVibes con el correo y el PIN. Escríbelo una vez y queda guardado; también sirve para recuperar el PIN si se te olvida."
                         : "Desde ahora se entra a TicoVibes con el correo y el PIN.")
                }
                .listRowBackground(pal.panel)
                if let error { Text(error).foregroundStyle(.red).listRowBackground(pal.panel) }
                Button {
                    save(needsPin: needsPin, minPin: minPin)
                } label: {
                    if busy { ProgressView() } else { Text("Guardar").frame(maxWidth: .infinity) }
                }
                .disabled(busy || (needsEmail && email.trimmingCharacters(in: .whitespaces).isEmpty) || (needsPin && pin.isEmpty))
                .listRowBackground(pal.panel)
            }
            .scrollContentBackground(.hidden)
            .background(pal.bg)
            .navigationTitle(needsEmail ? "Pon tu correo" : "Ponle un PIN")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private func save(needsPin: Bool, minPin: Int) {
        error = nil
        if needsPin {
            guard pin.allSatisfy(\.isNumber), pin.count >= minPin else { error = "El PIN debe tener \(minPin) números o más"; return }
            guard pin == pin2 else { error = "Los PIN no coinciden"; return }
        }
        busy = true
        Task {
            defer { busy = false }
            do {
                let u = try await AppModel.shared.api.completeAccount(email: email.trimmingCharacters(in: .whitespaces), pin: pin)
                AppModel.shared.updateUser(u)
                AppModel.shared.needsCompletion = false
            } catch {
                self.error = (error as? ApiError)?.errorDescription ?? error.localizedDescription
            }
        }
    }
}

/// Amigos: nadie ve lo tuyo (playlists compartidas, lo que escuchas y lo que ves) a menos que sea tu amigo.
/// Se agrega con el correo; cuando la otra persona acepta, se ven los dos.
struct FriendsView: View {
    @State private var data = Api.Friends()
    @State private var email = ""
    @State private var message: String?
    @State private var busy = false
    @State private var confirmRemove: UserProfile?

    var body: some View {
        let pal = AppModel.shared.palette
        List {
            Section {
                TextField("Correo de tu amigo", text: $email)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.emailAddress)
                Button("Mandar solicitud") { run { try await AppModel.shared.api.addFriend(email: email.trimmingCharacters(in: .whitespaces)) } }
                    .disabled(busy || email.trimmingCharacters(in: .whitespaces).isEmpty)
                if let message { Text(message).font(.footnote).foregroundStyle(pal.muted) }
            } header: {
                Text("Agregar un amigo")
            } footer: {
                Text("Nadie ve lo tuyo (playlists compartidas, lo que escuchas y lo que ves) a menos que sea tu amigo. Cuando acepte, se ven los dos.")
            }
            .listRowBackground(pal.panel)

            if !data.incoming.isEmpty {
                Section("Te quieren agregar") {
                    ForEach(data.incoming) { r in
                        HStack(spacing: 12) {
                            if let u = r.user { Avatar(user: u, size: 40, circle: true); Text(u.name).foregroundStyle(pal.fg) }
                            Spacer()
                            Button("Aceptar") { run { try await AppModel.shared.api.acceptFriend(r.id) } }
                                .buttonStyle(.borderedProminent).tint(pal.accent)
                            Button("Rechazar") { run { try await AppModel.shared.api.dropFriendRequest(r.id) } }
                                .buttonStyle(.bordered)
                        }
                    }
                }
                .listRowBackground(pal.panel)
            }

            Section(data.friends.isEmpty ? "Tus amigos" : "Tus amigos (\(data.friends.count))") {
                if data.friends.isEmpty { Text("Todavía no tienes amigos en TicoVibes.").foregroundStyle(pal.muted) }
                ForEach(data.friends) { f in
                    HStack(spacing: 12) {
                        Avatar(user: f, size: 40, circle: true)
                        Text(f.name).foregroundStyle(pal.fg)
                    }
                    .swipeActions { Button("Quitar", role: .destructive) { confirmRemove = f } }
                    .contextMenu { Button("Quitar de mis amigos", role: .destructive) { confirmRemove = f } }
                }
            }
            .listRowBackground(pal.panel)

            if !data.outgoing.isEmpty {
                Section("Esperando respuesta") {
                    ForEach(data.outgoing) { r in
                        HStack {
                            Text(r.email ?? "").foregroundStyle(pal.fg)
                            Spacer()
                            Button("Cancelar") { run { try await AppModel.shared.api.dropFriendRequest(r.id) } }.buttonStyle(.bordered)
                        }
                    }
                }
                .listRowBackground(pal.panel)
            }
        }
        .scrollContentBackground(.hidden)
        .background(pal.bg)
        .navigationTitle("Amigos")
        .task { if let d = try? await AppModel.shared.api.friends() { data = d } }
        .refreshable { if let d = try? await AppModel.shared.api.friends() { data = d } }
        .confirmationDialog("¿Quitar a \(confirmRemove?.name ?? "") de tus amigos?", isPresented: Binding(get: { confirmRemove != nil }, set: { if !$0 { confirmRemove = nil } }),
                            titleVisibility: .visible) {
            Button("Quitar", role: .destructive) {
                if let f = confirmRemove { run { try await AppModel.shared.api.removeFriend(f.id) } }
            }
        } message: { Text("Ya no verán lo del otro.") }
    }

    private func run(_ action: @escaping () async throws -> Api.Friends) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let d = try await action()
                data = d
                message = d.message
                if d.message != nil { email = "" }
                // Las playlists compartidas cambian con los amigos.
                if let pls = try? await AppModel.shared.api.allPlaylists() { AppModel.shared.sharedPlaylists = pls.shared }
            } catch {
                message = (error as? ApiError)?.errorDescription ?? error.localizedDescription
            }
        }
    }
}
