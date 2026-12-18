import SwiftUI

/// Sonido (como en Spotify y Apple Music): crossfade / sin pausa, autoplay y ecualizador. Se guarda en este aparato.
struct SoundSettingsView: View {
    @AppStorage("crossfade") private var crossfade: Double = 0
    @AppStorage("autoplay") private var autoplay = true
    @AppStorage("levelMode") private var levelMode = "cancion"
    @AppStorage("dj") private var dj = false
    @State private var gains = Equalizer.gains

    var body: some View {
        let pal = AppModel.shared.palette
        Form {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Crossfade")
                        Spacer()
                        Text(crossfade < 1 ? "Sin pausa" : "\(Int(crossfade)) s").foregroundStyle(pal.muted).monospacedDigit()
                    }
                    Slider(value: $crossfade, in: 0...12, step: 1).tint(pal.accent)
                }
                Toggle("Autoplay", isOn: $autoplay).tint(pal.accent)
                Picker("Volumen parejo", selection: $levelMode) {
                    Text("Apagado").tag("apagado")
                    Text("Por canción").tag("cancion")
                    Text("Por álbum").tag("album")
                }
                .onChange(of: levelMode) { _, _ in AudioPlayer.shared.levelChanged() }
                Toggle("Modo DJ", isOn: $dj).tint(pal.accent)
            } footer: {
                Text("Crossfade funde el final de una canción con el principio de la siguiente; en 0 van seguidas, sin pausa. Autoplay sigue con música parecida cuando se acaba un álbum o una playlist. Volumen parejo hace que todas suenen igual de fuerte (EBU R128); «Por álbum» baja todo el disco por igual y respeta las canciones suaves. Modo DJ: el autoplay elige canciones de tono y tempo compatibles, el cruce dura según el ritmo y empieza cuando la canción que sale baja de volumen.")
            }
            .listRowBackground(pal.panel)

            Section {
                Picker("Ajuste", selection: Binding(get: { Equalizer.presets.first { $0.gains == gains }?.name ?? "Personalizado" },
                                                    set: { name in if let p = Equalizer.presets.first(where: { $0.name == name }) { setGains(p.gains) } })) {
                    ForEach(Equalizer.presets, id: \.name) { Text($0.name).tag($0.name) }
                    if !Equalizer.presets.contains(where: { $0.gains == gains }) { Text("Personalizado").tag("Personalizado") }
                }
                HStack(alignment: .bottom, spacing: 0) {
                    ForEach(Equalizer.bands.indices, id: \.self) { i in
                        VStack(spacing: 6) {
                            Text(gains[i] > 0 ? "+\(Int(gains[i]))" : "\(Int(gains[i]))").font(.caption2.monospacedDigit()).foregroundStyle(pal.muted)
                            Slider(value: Binding(get: { gains[i] }, set: { var g = gains; g[i] = $0.rounded(); setGains(g) }), in: -12...12)
                                .tint(pal.accent)
                                .rotationEffect(.degrees(-90))
                                .frame(width: 150, height: 26)
                                .frame(width: 26, height: 150)
                            Text(label(Equalizer.bands[i])).font(.caption2).foregroundStyle(pal.muted)
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
                .padding(.vertical, 6)
            } header: {
                Text("Ecualizador")
            } footer: {
                Text("Se guarda para «\(AudioPlayer.shared.outputName)»: cada audífono o parlante recuerda su ajuste y cambia solo al conectarlo. Con el ecualizador prendido, el Dolby Atmos suena en estéreo. En «Plano» la música va tal cual.")
            }
            .listRowBackground(pal.panel)
        }
        .foregroundStyle(pal.fg)
        .navigationTitle("Sonido")
        .ticoScreen()
        // Se conectó otra salida con la pantalla abierta: se ve su ajuste.
        .onChange(of: AudioPlayer.shared.outputName) { _, _ in gains = Equalizer.gains }
    }

    private func setGains(_ g: [Double]) {
        gains = g
        Equalizer.gains = g
        Equalizer.rememberForOutput(g)
        AudioPlayer.shared.equalizerChanged()
    }

    private func label(_ f: Double) -> String { f >= 1000 ? "\(Int(f / 1000))k" : "\(Int(f))" }
}

/// Botón de la luna en "Reproduciendo": temporizador para dormir.
struct SleepTimerMenu: View {
    var body: some View {
        let player = AudioPlayer.shared
        let pal = AppModel.shared.palette
        let on = player.sleepEnd != nil || player.sleepAtEndOfSong
        Menu {
            if on {
                if let end = player.sleepEnd {
                    Text("Se detiene a las \(end.formatted(date: .omitted, time: .shortened))")
                } else {
                    Text(player.isListen ? "Se detiene al terminar el capítulo" : "Se detiene al terminar la canción")
                }
                Button("Apagar el temporizador", role: .destructive) { player.cancelSleepTimer() }
                Divider()
            }
            ForEach([5, 15, 30, 45, 60], id: \.self) { m in
                Button(m == 60 ? "1 hora" : "\(m) minutos") { player.setSleepTimer(minutes: m) }
            }
            if player.isListen { Button("Al terminar el capítulo") { player.setSleepAtChapterEnd() } }
            else if !player.isRadio { Button("Al terminar la canción") { player.setSleepAtEndOfSong() } }
        } label: {
            Image(systemName: on ? "moon.zzz.fill" : "moon.zzz")
                .font(.title3)
                .foregroundStyle(on ? pal.accent : pal.fg.opacity(0.7))
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("Temporizador para dormir")
    }
}
