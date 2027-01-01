#!/usr/bin/env bash
# El catálogo del Apple Watch sin reloj: sesión, índice liviano, páginas y descargas.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/main.swift" <<'SWIFT'
import Foundation

var passed = 0
func check(_ condition: @autoclosure () throws -> Bool, _ label: String) {
    guard (try? condition()) == true else { print("FALLA: " + label); exit(1) }
    passed += 1
    print("OK: " + label)
}
func fails(_ body: () throws -> Void) -> Bool { do { try body(); return false } catch { return true } }
func bytes(_ s: String) -> Data { Data(s.utf8) }
func song(_ id: String) -> WSong { WSong(id: id, t: "T" + id, a: "A", d: 10, q: nil, o: nil) }
let d = JSONDecoder()

// Formatos
let old = try d.decode(WCatalog.self, from: bytes(#"{"lists":[{"id":"pl:1","name":"Uno","sub":"","songs":[{"id":"a","t":"A","a":"B","d":3,"q":"stereo=1"}]}],"albums":[],"scope":"s1"}"#))
check(!old.isLight && old.lists[0].songs.count == 1 && old.lists[0].ids.isEmpty, "catálogo de la versión anterior")
let light = try d.decode(WCatalog.self, from: bytes(#"{"v":2,"lists":[{"id":"mix:1","name":"Mix","sub":"","ids":["a","b"]}],"albums":[],"scope":"s1"}"#))
check(light.isLight && light.lists[0].ids == ["a", "b"] && light.lists[0].songs.isEmpty, "índice liviano sin canciones")

// Sesión: contexto y archivo en cualquier orden
var s = WatchSession(scope: nil)
check(!s.receive(light, data: bytes("x")) && s.catalog == nil, "catálogo antes que la sesión: espera sin mostrarse")
check(s.change(to: "s1") == bytes("x") && s.catalog != nil, "al llegar su sesión se muestra y se guarda")
check(s.change(to: "s1") == nil && s.catalog != nil, "el mismo contexto repetido no borra nada")
check(s.change(to: nil) == nil && s.catalog == nil, "sesión cerrada (token vacío): no queda nada a la vista")
check(!s.restore(light), "sin sesión no se restaura la copia guardada")
var t = WatchSession(scope: "s1")
_ = t.receive(light, data: bytes("x"))
check(t.change(to: "s2") == nil && t.catalog == nil, "cambio de perfil: fuera el catálogo del anterior")
check(!t.receive(light, data: bytes("x")) && t.catalog == nil, "catálogo tardío del perfil anterior no se muestra")
check(t.change(to: "s3") == nil && t.catalog == nil, "ni tampoco al pasar a un tercer perfil")
var noScope = light; noScope.scope = nil
check(!t.receive(noScope, data: bytes("x")), "catálogo sin huella se descarta")
var r = WatchSession(scope: "s1")
check(r.restore(light) && !r.restore(light), "copia guardada con la misma huella")
var wrong = WatchSession(scope: "s2")
check(!wrong.restore(light) && wrong.catalog == nil, "copia guardada de otra persona no se muestra")

// Descargas
var ix = WatchDownloadIndex()
check(ix.add([song("a"), song("b")], scope: "s1") && !ix.add([song("a")], scope: "s1"), "anota lo descargado una sola vez")
check(ix.visible(scope: "s1", have: ["a", "b"]).map(\.id) == ["a", "b"], "lo descargado se ve sin catálogo ni internet")
check(ix.visible(scope: "s2", have: ["a", "b"]).isEmpty && ix.visible(scope: nil, have: ["a"]).isEmpty, "otra persona no lo ve")
_ = ix.add([song("b")], scope: "s2")
check(ix.visible(scope: "s2", have: ["a", "b"]).map(\.id) == ["b"] && ix.visible(scope: "s1", have: ["a", "b"]).count == 2, "compartida por dos perfiles sin repetir el archivo")
check(ix.visible(scope: "s1", have: ["b"]).map(\.id) == ["b"], "solo cuenta si el archivo existe")
check(ix.unknown(["a", "z"]) == ["z"], "archivo viejo sin nombre se puede identificar")
ix = try d.decode(WatchDownloadIndex.self, from: JSONEncoder().encode(ix))
ix.remove(["a"])
check(ix.visible(scope: "s1", have: ["a", "b"]).map(\.id) == ["b"], "quitar una no toca las demás")

// Respuestas del servidor
func tracks(_ ids: [String], offset: Int, total: Int, next: String, snap: String = "S") -> Data {
    bytes("{\"rows\":[\(ids.map { "{\"id\":\"\($0)\",\"kind\":\"audio\",\"title\":\"\($0)\",\"ext\":\"mp3\"}" }.joined(separator: ","))],\"page\":{\"limit\":2,\"offset\":\(offset),\"total\":\(total),\"snapshot\":\"\(snap)\",\"nextOffset\":\(next)}}")
}
typealias P = WatchPage<WatchTrack>
let first = try P.read(tracks(["a", "b"], offset: 0, total: 3, next: "2"), offset: 0, limit: 2, snapshot: nil)
check(first.rows.count == 2 && first.page.nextOffset == 2, "primera página")
check(try P.read(tracks(["c"], offset: 2, total: 3, next: "null"), offset: 2, limit: 2, snapshot: "S").page.nextOffset == nil, "última página")
check(fails { _ = try P.read(tracks(["c"], offset: 2, total: 3, next: "null", snap: "Z"), offset: 2, limit: 2, snapshot: "S") }, "no mezcla instantáneas")
check(fails { _ = try P.read(tracks(["a", "a"], offset: 0, total: 2, next: "null"), offset: 0, limit: 2, snapshot: nil) }, "rechaza repetidas")
check(fails { _ = try P.read(tracks([], offset: 0, total: 3, next: "0"), offset: 0, limit: 2, snapshot: nil) }, "página vacía no deja un ciclo sin fin")
check(fails { _ = try P.read(bytes(#"{"items":[]}"#), offset: 0, limit: 2, snapshot: nil) }, "la biblioteca entera no es una página")
let rows = bytes(#"{"rows":[{"id":"b","kind":"audio","title":"B","artist":"X","ext":"flac"},{"id":"a","kind":"audio","title":"A","albumArtist":"Y","ext":"m4a","audioCodec":"aac"},{"id":"v","kind":"video","title":"V"}]}"#)
let details = try WatchDetails.read(rows, requested: ["a", "falta", "b", "v"])
check(details.map(\.id) == ["a", "b"], "conserva el orden, salta lo que falta y nunca trae video")
check(details[0].o == "m4a" && details[1].o == nil && details[0].a == "Y", "AAC directo; FLAC con copia estéreo")
check(fails { _ = try WatchDetails.read(rows, requested: ["a", "b", "c"]) }, "rechaza filas que no se pidieron")
check(WatchDetails.batches((0..<125).map(String.init)).map(\.count) == [60, 60, 5], "lotes de 60")
print("\(passed) pruebas del catálogo del reloj")
SWIFT
swiftc -module-cache-path "$TMP/modules" "$ROOT/ios/TicoWatch/WatchCatalog.swift" "$TMP/main.swift" -o "$TMP/watch-tests"
"$TMP/watch-tests"
