import SwiftUI

// Podcasts y audiolibros (Música → Podcasts / Audiolibros). Iguales a Android (ui/Listen.kt) y a la web.

private func leftText(_ p: ListenProgress?, _ dur: Double?) -> String {
    if p?.done == true { return "✓ Escuchado" }
    if let p, p.pos > 5, let d = dur, d > 0 { return "Quedan \(minutes(max(60, d - p.pos)))" }
    return dur.map { minutes($0) } ?? ""
}
private func minutes(_ s: Double) -> String {
    let m = Int(s / 60)
    return m >= 60 ? "\(m / 60) h \(m % 60) min" : "\(max(1, m)) min"
}

struct PodcastsView: View {
    @State private var query = ""
    @State private var results: [PodcastResult] = []
    @State private var mine: [PodcastFeed] = []
    @State private var message: String?
    @State private var loading = true
    @State private var open: PodcastFeed?

    var body: some View {
        let pal = AppModel.shared.palette
        let listen = Listen.shared
        List {
            Section {
                HStack {
                    TextField("Buscar podcasts o pegar el enlace RSS", text: $query)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.search)
                        .onSubmit { Task { await search() } }
                    if !query.isEmpty { Button("Buscar") { Task { await search() } } }
                }
                if let message { Text(message).font(.footnote).foregroundStyle(pal.muted) }
                ForEach(results) { r in
                    Button { Task { await subscribe(r.feedUrl) } } label: {
                        HStack(spacing: 12) {
                            ServerImage(url: r.image.flatMap(URL.init(string:)), title: r.title, icon: "mic").frame(width: 56, height: 56)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                            VStack(alignment: .leading) {
                                Text(r.title).foregroundStyle(pal.fg).lineLimit(2)
                                if let a = r.author { Text(a).font(.caption).foregroundStyle(pal.muted).lineLimit(1) }
                            }
                            Spacer()
                            Image(systemName: "plus.circle").foregroundStyle(pal.accent)
                        }
                    }
                }
            }
            .listRowBackground(pal.bg)
            ListenGoalCard().listRowBackground(pal.bg)
            // Lo nuevo sin escuchar de lo que sigue.
            let fresh = mine.flatMap { f in f.episodes.prefix(5).map { (f, $0) } }
                .filter { f, e in listen.progress["e:\(f.id):\(e.id)"]?.done != true }
                .sorted { ($0.1.date ?? 0) > ($1.1.date ?? 0) }.prefix(10)
            if !fresh.isEmpty {
                Section("Episodios nuevos") {
                    let queue = fresh.map { listen.episodeItem($0.1, of: $0.0) }
                    ForEach(Array(fresh.enumerated()), id: \.offset) { i, pair in
                        PodcastEpisodeRow(feed: pair.0, episode: pair.1) { AudioPlayer.shared.play(Array(queue), startAt: i) }
                    }
                }
                .listRowBackground(pal.bg)
            }
            Section("Mis podcasts") {
                if mine.isEmpty && !loading {
                    Text("Todavía no sigue ningún podcast. Búsquelo arriba y tóquelo para suscribirse.").foregroundStyle(pal.muted)
                }
                ForEach(mine) { f in
                    Button { open = f } label: {
                        HStack(spacing: 12) {
                            ServerImage(url: f.image.flatMap(URL.init(string:)), title: f.title, icon: "mic").frame(width: 56, height: 56)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                            VStack(alignment: .leading) {
                                Text(f.title).foregroundStyle(pal.fg).lineLimit(2)
                                if let a = f.author { Text(a).font(.caption).foregroundStyle(pal.muted).lineLimit(1) }
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(pal.muted)
                        }
                    }
                }
            }
            .listRowBackground(pal.bg)
        }
        .listStyle(.plain)
        .navigationDestination(item: $open) { PodcastView(feed: $0, onRemove: { id in mine.removeAll { $0.id == id } }) }
        .task { await load() }
        .refreshable { await load() }
        .navigationTitle("Podcasts")
        .ticoScreen()
    }

