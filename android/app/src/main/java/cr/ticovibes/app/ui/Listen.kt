package cr.ticovibes.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import cr.ticovibes.app.Listen
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.AudioBook
import cr.ticovibes.app.data.ListenProgress
import cr.ticovibes.app.data.PodcastEpisode
import cr.ticovibes.app.data.PodcastFeed
import cr.ticovibes.app.data.PodcastResult
import kotlinx.coroutines.launch

// Podcasts y audiolibros (Música → Podcasts / Audiolibros). Iguales al iPhone (UI/ListenViews.swift) y a la web.

private fun minutes(s: Double): String { val m = (s / 60).toInt(); return if (m >= 60) "${m / 60} h ${m % 60} min" else "${maxOf(1, m)} min" }
private fun leftText(p: ListenProgress?, dur: Double?): String = when {
    p?.done == true -> "✓ Escuchado"
    p != null && p.pos > 5 && dur != null && dur > 0 -> "Quedan " + minutes(maxOf(60.0, dur - p.pos))
    dur != null -> minutes(dur)
    else -> ""
}

@Composable
private fun ListRow(title: String, sub: String, image: String?, api: Api, icon: androidx.compose.ui.graphics.vector.ImageVector, trailing: (@Composable () -> Unit)? = null, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f, onClick = onClick).padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Poster(title, image, api, Modifier.size(56.dp).clip(RoundedCornerShape(6.dp)), icon)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (sub.isNotEmpty()) Text(sub, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        trailing?.invoke()
    }
}

@Composable
private fun EpisodeRow(api: Api, f: PodcastFeed, e: PodcastEpisode, onClick: () -> Unit) {
    val p = Listen.progress["e:${f.id}:${e.id}"]
    val date = e.date?.let { java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM, java.util.Locale("es", "CR")).format(java.util.Date(it)) }
    ListRow(e.title, listOfNotNull(date, leftText(p, e.duration).ifEmpty { null }).joinToString(" · "), e.image ?: f.image, api, Icons.Filled.Mic, onClick = onClick)
}

@Composable
fun PodcastsSection(api: Api) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var q by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<PodcastResult>>(emptyList()) }
    var mine by remember { mutableStateOf<List<PodcastFeed>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var message by remember { mutableStateOf<String?>(null) }
    var open by remember { mutableStateOf<PodcastFeed?>(null) }
    LaunchedEffect(Unit) {
        Listen.load(api)
        mine = runCatching { api.myPodcasts() }.getOrDefault(mine)
        loading = false
    }
    fun subscribe(url: String) = scope.launch {
        message = "Suscribiendo…"
        runCatching { api.subscribePodcast(url) }
            .onSuccess { f -> mine = listOf(f) + mine.filter { it.id != f.id }; results = emptyList(); q = ""; message = null; open = f }
            .onFailure { message = it.message ?: "No se pudo suscribir" }
    }
    fun search() {
        val v = q.trim()
        if (v.isEmpty()) return
        if (Regex("^(https?|feed|itpc|pcast)://", RegexOption.IGNORE_CASE).containsMatchIn(v)) { subscribe(v); return }
        message = "Buscando…"
        scope.launch {
            runCatching { api.searchPodcasts(v) }
                .onSuccess { results = it; message = if (it.isEmpty()) "No encontré podcasts con ese nombre." else null }
                .onFailure { message = it.message ?: "No se pudo buscar" }
        }
    }
    val f = open
    if (f != null) {
        BackHandler { open = null }
        PodcastDetail(api, f, onRemove = { mine = mine.filter { it.id != f.id }; open = null })
        return
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            OutlinedTextField(q, { q = it }, placeholder = { Text("Buscar podcasts o pegar el enlace RSS") }, singleLine = true,
                keyboardActions = closeKeyboard { search() }, leadingIcon = { Icon(Icons.Filled.Search, null) },
                trailingIcon = { if (q.isNotEmpty()) IconButton({ search() }) { Icon(Icons.Filled.ArrowForward, "Buscar") } },
                shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp).tvTypeOnClick())
            message?.let { Text(it, color = CR.Texto2, modifier = Modifier.padding(8.dp)) }
        }
        items(results, key = { "r" + it.feedUrl }) { r ->
            ListRow(r.title, r.author ?: "", r.image, api, Icons.Filled.Mic, trailing = { Icon(Icons.Filled.AddCircleOutline, null, tint = CR.Rojo) }) { subscribe(r.feedUrl) }
        }
        val fresh = mine.flatMap { feed -> feed.episodes.take(5).map { feed to it } }
            .filter { (feed, e) -> Listen.progress["e:${feed.id}:${e.id}"]?.done != true }
            .sortedByDescending { it.second.date ?: 0 }.take(10)
        if (fresh.isNotEmpty()) {
            item { SectionTitle("Episodios nuevos") }
            itemsIndexed(fresh, key = { _, it -> "n" + it.first.id + it.second.id }) { i, (feed, e) ->
                EpisodeRow(api, feed, e) { Listen.play(ctx, fresh.map { Listen.episodeItem(api, it.first, it.second) }, i) }
            }
        }
        item { ListenGoalCard(api) }
        item { SectionTitle("Mis podcasts") }
        if (mine.isEmpty() && !loading) item {
            Text("Todavía no sigue ningún podcast. Búsquelo arriba y tóquelo para suscribirse.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
        }
        items(mine, key = { "m" + it.id }) { feed ->
            ListRow(feed.title, feed.author ?: "", feed.image, api, Icons.Filled.Mic, trailing = { Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2) }) { open = feed }
        }
    }
}

