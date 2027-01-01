import Intents
import Foundation
import UIKit

/// «Oye Siri, pon … en TicoVibes» en el HomePod. La extensión TicoIntents busca en el catálogo que se guarda
/// aquí (App Group) y la app pone la música: suena en el iPhone y el HomePod la toca por AirPlay.
@MainActor
enum HomePodSiri {
    /// Se guarda tras cargar la biblioteca: canciones, álbumes, artistas y playlists de esta persona.
    static func saveCatalog() async {
        let app = AppModel.shared
        let api = app.api
        do {
            let _: CatalogPage<MediaItem> = try await api.catalogPage("music", limit: 1)
            guard app.api.baseURL == api.baseURL, app.api.token == api.token else { return }
            SiriCatalog(entries: [], remote: true).save()
            if INPreferences.siriAuthorizationStatus() == .notDetermined { INPreferences.requestSiriAuthorization { _ in } }
            return
        } catch CatalogPageError.legacy {
            // Sólo el formato legado conocido conserva la copia anterior.
        } catch ApiError.notFound {
        } catch ApiError.server(400, _) {
        } catch { return }
        guard app.api.baseURL == api.baseURL, app.api.token == api.token else { return }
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
    static func play(_ intent: INPlayMediaIntent) async -> Bool {
        let app = AppModel.shared
        let lib = app.library
        let id = intent.mediaItems?.first?.identifier ?? "shuffle:all"
        let kind = String(id.prefix { $0 != ":" })
        let key = String(id.dropFirst(kind.count + 1))
        let shuffle = intent.playShuffled ?? false
        if let lookup = SiriCatalog.Lookup.from(id) { return await playRemote(lookup, shuffle: shuffle) }
        if kind == "shuffle", SiriCatalog.load()?.remote == true {
            let api = app.api
            struct Samples: Decodable { let rows: [MediaItem] }
            if let data = try? await api.raw("/api/library?view=sample"),
               let result = try? JSONDecoder().decode(Samples.self, from: data), result.rows.count <= 300,
               app.api.token == api.token, app.api.baseURL == api.baseURL, !result.rows.isEmpty {
                AudioPlayer.shared.play(result.rows.filter(\.isAudio), shuffle: true, endless: true)
                return true
            }
            return false
        }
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

    private static func playRemote(_ request: SiriCatalog.Lookup, shuffle: Bool) async -> Bool {
        let app = AppModel.shared
        let api = app.api
        guard !api.token.isEmpty else { return false }
        let mine = !app.mySongs.isEmpty
        var entries: [SiriCatalog.Entry] = []
        var songRows: [String: MediaItem] = [:]
        var groups: [String: MusicCatalogRow] = [:]
        var playlists: [String: Playlist] = [:]
        let allowed = Set(["artist", "album", "song", "playlist"])
        let kinds = request.kind.flatMap { allowed.contains($0) ? [$0] : nil } ?? ["artist", "album", "song", "playlist"]
        do {
            for kind in kinds {
                switch kind {
                case "artist", "album":
                    let p: CatalogPage<MusicCatalogRow> = try await api.catalogPage(kind == "artist" ? "artists" : "albums", limit: 20, q: request.term, mine: mine)
                    for row in p.rows {
                        groups[row.id] = row
                        entries.append(.init(kind: kind, id: row.id, name: row.label, artist: row.artist ?? row.label))
                    }
                case "song":
                    let p: CatalogPage<MediaItem> = try await api.catalogPage("music", limit: 20, q: request.term, mine: mine)
                    for row in p.rows where row.isAudio {
                        songRows[row.id] = row
                        entries.append(.init(kind: kind, id: row.id, name: row.title, artist: row.songArtist))
                    }
                case "playlist":
                    let all = try await api.allPlaylists()
                    for p in all.mine + all.shared {
                        playlists[p.id] = p
                        entries.append(.init(kind: kind, id: p.id, name: p.name, artist: p.ownerName ?? ""))
                    }
                default: break
                }
                try Task.checkCancellation()
                guard app.api.baseURL == api.baseURL, app.api.token == api.token else { return false }
            }
            let hits = SiriCatalog(entries: entries).search(request.term, kind: request.kind, artist: request.artist)
            guard let hit = hits.first else {
                if request.kind != nil {
                    return await playRemote(.init(term: request.term, kind: nil, artist: request.artist), shuffle: shuffle)
                }
                return false
            }
            let songs: [MediaItem]
            switch hit.kind {
            case "song": songs = songRows[hit.id].map { [$0] } ?? []
            case "artist", "album":
                guard groups[hit.id] != nil else { return false }
                songs = try await api.catalogTracks(hit.id, mine: mine)
            case "playlist":
                guard let playlist = playlists[hit.id] else { return false }
                var rows: [String: MediaItem] = [:]
                struct Batch: Decodable { let rows: [MediaItem] }
                let ids = Array(Set(playlist.songs))
                for start in stride(from: 0, to: ids.count, by: 60) {
                    let batch = ids[start..<min(start + 60, ids.count)].filter { $0.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil }
                    guard !batch.isEmpty else { continue }
                    let data = try await api.raw("/api/library?view=details&ids=" + batch.joined(separator: ","))
                    for row in try JSONDecoder().decode(Batch.self, from: data).rows where row.isAudio && batch.contains(row.id) { rows[row.id] = row }
                    try Task.checkCancellation()
                }
                songs = playlist.songs.compactMap { rows[$0] }
            default: return false
            }
            try Task.checkCancellation()
            guard app.api.baseURL == api.baseURL, app.api.token == api.token, !songs.isEmpty else { return false }
            AudioPlayer.shared.play(songs, shuffle: shuffle || hit.kind == "artist")
            return true
        } catch { return false }
    }
}

extension AppDelegate {
    /// Siri pidió música (desde el HomePod o el iPhone): la app la pone sin abrirse en pantalla.
    func application(_ application: UIApplication, handle intent: INIntent, completionHandler: @escaping (INIntentResponse) -> Void) {
        guard let play = intent as? INPlayMediaIntent else {
            completionHandler(INPlayMediaIntentResponse(code: .failure, userActivity: nil)); return
        }
        Task { @MainActor in
            let id = play.mediaItems?.first?.identifier ?? "shuffle:all"
            if !id.hasPrefix("lookup:"), SiriCatalog.load()?.remote != true, AppModel.shared.library.albums.isEmpty {
                await AppModel.shared.refresh()
            }
            let ok = await HomePodSiri.play(play)
            completionHandler(INPlayMediaIntentResponse(code: ok ? .success : .failure, userActivity: nil))
        }
    }
}
