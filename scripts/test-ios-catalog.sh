#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/main.swift" <<'SWIFT'
import Foundation

let decoder = JSONDecoder()
let encoder = JSONEncoder()
var passed = 0
func check(_ condition: @autoclosure () -> Bool, _ label: String) {
    guard condition() else { fatalError(label) }
    passed += 1
    print("OK: " + label)
}
func decode(_ json: String) throws -> MediaItem {
    try decoder.decode(MediaItem.self, from: Data(json.utf8))
}
let legacy = try decode(#"{"id":"song1","kind":"audio","title":"Canción","album":"Álbum","artist":"Artista"}"#)
check(legacy.catalogAlbum == nil && legacy.isAudio, "legacy media item")
let row = try decode(#"{"id":"song1","kind":"audio","title":"Canción","album":"Álbum","artist":"Artista","catalogAlbum":{"id":"album_1","kind":"album","title":"Álbum","artist":"Artista","coverId":"song1","trackCount":12,"atmos":true}}"#)
check(row.catalogAlbum?.id == "album_1" && row.catalogAlbum?.trackCount == 12, "authorized album summary")
check(row.catalogAlbum?.label == "Álbum" && row.catalogAlbum?.atmos == true, "album label and badge")
let encoded = try encoder.encode(row)
let decoded = try decoder.decode(MediaItem.self, from: encoded)
check(decoded == row, "round trip with optional album summary")
let invalid = try decode(#"{"id":"song1","kind":"audio","title":"Canción","catalogAlbum":{"id":"album_1"}}"#)
check(invalid.catalogAlbum == nil && invalid.id == "song1", "malformed optional group does not break media")
let response = LibraryResponse(scannedAt: nil, items: [row], shows: [], ffmpeg: false, requestsPending: nil, optimized: nil, me: nil)
let lib = Library(response: response)
check(lib.item("song1")?.id == row.id && lib.album(row.albumKey)?.tracks.count == 1, "legacy lookup and index unchanged")
let artist = try decoder.decode(MusicCatalogRow.self, from: Data(#"{"id":"artist_1","kind":"artist","name":"Artista","coverId":"song1","trackCount":12,"albumCount":3}"#.utf8))
check(artist.label == "Artista" && artist.albumCount == 3, "artist row compatibility")
let movie = try decoder.decode(CatalogVideoTitle.self, from: Data(#"{"id":"movie1","kind":"video","title":"Movie"}"#.utf8))
let show = try decoder.decode(CatalogVideoTitle.self, from: Data(#"{"id":"show1","name":"Serie","episodeCount":3,"seasonCount":1}"#.utf8))
check(movie.key == "m:movie1" && show.key == "s:show1", "mixed video titles preserve type")
let malformed = try? decoder.decode(CatalogVideoTitle.self, from: Data(#"{"id":"track1","kind":"audio","title":"Track"}"#.utf8))
check(malformed == nil, "audio cannot decode as movie")
let episode = try? decoder.decode(CatalogVideoTitle.self, from: Data(#"{"id":"episode1","kind":"video","showId":"show1"}"#.utf8))
check(episode == nil, "episode cannot decode as standalone movie")
let first = CatalogListWindow(count: 121, offset: 0, limit: 40)
check(first.range == 0..<40 && first.previous == nil && first.next == 40, "first CarPlay list page")
let middle = CatalogListWindow(count: 121, offset: 40, limit: 40)
check(middle.range == 40..<80 && middle.previous == 0 && middle.next == 80, "middle page uses absolute queue indexes")
let last = CatalogListWindow(count: 121, offset: 120, limit: 40)
check(last.range == 120..<121 && last.previous == 80 && last.next == nil, "last page includes the final song")
let empty = CatalogListWindow(count: 0, offset: Int.max, limit: 40)
check(empty.range.isEmpty && empty.previous == nil && empty.next == nil, "empty and stale offset safe")
print("\(passed)/14 Swift catalog checks passed")
SWIFT
swiftc -module-cache-path "$TMP/modules" "$ROOT/ios/TicoVibes/Core/Models.swift" "$TMP/main.swift" -o "$TMP/catalog-tests"
"$TMP/catalog-tests"
