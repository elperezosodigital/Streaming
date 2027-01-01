package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.launch
import kotlinx.coroutines.ensureActive
import cr.ticovibes.app.data.catalogPage

/**
 * Pestaña TV del celular y la tablet (pedido de Hernan, 2026-12-12): películas y series juntas y a la vez
 * separadas, estilo Netflix. Arriba Inicio · Series · Películas · Mi lista; portada grande con Reproducir y
 * Mi lista; filas de Continuar viendo, Top 10, Porque viste…, Nuevo en TicoVibes y géneros.
 * Igual que el iPhone (TVTabView.swift). La tele tiene su propio diseño en TvHome.kt.
 */
private enum class PhoneTvView(val label: String) { Inicio("Inicio"), Series("Series"), Peliculas("Películas"), MiLista("Mi lista") }

@Composable
fun PhoneTvTab(lib: Library, api: Api, prefs: Prefs, refreshTick: Int, nav: Nav, offline: Boolean = false) {
    var view by rememberSaveable { mutableStateOf(PhoneTvView.Inicio) }
    var q by rememberSaveable { mutableStateOf("") }
    var searchSeries by rememberSaveable { mutableStateOf(false) }
    var myList by remember(prefs.userId) { mutableStateOf(prefs.myList) }
    val toggle: (Title) -> Unit = { t ->
        myList = if (t.key in myList) myList - t.key else listOf(t.key) + myList
        prefs.myList = myList
    }
    var verJuntos by remember { mutableStateOf(false) }
    var explore by remember { mutableStateOf<Api.Explore?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader) { explore = runCatching { api.explore() }.getOrNull() }
    val all = remember(lib) { titlesOf(lib, null) }

    Column(Modifier.fillMaxSize()) {
        OutlinedTextField(q, { q = it }, placeholder = { Text("Buscar películas y series") }, singleLine = true,
            keyboardActions = closeKeyboard(),
            leadingIcon = { Icon(Icons.Filled.Search, null) },
            trailingIcon = { if (q.isNotEmpty()) IconButton({ q = "" }) { Icon(Icons.Filled.Close, "Borrar") } },
            shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp).tvTypeOnClick())
        val n = q.trim().lowercase()
        // Por lo que trata y por frases dichas (IaUi.kt), debajo de lo que coincide por nombre. Igual que el iPhone.
        val ia = rememberIaSearch(q, api, lib)
        if (n.isNotEmpty()) {
            val found = all.filter { it.name.lowercase().contains(n) || (it.show?.episodes?.any { e -> e.title.lowercase().contains(n) } == true) }
                .sortedBy { it.name.lowercase() }
            Row(Modifier.fillMaxWidth()) {
                UnderlineTab("Películas", !searchSeries) { searchSeries = false }
                UnderlineTab("Series", searchSeries) { searchSeries = true }
            }
            val matching = remember(found, searchSeries) { found.filter { (it.show != null) == searchSeries } }
            val catalog = rememberCatalogBrowse(api, searchSeries, matching, refreshTick,
                offline || cr.ticovibes.app.data.Route.away, q.trim())
            val skip = catalog.rows.map { it.key }.toSet()
            TitleGrid(catalog.rows, api, nav) {
                CatalogBrowseControls(catalog)
                IaSearchSection(ia, api, nav, skip)
            }
            return@Column
        }
        Row(Modifier.padding(start = 2.dp, bottom = 4.dp).horizontalScroll(rememberScrollState())) {
            PhoneTvView.entries.forEach { v -> UnderlineTab(v.label, v == view) { view = v } }
            UnderlineTab("Ver juntos", cr.ticovibes.app.VerJuntos.code != null) { verJuntos = true }
            // Fotos de la casa (si el administrador agregó la biblioteca); fuera de casa no. Igual que en el iPhone.
            if (cr.ticovibes.app.IaExtras.f.fotos && !cr.ticovibes.app.data.Route.away) UnderlineTab("Fotos", false) { nav.openFotos() }
        }
        if (verJuntos) VerJuntosDialog { verJuntos = false }
        if (all.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(24.dp), Alignment.Center) {
                Text(if (cr.ticovibes.app.data.Route.away) "Fuera de casa solo se ven las películas y series que descargó en este aparato."
                     else "Todavía no hay películas ni series.", color = CR.Texto2, textAlign = TextAlign.Center)
            }
            return@Column
        }
        when (view) {
            PhoneTvView.MiLista -> {
                ResolveIds(api, lib, remember(myList) { myList.map { it.drop(2) } })
                val mine = myList.mapNotNull { lib.title(it) }
                if (mine.isEmpty()) Text("Toque “Mi lista” en una película o serie para guardarla aquí.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
                else TitleGrid(mine, api, nav)
            }
            else -> PhoneBrowse(lib, if (view == PhoneTvView.Series) true else if (view == PhoneTvView.Peliculas) false else null,
                api, prefs, refreshTick, nav, explore, myList, toggle, offline)
        }
    }
}

