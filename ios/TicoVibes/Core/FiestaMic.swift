import AVFoundation
import Foundation
import Network
import UIKit
import os

// El celular como micrófono de la fiesta (igual que en Android: FiestaMic.kt; los paquetes están explicados en FiestaAudio.kt).
// La voz va directa a la tele por el Wi-Fi, en pedacitos de 10 ms. Si la tele no contesta (es la página web, o el iPhone está
// en otra red), va por el servidor, con más retraso.
// Con audífonos en este iPhone suena la «guía»: la música adelantada justo lo que tarda la voz en salir por el parlante.
// Quien canta siguiéndola sale a tiempo con la música, aunque el parlante sea Bluetooth.

@MainActor
@Observable
final class FiestaMic {
    enum Link { case connecting, direct, server }
    static let shared = FiestaMic()

    private(set) var on = false
    var error: String?
    private(set) var link = Link.connecting
    /// Cuánto después de cantar sale la voz por el parlante (ms). -1 = la tele todavía no lo sabe.
    private(set) var lagMs = -1
    /// El retraso se midió de verdad con este parlante (si no, es un cálculo).
    private(set) var measured = false
    private(set) var measuring = false
    private(set) var measureFailed = false
    private(set) var headphones = false
    var guideOn = UserDefaults.standard.object(forKey: "fiestaGuia") as? Bool ?? true {
        didSet { UserDefaults.standard.set(guideOn, forKey: "fiestaGuia") }
    }
    /// Ajuste a mano de la guía (ms): + = la guía va más adelantada.
    var fine = UserDefaults.standard.integer(forKey: "fiestaAjuste") {
        didSet { UserDefaults.standard.set(fine, forKey: "fiestaAjuste") }
    }