    private func load() async {
        loading = true
        await Listen.shared.load()
        mine = (try? await AppModel.shared.api.myPodcasts()) ?? mine
        loading = false
    }
    private func search() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        if q.range(of: "^(https?|feed|itpc|pcast)://", options: [.regularExpression, .caseInsensitive]) != nil { await subscribe(q); return }
        message = "Buscando…"
        do {
            results = try await AppModel.shared.api.searchPodcasts(q)
            message = results.isEmpty ? "No encontré podcasts con ese nombre." : nil
        } catch { message = error.localizedDescription }
    }
    private func subscribe(_ feedUrl: String) async {
        message = "Suscribiendo…"
        do {
            let f = try await AppModel.shared.api.subscribePodcast(feedUrl)
            mine.removeAll { $0.id == f.id }
            mine.insert(f, at: 0)
            results = []; query = ""; message = nil
            open = f
        } catch { message = error.localizedDescription }
    }
}

struct PodcastEpisodeRow: View {
    let feed: PodcastFeed
    let episode: PodcastEpisode
    let play: () -> Void
    var body: some View {
        let pal = AppModel.shared.palette
        let p = Listen.shared.progress["e:\(feed.id):\(episode.id)"]
        let playing = AudioPlayer.shared.current?.id == "ep:\(feed.id):\(episode.id)"
        Button(action: play) {
            HStack(spacing: 12) {
                ServerImage(url: (episode.image ?? feed.image).flatMap(URL.init(string:)), title: feed.title, icon: "mic").frame(width: 48, height: 48)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                VStack(alignment: .leading, spacing: 2) {
                    Text(episode.title).foregroundStyle(playing ? pal.accent : pal.fg).lineLimit(2)
                    Text([episode.date.map { Date(timeIntervalSince1970: $0 / 1000).formatted(date: .abbreviated, time: .omitted) }, leftText(p, episode.duration)]
                        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(pal.muted)
                }
            }
        }
    }
}

struct PodcastView: View {
    let feed: PodcastFeed
    var onRemove: (String) -> Void = { _ in }
    @State private var full: PodcastFeed?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let pal = AppModel.shared.palette
        let f = full ?? feed
        List {
            VStack(spacing: 8) {
                ServerImage(url: f.image.flatMap(URL.init(string:)), title: f.title, icon: "mic").frame(width: 200, height: 200)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                Text(f.title).font(.title2.weight(.bold)).multilineTextAlignment(.center).foregroundStyle(pal.fg)
                if let a = f.author { Text(a).foregroundStyle(pal.muted) }
                if let d = f.description { Text(d).font(.footnote).foregroundStyle(pal.muted).lineLimit(4).multilineTextAlignment(.center) }
            }
            .frame(maxWidth: .infinity).listRowBackground(pal.bg).listRowSeparator(.hidden)
            PodcastAutoToggle(feedId: f.id).listRowBackground(pal.bg)
            let queue = f.episodes.map { Listen.shared.episodeItem($0, of: f) }
            ForEach(Array(f.episodes.enumerated()), id: \.element.id) { i, e in
                PodcastEpisodeRow(feed: f, episode: e) { AudioPlayer.shared.play(queue, startAt: i) }
                    .listRowBackground(pal.bg)
            }
            Section("Mis marcadores") {
                BookmarkRows(prefix: "e:\(f.id):") { bm in
                    if let i = queue.firstIndex(where: { $0.listenKey == bm.key }) { AudioPlayer.shared.play(queue, startAt: i); AudioPlayer.shared.seek(to: bm.t) }
                }
            }
            .listRowBackground(pal.bg)
        }
        .listStyle(.plain)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button(role: .destructive) {
                        Task { try? await AppModel.shared.api.unsubscribePodcast(f.id); onRemove(f.id); dismiss() }
                    } label: { Label("Dejar de seguir", systemImage: "minus.circle") }
                } label: { Image(systemName: "ellipsis.circle") }
            }
        }
        .task { full = try? await AppModel.shared.api.podcast(feed.id) }
        .hidesMiniPlayerAtBottom()
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
    }
}

struct AudiobooksView: View {
    @State private var books: [AudioBook] = []
    @State private var loading = true
    @State private var open: AudioBook?