@Composable
private fun TitleGrid(list: List<Title>, api: Api, nav: Nav, footer: (@Composable () -> Unit)? = null) {
    LazyVerticalGrid(GridCells.Adaptive(110.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
        items(list.size) { i -> val t = list[i]; MediaCard(t.name, t.year?.toString(), t.poster(api), api, width = 140.dp, badges = t.badges) { t.open(nav) } }
        if (footer != null) item(span = { GridItemSpan(maxLineSpan) }) { footer() }
    }
}

@Composable
private fun PhoneBrowse(lib: Library, which: Boolean?, api: Api, prefs: Prefs, refreshTick: Int, nav: Nav, explore: Api.Explore?,
                        myList: List<String>, toggle: (Title) -> Unit, offline: Boolean) {
    val all = remember(lib, which) { titlesOf(lib, which) }
    var genre by rememberSaveable(which) { mutableStateOf<String?>(null) }
    val genres = remember(all, lib.catalogGenres) {
        lib.catalogGenres.ifEmpty { all.flatMap { it.genres }.groupingBy { it }.eachCount().entries.sortedByDescending { it.value }.map { it.key } }
    }
    val g = genre
    val shelf = remember(all, g) { if (g == null) all else all.filter { g in it.genres } }
    val catalog = rememberCatalogBrowse(api, which, shelf, refreshTick, offline || cr.ticovibes.app.data.Route.away, genre = g)
    fun wanted(t: Title?) = t?.takeIf { which == null || it.isShow == which }
    fun byKey(key: String) = wanted(lib.title(key))
    fun titleOfItem(id: String) = wanted(lib.titleOfItem(id))
    Column(Modifier.fillMaxSize()) {
        if (which != null && genres.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 4.dp)) {
            (listOf<String?>(null) + genres).forEach { g -> UnderlineTab(g ?: "Todos", g == genre) { genre = g } }
        }
        if (g != null) { TitleGrid(catalog.rows, api, nav) { CatalogBrowseControls(catalog) }; return@Column }
        if (all.isEmpty()) {
            Text(if (which == true) "No hay series aquí." else "No hay películas aquí.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
            return@Column
        }
        val day = (System.currentTimeMillis() / 86_400_000L).toInt()
        val hero = remember(all, day) { all.filter { it.backdropPath != null }.ifEmpty { all }.let { it[day % it.size] } }
        var hideTick by remember { mutableIntStateOf(0) }
        val scope = rememberCoroutineScope()
        val ctx = androidx.compose.ui.platform.LocalContext.current
        val continuing = remember(lib, lib.revision, refreshTick, which, hideTick) {
            prefs.continueWatching().mapNotNull { lib.byId(it) }.filter { which == null || it.isEpisode == which }.distinctBy { it.seriesKey ?: it.id }.take(20)
        }
        val mine = myList.mapNotNull { byKey(it) }
        val topIds = explore?.topVideo.orEmpty().mapNotNull { titleOfItem(it) }.distinctBy { it.key }
        val newest = remember(all) { all.sortedByDescending { it.added }.take(20) }
        LaunchedEffect(api.baseUrl, api.authHeader, refreshTick) { Descubrir.load(api, force = true) }
        val recs = recRows(::byKey)
        val because = remember(continuing, all, lib.revision) {
            val seen = continuing.firstNotNullOfOrNull { titleOfItem(it.id) } ?: return@remember null
            val like = all.filter { it.key != seen.key && it.genres.any { x -> x in seen.genres } }.take(15)
            if (like.isEmpty()) null else seen to like
        }
        val cols = (androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp / 132).coerceIn(2, 8)
        // Inicio: las filas en el orden que dejó el administrador (con las de temporada, canales 24/7 y escenas).
        // Si el server es viejo y no las manda, queda como antes. Igual que el iPhone.
        val serverRows = if (which == null) rememberHomeRows(api, refreshTick) else null
        ResolveIds(api, lib, remember(lib, refreshTick, myList, serverRows, explore, Descubrir.recs) { homeIds(lib, prefs, myList, serverRows, explore) }, series = true)
        val own = if (which == null) rememberOwnChannels(api, refreshTick) else emptyList()
        val scenes = if (which == null) rememberSharedScenes(api, refreshTick) else emptyList()
        val continuingRow: LazyListScope.() -> Unit = {
            if (continuing.isNotEmpty()) item(key = "continuar") {
                SectionTitle("Continuar viendo")
                LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                    items(continuing, key = { "c" + it.id }) { item ->
                        // ✕: quitar de esta fila sin perder el minuto.
                        MediaCard(item.series ?: item.title, item.episodeLabel() ?: "Seguir viendo", api.posterUrl(item), api,
                            progress = prefs.progress(item.id), onRemove = { scope.launch { hideFromContinue(item, lib, prefs, api); hideTick++ } }) {
                            scope.launchOrSay(ctx) { val q = loadQueue(api, lib, item); if (sameSession(ctx, api)) nav.play(q, q.indexOfFirst { it.id == item.id }.coerceAtLeast(0), true) }
                        }
                    }
                }
            }
        }
        val recsRows: LazyListScope.() -> Unit = {
            if (recs.isNotEmpty()) recs.forEach { (title, list) -> posterRow(title, list.take(20), api, nav) }
            else because?.let { (seen, like) -> posterRow("Porque viste ${seen.name}", like, api, nav) }
        }
        val rows = serverRows
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
            item { PhoneHero(hero, lib, api, prefs, nav, hero.key in myList) { toggle(hero) } }
            if (which == null && rows != null) {
                val used = mutableSetOf("Mi lista", "Nuevo en TicoVibes", "Continuar viendo")
                rows.forEach { r ->
                    when (r.kind) {
                        "continuar" -> continuingRow()
                        "titulos" -> if (used.add(r.title)) posterRow(r.title, r.ids.mapNotNull { byKey("m:$it") ?: byKey("s:$it") }, api, nav)
                        "canales" -> if (own.isNotEmpty()) item(key = "own") { OwnChannelsRow(api, own, r.title) }
                        "escenas" -> if (scenes.isNotEmpty()) item(key = "escenas") {
                            SectionTitle(r.title)
                            LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) { items(scenes, key = { "e" + it.id }) { SceneCard(it, api, 220.dp) } }
                        }
                        "recomendadas" -> { recs.forEach { used.add(it.first) }; recsRows() }
                        "recientes" -> posterRow("Nuevo en TicoVibes", newest, api, nav, tags = true)
                    }
                }
                posterRow("Mi lista", mine, api, nav)
                phoneTop10(topIds.filter { it.isShow }, "Top 10 series entre tus amigos", api, nav)
                phoneTop10(topIds.filter { !it.isShow }, "Top 10 películas entre tus amigos", api, nav)
                val watching = explore?.watching.orEmpty().mapNotNull { w -> titleOfItem(w.id)?.let { w.name to it } }
                if (watching.isNotEmpty()) item(key = "watching") {
                    SectionTitle("Lo que están viendo los demás")
                    LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                        items(watching, key = { (n, t) -> "w$n${t.key}" }) { (n, t) ->
                            MediaCard(t.name, "Lo está viendo $n", t.poster(api), api) { t.open(nav) }
                        }
                    }
                }
                genres.take(6).filter { it !in used }.forEach { gn -> genreRow(gn, which, lib, all, refreshTick, api, nav) }
                return@LazyColumn
            }
            continuingRow()
            posterRow("Mi lista", mine, api, nav)
            if (which != false) phoneTop10(topIds.filter { it.isShow }, "Top 10 series entre tus amigos", api, nav)
            if (which != true) phoneTop10(topIds.filter { !it.isShow }, "Top 10 películas entre tus amigos", api, nav)
            // Recomendaciones del servidor (me gusta y lo visto); si aún no hay, lo parecido a lo último que vio.
            if (recs.isNotEmpty()) recs.forEach { (title, list) -> posterRow(title, list.take(20), api, nav) }
            else because?.let { (seen, like) -> posterRow("Porque viste ${seen.name}", like, api, nav) }
            posterRow("Nuevo en TicoVibes", newest, api, nav, tags = true)
            // «Se va pronto»: lo que el administrador va a quitar, con la fecha de salida. Igual que iPhone.
            val leaving = lib.leaving.mapNotNull { l -> byKey((if (l.kind == "show") "s:" else "m:") + l.id)?.let { it to l.dateText } }
            posterRow("Se va pronto", leaving.map { it.first }, api, nav, subtitles = leaving.associate { it.first.key to it.second })
            if (which == null) {
                val watching = explore?.watching.orEmpty().mapNotNull { w -> titleOfItem(w.id)?.let { w.name to it } }
                if (watching.isNotEmpty()) item {
                    SectionTitle("Lo que están viendo los demás")
                    LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
                        items(watching, key = { (n, t) -> "w$n${t.key}" }) { (n, t) ->
                            MediaCard(t.name, "Lo está viendo $n", t.poster(api), api) { t.open(nav) }
                        }
                    }
                }
            }
            genres.take(6).filter { gn -> recs.none { it.first == gn } }.forEach { gn -> genreRow(gn, which, lib, all, refreshTick, api, nav) }
            // Todo el catálogo de la A a la Z (se perdió en el rediseño: antes era «Todas las películas / series»). Igual que iPhone.
            if (which != null) {
                item(key = "todas") { SectionTitle(if (which) "Todas las series" else "Todas las películas") }
                val az = catalog.rows
                items(az.chunked(cols), key = { "az" + it.first().key }) { row ->
                    Row(Modifier.fillMaxWidth()) {
                        row.forEach { t ->
                            Box(Modifier.weight(1f)) { MediaCard(t.name, t.year?.toString(), t.poster(api), api, width = 124.dp, badges = t.badges) { t.open(nav) } }
                        }
                        repeat(cols - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
                item(key = "az-controls") { CatalogBrowseControls(catalog) }
            }
        }
    }
}