    @ObservationIgnored private var starting = false
    @ObservationIgnored private var engine: AVAudioEngine?
    @ObservationIgnored private var capture: VoiceCapture?
    @ObservationIgnored private var udp: VoiceLink?
    @ObservationIgnored private var guide: VoiceGuide?
    @ObservationIgnored private var code: String?
    @ObservationIgnored private var key: String?
    @ObservationIgnored private var tasks: [Task<Void, Never>] = []
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    func start(_ code: String) async {
        guard !on, !starting else { return }
        starting = true
        defer { starting = false }
        error = nil
        guard await AVAudioApplication.requestRecordPermission() else { error = "Dele permiso al micrófono en Ajustes → TicoVibes."; return }
        let api = AppModel.shared.api
        let state: FiestaState
        do { state = try await api.fiestaMic(code, on: true) } catch { self.error = error.localizedDescription; return }
        self.code = code
        key = state.micKey
        link = .connecting; lagMs = -1; measured = false; measuring = false; measureFailed = false
        AudioPlayer.shared.pause() // lo que sonaba en este iPhone se metería en el micrófono
        do {
            let session = AVAudioSession.sharedInstance()
            // Con audífonos Bluetooth la música va por ellos y la voz entra por el micrófono del iPhone (el de ellos atrasa mucho).
            try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothA2DP])
            try? session.setPreferredSampleRate(48000)
            try? session.setPreferredIOBufferDuration(0.005)
            try session.setActive(true)
            if let k = state.micKey.flatMap(VoicePacket.key), let d = state.direct, !d.hosts.isEmpty {
                udp = VoiceLink(hosts: d.hosts, port: d.port, key: k)
            }
            let (chunks, feed) = AsyncStream.makeStream(of: Data.self, bufferingPolicy: .bufferingNewest(6))
            let capture = VoiceCapture(link: udp, upload: { feed.yield($0) })
            self.capture = capture
            try startEngine(capture)
            tasks.append(Task { for await c in chunks { try? await api.fiestaMicChunk(code, c) } }) // en orden, uno por uno
            on = true
            guide = VoiceGuide()
            UIApplication.shared.isIdleTimerDisabled = true // cantando no se apaga la pantalla
        } catch {
            self.error = "No se pudo usar el micrófono: \(error.localizedDescription)"
            finish()
            return
        }
        udp?.start()
        let began = Date()
        tasks.append(Task { [weak self] in
            while !Task.isCancelled {
                self?.tick(began)
                try? await Task.sleep(for: .milliseconds(200))
            }
        })
        // «Sigo cantando», para que nadie le quite el micrófono. Si ya lo tomó otra persona, se apaga.
        tasks.append(Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(6))
                guard !Task.isCancelled, let self, let k = self.key else { return }
                do { try await api.fiestaMic(code, on: true, key: k) } catch {
                    if !Task.isCancelled, error.localizedDescription.contains("micrófono") { self.stop(); self.error = error.localizedDescription; return }
                }
            }
        })
        let nc = NotificationCenter.default
        // Se conectaron o quitaron audífonos: el micrófono cambia de formato y hay que abrirlo otra vez.
        observers.append(nc.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { [weak self] n in
            let from = n.object as? AVAudioEngine
            MainActor.assumeIsolated { if let self, let e = self.engine, from === e { self.reopen() } }
        })
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
            let began = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
            MainActor.assumeIsolated { if began { self?.stop() } } // entró una llamada
        })
        observers.append(nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.stop() }
        })
    }

    private func startEngine(_ capture: VoiceCapture) throws {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw ApiError.server(0, "el micrófono no abrió") }
        try capture.prepare(rate: format.sampleRate, inputLatency: AVAudioSession.sharedInstance().inputLatency)
        // AVAudioSinkNode entrega cada vuelta del micrófono (~5 ms). Un «tap» normal junta ~100 ms: eso solo ya se notaba.
        let sink = Self.sink(capture)
        engine.attach(sink)
        engine.connect(input, to: sink, format: format)
        engine.prepare()
        try engine.start()
        self.engine = engine
    }

    /// Fuera del hilo principal: iOS llama esto desde el hilo del audio.
    nonisolated private static func sink(_ capture: VoiceCapture) -> AVAudioSinkNode {
        AVAudioSinkNode { time, frames, buffers in
            capture.write(buffers, frames: Int(frames), hostTime: time.pointee.mHostTime)
            return noErr
        }
    }

    private func reopen() {
        guard let capture else { return }
        engine?.stop(); engine = nil
        do { try startEngine(capture) } catch {
            stop()
            self.error = "Se cortó el micrófono: \(error.localizedDescription)"
        }
    }

    private func tick(_ began: Date) {
        guard on else { return }
        let direct = udp?.alive ?? false
        link = direct ? .direct : Date().timeIntervalSince(began) > 3 ? .server : .connecting
        headphones = AVAudioSession.sharedInstance().currentRoute.outputs.contains {
            [.headphones, .bluetoothA2DP, .bluetoothLE, .usbAudio].contains($0.portType)
        }
        let st = udp?.status
        if let st {
            lagMs = st.lagMs
            measured = st.has(VoicePacket.measured); measuring = st.has(VoicePacket.measuring); measureFailed = st.has(VoicePacket.failed)
        }
        guide?.sync(headphones && guideOn && direct && !measuring ? st : nil, fine: fine)
    }

    /// Le pide a la tele que mida el retraso con unos tonos (el iPhone tiene que oír el parlante).
    func measure() { udp?.order(1) }

    func stop() {
        guard on else { return }
        finish()
    }

    private func finish() {
        on = false
        tasks.forEach { $0.cancel() }; tasks = []
        observers.forEach { NotificationCenter.default.removeObserver($0) }; observers = []
        engine?.stop(); engine = nil
        capture?.stop(); capture = nil
        udp?.stop(); udp = nil
        guide?.stop(); guide = nil
        UIApplication.shared.isIdleTimerDisabled = false
        let session = AVAudioSession.sharedInstance()
        try? session.setPreferredIOBufferDuration(0.02)
        AudioPlayer.configureSession()
        if let code { let k = key; Task { try? await AppModel.shared.api.fiestaMic(code, on: false, key: k) } }
        code = nil; key = nil
    }
}

// MARK: Paquetes

/// Mismo formato que FiestaNet (FiestaAudio.kt): si cambia en uno, cambia en los dos.
enum VoicePacket {
    static let frame = 240 // 10 ms a 24 kHz
    static let head = 12
    static let voice: UInt8 = 1, statusType: UInt8 = 2, clock: UInt8 = 3, order: UInt8 = 4
    static let playing = 1, instrumental = 2, measured = 4, measuring = 8, clockOk = 16, failed = 32

    struct Status: Sendable {
        let tvAt: Int64, phoneAt: Int64, guideUs: Int64
        let flags: Int, lagMs: Int
        let song: String?
        func has(_ f: Int) -> Bool { flags & f != 0 }
    }

