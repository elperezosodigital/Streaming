import AVKit
import SwiftUI

/// Pantallas de los extras con IA: resumen sin adelantar nada, locutor en el perfil, asistente para conversar y
/// fotos familiares. Igual que Android (ui/IaServiciosUi.kt).

// MARK: - ¿Qué ha pasado hasta aquí?

struct IaResumenSheet: View {
    let id: String
    /// Segundo del video; nil = serie (hasta el último episodio que vio).
    let t: Double?
    let titulo: String
    @Environment(\.dismiss) private var dismiss
    @State private var texto: String?
    @State private var hasta: String?
    @State private var error: String?

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(titulo).font(.headline).foregroundStyle(pal.fg)
                    if let texto {
                        Text(texto).foregroundStyle(pal.fg).fixedSize(horizontal: false, vertical: true)
                        Text("Sin adelantar nada: solo con lo que has visto\(hasta.map { " (hasta \($0))" } ?? "").")
                            .font(.caption).foregroundStyle(pal.muted)
                    } else if let error {
                        Text(error).foregroundStyle(pal.accent)
                    } else {
                        HStack(spacing: 10) { ProgressView(); Text("Pensando… (en el mini PC puede tardar un minuto)").foregroundStyle(pal.muted) }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .ticoScreen()
            .navigationTitle("¿Qué ha pasado?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { dismiss() } } }
            .task {
                do {
                    let r = try await AppModel.shared.api.iaResumen(id: id, t: t)
                    texto = r.texto; hasta = r.hasta
                } catch { self.error = error.localizedDescription }
            }
        }
    }
}

/// Botón en la ficha de una serie que ya empezó a ver.
struct IaResumenButton: View {
    let show: Show
    @State private var open = false
    var body: some View {
        let app = AppModel.shared
        let visto = show.episodes.contains { app.isWatched($0.id) || app.position(of: $0.id) > 60 }
        if IaExtras.shared.resumen && visto {
            Button { open = true } label: { Label("¿Qué ha pasado?", systemImage: "text.bubble") }
                .buttonStyle(TicoButtonStyle(palette: app.palette, filled: false))
                .sheet(isPresented: $open) { IaResumenSheet(id: show.id, t: nil, titulo: show.name) }
        }
    }
}

// MARK: - Locutor (perfil)

struct LocutorSection: View {
    @State private var msg: String?
    var body: some View {
        let pal = AppModel.shared.palette
        let ia = IaExtras.shared
        Section {
            Toggle("Que un locutor presente las canciones", isOn: Binding(get: { ia.locutorActivo }, set: { on in
                Task { do { try await ia.setLocutor(on) } catch { msg = error.localizedDescription } }
            }))
            .tint(pal.accent).foregroundStyle(pal.fg)
            .disabled(!ia.locutorListo)
            if let msg { Text(msg).font(.caption).foregroundStyle(pal.muted) }
        } header: {
            Text("Locutor de radio")
        } footer: {
            Text(ia.locutorListo
                 ? "Dice el artista, un dato curioso y la hora, como en la radio. Se prepara antes, mientras suena la canción anterior."
                 : "Todavía no está disponible: el administrador tiene que configurar el proveedor de IA y la voz en la web (⚙ Bibliotecas → Extras con IA).")
        }
        .task { await ia.refresh() }
    }
}

// MARK: - Asistente

/// Botón de arriba que abre el asistente (solo si el administrador lo configuró).
struct IaChatButton: View {
    var body: some View {
        if IaExtras.shared.asistente {
            Button { IaExtras.shared.showChat = true } label: { Image(systemName: "bubble.left.and.bubble.right") }
                .accessibilityLabel("Asistente")
        }
    }
}