private fun LazyListScope.posterRow(title: String, list: List<Title>, api: Api, nav: Nav, tags: Boolean = false, subtitles: Map<String, String> = emptyMap()) {
    if (list.isEmpty()) return
    item(key = "r:$title") { PosterRow(title, list, api, nav, tags, subtitles) }
}

private fun LazyListScope.genreRow(genre: String, which: Boolean?, lib: Library, all: List<Title>, tick: Int, api: Api, nav: Nav) {
    item(key = "g:$genre") {
        val list = rememberGenreTitles(api, lib, all, genre, which, tick)
        if (list.size >= 2) PosterRow(genre, list, api, nav)
    }
}

@Composable
private fun PosterRow(title: String, list: List<Title>, api: Api, nav: Nav, tags: Boolean = false, subtitles: Map<String, String> = emptyMap()) {
    Column {
        SectionTitle(title)
        LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
            items(list, key = { "p$title" + it.key }) { t ->
                Box {
                    MediaCard(t.name, subtitles[t.key] ?: listOfNotNull(t.year?.toString(), t.ratings).joinToString(" · ").ifBlank { null }, t.poster(api), api, width = 124.dp, badges = t.badges) { t.open(nav) }
                    if (tags) Text(newTag(t), fontSize = 9.sp, fontWeight = FontWeight.Black, color = CR.OnAcento, maxLines = 1,
                        modifier = Modifier.padding(start = 6.dp, top = 6.dp).width(112.dp).background(CR.Rojo).padding(vertical = 2.dp),
                        textAlign = TextAlign.Center)
                }
            }
        }
    }
}

