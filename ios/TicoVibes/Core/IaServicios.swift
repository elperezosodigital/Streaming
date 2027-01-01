import AVFoundation
import Foundation
import Observation

/// Extras con inteligencia artificial (ideas 9 a 16): qué funciones están listas en el server, el locutor que
/// presenta las canciones y los tipos de las respuestas. Igual que Android (IaServicios.kt).
/// Si el administrador no configuró el proveedor de IA (o la voz, o el servicio de caras), los botones no salen.

struct IaFunciones: Decodable {
    var resumen: Bool? = nil
    var asistente: Bool? = nil
    var locutor: Bool? = nil
    var locutorActivo: Bool? = nil
    var caras: Bool? = nil
    var capitulos: Bool? = nil
    var fotos: Bool? = nil
    var fotosIa: Bool? = nil
}
struct IaCapitulo: Decodable, Hashable { let t: Double; let titulo: String }
struct IaVideoInfo: Decodable {
    var capitulos: [IaCapitulo]? = nil
    var resumen: Bool? = nil
    var caras: Bool? = nil
    var mejorada: Bool? = nil
}
struct IaResumen: Decodable { let texto: String; var hasta: String? = nil }
struct IaPersona: Decodable, Identifiable, Hashable { let id: String; let nombre: String; var personaje: String? = nil; var foto: String? = nil }
struct IaCaras: Decodable { let revisado: Bool; let personas: [IaPersona] }
struct IaMensaje: Identifiable, Hashable { let id = UUID(); let role: String; let content: String }
struct IaAccion: Decodable { let tipo: String; var ids: [String]? = nil; var id: String? = nil; var clase: String? = nil; var titulo: String? = nil }
struct IaFicha: Decodable, Identifiable, Hashable { let id: String; let tipo: String; let titulo: String; var sub: String? = nil }
struct IaChat: Decodable { var respuesta: String? = nil; var acciones: [IaAccion]? = nil; var fichas: [IaFicha]? = nil }
struct LocutorEstado: Decodable { let on: Bool; var listo: Bool? = nil }
struct LocutorClip: Decodable { let listo: Bool; var url: String? = nil; var texto: String? = nil }
struct LocutorClips: Decodable { let clips: [String: LocutorClip] }

struct FotosEstado: Decodable { let hay: Bool; var total: Int? = nil; var fotos: Int? = nil; var videos: Int? = nil; var ia: Bool? = nil }
struct Foto: Decodable, Identifiable, Hashable {
    let id: String
    let fecha: Double
    let tipo: String
    var album: String? = nil
    var albumNombre: String? = nil
    var duracion: Double? = nil
    var date: Date { Date(timeIntervalSince1970: fecha / 1000) }
    var isVideo: Bool { tipo == "video" }
}
struct FotosLista: Decodable { let fotos: [Foto]; let mas: Bool; let modo: String }
struct FotoAlbum: Decodable, Identifiable, Hashable { let id: String; let nombre: String; let n: Int; let portada: String; let hasta: Double }
struct FotoAlbumes: Decodable { let albumes: [FotoAlbum] }
struct FotoGrupo: Decodable, Identifiable { let anio: Int; let hace: Int; let fotos: [Foto]; var id: Int { anio } }
struct FotosDia: Decodable { let grupos: [FotoGrupo] }
struct FotoPersona: Decodable, Identifiable, Hashable { let id: String; let nombre: String; let n: Int; let portada: String }
struct FotoPersonas: Decodable { let personas: [FotoPersona] }

/// Lo que el server dice que esta persona puede usar (se pregunta al entrar y al volver a la app).
@MainActor
@Observable
final class IaExtras {
    static let shared = IaExtras()
    private(set) var f = IaFunciones()
    var showChat = false
    var showFotos = false
    /// Serie o película que abrió el asistente (se muestra su ficha).
    var abrirSerie: Show?
    var abrirPelicula: MediaItem?

    var resumen: Bool { f.resumen == true }
    var asistente: Bool { f.asistente == true }
    var locutorListo: Bool { f.locutor == true }
    var locutorActivo: Bool { f.locutor == true && f.locutorActivo == true }
    var fotos: Bool { f.fotos == true }

    func refresh() async {
        if let x = try? await AppModel.shared.api.iaFunciones() { f = x }
    }

