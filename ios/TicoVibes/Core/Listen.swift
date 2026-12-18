import Foundation
import Observation

// Podcasts y audiolibros: suenan en el mismo reproductor de música (MediaItem con kind "listen"), a la
// velocidad que elija cada usuario, y el servidor guarda dónde quedó cada episodio o libro (igual que la web
// y Android). El id dice qué es: «ep:<podcast>:<episodio>» o «bk:<libro>:<capítulo>».

struct AudioBook: Codable, Identifiable, Hashable {
    /// Capítulos adentro de un solo archivo (m4b): dónde empieza cada uno, en segundos.
    struct Chapter: Codable, Hashable { let start: Double; let title: String? }
    struct Track: Codable, Hashable { let n: Int; let title: String; let duration: Double?; let chapters: [Chapter]? }
    let id: String
    let title: String
    let author: String?
    let cover: Bool?
    let duration: Double?
    let tracks: [Track]
}

struct PodcastEpisode: Codable, Identifiable, Hashable {
    let id: String
    let title: String
    let date: Double?
    let duration: Double?
    let description: String?
    let image: String?
}

struct PodcastFeed: Codable, Identifiable, Hashable {
    let id: String
    let title: String
    let author: String?
    let description: String?
    let image: String?
    let episodes: [PodcastEpisode]
}

struct PodcastResult: Codable, Identifiable, Hashable {
    var id: String { feedUrl }
    let feedUrl: String
    let title: String
    let author: String?
    let image: String?
}

struct ListenProgress: Codable, Hashable {
    let pos: Double
    let dur: Double?
    let done: Bool?
    let track: Int?
}

extension MediaItem {
    /// Un episodio o un capítulo como elemento de la cola del reproductor de música.
    init(listenId: String, title: String, artist: String?, album: String, art: String?, duration: Double?) {
        id = listenId; kind = "listen"; category = nil; self.title = title; folder = nil; ext = nil
        needsTranscode = nil; mtime = nil; year = nil; plot = nil; self.duration = duration; showId = nil; showName = nil
        season = nil; episode = nil; self.artist = artist; albumArtist = nil; self.album = album; track = nil; disc = nil
        subtitles = nil; genres = nil; rating = nil; backdrop = art; width = nil; height = nil; hdr = nil
        audioCodec = nil; channels = nil; atmos = nil; size = nil; intro = nil; credits = nil; audioTracks = nil
        age = nil; trailerKey = nil; trailerExt = nil; cast = nil; director = nil
    }
    var isListen: Bool { kind == "listen" }
    /// Radio, podcast o audiolibro: no es una canción de la biblioteca (sin karaoke, crossfade ni descargas).
    var notSong: Bool { isRadio || isListen }
    private var listenParts: [String] { id.split(separator: ":").map(String.init) }
    /// Dónde lo da el servidor.
    var listenPath: String {
        let p = listenParts
        guard p.count == 3 else { return "/" }
        return p[0] == "ep" ? "/podcast/\(p[1])/\(p[2])" : "/audiolibro/\(p[1])/\(p[2])"
    }
    /// Clave del progreso: «e:<podcast>:<episodio>» o «b:<libro>».
    var listenKey: String {
        let p = listenParts
        guard p.count == 3 else { return "" }
        return p[0] == "ep" ? "e:\(p[1]):\(p[2])" : "b:\(p[1])"
    }
    var listenTrack: Int? { let p = listenParts; return p.count == 3 && p[0] == "bk" ? Int(p[2]) : nil }
}

@MainActor
@Observable
final class Listen {
    static let shared = Listen()
    static let speeds: [Double] = [0.75, 1, 1.25, 1.5, 1.75, 2]

    var speed: Double = 1
    var progress: [String: ListenProgress] = [:]
    /// Capítulos de cada pista de audiolibro que los trae (id del elemento → capítulos).
    @ObservationIgnored var chapters: [String: [AudioBook.Chapter]] = [:]
    @ObservationIgnored private var lastSave = Date.distantPast

    private struct State: Codable { let progress: [String: ListenProgress]; let speed: Double? }

    func load() async {
        guard let s: State = try? await AppModel.shared.api.listenState() else { return }
        progress = s.progress
        speed = s.speed ?? 1
    }

    func setSpeed(_ v: Double) {
        speed = v
        AudioPlayer.shared.applyListenSpeed()
        Task { try? await AppModel.shared.api.saveListen(["speed": v]) }
    }

    /// Desde dónde seguir: el episodio donde quedó; en un libro, solo si es el capítulo donde quedó.
    func resumePoint(_ item: MediaItem) -> Double {
        guard let p = progress[item.listenKey], p.done != true else { return 0 }
        if let t = item.listenTrack, (p.track ?? 0) != t { return 0 }
        return p.pos > 5 ? p.pos : 0
    }

    /// Lo llama el reproductor cada medio segundo (guarda cada 15 s) y al pausar o terminar.
    func tick(_ item: MediaItem, position: Double, duration: Double, force: Bool = false, done: Bool = false) {
        guard item.isListen, force || Date().timeIntervalSince(lastSave) > 15 else { return }
        lastSave = Date()
        let pos = done ? duration : position
        progress[item.listenKey] = ListenProgress(pos: pos, dur: duration, done: done || (duration > 60 && pos >= duration - 30), track: item.listenTrack)
        var body: [String: Any] = ["key": item.listenKey, "pos": pos, "dur": duration, "done": done]
        if let t = item.listenTrack { body["track"] = t }
        Task { try? await AppModel.shared.api.saveListen(body) }
    }

    // MARK: Elementos para el reproductor

    func episodeItem(_ e: PodcastEpisode, of f: PodcastFeed) -> MediaItem {
        MediaItem(listenId: "ep:\(f.id):\(e.id)", title: e.title, artist: f.author, album: f.title, art: e.image ?? f.image, duration: e.duration)
    }
    func bookItems(_ b: AudioBook) -> [MediaItem] {
        b.tracks.map { t in
            if let chs = t.chapters, chs.count > 1 { chapters["bk:\(b.id):\(t.n)"] = chs }
            return MediaItem(listenId: "bk:\(b.id):\(t.n)", title: t.title, artist: b.author, album: b.title,
                      art: b.cover == true ? "/api/audiolibros/\(b.id)/portada" : nil, duration: t.duration)
        }
    }
}
