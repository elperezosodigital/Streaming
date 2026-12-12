import CarPlay
import UIKit

/// CarPlay: Para ti, Playlists, Álbumes y Radio en la pantalla del carro (como Apple Music).
/// La música suena con el mismo AudioPlayer de la app, así que la fila y Reproduciendo son los mismos.
///
/// OJO: Apple solo deja que aparezca en el carro cuando aprueba el permiso «CarPlay audio» para la app
/// (developer.apple.com/contact/carplay). Al aprobarlo se agrega `com.apple.developer.carplay-audio`
/// a Config/TicoVibes.entitlements; sin eso este código no hace nada.
@MainActor
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private var interfaceController: CPInterfaceController?

    nonisolated func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect interfaceController: CPInterfaceController) {
        MainActor.assumeIsolated {
            self.interfaceController = interfaceController
            let tabs = CPTabBarTemplate(templates: [
                list("Para ti", "sparkles", load: mixSections),
                list("Playlists", "music.note.list", load: playlistSections),
                list("Álbumes", "square.stack", load: albumSections),
                list("Radio", "dot.radiowaves.left.and.right", load: radioSections),
            ])
            interfaceController.setRootTemplate(tabs, animated: false, completion: nil)
            Task { await self.refreshAll(tabs) }
        }
    }

    nonisolated func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnectInterfaceController interfaceController: CPInterfaceController) {
        MainActor.assumeIsolated { self.interfaceController = nil }
    }

    // MARK: Pestañas

    private var loaders: [ObjectIdentifier: () async -> [CPListSection]] = [:]

    private func list(_ title: String, _ icon: String, load: @escaping () async -> [CPListSection]) -> CPListTemplate {
        let t = CPListTemplate(title: title, sections: [])
        t.tabTitle = title
        t.tabImage = UIImage(systemName: icon)
        t.emptyViewTitleVariants = ["Cargando…"]
        loaders[ObjectIdentifier(t)] = load
        return t
    }

    private func refreshAll(_ tabs: CPTabBarTemplate) async {
        let app = AppModel.shared
        if app.library.albums.isEmpty { await app.refresh() }
        for case let t as CPListTemplate in tabs.templates {
            guard let load = loaders[ObjectIdentifier(t)] else { continue }
            let sections = await load()
            t.emptyViewTitleVariants = ["No hay nada aquí todavía"]
            t.updateSections(sections)
        }
    }

    // MARK: Contenido

    private func mixSections() async -> [CPListSection] {
        let app = AppModel.shared
        let mixes = (try? await app.api.mixes()) ?? []
        let items = mixes.map { m -> CPListItem in
            let songs = m.songs.compactMap { app.library.item($0) }.filter(\.isAudio)
            return folder(m.name, m.subtitle, art: m.cover?.first ?? m.songs.first) { [weak self] in self?.showSongs(m.name, songs) }
        }
        return [CPListSection(items: items)]
    }

    private func playlistSections() async -> [CPListSection] {
        let app = AppModel.shared
        let row = { (p: Playlist) -> CPListItem in
            let songs = app.songs(of: p).filter(\.isAudio)
            return self.folder(p.name, p.ownerName.map { "De \($0)" }, art: songs.first?.id) { [weak self] in self?.showSongs(p.name, songs) }
        }
        var out = [CPListSection(items: app.playlists.map(row), header: "Mis playlists", sectionIndexTitle: nil)]
        if !app.sharedPlaylists.isEmpty {
            out.append(CPListSection(items: app.sharedPlaylists.map(row), header: "Compartidas en la casa", sectionIndexTitle: nil))
        }
        return out
    }

    private func albumSections() async -> [CPListSection] {
        let app = AppModel.shared
        let albums = app.myLibrary.albums.isEmpty ? app.library.albums : app.myLibrary.albums
        let items = albums.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }.prefix(300).map { a in
            folder(a.title, a.artist, art: a.cover.id) { [weak self] in self?.showSongs(a.title, a.tracks) }
        }
        return [CPListSection(items: Array(items))]
    }

    private func radioSections() async -> [CPListSection] {
        let api = AppModel.shared.api
        let mine = try? await api.myRadio()
        var stations = (mine?.favorites ?? []) + (mine?.recent ?? [])
        var seen = Set<String>()
        stations = stations.filter { seen.insert($0.id).inserted }
        if stations.isEmpty { stations = (try? await api.radio()) ?? [] }
        let items = stations.enumerated().map { i, s -> CPListItem in
            let item = CPListItem(text: s.name, detailText: s.tags?.prefix(2).joined(separator: ", "))
            if let logo = s.logo { loadImage(logo.hasPrefix("http") ? URL(string: logo) : api.url(logo), into: item) }
            item.handler = { _, done in
                AudioPlayer.shared.play(stations.map { MediaItem(station: $0) }, startAt: i)
                self.showNowPlaying()
                done()
            }
            return item
        }
        return [CPListSection(items: items)]
    }

    // MARK: Ayudas

    private func folder(_ title: String, _ detail: String?, art: String?, open: @escaping () -> Void) -> CPListItem {
        let item = CPListItem(text: title, detailText: detail)
        item.accessoryType = .disclosureIndicator
        if let art { loadImage(AppModel.shared.api.artURL(art), into: item) }
        item.handler = { _, done in open(); done() }
        return item
    }

    /// Canciones de una lista: Aleatorio arriba y cada canción; al tocar suena la lista desde ahí.
    private func showSongs(_ title: String, _ songs: [MediaItem]) {
        let shuffle = CPListItem(text: "Aleatorio", detailText: nil, image: UIImage(systemName: "shuffle"))
        shuffle.handler = { [weak self] _, done in
            AudioPlayer.shared.play(songs, shuffle: true)
            self?.showNowPlaying()
            done()
        }
        let rows = songs.prefix(400).enumerated().map { i, s -> CPListItem in
            let item = CPListItem(text: s.title, detailText: s.songArtist)
            loadImage(AppModel.shared.api.artURL(s.id), into: item)
            item.handler = { [weak self] _, done in
                AudioPlayer.shared.play(songs, startAt: i)
                self?.showNowPlaying()
                done()
            }
            return item
        }
        let t = CPListTemplate(title: title, sections: [CPListSection(items: [shuffle]), CPListSection(items: Array(rows))])
        interfaceController?.pushTemplate(t, animated: true, completion: nil)
    }

    private func showNowPlaying() {
        guard let ic = interfaceController, !(ic.topTemplate is CPNowPlayingTemplate) else { return }
        ic.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
    }

    private func loadImage(_ url: URL?, into item: CPListItem) {
        guard let url else { return }
        Task {
            guard let (data, _) = try? await URLSession.shared.data(from: url), let img = UIImage(data: data) else { return }
            item.setImage(img)
        }
    }
}
