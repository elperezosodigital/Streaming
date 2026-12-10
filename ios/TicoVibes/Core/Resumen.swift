import Foundation

/// Lo que devuelve /api/me/resumen: el año de música de un usuario.
struct Resumen: Codable {
    struct Song: Codable, Hashable { let id: String; let title: String; let artist: String; let plays: Int; let minutes: Int }
    struct Group: Codable, Hashable { let name: String; let plays: Int; let minutes: Int; let songs: Int; let cover: String?; let artist: String? }
    struct Genre: Codable, Hashable { let name: String; let minutes: Int; let share: Int }
    struct Time: Codable { let part: String; let hour: Int }
    struct Day: Codable { let date: String; let minutes: Int }
    struct First: Codable { let id: String; let title: String; let artist: String; let at: Double }
    struct Style: Codable { let id: String; let name: String; let text: String }
    struct Station: Codable { let id: String; let name: String; let times: Int }
    struct Video: Codable {
        struct Show: Codable { let name: String; let episodes: Int; let showId: String }
        let movies: Int; let episodes: Int; let topShow: Show?
    }
    struct House: Codable { let people: Int; let listenedMoreThan: Int; let topFan: Bool }

    let year: Int
    let complete: Bool
    let minutes: Int
    let plays: Int
    let songs: Int
    let artists: Int
    let albums: Int
    let topSongs: [Song]
    let topArtists: [Group]
    let topAlbums: [Group]
    let topGenres: [Genre]
    let months: [Int]
    let favoriteTime: Time?
    let bestDay: Day?
    let streak: Int
    let firstSong: First?
    let style: Style?
    let station: Station?
    let video: Video?
    let house: House?
    let years: [Int]
}
