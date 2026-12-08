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

/// Los mismos menús en todos los aparatos: Radio, Explorar y Biblioteca (como Apple Music en iOS 26).
/// No hay pestaña Buscar: cada biblioteca tiene su buscador. El perfil se abre con la foto de arriba.
/// Solo tres pestañas en todos los aparatos (sin Música ni "Más"); Música, Películas y Series están dentro de Biblioteca.
struct MainTabs: View {
    @State private var tab = 1
    @State private var libPath = NavigationPath()

    var body: some View {
        let app = AppModel.shared
        TabView(selection: $tab) {
            if app.radioEnabled {
                Tab("Radio", systemImage: "dot.radiowaves.left.and.right", value: 0) {
                    NavigationStack { RadioView() }.withMiniPlayer()
                }
            }
            Tab("Explorar", systemImage: "safari", value: 1) {
                NavigationStack { ExploreView() }.withMiniPlayer()
            }
            Tab("Biblioteca", systemImage: "square.stack.fill", value: 2) {
                NavigationStack(path: $libPath) { LibraryView() }.withMiniPlayer()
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
        .sheet(isPresented: Binding(get: { app.showProfile }, set: { app.showProfile = $0 })) {
            NavigationStack {
                ProfileView()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo") { app.showProfile = false } } }
            }
        }
        .task { await app.refresh() }
        #if DEBUG
        .task { await ScreenshotMode.route(tab: $tab, path: $libPath) }
        #endif
    }
}

extension View {
    func withMiniPlayer() -> some View {
        safeAreaInset(edge: .bottom, spacing: 0) { MiniPlayer() }
    }

    /// La barra de abajo se esconde al bajar y vuelve al subir (iOS 26 en adelante).
    @ViewBuilder
    func minimizeTabBarOnScroll() -> some View {
        if #available(iOS 26.0, *) {
            self.tabBarMinimizeBehavior(.onScrollDown)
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
                ToolbarItem(placement: .topBarTrailing) { ProfileAvatarButton(size: 44) }
                    .sharedBackgroundVisibility(.hidden)
            }
        } else {
            toolbar {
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