struct IaChatView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var mensajes: [IaMensaje] = []
    @State private var fichas: [IaFicha] = []
    @State private var texto = ""
    @State private var pensando = false
    @State private var error: String?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        NavigationStack {
            VStack(spacing: 0) {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 10) {
                            if mensajes.isEmpty {
                                Text(app.away ? "Puedo buscar y poner música. Por ejemplo: «pon algo como Coldplay»."
                                     : "Puedo buscar en la biblioteca, recomendar, poner música y abrir películas o series. Por ejemplo: «¿qué vemos esta noche?» o «pon algo como Coldplay».")
                                    .foregroundStyle(pal.muted)
                            }
                            ForEach(mensajes) { m in
                                let yo = m.role == "user"
                                Text(m.content)
                                    .padding(.horizontal, 12).padding(.vertical, 8)
                                    .foregroundStyle(yo ? pal.onAccent : pal.fg)
                                    .background(yo ? pal.accent : pal.panel, in: RoundedRectangle(cornerRadius: 6))
                                    .frame(maxWidth: .infinity, alignment: yo ? .trailing : .leading)
                            }
                            ForEach(fichas) { f in
                                Button { IaExtras.shared.abrir(id: f.id, clase: f.tipo) } label: {
                                    HStack(spacing: 10) {
                                        ServerImage(url: app.api.artURL(f.id), title: f.titulo)
                                            .frame(width: 40, height: 60).clipShape(RoundedRectangle(cornerRadius: 3))
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(f.titulo).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg)
                                            Text([["pelicula": "Película", "serie": "Serie", "cancion": "Canción"][f.tipo], f.sub].compactMap { $0 }.joined(separator: " · "))
                                                .font(.caption).foregroundStyle(pal.muted)
                                        }
                                        Spacer()
                                    }
                                    .padding(6)
                                    .background(pal.panel, in: RoundedRectangle(cornerRadius: 4))
                                }
                                .buttonStyle(.plain)
                            }
                            if pensando { HStack { ProgressView(); Text("Pensando…").foregroundStyle(pal.muted) } }
                            if let error { Text(error).foregroundStyle(pal.accent) }
                            Color.clear.frame(height: 1).id("fin")
                        }
                        .padding()
                    }
                    .onChange(of: mensajes.count) { _, _ in withAnimation { proxy.scrollTo("fin") } }
                }
                HStack(spacing: 8) {
                    TextField("Escriba aquí…", text: $texto)
                        .textFieldStyle(.roundedBorder)
                        .submitLabel(.send)
                        .onSubmit { enviar() }
                    Button("Enviar") { enviar() }
                        .buttonStyle(TicoButtonStyle(palette: pal))
                        .frame(width: 110)
                        .disabled(pensando || texto.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                .padding()
            }
            .ticoScreen()
            .navigationTitle("Asistente")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Empezar de nuevo") { mensajes = []; fichas = []; error = nil } }
                ToolbarItem(placement: .confirmationAction) { Button("Listo") { dismiss() } }
            }
        }
    }

    private func enviar() {
        let t = texto.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, !pensando else { return }
        texto = ""
        error = nil
        mensajes.append(IaMensaje(role: "user", content: t))
        pensando = true
        Task {
            defer { pensando = false }
            do {
                let r = try await AppModel.shared.api.iaAsistente(mensajes)
                mensajes.append(IaMensaje(role: "assistant", content: r.respuesta ?? "Listo."))
                fichas = r.fichas ?? []
                for a in r.acciones ?? [] { IaExtras.shared.ejecutar(a) }
            } catch {
                mensajes.removeLast()
                self.error = error.localizedDescription
            }
        }
    }
}

// MARK: - Fotos familiares

struct FotosView: View {
    enum Vista: String, CaseIterable { case tiempo = "Línea de tiempo", albumes = "Álbumes", dia = "Un día como hoy", personas = "Personas" }
    @Environment(\.dismiss) private var dismiss
    @State private var vista: Vista = .tiempo
    @State private var estado: FotosEstado?
    @State private var q = ""
    @State private var buscado = ""

