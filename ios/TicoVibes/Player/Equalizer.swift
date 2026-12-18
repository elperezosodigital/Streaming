import AVFoundation
import MediaToolbox

/// Ecualizador de 10 bandas para la música (como el de Spotify). Se mete en la canción con un "tap" de audio
/// (MTAudioProcessingTap): cada bloque de sonido pasa por 10 filtros antes de salir.
/// Si está plano no se toca nada (la canción va directa, también el Dolby Atmos en espacial).
enum Equalizer {
    static let bands: [Double] = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
    static let presets: [(name: String, gains: [Double])] = [
        ("Plano", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        ("Más graves", [6, 5, 4, 2, 0, 0, 0, 0, 0, 0]),
        ("Menos graves", [-6, -5, -4, -2, 0, 0, 0, 0, 0, 0]),
        ("Más agudos", [0, 0, 0, 0, 0, 1, 2, 4, 5, 6]),
        ("Voces", [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1]),
        ("Acústico", [4, 3, 2, 1, 1, 1, 2, 3, 3, 2]),
        ("Clásica", [4, 3, 2, 1, -1, -1, 0, 2, 3, 4]),
        ("Dance", [5, 6, 4, 0, 1, 2, 4, 4, 3, 0]),
        ("Electrónica", [4, 4, 1, 0, -2, 2, 1, 1, 4, 5]),
        ("Hip-hop", [5, 4, 1, 3, -1, -1, 1, -1, 2, 3]),
        ("Jazz", [4, 3, 1, 2, -2, -2, 0, 1, 3, 4]),
        ("Latino", [4, 3, 0, 0, -1, -1, -1, 0, 3, 4]),
        ("Pop", [-1, -1, 0, 2, 4, 4, 2, 0, -1, -2]),
        ("Rock", [5, 4, 3, 1, -1, -1, 1, 3, 4, 5]),
        ("Noche (volumen bajo)", [5, 4, 3, 1, 0, 0, 1, 2, 3, 4]),
    ]

    private static let key = "eqGains"

    /// Las ganancias (dB, -12 a 12) que eligió la persona en este aparato.
    static var gains: [Double] {
        get {
            let g = UserDefaults.standard.array(forKey: key) as? [Double] ?? []
            return g.count == bands.count ? g : Array(repeating: 0, count: bands.count)
        }
        set {
            UserDefaults.standard.set(newValue, forKey: key)
            shared.update(newValue)
        }
    }
    static var isFlat: Bool { gains.allSatisfy { abs($0) < 0.01 } }
    static var presetName: String {
        let g = gains
        return presets.first { $0.gains == g }?.name ?? "Personalizado"
    }

    // MARK: Un ajuste por audífono o parlante
    /// Cada salida de audio (audífonos Bluetooth, AirPlay, el parlante del iPhone) recuerda su ajuste.
    /// Al conectar una, el ecualizador cambia solo al que tenía guardado.
    private static let perOutputKey = "eqPorSalida"

    /// Nombre de la salida que suena ahora (como lo muestra iOS: «AirPods de Ana», «Sala», «Parlante»).
    static var outputName: String {
        AVAudioSession.sharedInstance().currentRoute.outputs.first?.portName ?? "Este aparato"
    }
    private static var outputKey: String {
        guard let o = AVAudioSession.sharedInstance().currentRoute.outputs.first else { return "interno" }
        return o.portType.rawValue + ":" + o.portName
    }
    private static var perOutput: [String: [Double]] {
        get { UserDefaults.standard.dictionary(forKey: perOutputKey) as? [String: [Double]] ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: perOutputKey) }
    }
    /// Guarda el ajuste para la salida que suena ahora.
    static func rememberForOutput(_ g: [Double]) {
        var all = perOutput
        all[outputKey] = g
        perOutput = all
    }
    /// Cambió la salida: si esa salida tiene un ajuste guardado, se pone. Devuelve true si cambió algo.
    @discardableResult
    static func applyForCurrentOutput() -> Bool {
        guard let g = perOutput[outputKey], g.count == bands.count, g != gains else { return false }
        gains = g
        return true
    }
    /// Si la salida que suena tiene su propio ajuste guardado.
    static var outputHasOwn: Bool { perOutput[outputKey] != nil }

    /// Lo que leen los filtros mientras suena (se lee desde el hilo de audio).
    static let shared = EQSettings(gains: gains)

    /// Pone el ecualizador en una canción. Si está plano y la canción no lo tenía, no hace nada.
    static func attach(to item: AVPlayerItem) {
        guard !isFlat else { return }
        Task {
            guard let track = try? await item.asset.loadTracks(withMediaType: .audio).first,
                  let mix = makeMix(for: track) else { return }
            await MainActor.run { item.audioMix = mix }
        }
    }

