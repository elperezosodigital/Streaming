import CarPlay
import UIKit

/// CarPlay: Para ti, Playlists, Álbumes y Radio en la pantalla del carro (como Apple Music).
/// La música suena con el mismo AudioPlayer de la app, así que la fila y Reproduciendo son los mismos.
///
/// Apple aprobó el permiso «CarPlay audio» (2026-12-12): va en Config/TicoVibes.entitlements
/// (`com.apple.developer.carplay-audio`) y en el App ID de la app.
@MainActor
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    private var interfaceController: CPInterfaceController?

    nonisolated func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect interfaceController: CPInterfaceController) {
        MainActor.assumeIsolated {
            self.interfaceController = interfaceController
            self.loaders.removeAll()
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
        MainActor.assumeIsolated {
            self.interfaceController = nil
            self.loaders.removeAll()
        }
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
        if app.activeURL == nil { await app.pickRoute() }
        guard let controller = interfaceController else { return }
        for case let t as CPListTemplate in tabs.templates {
            guard let load = loaders[ObjectIdentifier(t)] else { continue }
            let sections = await load()
            guard interfaceController === controller else { return }
            t.emptyViewTitleVariants = ["No hay nada aquí todavía"]
            t.updateSections(sections)
        }
    }

    // MARK: Contenido

    // Guardar la sesión de cada pantalla impide abrir listas de otra cuenta al volver una respuesta.
    private func isCurrent(_ api: Api) -> Bool {
        let current = AppModel.shared.api
        return interfaceController != nil && current.baseURL == api.baseURL && current.token == api.token
    }

    private func mixSections() async -> [CPListSection] {
        let api = AppModel.shared.api
        let mixes = (try? await api.mixes()) ?? []
        guard isCurrent(api) else { return [] }
        let items = mixes.map { m in
            selectionFolder(m.name, m.subtitle, art: m.cover?.first ?? m.songs.first, ids: m.songs, api: api)
        }
        return [CPListSection(items: items)]
    }

    private func playlistSections() async -> [CPListSection] {
        let api = AppModel.shared.api
        let lists: (mine: [Playlist], shared: [Playlist])
        do { lists = try await api.allPlaylists() }
        catch ApiError.offline {
            // Sin señal: las que ya se conocían, solo si tienen canciones descargadas en el iPhone.
            let app = AppModel.shared, saved = Set(downloadedSongs.map(\.id))
            lists = (app.playlists.filter { $0.songs.contains(where: saved.contains) },
                     app.sharedPlaylists.filter { $0.songs.contains(where: saved.contains) })
        } catch { return [] }
        guard isCurrent(api) else { return [] }
        let row = { (p: Playlist) -> CPListItem in
            self.selectionFolder(p.name, p.ownerName.map { "De \($0)" }, art: p.songs.first, ids: p.songs, api: api)
        }
        var out = [CPListSection(items: lists.mine.map(row), header: "Mis playlists", sectionIndexTitle: nil)]
        if !lists.shared.isEmpty {
            out.append(CPListSection(items: lists.shared.map(row), header: "Compartidas por tus amigos", sectionIndexTitle: nil))
        }
        return out
    }

    private func selectionFolder(_ title: String, _ detail: String?, art: String?, ids: [String], api: Api) -> CPListItem {
        folder(title, detail, art: art) { [weak self] in
            Task { @MainActor in
                guard let self, self.isCurrent(api), let origin = self.currentList else { return }
                do {
                    let songs: [MediaItem]
                    do { songs = try await api.catalogDetails(ids).filter(\.isAudio) }
                    catch CatalogPageError.legacy { songs = await self.legacySongs(ids, api: api) }
                    catch ApiError.notFound { songs = await self.legacySongs(ids, api: api) }
                    guard self.isCurrent(api), self.currentList === origin else { return }
                    self.showSongs(title, songs)
                } catch ApiError.offline {
                    guard self.isCurrent(api), self.currentList === origin else { return }
                    let saved = Dictionary(self.downloadedSongs.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                    let songs = ids.compactMap { saved[$0] }
                    if songs.isEmpty { self.showFailure(api) } else { self.showSongs(title, songs) }
                } catch { self.showFailure(api) }
            }
        }
    }

    // MARK: Sin señal

    /// Las canciones guardadas en el iPhone: suenan aunque el carro no tenga señal.
    private var downloadedSongs: [MediaItem] { DownloadManager.shared.done.map(\.item).filter(\.isAudio) }

    private func downloadedAlbums(_ api: Api) -> [CPListSection] {
        guard isCurrent(api) else { return [] }
        let albums = Dictionary(grouping: downloadedSongs, by: \.albumKey).map { key, tracks in
            let sorted = tracks.sorted { (($0.disc ?? 1), ($0.track ?? 999), $0.title) < (($1.disc ?? 1), ($1.track ?? 999), $1.title) }
            return Album(id: key, title: sorted[0].albumName, artist: sorted[0].artistName, year: sorted[0].year, tracks: sorted)
        }
        return legacyAlbumPage(albums.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }, offset: 0, api: api)
    }

    private func legacySongs(_ ids: [String], api: Api) async -> [MediaItem] {
        guard isCurrent(api) else { return [] }
        let app = AppModel.shared
        if app.library.music.isEmpty { await app.refresh() }
        guard isCurrent(api) else { return [] }
        return ids.compactMap { app.library.item($0) }.filter(\.isAudio)
    }

    private func albumSections() async -> [CPListSection] {
        let api = AppModel.shared.api
        do {
            let mine: CatalogPage<MusicCatalogRow> = try await api.catalogPage("albums", limit: 40, mine: true)
            guard isCurrent(api) else { return [] }
            if mine.page.total > 0 { return albumPage(mine, mine: true, api: api) }
            let all: CatalogPage<MusicCatalogRow> = try await api.catalogPage("albums", limit: 40)
            guard isCurrent(api) else { return [] }
            return albumPage(all, mine: false, api: api)
        } catch CatalogPageError.legacy {
            return await legacyAlbums(api)
        } catch ApiError.notFound {
            return await legacyAlbums(api)
        } catch ApiError.offline {
            return downloadedAlbums(api)
        } catch { return [] }
    }

    private func legacyAlbums(_ api: Api) async -> [CPListSection] {
        guard isCurrent(api) else { return [] }
        let app = AppModel.shared
        if app.library.albums.isEmpty { await app.refresh() }
        guard isCurrent(api) else { return [] }
        let albums = app.myLibrary.albums.isEmpty ? app.library.albums : app.myLibrary.albums
        let items = albums.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
        return legacyAlbumPage(items, offset: 0, api: api)
    }

    private func legacyAlbumPage(_ albums: [Album], offset: Int, api: Api) -> [CPListSection] {
        let window = CatalogListWindow(count: albums.count, offset: offset, limit: 40)
        var items = albums[window.range].map { a in
            folder(a.title, a.artist, art: a.cover.id) { [weak self] in
                guard let self, self.isCurrent(api) else { return }
                self.showSongs(a.title, a.tracks)
            }
        }
        if let previous = window.previous {
            items.append(folder("Álbumes anteriores", nil, art: nil) { [weak self] in
                guard let self, self.isCurrent(api) else { return }
                self.replaceSections(self.legacyAlbumPage(albums, offset: previous, api: api))
            })
        }
        if let next = window.next {
            items.append(folder("Más álbumes", nil, art: nil) { [weak self] in
                guard let self, self.isCurrent(api) else { return }
                let sections = self.legacyAlbumPage(albums, offset: next, api: api)
                self.replaceSections(sections)
            })
        }
        return [CPListSection(items: items)]
    }

    private func albumPage(_ page: CatalogPage<MusicCatalogRow>, mine: Bool, api: Api) -> [CPListSection] {
        var items = page.rows.map { a in
            folder(a.label, a.artist, art: a.coverId) { [weak self] in
                Task { @MainActor in
                    guard let self, self.isCurrent(api), let origin = self.currentList else { return }
                    do {
                        let tracks = try await api.catalogTracks(a.id, mine: mine)
                        guard self.isCurrent(api), self.currentList === origin else { return }
                        self.showSongs(a.label, tracks)
                    } catch { self.showFailure(api) }
                }
            }
        }
        let navigate: (String, Int) -> CPListItem = { title, offset in
            self.folder(title, nil, art: nil) { [weak self] in
                Task { @MainActor in
                    guard let self, self.isCurrent(api) else { return }
                    // No se cambia la pestaña si el conductor ya navegó a otra pantalla.
                    guard let template = self.currentList else { return }
                    do {
                        let p: CatalogPage<MusicCatalogRow> = try await api.catalogPage("albums", offset: offset,
                            snapshot: page.page.snapshot, limit: 40, mine: mine)
                        guard self.isCurrent(api), self.currentList === template else { return }
                        template.updateSections(self.albumPage(p, mine: mine, api: api))
                    } catch { self.showFailure(api) }
                }
            }
        }
        if page.page.offset > 0 { items.append(navigate("Álbumes anteriores", max(0, page.page.offset - 40))) }
        if let next = page.page.nextOffset { items.append(navigate("Más álbumes", next)) }
        return [CPListSection(items: items)]
    }

    private var currentList: CPListTemplate? {
        if let template = interfaceController?.topTemplate as? CPListTemplate { return template }
        return (interfaceController?.topTemplate as? CPTabBarTemplate)?.selectedTemplate as? CPListTemplate
    }

    private func replaceSections(_ sections: [CPListSection]) {
        // CarPlay limita la profundidad de navegación; paginar en el mismo template.
        currentList?.updateSections(sections)
    }

    private func showFailure(_ api: Api) {
        guard isCurrent(api) else { return }
        let template = CPListTemplate(title: "No se pudo cargar", sections: [])
        template.emptyViewTitleVariants = ["Vuelva atrás e inténtelo de nuevo"]
        interfaceController?.pushTemplate(template, animated: true, completion: nil)
    }

    private func radioSections() async -> [CPListSection] {
        let api = AppModel.shared.api
        let mine = try? await api.myRadio()
        var stations = (mine?.favorites ?? []) + (mine?.recent ?? [])
        var seen = Set<String>()
        stations = stations.filter { seen.insert($0.id).inserted }
        if stations.isEmpty { stations = (try? await api.radio()) ?? [] }
        guard isCurrent(api) else { return [] }
        let items = stations.enumerated().map { i, s -> CPListItem in
            let item = CPListItem(text: s.name, detailText: s.tags?.prefix(2).joined(separator: ", "))
            if let logo = s.logo { loadImage(logo.hasPrefix("http") ? URL(string: logo) : api.url(logo), into: item) }
            item.handler = { [weak self] _, done in
                defer { done() }
                guard let self, self.isCurrent(api) else { return }
                AudioPlayer.shared.play(stations.map { MediaItem(station: $0) }, startAt: i)
                self.showNowPlaying()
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
    private func showSongs(_ title: String, _ songs: [MediaItem], offset: Int = 0, replace: Bool = false) {
        let api = AppModel.shared.api
        guard !songs.isEmpty else {
            let t = CPListTemplate(title: title, sections: [])
            t.emptyViewTitleVariants = ["No hay canciones disponibles"]
            interfaceController?.pushTemplate(t, animated: true, completion: nil)
            return
        }
        let shuffle = CPListItem(text: "Aleatorio", detailText: nil, image: UIImage(systemName: "shuffle"))
        shuffle.handler = { [weak self] _, done in
            defer { done() }
            guard let self, self.isCurrent(api) else { return }
            AudioPlayer.shared.play(songs, shuffle: true)
            self.showNowPlaying()
        }
        let window = CatalogListWindow(count: songs.count, offset: offset, limit: 40)
        var rows = window.range.map { i -> CPListItem in
            let s = songs[i]
            let item = CPListItem(text: s.title, detailText: s.songArtist)
            loadImage(AppModel.shared.api.artURL(s.id), into: item)
            item.handler = { [weak self] _, done in
                defer { done() }
                guard let self, self.isCurrent(api) else { return }
                AudioPlayer.shared.play(songs, startAt: i)
                self.showNowPlaying()
            }
            return item
        }
        if let previous = window.previous {
            rows.append(folder("Canciones anteriores", nil, art: nil) { [weak self] in
                guard let self, self.isCurrent(api) else { return }
                self.showSongs(title, songs, offset: previous, replace: true)
            })
        }
        if let next = window.next {
            rows.append(folder("Más canciones", nil, art: nil) { [weak self] in
                guard let self, self.isCurrent(api) else { return }
                self.showSongs(title, songs, offset: next, replace: true)
            })
        }
        let sections = [CPListSection(items: [shuffle]), CPListSection(items: rows)]
        if replace { replaceSections(sections) }
        else { interfaceController?.pushTemplate(CPListTemplate(title: title, sections: sections), animated: true, completion: nil) }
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
