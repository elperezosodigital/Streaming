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
// Arranque acotado: lo que falta aquí no significa que no exista.
func homeJSON(movies: String = #"[{"id":"m1","kind":"video","title":"Uno","mtime":5}]"#, shows: String = #"[{"id":"s1","name":"Serie","mtime":9,"episodeCount":2,"seasonCount":1}]"#, extra: String = "") -> Data {
    Data("{\"movies\":\(movies),\"shows\":\(shows),\"albums\":[],\"artists\":[],\"genres\":[{\"name\":\"Drama\",\"count\":3}],\"leaving\":[],\"counts\":{\"movies\":900,\"shows\":40,\"music\":30000}\(extra),\"context\":{\"ffmpeg\":true}}".utf8)
}
func validHome(_ data: Data) throws -> Bool { try decoder.decode(NativeCatalogHome.self, from: data).isValid }
let home = try decoder.decode(NativeCatalogHome.self, from: homeJSON())
check(home.isValid, "bounded home is valid")
let bad1 = try validHome(homeJSON(movies: #"[{"id":"m1","kind":"video","title":"A"},{"id":"m1","kind":"video","title":"B"}]"#))
check(!bad1, "duplicated home rows rejected")
let bad2 = try validHome(homeJSON(movies: "[" + (0..<25).map { #"{"id":"m\#($0)","kind":"video","title":"A"}"# }.joined(separator: ",") + "]"))
check(!bad2, "oversized home rejected")
let bad3 = try validHome(homeJSON(movies: #"[{"id":"e1","kind":"video","title":"A","showId":"s1"}]"#))
check(!bad3, "episode is not a home movie")
check((try? decoder.decode(NativeCatalogHome.self, from: Data(#"{"items":[],"shows":[]}"#.utf8))) == nil, "full library is not a bounded home")
let memory = CatalogMemory(limit: 10, showLimit: 1)
let partial = Library(home: home, memory: memory)
check(partial.isPartial && partial.isLoaded && partial.hasMusic && partial.music.isEmpty, "partial library knows there is music elsewhere")
check(!lib.isPartial && lib.unresolved(["nope"]).isEmpty, "complete library never asks")
check(Library(response: LibraryResponse(scannedAt: nil, items: [], shows: [], ffmpeg: false, requestsPending: nil, optimized: nil, me: nil)).isLoaded == false, "empty complete library is not loaded")
check(partial.show("s1")?.isSummary == true && partial.show("s1")?.newest == 9, "show summary without episodes")
check(partial.unresolved(["m1", "s1", "x", "x", "y"]) == ["x", "y"], "asks only for unknown ids, once")
let versioned = try decode(#"{"id":"x","kind":"video","title":"X","versions":[{"id":"x"},{"id":"x4k"}]}"#)
memory.remember([versioned], requested: ["x4k", "y"])
check(partial.item("x4k")?.id == "x" && partial.item("x")?.id == "x", "secondary version resolves to its main title")
check(partial.unresolved(["x", "x4k", "y"]).isEmpty && partial.item("y") == nil, "missing id is not asked again")
let matched = matchCatalogDetails([versioned], requested: ["x4k"])
check(matched?["x4k"]?.id == "x", "details answer for a secondary version")
check(matchCatalogDetails([row], requested: ["other"]) == nil, "unrequested detail rejected")
let ep1 = try decode(#"{"id":"e1","kind":"video","title":"1","showId":"s1","season":1,"episode":1}"#)
let ep2 = try decode(#"{"id":"e2","kind":"video","title":"2","showId":"s1","season":1,"episode":2}"#)
memory.remember(show: Show(info: partial.show("s1")!.summary!, episodes: [ep1, ep2]))
check(partial.show("s1")?.isSummary == false && partial.show("s1")?.episodes.map(\.id) == ["e1", "e2"] && partial.item("e2") != nil, "loaded show knows the next episode")
memory.seed(local: [row])
check(partial.item("song1") != nil && partial.unresolved(["song1"]).isEmpty, "downloads resolve without network")
memory.remember(try (0..<30).map { try decode(#"{"id":"n\#($0)","kind":"audio","title":"N"}"#) })
check(memory.count <= 10 && partial.item("n29") != nil && partial.item("n0") == nil, "memory is bounded and keeps the newest")
check(partial.item("song1") != nil && partial.item("m1") != nil, "eviction never drops downloads or home")
print("\(passed) Swift catalog checks passed")
SWIFT
swiftc -module-cache-path "$TMP/modules" "$ROOT/ios/TicoVibes/Core/Models.swift" "$TMP/main.swift" -o "$TMP/catalog-tests"
"$TMP/catalog-tests"