    func setLocutor(_ on: Bool) async throws {
        let r = try await AppModel.shared.api.setLocutor(on)
        f.locutorActivo = r.on
    }

    /// Lo que pide el asistente: poner música o abrir una película o serie.
    func ejecutar(_ a: IaAccion) {
        let app = AppModel.shared
        if a.tipo == "musica" {
            app.withSongs(a.ids ?? []) { AudioPlayer.shared.play($0) }
        } else if a.tipo == "abrir", let id = a.id {
            abrir(id: id, clase: a.clase)
        }
    }

    func abrir(id: String, clase: String?) {
        let app = AppModel.shared
        if !app.library.unresolved([id]).isEmpty {
            Task {
                do { try await app.resolve([id], series: true) }
                catch is CancellationError { return }
                catch { app.errorMessage = error.localizedDescription; return }
                mostrar(id: id, clase: clase)
            }
        } else { mostrar(id: id, clase: clase) }
    }

    private func mostrar(id: String, clase: String?) {
        let app = AppModel.shared
        if clase == "serie" || app.library.show(id) != nil {
            if let s = app.library.show(id) { showChat = false; abrirSerie = s }
        } else if let it = app.library.item(id) {
            if it.isAudio { AudioPlayer.shared.play([it]) } else { showChat = false; abrirPelicula = it }
        }
    }
}

/// Locutor: una presentación corta (artista, un dato y la hora) que suena entre una canción y la otra.
/// El server la escribe y la convierte en voz de antemano, mientras suena la canción anterior.
@MainActor
final class Locutor {
    static let shared = Locutor()
    private var clips: [String: LocutorClip] = [:]
    private var usados: Set<String> = []
    private var pedidoEn: [String: Date] = [:]
    private let voz = AVPlayer()
    private var endObs: NSObjectProtocol?
    private var hablando: String?
    private var timeout: Task<Void, Never>?

    var activo: Bool { IaExtras.shared.locutorActivo }

    /// Pide (o pregunta si ya están) las presentaciones de las próximas canciones.
    func preparar(actual: MediaItem, siguientes: [MediaItem]) {
        guard activo, !siguientes.isEmpty else { return }
        let ids = siguientes.prefix(3).map(\.id)
        let key = actual.id + ":" + ids.joined(separator: ",")
        if let t = pedidoEn[key], Date().timeIntervalSince(t) < 15 { return }
        pedidoEn[key] = Date()
        Task {
            guard let r = try? await AppModel.shared.api.locutorClips(ids: ids, prev: actual.id) else { return }
            for (id, c) in r.clips { clips[id] = c }
        }
    }

    /// ¿Hay presentación lista para esta canción? (Entonces no se hace crossfade.)
    func tieneClip(_ id: String?) -> Bool {
        guard activo, let id, let c = clips[id] else { return false }
        return c.listo && c.url != nil && !usados.contains(id)
    }

    /// Al terminar una canción: si la siguiente tiene presentación, la dice y luego sigue (`luego`).
    /// Devuelve false si no hay nada que decir (y entonces se sigue de una vez).
    func hablar(antesDe next: MediaItem?, luego: @escaping () -> Void) -> Bool {
        guard let next, tieneClip(next.id), let path = clips[next.id]?.url else { return false }
        usados.insert(next.id)
        hablando = next.id
        let item = AVPlayerItem(url: AppModel.shared.api.url(path))
        if let endObs { NotificationCenter.default.removeObserver(endObs) }
        let terminar: () -> Void = { [weak self] in
            guard let self, self.hablando == next.id else { return }
            self.hablando = nil
            self.timeout?.cancel()
            luego()
        }
        endObs = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { _ in
            MainActor.assumeIsolated { terminar() }
        }
        voz.replaceCurrentItem(with: item)
        voz.play()
        timeout?.cancel()
        timeout = Task { try? await Task.sleep(for: .seconds(60)); if !Task.isCancelled { terminar() } }
        return true
    }

    /// La persona tocó otra cosa: el locutor se calla.
    func callar() {
        guard hablando != nil else { return }
        hablando = nil
        timeout?.cancel()
        voz.pause()
        voz.replaceCurrentItem(with: nil)
    }
}
