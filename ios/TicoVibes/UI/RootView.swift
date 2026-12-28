import SwiftUI

struct RootView: View {
    var body: some View {
        let app = AppModel.shared
        Group {
            switch app.phase {
            case .connect: ConnectView()
            case .profiles: ProfilesView()
            case .ready: MainTabs()
            }
        }
        .tint(app.palette.accent)
        .animation(.easeInOut, value: app.phase)
    }
}

/// Barra de abajo (pedido de Hernan, 2026-12-12; igual que Android): TV (películas y series estilo Netflix),
/// En vivo (TV y radio) y Música (con lo que era Explorar adentro). No hay pestaña Buscar: cada una tiene su buscador.
/// El perfil se abre con la foto de arriba.
struct MainTabs: View {
    @State private var tab = 2
    @State private var libPath = NavigationPath()
    @State private var tvPath = NavigationPath()

    var body: some View {
        let app = AppModel.shared
        TabView(selection: $tab) {
            Tab("TV", systemImage: "tv", value: 3) {
                TabStack(path: $tvPath) { TVTabView() }.withMiniPlayer()
            }
            // «En vivo» (antes Radio, pedido de Hernan 2026-12-12): canales de TV arriba y la radio abajo.
            if app.liveEnabled {
                Tab("En vivo", systemImage: "dot.radiowaves.left.and.right", value: 0) {
                    NavigationStack { RadioView() }.withMiniPlayer()
                }
            }
            // Feed vertical de clips: solo si la persona lo enciende en su perfil (igual que Android).
            if app.videoPrefs.clipsFeed && !app.away {
                Tab("Clips", systemImage: "play.rectangle.on.rectangle", value: 4) {
                    NavigationStack { ClipsFeedView() }
                }
            }
            Tab("Música", systemImage: "music.note.house.fill", value: 2) {
                TabStack(path: $libPath) { MusicHomeView().libraryDestinations() }.withMiniPlayer()
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .minimizeTabBarOnScroll()
        .fullScreenCover(item: Binding(get: { app.watching }, set: { app.watching = $0 })) { item in
            VideoPlayerView(item: item)
        }
        .sheet(isPresented: Binding(get: { app.showNowPlaying }, set: { app.showNowPlaying = $0 })) {
            NowPlayingView()
        }
        .sheet(item: Binding(get: { app.playlistPick }, set: { app.playlistPick = $0 })) { pick in
            PlaylistPickerSheet(songs: pick.songs)
        }
        // Inteligencia artificial (IaViews.swift): canciones parecidas, radio, camino y playlist por descripción.
        .sheet(item: Binding(get: { app.soundPick }, set: { app.soundPick = $0 })) { pick in
            SoundSheet(pick: pick)
        }
        .sheet(isPresented: Binding(get: { app.describing }, set: { app.describing = $0 })) {
            DescribePlaylistSheet()
        }
        .sheet(isPresented: Binding(get: { app.needsCompletion }, set: { app.needsCompletion = $0 })) {
            CompleteAccountView().interactiveDismissDisabled()
        }
        .sheet(isPresented: Binding(get: { app.showProfile }, set: { app.showProfile = $0 })) {
            NavigationStack {
                ProfileView()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { app.showProfile = false } } }
            }
        }
        .task { await app.refresh() }
        // Extras con IA: el asistente, las fotos y la ficha de la serie que abrió el asistente.
        .task { await IaExtras.shared.refresh() }
        .sheet(isPresented: Binding(get: { IaExtras.shared.showChat }, set: { IaExtras.shared.showChat = $0 })) { IaChatView() }
        .fullScreenCover(isPresented: Binding(get: { IaExtras.shared.showFotos }, set: { IaExtras.shared.showFotos = $0 })) { FotosView() }
        .sheet(item: Binding(get: { IaExtras.shared.abrirSerie }, set: { IaExtras.shared.abrirSerie = $0 })) { show in
            NavigationStack {
                ShowDetailView(show: show)
                    .mediaDestinations()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { IaExtras.shared.abrirSerie = nil } } }
            }
        }
        .sheet(item: Binding(get: { IaExtras.shared.abrirPelicula }, set: { IaExtras.shared.abrirPelicula = $0 })) { movie in
            NavigationStack {
                MovieDetailView(item: movie)
                    .mediaDestinations()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { IaExtras.shared.abrirPelicula = nil } } }
            }
        }
        #if DEBUG
        .task { await ScreenshotMode.route(tab: $tab, path: $libPath, tvPath: $tvPath) }
        #endif
    }
}