    /// El reloj del aparato en µs, el mismo del audio.
    static func now() -> Int64 { Int64(AVAudioTime.seconds(forHostTime: mach_absolute_time()) * 1_000_000) }

    static func key(_ hex: String) -> Data? {
        let c = Array(hex.utf8)
        guard c.count == 16 else { return nil }
        var d = Data()
        for i in stride(from: 0, to: 16, by: 2) {
            guard let b = UInt8(String(decoding: c[i..<i + 2], as: UTF8.self), radix: 16) else { return nil }
            d.append(b)
        }
        return d
    }

    static func header(_ type: UInt8, _ key: Data) -> Data {
        var d = Data([UInt8(ascii: "T"), UInt8(ascii: "V"), type, 1])
        d.append(key)
        return d
    }
    static func put<T: FixedWidthInteger>(_ v: T, _ d: inout Data) { withUnsafeBytes(of: v.bigEndian) { d.append(contentsOf: $0) } }

    static func readStatus(_ data: Data, key: Data) -> Status? {
        let b = [UInt8](data)
        guard b.count >= head + 43, b[0] == UInt8(ascii: "T"), b[1] == UInt8(ascii: "V"), b[2] == statusType, b[3] == 1,
              b[4..<12].elementsEqual(key) else { return nil }
        func int(_ at: Int, _ n: Int) -> UInt64 { b[at..<at + n].reduce(0) { $0 << 8 | UInt64($1) } }
        let id = b[39..<55]
        return Status(tvAt: Int64(bitPattern: int(12, 8)), phoneAt: Int64(bitPattern: int(20, 8)), guideUs: Int64(bitPattern: int(28, 8)),
                      flags: Int(b[36]), lagMs: Int(Int16(bitPattern: UInt16(int(37, 2)))),
                      song: id.first == 0 ? nil : String(decoding: id, as: UTF8.self))
    }
}

// MARK: La voz directa (UDP)

/// Manda la voz a la tele y recibe su estado. Prueba las direcciones que dio la tele y se queda con la que conteste.
final class VoiceLink: @unchecked Sendable {
    private struct Shared { var status: VoicePacket.Status?; var heardAt: Int64 = 0; var best: Int? }
    private let shared = OSAllocatedUnfairLock(initialState: Shared())
    private let queue = DispatchQueue(label: "fiesta.red", qos: .userInteractive)
    private let connections: [NWConnection]
    private let key: Data

    init(hosts: [String], port: Int, key: Data) {
        self.key = key
        let p = NWParameters.udp
        p.serviceClass = .interactiveVoice // prioridad de voz en el Wi-Fi
        p.prohibitedInterfaceTypes = [.cellular]
        connections = hosts.prefix(4).compactMap { h in
            NWEndpoint.Port(rawValue: UInt16(clamping: port)).map { NWConnection(host: NWEndpoint.Host(h), port: $0, using: p) }
        }
    }

    var status: VoicePacket.Status? { shared.withLock { $0.status } }
    var alive: Bool { shared.withLock { $0.heardAt != 0 && VoicePacket.now() - $0.heardAt < 2_000_000 } }

    func start() {
        for (i, c) in connections.enumerated() {
            c.start(queue: queue)
            receive(c, i)
        }
    }
    func stop() { connections.forEach { $0.cancel() } }

    private func receive(_ c: NWConnection, _ i: Int) {
        c.receiveMessage { [weak self] data, _, _, error in
            guard let self else { return }
            let at = VoicePacket.now()
            if let data, let s = VoicePacket.readStatus(data, key: self.key) {
                self.shared.withLock { $0.status = s; $0.heardAt = at; $0.best = i }
                var d = VoicePacket.header(VoicePacket.clock, self.key)
                VoicePacket.put(s.tvAt, &d); VoicePacket.put(at, &d); VoicePacket.put(VoicePacket.now(), &d)
                c.send(content: d, completion: .idempotent)
            }
            if let error {
                if case .posix(let code) = error, code == .ECANCELED { return }
                // La tele todavía no está escuchando: se sigue intentando sin gastar batería.
                if c.state == .cancelled { return }
                self.queue.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.receive(c, i) }
                return
            }
            self.receive(c, i)
        }
    }

    func send(_ d: Data) {
        let best = shared.withLock { $0.best }
        if let best { connections[best].send(content: d, completion: .idempotent) } else { connections.forEach { $0.send(content: d, completion: .idempotent) } }
    }
    func order(_ n: UInt8) { var d = VoicePacket.header(VoicePacket.order, key); d.append(n); send(d) }
    func voice(seq: Int32, at: Int64, current: [Int16], before: [Int16]) {
        var d = VoicePacket.header(VoicePacket.voice, key)
        d.reserveCapacity(24 + VoicePacket.frame * 4)
        VoicePacket.put(seq, &d); VoicePacket.put(at, &d)
        for v in current { VoicePacket.put(v, &d) }
        for v in before { VoicePacket.put(v, &d) }
        send(d)
    }
}

