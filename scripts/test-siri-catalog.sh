#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/main.swift" <<'SWIFT'
import Foundation
let request = SiriCatalog.Lookup(term: "Bééle", kind: "artist", artist: nil)
let id = request.identifier!
precondition(SiriCatalog.Lookup.from(id)?.term == "Bééle")
precondition(SiriCatalog.Lookup.from("lookup:!!") == nil)
precondition(SiriCatalog.Lookup.from(SiriCatalog.Lookup(term: String(repeating: "a", count: 161), kind: nil, artist: nil).identifier!) == nil)
let legacy = try JSONDecoder().decode(SiriCatalog.self, from: Data("{\"entries\":[]}".utf8))
precondition(legacy.remote == nil)
let catalog = SiriCatalog(entries: [
    .init(kind: "song", id: "one", name: "Bééle", artist: ""),
    .init(kind: "artist", id: "two", name: "Bééle", artist: "")
], remote: true)
precondition(catalog.search("beele").first?.id == "two")
print("5/5 comprobaciones de contrato Siri")
SWIFT
swiftc -module-cache-path "$tmp/cache" ios/SiriShared/SiriCatalog.swift "$tmp/main.swift" -o "$tmp/check"
"$tmp/check"