/// La pila de cada pestaña. SIN path: en iOS 26 una NavigationStack(path:) dentro de una pestaña no deja que la
/// barra se encoja al bajar (tabBarMinimizeBehavior no hace nada; Apple Developer Forums 799604). Eso fue lo que
/// rompió la barra en el rediseño TV · Radio · Música. El path solo se usa en las capturas (DEBUG) para abrir pantallas.
struct TabStack<Content: View>: View {
    @Binding var path: NavigationPath
    @ViewBuilder var content: () -> Content

    var body: some View {
        #if DEBUG
        if ScreenshotMode.screen != nil {
            NavigationStack(path: $path) { content() }
        } else {
            NavigationStack { content() }
        }
        #else
        NavigationStack { content() }
        #endif
    }
}

extension View {
    func withMiniPlayer() -> some View {
        modifier(MiniPlayerInset())
    }

    /// Esconde el mini reproductor y deja encoger la barra de pestañas cuando esta lista llega al fondo (como la barra de búsqueda al bajar),
    /// para que no tape la última fila. Vuelve apenas se sube un poco.
    func hidesMiniPlayerAtBottom() -> some View {
        modifier(MiniPlayerBottomWatcher())
    }

    /// La barra de abajo NO se achica al bajar (pedido de Hernan): se queda entera y solo se encoge
    /// al llegar al fondo de la página (ver hidesMiniPlayerAtBottom).
    @ViewBuilder
    func minimizeTabBarOnScroll() -> some View {
        if #available(iOS 26.0, *) {
            self.tabBarMinimizeBehavior(AppModel.shared.nearPageBottom ? .onScrollDown : .never)
        } else {
            self
        }
    }

    /// La foto del perfil arriba a la derecha (abre el Perfil), como en Apple Music.
    /// El botón mide lo mismo que la foto: en iOS 26 se quita la cápsula de vidrio que
    /// la barra le pone a cada botón (era más ancha que la foto) y la foto ocupa el
    /// mismo círculo de 44 pt que el botón de volver.
    @ViewBuilder
    func profileButton() -> some View {
        if #available(iOS 26.0, *) {
            toolbar {
                ToolbarItem(placement: .topBarTrailing) { IaChatButton() }
                if JamClient.shared.showsHeaderButton { ToolbarItem(placement: .topBarTrailing) { JamHeaderButton() } }
                ToolbarItem(placement: .topBarTrailing) { ProfileAvatarButton(size: 44) }
                    .sharedBackgroundVisibility(.hidden)
            }
        } else {
            toolbar {
                ToolbarItem(placement: .topBarTrailing) { IaChatButton() }
                if JamClient.shared.showsHeaderButton { ToolbarItem(placement: .topBarTrailing) { JamHeaderButton() } }
                ToolbarItem(placement: .topBarTrailing) { ProfileAvatarButton(size: 34) }
            }
        }
    }
}

/// Botón con la foto del perfil, sin relleno ni fondo extra: el área del botón es la foto.
private struct ProfileAvatarButton: View {
    let size: CGFloat

    var body: some View {
        if let u = AppModel.shared.user {
            Button { AppModel.shared.showProfile = true } label: {
                Avatar(user: u, size: size, circle: true)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .frame(width: size, height: size)
            .accessibilityLabel("Perfil")
        }
    }
}

// MARK: Mini reproductor que se esconde al llegar al fondo

private struct MiniPlayerInset: ViewModifier {
    func body(content: Content) -> some View {
        let hidden = AppModel.shared.miniPlayerHidden
        content
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if !hidden {
                    MiniPlayer().transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.easeInOut(duration: 0.25), value: hidden)
    }
}

private struct MiniPlayerBottomWatcher: ViewModifier {
    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Bool.self) { g in
                // Solo si la página es más larga que la pantalla, y ya se ve el final.
                let visible = g.containerSize.height - g.contentInsets.top - g.contentInsets.bottom
                guard g.contentSize.height > visible + 40 else { return false }
                return g.contentOffset.y + g.containerSize.height >= g.contentSize.height + g.contentInsets.bottom - 24
            } action: { _, atBottom in
                if AppModel.shared.miniPlayerHidden != atBottom { AppModel.shared.miniPlayerHidden = atBottom }
            }
            // Cerca del final la barra de pestañas puede encogerse (al bajar ese último tramo se hace la brújula).
            .onScrollGeometryChange(for: Bool.self) { g in
                let visible = g.containerSize.height - g.contentInsets.top - g.contentInsets.bottom
                guard g.contentSize.height > visible + 40 else { return false }
                return g.contentOffset.y + g.containerSize.height >= g.contentSize.height + g.contentInsets.bottom - 160
            } action: { _, near in
                if AppModel.shared.nearPageBottom != near { AppModel.shared.nearPageBottom = near }
            }
            // Al abrir otra página o cambiar de pestaña, el reproductor y la barra vuelven.
            .onDisappear { AppModel.shared.miniPlayerHidden = false; AppModel.shared.nearPageBottom = false }
    }
}
