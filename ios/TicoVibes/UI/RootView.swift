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

struct MainTabs: View {
    @State private var tab = 0

    var body: some View {
        let app = AppModel.shared
        TabView(selection: $tab) {
            Tab("Inicio", systemImage: "house.fill", value: 0) { NavigationStack { HomeView() }.withMiniPlayer() }
            Tab("Películas", systemImage: "film", value: 1) { NavigationStack { MoviesView() }.withMiniPlayer() }
            Tab("Series", systemImage: "tv", value: 2) { NavigationStack { ShowsView() }.withMiniPlayer() }
            Tab("Música", systemImage: "music.note", value: 3) { NavigationStack { MusicHomeView() }.withMiniPlayer() }
            Tab("Perfil", systemImage: "person.crop.circle", value: 4) { NavigationStack { ProfileView() }.withMiniPlayer() }
            // En iPad y Mac: barra lateral con la biblioteca de música, como Apple Music.
            // En el iPhone estas no salen en la barra de abajo (están dentro de Música).
            TabSection("Biblioteca") {
                Tab("Radio", systemImage: "radio", value: 16) {
                    NavigationStack { RadioView() }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
                Tab("Artistas", systemImage: "music.mic", value: 10) {
                    NavigationStack { ArtistsView().mediaDestinations() }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
                Tab("Álbumes", systemImage: "square.stack", value: 11) {
                    NavigationStack { AlbumsView(title: "Álbumes", albums: app.library.albums) }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
                Tab("Canciones", systemImage: "music.note.list", value: 12) {
                    NavigationStack { SongsView().mediaDestinations() }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
                Tab("Pedidos", systemImage: "text.badge.plus", value: 15) {
                    NavigationStack { RequestsView() }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
                Tab("Descargas", systemImage: "arrow.down.circle", value: 14) {
                    NavigationStack { DownloadsView() }.withMiniPlayer()
                }
                .defaultVisibility(.hidden, for: .tabBar)
                if !app.library.atmosAlbums.isEmpty {
                    Tab("Dolby Atmos", systemImage: "dot.radiowaves.left.and.right", value: 13) {
                        NavigationStack { AlbumsView(title: "Dolby Atmos", albums: app.library.atmosAlbums) }.withMiniPlayer()
                    }
                    .defaultVisibility(.hidden, for: .tabBar)
                }
            }
            .defaultVisibility(.hidden, for: .tabBar)
        }
        .tabViewStyle(.sidebarAdaptable)
        .fullScreenCover(item: Binding(get: { app.watching }, set: { app.watching = $0 })) { item in
            VideoPlayerView(item: item)
        }
        .sheet(isPresented: Binding(get: { app.showNowPlaying }, set: { app.showNowPlaying = $0 })) {
            NowPlayingView()
        }
        .task { await app.refresh() }
    }
}

extension View {
    func withMiniPlayer() -> some View {
        safeAreaInset(edge: .bottom, spacing: 0) { MiniPlayer() }
    }
}
