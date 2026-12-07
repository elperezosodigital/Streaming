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
struct MainTabs: View {
    @State private var tab = 1

    var body: some View {
        let app = AppModel.shared
        TabView(selection: $tab) {
            Tab("Radio", systemImage: "dot.radiowaves.left.and.right", value: 0) {
                NavigationStack { RadioView() }.withMiniPlayer()
            }
            Tab("Explorar", systemImage: "safari", value: 1) {
                NavigationStack { ExploreView() }.withMiniPlayer()
            }
            Tab("Biblioteca", systemImage: "square.stack.fill", value: 2) {
                NavigationStack { LibraryView() }.withMiniPlayer()
            }
            // En iPad y Mac la barra lateral muestra también las tres bibliotecas.
            TabSection("Biblioteca") {
                Tab("Música", systemImage: "music.note", value: 10) {
                    NavigationStack { MusicHomeView() }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
                Tab("Películas", systemImage: "film", value: 11) {
                    NavigationStack { MoviesView() }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
                Tab("Series", systemImage: "tv", value: 12) {
                    NavigationStack { ShowsView() }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
            }
            .defaultVisibility(.hidden, for: .tabBar)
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
    func profileButton() -> some View {
        toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if let u = AppModel.shared.user {
                    Button { AppModel.shared.showProfile = true } label: { Avatar(user: u, size: 34, circle: true) }
                        .accessibilityLabel("Perfil")
                }
            }
        }
    }
}
