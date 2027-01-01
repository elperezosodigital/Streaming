import Foundation
import UIKit
import WidgetKit

/// Lo último que se escuchó en este aparato (álbumes, playlists, emisoras, libros y podcasts) y las
/// playlists favoritas, para el widget «Seguir escuchando». La fila de cada uno se guarda aquí,
/// así que al tocar el cuadrito del widget vuelve a sonar aunque la app esté cerrada.
@MainActor
enum Recientes {
    struct Entry: Codable {
        var tile: WidgetTile
        var items: [MediaItem]
    }

    static let limit = 8
    private static var entries: [Entry] = load()

    private static var fileURL: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("recientes.json")
    }

    private static func load() -> [Entry] {
        guard let data = try? Data(contentsOf: fileURL),
              let list = try? JSONDecoder().decode([Entry].self, from: data) else { return [] }
        return list
    }

    private static func persist() {
        if let data = try? JSONEncoder().encode(entries) { try? data.write(to: fileURL, options: .atomic) }
        SharedState.saveTiles("recientes", entries.map(\.tile))
        WidgetCenter.shared.reloadTimelines(ofKind: "TicoSeguir")
    }

    /// Se llama cada vez que se pone a sonar algo. Solo cuenta si es un álbum, una playlist, una
    /// emisora, un libro o un podcast (no un Aleatorio de toda la biblioteca ni una mezcla).
    static func record(_ items: [MediaItem]) {
        guard let first = items.first, let tile = tile(for: items, first: first) else { return }
        let kept = Array(items.prefix(400))
        entries.removeAll { $0.tile.id == tile.id }
        entries.insert(Entry(tile: tile, items: kept), at: 0)
        if entries.count > limit {
            for old in entries[limit...] { if let url = SharedState.tileImageURL(old.tile.id) { try? FileManager.default.removeItem(at: url) } }
            entries.removeLast(entries.count - limit)
        }
        persist()
        saveImage(id: tile.id, from: artURL(first))
    }

    private static func tile(for items: [MediaItem], first: MediaItem) -> WidgetTile? {
        let app = AppModel.shared
        if first.isRadio {
            return WidgetTile(id: "r:" + first.id, title: first.title, subtitle: "Radio", icon: "dot.radiowaves.left.and.right",
                              link: "", hasImage: false).linked()
        }
        if first.isListen, items.allSatisfy(\.isListen) {
            let book = first.id.hasPrefix("bk:")
            let key = first.id.split(separator: ":").dropFirst().first.map(String.init) ?? first.id
            return WidgetTile(id: (book ? "b:" : "e:") + (book ? key : first.id), title: book ? first.albumName : first.title,
                              subtitle: book ? (first.artist ?? "Audiolibro") : first.albumName,
                              icon: book ? "book.fill" : "mic.fill", link: "", hasImage: false).linked()
        }
        let ids = items.map(\.id)
        if let p = (app.playlists + app.sharedPlaylists).first(where: { !$0.songs.isEmpty && $0.songs == ids }) {
            return WidgetTile(id: "p:" + p.id, title: p.name, subtitle: "Playlist", icon: "music.note.list",
                              link: "", hasImage: false).linked()
        }
        let album = first.albumName
        if items.count > 1, items.allSatisfy({ $0.albumName == album && !$0.notSong }) {
            return WidgetTile(id: "a:" + album + "|" + first.songArtist, title: album, subtitle: first.albumArtist ?? first.songArtist,
                              icon: "square.stack.fill", link: "", hasImage: false).linked()
        }
        return nil
    }

    /// Las primeras playlists propias, para la fila «Tus playlists» del widget grande.
    static func publishFavorites() {
        let app = AppModel.shared
        let pls = Array(app.playlists.filter { !$0.songs.isEmpty }.prefix(4))
        let tiles = pls.map { p in
            WidgetTile(id: "f:" + p.id, title: p.name, subtitle: "\(p.songs.count) canciones", icon: "music.note.list",
                       link: "ticovibes://tocar?playlist=" + (p.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? p.id),
                       hasImage: false)
        }
        guard tiles != SharedState.tiles("favoritas").map({ var t = $0; t.hasImage = false; return t }) else { return }
        SharedState.saveTiles("favoritas", tiles)
        WidgetCenter.shared.reloadTimelines(ofKind: "TicoSeguir")
        for p in pls { if let song = p.songs.first { saveImage(id: "f:" + p.id, from: app.api.artURL(song)) } }
    }

    /// ticovibes://tocar?r=<id> (algo reciente) o ticovibes://tocar?playlist=<id> (favorita).
    static func play(_ url: URL) {
        Task {
            // Recién abierta, la app tarda un momento en cargar la biblioteca y las playlists.
            for _ in 0..<40 where AppModel.shared.phase != .ready || !AppModel.shared.library.isLoaded {
                try? await Task.sleep(for: .milliseconds(250))
            }
            await playNow(url)
        }
    }

    private static func playNow(_ url: URL) async {
        let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let app = AppModel.shared
        if let r = q.first(where: { $0.name == "r" })?.value, let e = entries.first(where: { $0.tile.id == r }) {
            // Si es una playlist, se arma con lo que tiene hoy (pudo cambiar desde la última vez).
            if r.hasPrefix("p:"), let p = (app.playlists + app.sharedPlaylists).first(where: { "p:" + $0.id == r }) {
                let songs = (try? await app.resolvedSongs(p.songs)) ?? []
                if !songs.isEmpty { AudioPlayer.shared.play(songs); app.showNowPlaying = true; return }
            }
            AudioPlayer.shared.play(e.items)
            app.showNowPlaying = true
        } else if let id = q.first(where: { $0.name == "playlist" })?.value,
                  let p = (app.playlists + app.sharedPlaylists).first(where: { $0.id == id }) {
            let songs = (try? await app.resolvedSongs(p.songs)) ?? []
            guard !songs.isEmpty else { return }
            AudioPlayer.shared.play(songs)
            app.showNowPlaying = true
        }
    }

    private static func artURL(_ item: MediaItem) -> URL? {
        let api = AppModel.shared.api
        return item.isRadio ? api.radioLogoURL(item) : item.isListen ? api.listenArtURL(item) : api.artURL(item.id)
    }

    private static func saveImage(id: String, from url: URL?) {
        guard let url, let dest = SharedState.tileImageURL(id) else { return }
        Task {
            guard let data = try? await URLSession.shared.data(from: url).0, let img = UIImage(data: data),
                  let jpg = img.preparingThumbnail(of: CGSize(width: 240, height: 240))?.jpegData(compressionQuality: 0.8) else { return }
            try? jpg.write(to: dest, options: .atomic)
            markImage(id)
        }
    }

    private static func markImage(_ id: String) {
        for key in ["recientes", "favoritas"] {
            var list = SharedState.tiles(key)
            guard let i = list.firstIndex(where: { $0.id == id }), !list[i].hasImage else { continue }
            list[i].hasImage = true
            SharedState.saveTiles(key, list)
            if key == "recientes", let j = entries.firstIndex(where: { $0.tile.id == id }) { entries[j].tile.hasImage = true }
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "TicoSeguir")
    }
}

private extension WidgetTile {
    func linked() -> WidgetTile {
        var t = self
        t.link = "ticovibes://tocar?r=" + (id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id)
        return t
    }
}
