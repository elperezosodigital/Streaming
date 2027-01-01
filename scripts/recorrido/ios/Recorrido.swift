import XCTest

/// Toca la app de verdad en el simulador contra scripts/recorrido/servidor.js. La corre scripts/recorrido/ios.sh,
/// que además revisa en el servidor que nunca se haya pedido la biblioteca completa.
@MainActor
final class Recorrido: XCTestCase {
    private let env = ProcessInfo.processInfo.environment
    private lazy var app = XCUIApplication(bundleIdentifier: env["BID"] ?? "cr.ticovibes.app")
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUp() async throws { continueAfterFailure = false }

    // MARK: Ayudas

    /// Los ajustes de la app vienen de UserDefaults: así abre con la sesión puesta, sin código especial en la app.
    private func open(server: String? = nil, connected: Bool = true, token: String? = nil) {
        app.launchArguments = ["-AppleLanguages", "(es)", "-AppleLocale", "es_CR", "-server", server ?? env["SERVER"] ?? "",
                               "-connected", connected ? "1" : "0", "-token", token ?? env["TOKEN"] ?? "", "-user", env["USER_HEX"] ?? ""]
        app.launch()
    }

    private func any(_ text: String, exact: Bool = false) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: exact ? "label == %@" : "label CONTAINS[c] %@", text)).firstMatch
    }

    private func closeAlerts() {
        for name in ["No permitir", "Don’t Allow", "Ahora no", "Not Now"] where springboard.buttons[name].firstMatch.exists { springboard.buttons[name].firstMatch.tap() }
        if app.buttons["Ahora no"].exists { app.buttons["Ahora no"].tap() }
    }

    @discardableResult
    private func see(_ text: String, exact: Bool = false, _ seconds: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let e = any(text, exact: exact)
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if e.exists { return e }
            closeAlerts()
            Thread.sleep(forTimeInterval: 0.3)
        }
        shot("falla")
        print("PANTALLA\n" + app.debugDescription.prefix(6000))
        XCTFail("No apareció «\(text)»", file: file, line: line)
        return e
    }

    private func touch(_ text: String, exact: Bool = false, file: StaticString = #filePath, line: UInt = #line) {
        let e = see(text, exact: exact, file: file, line: line)
        for _ in 0..<6 where !e.isHittable { app.swipeUp(velocity: .slow) }
        closeAlerts()
        e.tap()
    }

    private func back() { app.navigationBars.buttons.element(boundBy: 0).tap(); Thread.sleep(forTimeInterval: 0.6) }

    private func shot(_ name: String) {
        guard let dir = env["SHOTS"] else { return }
        try? XCUIScreen.main.screenshot().image.jpegData(compressionQuality: 0.6)?.write(to: URL(fileURLWithPath: "\(dir)/\(name).jpg"))
    }

    private func tab(_ name: String) {
        let b = app.tabBars.buttons[name]
        if b.waitForExistence(timeout: 15) { b.tap() } else { touch(name, exact: true) }
    }

    // MARK: Recorrido

    func test1Musica() {
        open()
        see("Artistas", exact: true); shot("musica")
        touch("Playlists", exact: true); touch("Lista de prueba"); see("Tema 7"); shot("playlist"); back(); back()
        touch("Artistas", exact: true); touch("Artista 7"); see("Album 7"); shot("artista"); back(); back()
        touch("Álbumes", exact: true); touch("Album 7"); see("10 canciones"); see("Tema 7-1"); shot("album")
        touch("Reproducir", exact: true)
        // La canción suena: el mini reproductor la muestra y el botón pasa a pausa.
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'pausa' OR label CONTAINS[c] 'pause'")).firstMatch.waitForExistence(timeout: 15), "No empezó a sonar")
        shot("sonando"); back(); back()
        touch("Canciones", exact: true); see("Tema 7-"); shot("canciones"); back()
        XCTAssertEqual(app.state, .runningForeground)
    }

    func test2TV() {
        open()
        tab("TV")
        see("Pelicula"); shot("tv")
        touch("Películas", exact: true); see("Pelicula")
        app.swipeUp(); app.swipeUp(); shot("peliculas")
        app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast)
        touch("Series", exact: true); see("Serie")
        // El afiche de la portada: el nombre escrito encima no abre.
        let show = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Serie '")).firstMatch
        XCTAssertTrue(show.waitForExistence(timeout: 20)); show.tap(); see("20 episodios"); shot("serie")
        XCTAssertEqual(app.state, .runningForeground)
    }

    func test3VerPelicula() {
        open()
        tab("TV"); see("Pelicula")
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10)); field.tap(); field.typeText("Pelicula 1234")
        // Solo está en el servidor: no viene en la portada.
        touch("Pelicula 1234, "); see("Reproducir"); shot("pelicula")
        // El botón ancho de la ficha: el ▶ de la canción, en la barra de abajo, se llama igual.
        let plays = app.buttons.matching(NSPredicate(format: "label == 'Reproducir'")).allElementsBoundByIndex
        guard let play = plays.max(by: { $0.frame.width < $1.frame.width }), play.frame.width > 100 else { return XCTFail("No está el botón de la película") }
        play.tap()
        Thread.sleep(forTimeInterval: 14); shot("video")
        XCTAssertEqual(app.state, .runningForeground)
    }

    func test4BuscarMusica() {
        open()
        see("Artistas", exact: true)
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10)); field.tap(); field.typeText("Tema 1100-3")
        see("Tema 1100-3, "); shot("buscar")
        XCTAssertEqual(app.state, .runningForeground)
    }

    /// Como la primera vez: dirección, nombre y PIN.
    func test5Entrar() {
        open(server: "", connected: false, token: "")
        let address = app.textFields.firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 20)); address.tap(); address.typeText(env["SERVER"] ?? "")
        touch("Conectar", exact: true)
        see("Iniciar sesión")
        let name = app.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 10)); name.tap(); name.typeText("Recorrido")
        let pin = app.secureTextFields.firstMatch
        pin.tap(); pin.typeText("246810")
        touch("Entrar", exact: true)
        see("Artistas", exact: true); shot("entrar")
    }

    func test0SesionVencida() {
        open(token: "vencido")
        see("Iniciar sesión"); shot("sesion-vencida")
    }

    /// El servidor está apagado (lo apaga ios.sh): se ve la última portada y la app no se cae.
    func test6SinServidor() {
        open()
        see("Artistas", exact: true, 40); shot("sin-servidor")
        touch("Artistas", exact: true); Thread.sleep(forTimeInterval: 4)
        XCTAssertEqual(app.state, .runningForeground)
    }

    // MARK: Medida

    /// Desde que se toca el ícono hasta que se ve la lista de Música, que depende de la biblioteca.
    func testArranque() {
        let start = Date()
        open()
        let list = app.staticTexts["Artistas"].firstMatch
        var alerts = Date()
        while !list.exists, Date().timeIntervalSince(start) < 60 {
            // El permiso de avisos sale en cada instalación nueva y tapa la app.
            if Date().timeIntervalSince(alerts) > 2 { closeAlerts(); alerts = Date() }
        }
        let ms = Int(Date().timeIntervalSince(start) * 1000)
        if !list.exists { shot("arranque-falla"); print("PANTALLA\n" + app.debugDescription.prefix(6000)) }
        XCTAssertTrue(list.exists)
        Thread.sleep(forTimeInterval: 6)
        try? String(ms).write(toFile: env["MEDIDA"] ?? "/tmp/medida", atomically: true, encoding: .utf8)
    }
}