    var body: some View {
        let pal = AppModel.shared.palette
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let e = estado, !e.hay {
                        Text("Todavía no hay fotos. En la web, ⚙ Bibliotecas, el administrador agrega una biblioteca de tipo «Fotos familiares» con la carpeta de las fotos y videos de la casa.")
                            .foregroundStyle(pal.muted)
                    } else if let e = estado {
                        tabs(e)
                        Text("\(e.fotos ?? 0) fotos y \(e.videos ?? 0) videos.").font(.caption).foregroundStyle(pal.muted)
                        switch vista {
                        case .tiempo:
                            TextField(e.ia == true ? "Buscar: playa, cumpleaños, perro, 2019…" : "Buscar por carpeta, mes o año…", text: $q)
                                .textFieldStyle(.roundedBorder)
                                .submitLabel(.search)
                                .onSubmit { buscado = q.trimmingCharacters(in: .whitespaces) }
                                .onChange(of: q) { _, v in if v.isEmpty { buscado = "" } }
                            if buscado.isEmpty { FotosDiaView(corto: true) }
                            FotosTimeline(fuente: .todas(q: buscado)).id(buscado)
                        case .albumes: FotoAlbumesView()
                        case .dia: FotosDiaView(corto: false)
                        case .personas: FotoPersonasView()
                        }
                    } else {
                        ProgressView()
                    }
                }
                .padding()
            }
            .ticoScreen()
            .navigationTitle("Fotos")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { dismiss() } } }
            .navigationDestination(for: FotoAlbum.self) { a in
                ScrollView { FotosTimeline(fuente: .album(a.id)).padding() }.ticoScreen().navigationTitle(a.nombre)
            }
            .navigationDestination(for: FotoPersona.self) { p in
                ScrollView { FotosTimeline(fuente: .persona(p.id)).padding() }.ticoScreen().navigationTitle(p.nombre.isEmpty ? "Sin nombre" : p.nombre)
            }
            .task { estado = try? await AppModel.shared.api.fotosEstado() }
        }
    }

    // Pestañas de texto con raya debajo (sin forma de pastilla), como en TV.
    private func tabs(_ e: FotosEstado) -> some View {
        let pal = AppModel.shared.palette
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 20) {
                ForEach(Vista.allCases.filter { $0 != .personas || e.ia == true }, id: \.self) { v in
                    Button { vista = v } label: {
                        VStack(spacing: 6) {
                            Text(v.rawValue).font(.headline).foregroundStyle(v == vista ? pal.fg : pal.muted)
                            Rectangle().fill(v == vista ? pal.accent : .clear).frame(height: 2)
                        }
                        .fixedSize()
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

enum FotosFuente: Equatable { case todas(q: String), album(String), persona(String) }

/// Fotos agrupadas por mes, con «Ver más».
struct FotosTimeline: View {
    let fuente: FotosFuente
    @State private var fotos: [Foto] = []
    @State private var mas = false
    @State private var modo = "fecha"
    @State private var cargando = false
    @State private var abierta: Int?

    var body: some View {
        let pal = AppModel.shared.palette
        LazyVStack(alignment: .leading, spacing: 8) {
            if modo == "ia" { Text("Búsqueda con IA: las fotos que más se parecen a lo que escribió.").font(.caption).foregroundStyle(pal.muted) }
            if fotos.isEmpty && !cargando { Text("No hay fotos aquí.").foregroundStyle(pal.muted) }
            ForEach(grupos(), id: \.0) { titulo, lista in
                if !titulo.isEmpty { Text(titulo).font(.headline).foregroundStyle(pal.fg).padding(.top, 8) }
                FotoGrid(fotos: lista) { f in abierta = fotos.firstIndex(of: f) }
            }
            if mas && modo != "ia" {
                Button("Ver más") { Task { await cargar(antes: fotos.last?.fecha) } }
                    .buttonStyle(TicoButtonStyle(palette: pal, filled: false))
                    .disabled(cargando)
            }
        }
        .task { if fotos.isEmpty { await cargar(antes: nil) } }
        .fullScreenCover(isPresented: Binding(get: { abierta != nil }, set: { if !$0 { abierta = nil } })) {
            FotoVisor(fotos: fotos, index: abierta ?? 0)
        }
    }

    private func grupos() -> [(String, [Foto])] {
        if modo == "ia" { return [("", fotos)] }
        let f = DateFormatter()
        f.locale = Locale(identifier: "es_CR")
        f.dateFormat = "MMMM 'de' yyyy"
        var out: [(String, [Foto])] = []
        for x in fotos {
            let k = f.string(from: x.date).capitalized(with: Locale(identifier: "es_CR"))
            if out.last?.0 == k { out[out.count - 1].1.append(x) } else { out.append((k, [x])) }
        }
        return out
    }

    private func cargar(antes: Double?) async {
        cargando = true
        defer { cargando = false }
        let api = AppModel.shared.api
        let r: FotosLista?
        switch fuente {
        case let .todas(q): r = try? await api.fotos(q: q, antes: antes)
        case let .album(id): r = try? await api.fotos(album: id, antes: antes)
        case let .persona(id): r = try? await api.fotos(persona: id, antes: antes)
        }
        guard let r else { return }
        fotos += r.fotos
        mas = r.mas
        modo = r.modo
    }
}

struct FotoGrid: View {
    let fotos: [Foto]
    let abrir: (Foto) -> Void
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 3)], spacing: 3) {
            ForEach(fotos) { f in
                Button { abrir(f) } label: {
                    Color.clear.aspectRatio(1, contentMode: .fit)
                        .overlay { ServerImage(url: AppModel.shared.api.fotoURL(f.id, mini: true), title: "", icon: "photo") }
                        .clipShape(RoundedRectangle(cornerRadius: 3))
                        .overlay(alignment: .bottomTrailing) {
                            if f.isVideo {
                                Text("▶ \(f.duracion.map(formatTime) ?? "")").font(.caption2).foregroundStyle(.white)
                                    .padding(.horizontal, 4).background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 3)).padding(3)
                            }
                        }
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct FotosDiaView: View {
    let corto: Bool
    @State private var grupos: [FotoGrupo]?
    @State private var abierta: (lista: [Foto], i: Int)?

    var body: some View {
        let pal = AppModel.shared.palette
        VStack(alignment: .leading, spacing: 8) {
            if let grupos {
                if grupos.isEmpty {
                    if !corto { Text("No hay fotos de un día como hoy en años anteriores.").foregroundStyle(pal.muted) }
                } else {
                    Text("Un día como hoy").font(.title3.weight(.bold)).foregroundStyle(pal.fg)
                    ForEach(grupos) { g in
                        let lista = corto ? Array(g.fotos.prefix(12)) : g.fotos
                        Text("Hace \(g.hace == 1 ? "un año" : "\(g.hace) años") (\(String(g.anio)))").font(.headline).foregroundStyle(pal.fg)
                        FotoGrid(fotos: lista) { f in abierta = (lista, lista.firstIndex(of: f) ?? 0) }
                    }
                }
            }
        }
        .task { grupos = (try? await AppModel.shared.api.fotosDia()) ?? [] }
        .fullScreenCover(isPresented: Binding(get: { abierta != nil }, set: { if !$0 { abierta = nil } })) {
            if let a = abierta { FotoVisor(fotos: a.lista, index: a.i) }
        }
    }
}

struct FotoAlbumesView: View {
    @State private var albumes: [FotoAlbum] = []
    var body: some View {
        let pal = AppModel.shared.palette
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 14) {
            ForEach(albumes) { a in
                NavigationLink(value: a) {
                    VStack(alignment: .leading, spacing: 4) {
                        Color.clear.aspectRatio(1, contentMode: .fit)
                            .overlay { ServerImage(url: AppModel.shared.api.fotoURL(a.portada, mini: true), title: a.nombre, icon: "photo") }
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                        Text(a.nombre).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(1)
                        Text("\(a.n) · \(String(Calendar.current.component(.year, from: Date(timeIntervalSince1970: a.hasta / 1000))))")
                            .font(.caption).foregroundStyle(pal.muted)
                    }
                }
                .buttonStyle(.plain)
            }
        }
        .task { albumes = (try? await AppModel.shared.api.fotoAlbumes()) ?? [] }
    }
}

struct FotoPersonasView: View {
    @State private var personas: [FotoPersona]?
    @State private var nombrando: FotoPersona?
    @State private var nombre = ""

    var body: some View {
        let pal = AppModel.shared.palette
        VStack(alignment: .leading) {
            if let personas, personas.isEmpty {
                Text("Todavía no se han agrupado caras. Se hace de noche, con el servicio de fotos con IA.").foregroundStyle(pal.muted)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 12)], spacing: 14) {
                ForEach(personas ?? []) { p in
                    VStack(spacing: 4) {
                        NavigationLink(value: p) {
                            Color.clear.aspectRatio(1, contentMode: .fit)
                                .overlay { ServerImage(url: AppModel.shared.api.fotoURL(p.portada, mini: true), title: p.nombre, icon: "person") }
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                        Text(p.nombre.isEmpty ? "Sin nombre" : p.nombre).font(.subheadline.weight(.semibold)).foregroundStyle(pal.fg).lineLimit(1)
                        Button("Ponerle nombre") { nombre = p.nombre; nombrando = p }.font(.caption).foregroundStyle(pal.accent)
                    }
                }
            }
        }
        .task { personas = (try? await AppModel.shared.api.fotoPersonas()) ?? [] }
        .alert("¿Quién es?", isPresented: Binding(get: { nombrando != nil }, set: { if !$0 { nombrando = nil } })) {
            TextField("Nombre", text: $nombre)
            Button("Guardar") {
                guard let p = nombrando else { return }
                Task {
                    if let x = try? await AppModel.shared.api.nombrarPersona(p.id, nombre: nombre),
                       let i = personas?.firstIndex(where: { $0.id == x.id }) { personas?[i] = x }
                }
            }
            Button("Cancelar", role: .cancel) {}
        }
    }
}

/// Una foto (o video de la casa) a pantalla completa; se pasa a la siguiente deslizando.
struct FotoVisor: View {
    let fotos: [Foto]
    @State var index: Int
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            TabView(selection: $index) {
                ForEach(Array(fotos.enumerated()), id: \.offset) { i, f in
                    Group {
                        if f.isVideo {
                            if i == index { VideoPlayer(player: AVPlayer(url: AppModel.shared.api.fotoURL(f.id))) } else { Color.black }
                        } else {
                            ServerImage(url: AppModel.shared.api.fotoURL(f.id), title: "", icon: "photo", contentMode: .fit)
                        }
                    }
                    .tag(i)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            VStack(alignment: .trailing) {
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.title3.weight(.semibold)).foregroundStyle(.white).frame(width: 44, height: 44)
                }
                .accessibilityLabel("Cerrar")
                Spacer()
                if fotos.indices.contains(index) {
                    let f = fotos[index]
                    Text([f.date.formatted(.dateTime.weekday(.wide).day().month(.wide).year().locale(Locale(identifier: "es_CR"))), f.albumNombre]
                        .compactMap { $0 }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(.white.opacity(0.85))
                        .frame(maxWidth: .infinity).padding()
                }
            }
        }
    }
}