// MARK: El micrófono

/// El hilo del audio solo copia las muestras; otro hilo las baja a 24 kHz y las manda.
final class VoiceCapture: @unchecked Sendable {
    private struct Ring { var data = [Float](repeating: 0, count: 16384); var write = 0; var read = 0; var endAt: Int64 = 0; var generation = 0 }
    private let ring = OSAllocatedUnfairLock(initialState: Ring())
    private let ready = DispatchSemaphore(value: 0)
    private let format = OSAllocatedUnfairLock(initialState: (rate: 48000.0, latency: 0.0))
    private let live = OSAllocatedUnfairLock(initialState: true)
    private let link: VoiceLink?
    private let upload: @Sendable (Data) -> Void
    private var thread: Thread?
    private let began = VoicePacket.now()

    init(link: VoiceLink?, upload: @escaping @Sendable (Data) -> Void) { self.link = link; self.upload = upload }

    func prepare(rate: Double, inputLatency: Double) throws {
        format.withLock { $0 = (rate, inputLatency) }
        ring.withLock { $0.read = 0; $0.write = 0; $0.generation += 1 }
        guard thread == nil else { return }
        let t = Thread { [weak self] in self?.loop() }
        t.qualityOfService = .userInteractive
        t.name = "fiesta-voz"
        thread = t
        t.start()
    }
    func stop() { live.withLock { $0 = false }; ready.signal() }

    /// Hilo del audio: copiar y avisar, nada más.
    func write(_ buffers: UnsafePointer<AudioBufferList>, frames: Int, hostTime: UInt64) {
        guard let raw = buffers.pointee.mBuffers.mData else { return }
        let step = max(1, Int(buffers.pointee.mBuffers.mNumberChannels))
        let x = raw.assumingMemoryBound(to: Float.self)
        let start = Int64(AVAudioTime.seconds(forHostTime: hostTime) * 1_000_000)
        let length = Int64(Double(frames) / format.withLock { $0.rate } * 1_000_000)
        ring.withLockUnchecked { r in
            let n = r.data.count
            for i in 0..<frames { r.data[(r.write + i) % n] = x[i * step] }
            r.write += frames
            if r.write - r.read > n { r.read = r.write - n }
            r.endAt = start + length
        }
        ready.signal()
    }

    private func loop() {
        var converter: AVAudioConverter?, slowConverter: AVAudioConverter?
        var generation = -1
        var out24 = [Int16](), out16 = [Int16]()
        var before = [Int16](repeating: 0, count: VoicePacket.frame)
        var seq: Int32 = 0
        var fmt = (rate: 48000.0, latency: 0.0)
        while live.withLock({ $0 }) {
            ready.wait()
            let (x, end, gen): ([Float], Int64, Int) = ring.withLock { r in
                let n = r.data.count
                let v = (r.read..<r.write).map { r.data[$0 % n] }
                r.read = r.write
                return (v, r.endAt, r.generation)
            }
            if x.isEmpty { continue }
            if gen != generation { // primera vez, o cambió el micrófono
                generation = gen
                fmt = format.withLock { $0 }
                converter = Self.converter(from: fmt.rate, to: 24000)
                slowConverter = Self.converter(from: fmt.rate, to: 16000)
                out24 = []; out16 = []
            }
            guard let converter, let slowConverter else { continue }
            out24 += Self.convert(x, converter)
            // ¿Cuándo entró la última muestra al micrófono?
            let last = end - Int64(fmt.latency * 1_000_000)
            while out24.count >= VoicePacket.frame {
                let cur = Array(out24[0..<VoicePacket.frame])
                let at = last - Int64(Double(out24.count) / 24000 * 1_000_000)
                out24.removeFirst(VoicePacket.frame)
                link?.voice(seq: seq, at: at, current: cur, before: before)
                before = cur
                seq += 1
            }
            // La tele no contesta directo: por el servidor (100 ms cada vez, a 16 kHz).
            out16 += Self.convert(x, slowConverter)
            if link?.alive == true || (link != nil && VoicePacket.now() - began < 1_500_000) { out16 = []; continue }
            while out16.count >= 1600 {
                upload(out16[0..<1600].withUnsafeBufferPointer { Data(buffer: $0) })
                out16.removeFirst(1600)
            }
        }
    }