@Composable
private fun PodcastDetail(api: Api, feed: PodcastFeed, onRemove: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var f by remember(feed.id) { mutableStateOf(feed) }
    LaunchedEffect(feed.id) { runCatching { api.podcast(feed.id) }.onSuccess { f = it } }
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 12.dp), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            Column(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Poster(f.title, f.image, api, Modifier.size(200.dp).clip(RoundedCornerShape(10.dp)), Icons.Filled.Mic)
                Spacer(Modifier.height(10.dp))
                Text(f.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                f.author?.let { Text(it, color = CR.Texto2) }
                f.description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = CR.Texto2, maxLines = 4, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center) }
                TextButton({ scope.launch { runCatching { api.unsubscribePodcast(f.id) }; onRemove() } }) { Text("Dejar de seguir", color = CR.Rojo) }
            }
        }
        // El episodio nuevo se guarda solo en el server (suena sin esperar).
        item { PodcastAutoToggle(api, f.id) }
        itemsIndexed(f.episodes, key = { _, e -> e.id }) { i, e ->
            EpisodeRow(api, f, e) { Listen.play(ctx, f.episodes.map { Listen.episodeItem(api, f, it) }, i) }
        }
        item { SectionTitle("Mis marcadores") }
        item {
            BookmarkList(api, prefix = "e:${f.id}:") { bm ->
                val queue = f.episodes.map { Listen.episodeItem(api, f, it) }
                val i = queue.indexOfFirst { it.mediaMetadata.extras?.getString("listen") == bm.key }
                if (i >= 0) Listen.play(ctx, queue, i, (bm.t * 1000).toLong())
            }
        }
    }
}

