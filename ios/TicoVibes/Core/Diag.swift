import Foundation
import UIKit

/// Registro de fallas de la app (igual que Diag.kt de Android): guarda las últimas líneas, sobre todo por qué se
/// cortó la música. Se ve en Perfil → «Registro de fallas» y se puede mandar al servidor, donde el administrador
/// lo lee en ⚙ → «Registro de fallas de las apps».
@MainActor
enum Diag {
    private static let max = 400
    private static let file = URL.applicationSupportDirectory.appending(path: "registro.txt")
    private static var lines: [String] = {
        ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n").suffix(max).map(String.init)
    }()
    private static let clock: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "MM-dd HH:mm:ss"
        return f
    }()

    static func log(_ tag: String, _ msg: String) {
        lines.append("\(clock.string(from: Date())) [\(tag)] \(msg.replacingOccurrences(of: "\n", with: " ").prefix(500))")
        if lines.count > max { lines.removeFirst(lines.count - max) }
        save()
    }

    static var text: String { lines.joined(separator: "\n") }

    static func clear() { lines = []; save() }

    private static func save() {
        try? FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
        try? text.write(to: file, atomically: true, encoding: .utf8)
    }

    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?" }
    static var build: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?" }
    static var header: String { "TicoVibes \(version) (\(build)) · \(UIDevice.current.model) · iOS \(UIDevice.current.systemVersion)" }
}