    private static func makeMix(for track: AVAssetTrack) -> AVAudioMix? {
        var callbacks = MTAudioProcessingTapCallbacks(
            version: kMTAudioProcessingTapCallbacksVersion_0,
            clientInfo: nil,
            init: { _, _, storageOut in
                storageOut.pointee = Unmanaged.passRetained(EQTapState()).toOpaque()
            },
            finalize: { tap in
                Unmanaged<EQTapState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).release()
            },
            prepare: { tap, _, format in
                let st = Unmanaged<EQTapState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
                st.prepare(format.pointee)
            },
            unprepare: nil,
            process: { tap, frames, _, bufferList, framesOut, flagsOut in
                guard MTAudioProcessingTapGetSourceAudio(tap, frames, bufferList, flagsOut, nil, framesOut) == noErr else { return }
                let st = Unmanaged<EQTapState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
                st.process(bufferList, frames: Int(framesOut.pointee))
            })
        var tap: MTAudioProcessingTap?
        guard MTAudioProcessingTapCreate(kCFAllocatorDefault, &callbacks, kMTAudioProcessingTapCreationFlag_PostEffects, &tap) == noErr,
              let tap else { return nil }
        let params = AVMutableAudioMixInputParameters(track: track)
        params.audioTapProcessor = tap
        let mix = AVMutableAudioMix()
        mix.inputParameters = [params]
        return mix
    }
}

/// Ganancias vigentes y un número de versión: cuando cambia, cada canción recalcula sus filtros.
final class EQSettings: @unchecked Sendable {
    private let lock = NSLock()
    private var _gains: [Double]
    private(set) var version = 0
    init(gains: [Double]) { _gains = gains }
    func update(_ g: [Double]) { lock.lock(); _gains = g; version &+= 1; lock.unlock() }
    func snapshot() -> ([Double], Int) { lock.lock(); defer { lock.unlock() }; return (_gains, version) }
}

/// Filtros de una canción: 10 biquads (RBJ, "peaking"; los extremos como "shelf") por cada canal.
final class EQTapState {
    private var sampleRate = 44100.0
    private var channels = 2
    private var interleaved = false
    private var isFloat = false
    private var version = -1
    // Coeficientes por banda: b0 b1 b2 a1 a2 (ya divididos por a0).
    private var coeffs = [Float](repeating: 0, count: Equalizer.bands.count * 5)
    // Estado por canal y banda (forma directa II transpuesta): z1, z2.
    private var z = [Float]()
    private var preGain: Float = 1

    func prepare(_ f: AudioStreamBasicDescription) {
        sampleRate = f.mSampleRate > 0 ? f.mSampleRate : 44100
        channels = max(1, Int(f.mChannelsPerFrame))
        interleaved = f.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0
        isFloat = f.mFormatFlags & kAudioFormatFlagIsFloat != 0 && f.mBitsPerChannel == 32
        z = [Float](repeating: 0, count: channels * Equalizer.bands.count * 2)
        version = -1
    }

    private func recompute() {
        let (gains, v) = Equalizer.shared.snapshot()
        guard v != version else { return }
        version = v
        let n = Equalizer.bands.count
        for (i, f0) in Equalizer.bands.enumerated() {
            let g = i < gains.count ? gains[i] : 0
            let A = pow(10, g / 40)
            let w0 = 2 * Double.pi * min(f0, sampleRate * 0.45) / sampleRate
            let cw = cos(w0), sw = sin(w0)
            let q = 1.1
            let alpha = sw / (2 * q)
            var b0, b1, b2, a0, a1, a2: Double
            if i == 0 || i == n - 1 {
                // Estante bajo / alto (pendiente 1).
                let s = 2 * sqrt(A) * sw / 2 * sqrt(2.0)
                if i == 0 {
                    b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s)
                    a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s
                } else {
                    b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s)
                    a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s
                }
            } else {
                b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A
                a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A
            }
            coeffs[i * 5] = Float(b0 / a0); coeffs[i * 5 + 1] = Float(b1 / a0); coeffs[i * 5 + 2] = Float(b2 / a0)
            coeffs[i * 5 + 3] = Float(a1 / a0); coeffs[i * 5 + 4] = Float(a2 / a0)
        }
        // Con mucho refuerzo se baja un poco todo para que no sature.
        preGain = Float(pow(10, -max(0, gains.max() ?? 0) / 2 / 20))
    }

    func process(_ list: UnsafeMutablePointer<AudioBufferList>, frames: Int) {
        guard isFloat, frames > 0 else { return }
        recompute()
        let bufs = UnsafeMutableAudioBufferListPointer(list)
        let n = Equalizer.bands.count
        if interleaved {
            guard let buf = bufs.first, let p = buf.mData?.assumingMemoryBound(to: Float.self) else { return }
            let ch = max(1, Int(buf.mNumberChannels))
            for c in 0..<min(ch, channels) { run(p + c, stride: ch, frames: frames, channel: c, bands: n) }
        } else {
            for (c, buf) in bufs.enumerated() where c < channels {
                guard let p = buf.mData?.assumingMemoryBound(to: Float.self) else { continue }
                run(p, stride: 1, frames: frames, channel: c, bands: n)
            }
        }
    }

    private func run(_ p: UnsafeMutablePointer<Float>, stride: Int, frames: Int, channel c: Int, bands n: Int) {
        coeffs.withUnsafeBufferPointer { k in
            z.withUnsafeMutableBufferPointer { zs in
                let base = c * n * 2
                var i = 0
                for _ in 0..<frames {
                    var x = p[i] * preGain
                    for b in 0..<n {
                        let o = b * 5, zi = base + b * 2
                        let y = k[o] * x + zs[zi]
                        zs[zi] = k[o + 1] * x - k[o + 3] * y + zs[zi + 1]
                        zs[zi + 1] = k[o + 2] * x - k[o + 4] * y
                        x = y
                    }
                    p[i] = x
                    i += stride
                }
            }
        }
    }
}