private fun LazyListScope.phoneTop10(list: List<Title>, title: String, api: Api, nav: Nav) {
    if (list.isEmpty()) return
    item(key = "top:$title") {
        SectionTitle(title)
        LazyRow(contentPadding = PaddingValues(horizontal = 4.dp)) {
            itemsIndexed(list.take(10), key = { _, t -> "top" + t.key }) { i, t ->
                Row(Modifier.padding(end = 6.dp), verticalAlignment = Alignment.Bottom) {
                    Text("${i + 1}", fontSize = 76.sp, fontWeight = FontWeight.Black, lineHeight = 70.sp,
                        style = TextStyle(drawStyle = Stroke(width = 4f)), color = CR.Texto2, modifier = Modifier.offset(x = 10.dp))
                    Box(Modifier.width(104.dp).aspectRatio(2f / 3f).clip(RoundedCornerShape(8.dp)).tvFocusable(RoundedCornerShape(8.dp)) { t.open(nav) }) {
                        Poster(t.name, t.poster(api), api, Modifier.fillMaxSize())
                    }
                }
            }
        }
    }
}

/** Portada: en el celular el póster vertical, en la tablet la imagen ancha; encima, título y los botones. */
@Composable
private fun PhoneHero(t: Title, lib: Library, api: Api, prefs: Prefs, nav: Nav, inList: Boolean, onList: () -> Unit) {
    val openTrailer = rememberTrailerOpener(api)
    val play = rememberPlayTitle(api, lib, prefs, nav)
    BoxWithConstraints(Modifier.fillMaxWidth().padding(6.dp)) {
        val wide = maxWidth > 600.dp
        Box(Modifier.fillMaxWidth().aspectRatio(if (wide) 16f / 6f else 4f / 5f).clip(RoundedCornerShape(14.dp))
            .tvFocusable(RoundedCornerShape(14.dp), grow = 1.01f) { t.open(nav) }) {
            Poster(t.name, if (wide) t.image(api) else t.poster(api), api, Modifier.fillMaxSize())
            HeroTrailer(t, api, Modifier.fillMaxSize())
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.45f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.88f))))
            Column(Modifier.align(if (wide) Alignment.BottomStart else Alignment.BottomCenter).padding(16.dp),
                horizontalAlignment = if (wide) Alignment.Start else Alignment.CenterHorizontally) {
                Text(if (t.isShow) "SERIE" else "PELÍCULA", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.White.copy(alpha = 0.8f), letterSpacing = 1.5.sp)
                Text(t.name, fontSize = 26.sp, lineHeight = 28.sp, fontWeight = FontWeight.Black, color = Color.White, maxLines = 2,
                    overflow = TextOverflow.Ellipsis, textAlign = if (wide) TextAlign.Start else TextAlign.Center)
                val info = (listOfNotNull(ageLabel(t.age)) + t.genres.take(3)).joinToString(" · ")
                if (info.isNotEmpty()) Text(info, fontSize = 13.sp, color = Color.White.copy(alpha = 0.85f))
                Spacer(Modifier.height(12.dp))
                val target = if (t.show?.episodes?.isEmpty() == true) null else playTarget(t, prefs)
                val ep = target?.let { it.first[it.second] }
                val resume = ep?.let { prefs.position(it.id) > 0 } == true
                val label = when {
                    ep == null -> "Ver"
                    t.isShow -> ((if (resume) "Continuar " else "Ver ") + (ep.episodeLabel() ?: "")).trim()
                    resume -> "Seguir viendo"
                    else -> "Reproducir"
                }
                Row(if (wide) Modifier else Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    HeroButton(label, Icons.Filled.PlayArrow, true, if (wide) Modifier else Modifier.weight(1f)) {
                        play(t)
                    }
                    HeroButton("Mi lista", if (inList) Icons.Filled.Check else Icons.Filled.Add, false, if (wide) Modifier else Modifier.weight(1f), onList)
                    TrailerRef.of(t)?.let { tr -> HeroButton("Tráiler", TrailerIcon, false, if (wide) Modifier else Modifier.weight(1f)) { openTrailer(tr) } }
                }
                RateButtons(t.id, api, compact = true, tint = Color.White)
            }
        }
    }
}

