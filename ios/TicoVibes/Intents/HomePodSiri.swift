import Intents
import UIKit

/// «Oye Siri, pon … en TicoVibes» en el HomePod. La extensión TicoIntents busca en el catálogo que se guarda
/// aquí (App Group) y la app pone la música: suena en el iPhone y el HomePod la toca por AirPlay.
@MainActor
enum HomePodSiri {
    /// Se guarda tras cargar la biblioteca: canciones, álbumes, artistas y playlists de esta persona.
    static func saveCatalog() {
        let app = AppModel.shared
        let lib = app.myLibrary.albums.isEmpty ? app.library : app.myLibrary
        var entries: [SiriCatalog.Entry] = []
        var artists = Set<String>()
        for a in lib.albums {
            entries.append(.init(kind: "album", id: a.id, name: a.title, artist: a.artist))
            if artists.insert(a.artist).inserted { entries.append(.init(kind: "artist", id: a.artist, name: a.artist, artist: a.artist)) }
            for t in a.tracks where t.isAudio { entries.append(.init(kind: "song", id: t.id, name: t.title, artist: t.songArtist)) }
        }
        for p in app.playlists + app.sharedPlaylists { entries.append(.init(kind: "playlist", id: p.id, name: p.name, artist: p.ownerName ?? "")) }
        SiriCatalog(entries: entries).save()
        if INPreferences.siriAuthorizationStatus() == .notDetermined { INPreferences.requestSiriAuthorization { _ in } }
    }

    /// Pone lo que pidió Siri (id «tipo:id» de la extensión).
    static func play(_ intent: INPlayMediaIntent) -> Bool {
        let app = AppModel.shared
        let lib = app.library
        let id = intent.mediaItems?.first?.identifier ?? "shuffle:all"
        let kind = String(id.prefix { $0 != ":" })
        let key = String(id.dropFirst(kind.count + 1))
        let shuffle = intent.playShuffled ?? false
        var songs: [MediaItem] = []
        switch kind {
        case "song": songs = lib.item(key).map { [$0] } ?? []
        case "album": songs = lib.album(key)?.tracks ?? []
        case "artist": songs = lib.albums.filter { $0.artist == key }.flatMap(\.tracks)
        case "playlist": songs = (app.playlists + app.sharedPlaylists).first { $0.id == key }.map(app.songs(of:)) ?? []
        default: songs = (app.myLibrary.albums.isEmpty ? lib : app.myLibrary).albums.flatMap(\.tracks)
        }
        songs = songs.filter(\.isAudio)
        guard !songs.isEmpty else { return false }
        AudioPlayer.shared.play(songs, shuffle: shuffle || kind == "artist" || kind == "shuffle", endless: kind == "shuffle")
        return true
    }
}

extension AppDelegate {
    /// Siri pidió música (desde el HomePod o el iPhone): la app la pone sin abrirse en pantalla.
    func application(_ application: UIApplication, handle intent: INIntent, completionHandler: @escaping (INIntentResponse) -> Void) {
        guard let play = intent as? INPlayMediaIntent else {
            completionHandler(INPlayMediaIntentResponse(code: .failure, userActivity: nil)); return
        }
        Task { @MainActor in
            if AppModel.shared.library.albums.isEmpty { await AppModel.shared.refresh() }
            let ok = HomePodSiri.play(play)
            completionHandler(INPlayMediaIntentResponse(code: ok ? .success : .failure, userActivity: nil))
        }
    }
}
