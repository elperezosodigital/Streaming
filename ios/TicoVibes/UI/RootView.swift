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
        }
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