/** Botones de la portada: rectángulos con esquinas suaves (sin forma de pastilla). */
@Composable
private fun HeroButton(text: String, icon: androidx.compose.ui.graphics.vector.ImageVector, primary: Boolean, modifier: Modifier, onClick: () -> Unit) {
    Row(modifier.clip(RoundedCornerShape(6.dp)).background(if (primary) Color.White else Color.White.copy(alpha = 0.22f))
        .tvFocusable(RoundedCornerShape(6.dp), onClick = onClick).padding(horizontal = 18.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        val c = if (primary) Color.Black else Color.White
        Icon(icon, null, tint = c, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(6.dp))
        Text(text, color = c, fontWeight = FontWeight.Bold, maxLines = 1)
    }
}

internal class CatalogBrowseState {
    var offset by mutableIntStateOf(0)
    var snapshot by mutableStateOf<String?>(null)
    var retry by mutableIntStateOf(0)
    var rows by mutableStateOf<List<Title>>(emptyList())
    var total by mutableIntStateOf(0)
    var busy by mutableStateOf(true)
    var error by mutableStateOf<String?>(null)
    var legacy by mutableStateOf(false)
}

@Composable
internal fun rememberCatalogBrowse(api: Api, series: Boolean?, all: List<Title>, refreshTick: Int, local: Boolean, query: String = "", genre: String? = null): CatalogBrowseState {
    val state = remember(api.baseUrl, api.authHeader, series, refreshTick, local, query, genre) { CatalogBrowseState() }
    val legacy = remember(all) { all.sortedBy { it.name.lowercase() } }
    LaunchedEffect(state, state.offset, state.retry, local, legacy) {
        if (series == null) return@LaunchedEffect
        state.busy = true
        state.error = null
        state.rows = emptyList()
        try {
            if (local || state.legacy) {
                state.total = legacy.size
                state.offset = minOf(state.offset, maxOf(0, (legacy.size - 1) / 60 * 60))
                state.rows = legacy.drop(state.offset).take(60)
            } else {
                if (query.isNotBlank()) kotlinx.coroutines.delay(250)
                val page = api.catalogPage(if (series) "shows" else "movies", state.offset, state.snapshot, q = query, genre = genre)
                // El transporte bloqueante puede acabar después de salir de la pantalla.
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
                state.rows = page.rows.map { row ->
                    if (series) summaryTitle(row) else Title(cr.ticovibes.app.data.MediaItem.fromJson(row), null)
                }
                state.total = page.total
                state.snapshot = page.snapshot
            }
        } catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel }
        catch (e: cr.ticovibes.app.data.LegacyCatalogException) {
            state.legacy = true
            state.total = legacy.size
            state.rows = legacy.drop(state.offset).take(60)
        } catch (e: Exception) {
            if (e is cr.ticovibes.app.data.ApiHttpException && e.status == 409 && state.offset != 0) {
                state.offset = 0; state.snapshot = null; state.retry++
            } else state.error = e.message ?: "No se pudo consultar el catálogo."
        } finally {
            state.busy = false
        }
    }
    return state
}

@Composable
internal fun CatalogBrowseControls(state: CatalogBrowseState) {
    if (state.busy) {
        CircularProgressIndicator(Modifier.padding(12.dp))
    } else if (state.error != null) {
        Column(Modifier.padding(12.dp)) {
            Text(state.error.orEmpty(), color = CR.Texto2)
            TvButton("Reiniciar catálogo", Icons.Filled.Refresh) {
                state.offset = 0; state.snapshot = null; state.retry++; state.busy = true
            }
        }
    } else if (state.total == 0) {
        Text("No hay títulos.", color = CR.Texto2, modifier = Modifier.padding(12.dp))
    } else if (state.total > 60) {
        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            if (state.offset > 0) TvButton("Anterior", Icons.Filled.ArrowBack, primary = false) {
                state.offset -= 60; state.busy = true; state.rows = emptyList()
            }
            Spacer(Modifier.weight(1f))
            Text("${state.offset + 1}–${minOf(state.offset + 60, state.total)} de ${state.total}")
            Spacer(Modifier.weight(1f))
            if (state.offset + 60 < state.total) TvButton("Siguiente", Icons.Filled.ArrowForward, primary = false) {
                state.offset += 60; state.busy = true; state.rows = emptyList()
            }
        }
    }
}