    private static func converter(from: Double, to: Double) -> AVAudioConverter? {
        guard let a = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: from, channels: 1, interleaved: false),
              let b = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: to, channels: 1, interleaved: true) else { return nil }
        let c = AVAudioConverter(from: a, to: b)
        c?.primeMethod = .none
        return c
    }

    private static func convert(_ x: [Float], _ c: AVAudioConverter) -> [Int16] {
        guard let input = AVAudioPCMBuffer(pcmFormat: c.inputFormat, frameCapacity: AVAudioFrameCount(x.count)),
              let out = AVAudioPCMBuffer(pcmFormat: c.outputFormat, frameCapacity: AVAudioFrameCount(Double(x.count) * c.outputFormat.sampleRate / c.inputFormat.sampleRate) + 64) else { return [] }
        input.frameLength = AVAudioFrameCount(x.count)
        x.withUnsafeBufferPointer { input.floatChannelData![0].update(from: $0.baseAddress!, count: x.count) }
        var fed = false
        _ = c.convert(to: out, error: nil) { _, status in
            if fed { status.pointee = .noDataNow; return nil }
            fed = true
            status.pointee = .haveData
            return input
        }
        guard let ch = out.int16ChannelData, out.frameLength > 0 else { return [] }
        return Array(UnsafeBufferPointer(start: ch[0], count: Int(out.frameLength)))
    }
}

// MARK: La guía de los audífonos

/// La misma música de la tele, en los audífonos, en el punto que la tele dice. AVPlayer arranca en el instante exacto
/// (setRate con hora), así que no hace falta acelerarla ni frenarla.
@MainActor
private final class VoiceGuide {
    private let player = AVPlayer()
    private var loaded: String?
    private var asking: Task<Void, Never>?

    init() { player.automaticallyWaitsToMinimizeStalling = false }

    func sync(_ s: VoicePacket.Status?, fine: Int) {
        guard let s, let song = s.song, s.has(VoicePacket.playing), s.has(VoicePacket.clockOk) else {
            if player.rate != 0 { player.pause() }
            return
        }
        let inst = s.has(VoicePacket.instrumental)
        let source = "\(song)\(inst)"
        if loaded != source {
            let app = AppModel.shared
            if !inst, !app.library.unresolved([song]).isEmpty {
                guard asking == nil else { return }
                asking = Task {
                    if (try? await app.resolve([song])) == nil { try? await Task.sleep(for: .seconds(3)) }
                    asking = nil
                }
                return
            }
            loaded = source
            guard let url = inst ? app.api.karaokeURL(song, "instrumental") : app.library.item(song).map(app.api.remoteAudioURL) else { return }
            let item = AVPlayerItem(url: url)
            item.preferredForwardBufferDuration = 60
            player.replaceCurrentItem(with: item)
        }
        guard player.currentItem?.status == .readyToPlay else { return }
        let now = VoicePacket.now()
        func target(_ at: Int64) -> Double { Double(s.guideUs + (at - s.phoneAt)) / 1_000_000 + Double(fine) / 1000 }
        if player.rate != 0, abs(player.currentTime().seconds - target(now)) < 0.015 { return }
        let lead: Int64 = 150_000
        let at = target(now + lead)
        guard at > 0 else { player.pause(); return }
        player.setRate(1, time: CMTime(seconds: at, preferredTimescale: 1_000_000), atHostTime: CMTime(value: CMTimeValue(now + lead), timescale: 1_000_000))
    }

    func stop() { asking?.cancel(); asking = nil; player.pause(); player.replaceCurrentItem(with: nil); loaded = nil }
}