@Composable
fun AudiobooksSection(api: Api, isAdmin: Boolean) {
    var books by remember { mutableStateOf<List<AudioBook>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var open by remember { mutableStateOf<AudioBook?>(null) }
    LaunchedEffect(Unit) {
        Listen.load(api)
        books = runCatching { api.audiobooks() }.getOrDefault(books)
        loading = false
    }
    val b = open
    if (b != null) {
        BackHandler { open = null }
        AudiobookDetail(api, b)
        return
    }
    val cover = { x: AudioBook -> if (x.cover) api.withToken("${api.baseUrl}/api/audiolibros/${x.id}/portada") else null }
    val started = books.filter { Listen.progress["b:${it.id}"]?.let { p -> !p.done } == true }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        item { ListenGoalCard(api) }
        if (books.isEmpty() && !loading) item {
            Text(if (isAdmin) "Todavía no hay audiolibros. En la página web del servidor, ⚙ Bibliotecas, cree una biblioteca de tipo «Audiolibros» con la carpeta donde los tiene (una carpeta por libro)."
                else "Todavía no hay audiolibros en TicoVibes.", color = CR.Texto2, modifier = Modifier.padding(16.dp))
        }
        if (started.isNotEmpty()) {
            item { SectionTitle("Seguir escuchando") }
            items(started, key = { "s" + it.id }) { x -> ListRow(x.title, x.author ?: "", cover(x), api, Icons.AutoMirrored.Filled.MenuBook) { open = x } }
            item { SectionTitle("Todos") }
        }
        items(books, key = { it.id }) { x ->
            val done = Listen.progress["b:${x.id}"]?.done == true
            ListRow(x.title, listOfNotNull(x.author, if (done) "✓ Terminado" else null).joinToString(" · "), cover(x), api, Icons.AutoMirrored.Filled.MenuBook,
                trailing = { Icon(Icons.Filled.ChevronRight, null, tint = CR.Texto2) }) { open = x }
        }
    }
}

@Composable
private fun AudiobookDetail(api: Api, b: AudioBook) {
    val ctx = LocalContext.current
    val p = Listen.progress["b:${b.id}"]
    val resume = if (p == null || p.done) 0 else (p.track ?: 0).coerceIn(0, maxOf(0, b.tracks.size - 1))
    val items = remember(b.id) { Listen.bookItems(api, b) }
    LazyColumn(Modifier.fillMaxSize().padding(horizontal = 12.dp), contentPadding = PaddingValues(bottom = 110.dp)) {
        item {
            Column(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Poster(b.title, if (b.cover) api.withToken("${api.baseUrl}/api/audiolibros/${b.id}/portada") else null, api,
                    Modifier.size(200.dp).clip(RoundedCornerShape(10.dp)), Icons.AutoMirrored.Filled.MenuBook)
                Spacer(Modifier.height(10.dp))
                Text(b.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                Text(listOfNotNull(b.author, b.duration?.let { minutes(it) }, "${b.tracks.size} capítulos").joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall, color = CR.Texto2)
                Spacer(Modifier.height(12.dp))
                TvButton(if (p != null && !p.done) "Seguir (capítulo ${resume + 1})" else "Escuchar", Icons.Filled.PlayArrow, primary = true) {
                    Listen.play(ctx, items, resume)
                }
                Spacer(Modifier.height(8.dp))
            }
        }
        item { ListenGoalCard(api) }
        itemsIndexed(b.tracks, key = { _, t -> t.n }) { i, t ->
            Row(Modifier.fillMaxWidth().tvFocusable(RoundedCornerShape(6.dp), grow = 1.01f) { Listen.play(ctx, items, i) }.padding(horizontal = 8.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text("${i + 1}. ${t.title}", Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (p != null && !p.done && resume == i) Icon(Icons.Filled.Bookmark, null, tint = CR.Rojo, modifier = Modifier.padding(horizontal = 6.dp))
                t.duration?.let { Text(minutes(it), style = MaterialTheme.typography.bodySmall, color = CR.Texto2) }
            }
            HorizontalDivider(color = CR.AzulPanel)
        }
        item { SectionTitle("Mis marcadores") }
        item {
            BookmarkList(api, key = "b:${b.id}") { bm ->
                val i = (bm.track ?: 0).coerceIn(0, maxOf(0, items.size - 1))
                Listen.play(ctx, items, i, (bm.t * 1000).toLong())
            }
        }
    }
}