    var body: some View {
        let app = AppModel.shared
        let pal = app.palette
        let listen = Listen.shared
        let started = books.filter { if let p = listen.progress["b:\($0.id)"] { return p.done != true } else { return false } }
        List {
            ListenGoalCard().listRowBackground(pal.bg)
            if books.isEmpty && !loading {
                Text(app.user?.isAdmin == true
                     ? "Todavía no hay audiolibros. En la página web del servidor, ⚙ Bibliotecas, cree una biblioteca de tipo «Audiolibros» con la carpeta donde los tiene (una carpeta por libro)."
                     : "Todavía no hay audiolibros en TicoVibes.")
                    .foregroundStyle(pal.muted).listRowBackground(pal.bg)
            }
            if !started.isEmpty {
                Section("Seguir escuchando") { ForEach(started) { row($0) } }.listRowBackground(pal.bg)
            }
            Section(started.isEmpty ? "" : "Todos") { ForEach(books) { row($0) } }.listRowBackground(pal.bg)
        }
        .listStyle(.plain)
        .navigationDestination(item: $open) { AudiobookView(book: $0) }
        .task { await load() }
        .refreshable { await load() }
        .navigationTitle("Audiolibros")
        .ticoScreen()
    }

    private func row(_ b: AudioBook) -> some View {
        let pal = AppModel.shared.palette
        let p = Listen.shared.progress["b:\(b.id)"]
        return Button { open = b } label: {
            HStack(spacing: 12) {
                ServerImage(url: b.cover == true ? AppModel.shared.api.url("/api/audiolibros/\(b.id)/portada") : nil, title: b.title, icon: "book.closed")
                    .frame(width: 56, height: 56).clipShape(RoundedRectangle(cornerRadius: 6))
                VStack(alignment: .leading, spacing: 2) {
                    Text(b.title).foregroundStyle(pal.fg).lineLimit(2)
                    Text([b.author, p?.done == true ? "✓ Terminado" : nil].compactMap { $0 }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(pal.muted).lineLimit(1)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.footnote).foregroundStyle(pal.muted)
            }
        }
    }

    private func load() async {
        loading = true
        await Listen.shared.load()
        books = (try? await AppModel.shared.api.audiobooks()) ?? books
        loading = false
    }
}

struct AudiobookView: View {
    let book: AudioBook

    var body: some View {
        let pal = AppModel.shared.palette
        let listen = Listen.shared
        let p = listen.progress["b:\(book.id)"]
        let resume = p?.done == true ? 0 : min(p?.track ?? 0, max(0, book.tracks.count - 1))
        let items = listen.bookItems(book)
        List {
            VStack(spacing: 8) {
                ServerImage(url: book.cover == true ? AppModel.shared.api.url("/api/audiolibros/\(book.id)/portada") : nil, title: book.title, icon: "book.closed")
                    .frame(width: 200, height: 200).clipShape(RoundedRectangle(cornerRadius: 10))
                Text(book.title).font(.title2.weight(.bold)).multilineTextAlignment(.center).foregroundStyle(pal.fg)
                Text([book.author, book.duration.map { minutes($0) }, "\(book.tracks.count) capítulos"].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(pal.muted)
                Button { AudioPlayer.shared.play(items, startAt: resume) } label: {
                    Label(p != nil && p?.done != true ? "Seguir (capítulo \(resume + 1))" : "Escuchar", systemImage: "play.fill")
                }
                .buttonStyle(TicoButtonStyle(palette: pal, filled: true))
                .padding(.top, 8)
            }
            .frame(maxWidth: .infinity).listRowBackground(pal.bg).listRowSeparator(.hidden)
            ListenGoalCard().listRowBackground(pal.bg)
            ForEach(Array(book.tracks.enumerated()), id: \.element.n) { i, t in
                Button { AudioPlayer.shared.play(items, startAt: i) } label: {
                    HStack {
                        Text("\(i + 1). \(t.title)").foregroundStyle(AudioPlayer.shared.current?.id == items[i].id ? pal.accent : pal.fg).lineLimit(2)
                        Spacer()
                        if p?.done != true && p != nil && resume == i { Image(systemName: "bookmark.fill").foregroundStyle(pal.accent) }
                        if let d = t.duration { Text(minutes(d)).font(.caption).foregroundStyle(pal.muted) }
                    }
                }
                .listRowBackground(pal.bg)
            }
            Section("Mis marcadores") {
                BookmarkRows(key: "b:\(book.id)") { bm in
                    let i = min(bm.track ?? 0, max(0, items.count - 1))
                    AudioPlayer.shared.play(items, startAt: i)
                    AudioPlayer.shared.seek(to: bm.t)
                }
            }
            .listRowBackground(pal.bg)
        }
        .listStyle(.plain)
        .hidesMiniPlayerAtBottom()
        .navigationBarTitleDisplayMode(.inline)
        .ticoScreen()
    }
}
