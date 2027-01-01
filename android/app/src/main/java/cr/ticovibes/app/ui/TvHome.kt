@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package cr.ticovibes.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateDpAsState
import kotlinx.coroutines.flow.first
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.composed
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import cr.ticovibes.app.data.catalogPage
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs
import cr.ticovibes.app.data.Show
import kotlinx.coroutines.launch

/*
 * Fire TV con diseño tipo Netflix (2026-12-12, pedido de Hernan; solo en la tele, el celular sigue igual):
 * barra arriba con Buscar, Inicio, Series, Películas, Música y Mi lista, y la foto para Perfil.
 * Inicio junta películas y series (cada una con su etiqueta); Series y Películas muestran solo lo suyo
 * con un filtro de género. Música tiene Escuchar ahora y Mi biblioteca; En vivo junta la TV y la radio.
 */

/**
 * Adónde baja el control desde la barra de arriba. En Inicio, Series y Películas el contenido empieza
 * detrás de la barra (la portada llega hasta arriba), así que Compose no lo ve "debajo" y la flecha
 * abajo no hacía nada. La pantalla de abajo marca su primer botón con [tvEntry] y la barra baja ahí.
 */
class TvEntry {
    val requester = FocusRequester()
    var count by mutableIntStateOf(0)
}

/** Flecha arriba: va directo a [to] (si hay) en vez de buscar hacia arriba. */
fun Modifier.upTo(to: FocusRequester?, enabled: Boolean = true): Modifier = if (to == null || !enabled) this else onKeyEvent { e ->
    if (e.key == Key.DirectionUp && e.type == KeyEventType.KeyDown) runCatching { to.requestFocus() }.isSuccess else false
}

fun Modifier.tvEntry(e: TvEntry?): Modifier = if (e == null) this else this.then(composed {
    DisposableEffect(e) { e.count++; onDispose { e.count-- } }
    Modifier.focusRequester(e.requester)
})

enum class TvTab(val label: String) { Buscar(""), Inicio("Inicio"), Series("Series"), Peliculas("Películas"), EnVivo("En vivo"), Musica("Música"), MiLista("Mi lista"), Perfil("") }

/**
 * Una película o una serie, para las filas. OJO: no usar `show?.x ?: movie!!.x`: si la serie no trae x
 * (p. ej. sin lema en español) cae en movie!! y la app se cierra (pasó con tagline en android-283).
 */
class Title(val movie: MediaItem?, val show: Show?, val catalogEpisodeCount: Int? = null, val catalogSeasonCount: Int? = null) {
    val isShow get() = show != null
    val key get() = if (show != null) "s:" + show.id else "m:" + movie!!.id
    val name get() = if (show != null) show.name else movie!!.title
    val year get() = if (show != null) show.year else movie!!.year
    val genres get() = if (show != null) show.genres else movie!!.genres
    val age get() = if (show != null) show.age else movie!!.age
    val id get() = if (show != null) show.id else movie!!.id
    val overview get() = if (show != null) show.plot else movie!!.overview
    val tagline get() = if (show != null) show.tagline else movie!!.tagline
    val backdropPath get() = if (show != null) show.backdrop else movie!!.backdrop
    val added get() = if (show != null) show.episodes.maxOfOrNull { it.mtime } ?: show.mtime else movie!!.mtime
    /** Insignias del póster (4K, HDR, Dolby Vision, Atmos, Nuevo) y las dos calificaciones. */
    val badges get() = if (show != null) show.badges else movie!!.badges
    val ratings get() = if (show != null) ratingsText(show.rating, show.familyPct) else ratingsText(movie!!.rating, movie!!.familyPct)
    fun image(api: Api): String? = api.absolute(backdropPath) ?: if (show != null) api.showPosterUrl(show.id) else api.posterUrl(movie!!)
    fun poster(api: Api): String? = if (show != null) api.showPosterUrl(show.id) else api.posterUrl(movie!!)
    fun meta(): String {
        val len = if (show != null) {
            val n = catalogSeasonCount ?: show.episodes.mapNotNull { it.season }.distinct().size.coerceAtLeast(1)
            if (n > 1) "$n temporadas" else "${catalogEpisodeCount ?: show.episodes.size} episodios"
        } else movie!!.durationSec.takeIf { it > 0 }?.let { s -> val m = s / 60; if (m >= 60) "${m / 60} h ${m % 60} min" else "$m min" }
        return listOfNotNull(year?.toString(), ageLabel(age), len, ratings, genres.take(2).joinToString(", ").ifBlank { null }).joinToString("  ·  ")
    }
    fun open(nav: Nav) { if (show != null) nav.openSeries(show.id) else nav.openMovie(movie!!) }
}

internal fun titlesOf(lib: Library, which: Boolean?): List<Title> {
    val m = if (which == true) emptyList() else lib.movies.map { Title(it, null) }
    val s = if (which == false) emptyList() else lib.series.values.map { Title(null, it, it.episodeCount, it.seasonCount) }
    return m + s
}

/** El próximo episodio de una serie (o la película) y si se sigue desde donde iba. */
internal fun playTarget(t: Title, prefs: Prefs): Pair<List<MediaItem>, Int> {
    val show = t.show ?: return listOf(t.movie!!) to 0
    val eps = show.episodes
    val next = eps.firstOrNull { prefs.position(it.id) > 0 } ?: eps.firstOrNull { !prefs.isWatched(it.id) } ?: eps.first()
    return eps to eps.indexOf(next)
}

/** Etiqueta de "Nuevo en TicoVibes": una serie con episodios recién llegados dice cuáles. */
internal fun newTag(t: Title): String {
    val show = t.show ?: return "NUEVO"
    val eps = show.episodes
    if (eps.isEmpty()) return "NUEVO"
    val newest = eps.maxOf { it.mtime }
    val fresh = eps.filter { newest - it.mtime < 7L * 86_400_000L }
    if (fresh.size == eps.size) return "NUEVO"
    val seasons = fresh.mapNotNull { it.season }.distinct()
    val lastSeason = eps.mapNotNull { it.season }.maxOrNull()
    return if (seasons.size == 1 && seasons[0] == lastSeason && eps.none { it.season == lastSeason && it !in fresh }) "NUEVA TEMPORADA" else "EPISODIOS NUEVOS"
}

@Composable
fun TvHome(
    library: Library?, videoLib: Library?, loading: Boolean, error: String?, api: Api, prefs: Prefs,
    refreshTick: Int, nav: Nav, offlineBar: @Composable () -> Unit, onReload: () -> Unit,
    settings: @Composable () -> Unit, music: @Composable () -> Unit, offline: Boolean = false,
) {
    var tab by rememberSaveable { mutableStateOf(TvTab.Inicio) }
    SideEffect { BottomUi.tvMusicTab = tab == TvTab.Musica || tab == TvTab.EnVivo || tab == TvTab.Buscar }
    BackHandler(enabled = tab != TvTab.Inicio) { tab = TvTab.Inicio }
    var myList by remember(prefs.userId) { mutableStateOf(prefs.myList) }
    val toggleList: (Title) -> Unit = { t ->
        myList = if (t.key in myList) myList - t.key else listOf(t.key) + myList
        prefs.myList = myList
    }
    var explore by remember { mutableStateOf<Api.Explore?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader) { explore = runCatching { api.explore() }.getOrNull() }
    val first = remember { FocusRequester() }
    val entry = remember { TvEntry() }
    val tabFocus = remember { FocusRequester() } // la pestaña elegida, para volver a subir a ella
    var barTick by remember { mutableIntStateOf(0) } // sube cada vez que el foco entra a la barra de arriba
    // Flecha abajo desde la barra: al primer botón de la pantalla (si lo marcó) o lo normal.
    val toContent = Modifier.focusProperties { down = if (entry.count > 0) entry.requester else FocusRequester.Default }
    LaunchedEffect(Unit) { runCatching { first.requestFocus() } }
    var verJuntos by remember { mutableStateOf(false) }
    if (verJuntos) VerJuntosDialog { verJuntos = false }
    val me = cr.ticovibes.app.data.UserProfile(prefs.userId, prefs.userName, null, null, prefs.isAdmin, false, prefs.avatar.ifBlank { null })

    val heroTab = tab == TvTab.Inicio || tab == TvTab.Series || tab == TvTab.Peliculas
    // Sin tocar el control 5 segundos en la portada: se esconden letras, botones y barra para ver el tráiler.
    // Cualquier botón lo vuelve a mostrar (ese primer botón solo despierta la pantalla, no hace nada más).
    var lastKey by remember { mutableLongStateOf(0L) }
    var idle by remember { mutableStateOf(false) }
    var atTop by remember { mutableStateOf(true) }
    LaunchedEffect(lastKey, tab) { idle = false; kotlinx.coroutines.delay(5_000); idle = true }
    val hide = idle && heroTab && atTop && !verJuntos
    val chromeAnim by androidx.compose.animation.core.animateFloatAsState(if (hide) 0f else 1f,
        androidx.compose.animation.core.tween(if (hide) 900 else 200), label = "letras")
    val chrome = { chromeAnim }
    var swallowUp by remember { mutableStateOf(false) }
    // Protector de pantalla: 5 minutos sin tocar el control aquí adentro salen fondos de películas y series.
    // Cualquier botón lo quita (ese botón no hace nada más). Al volver de un video empieza a contar de nuevo.
    var saver by remember { mutableStateOf(false) }
    LaunchedEffect(lastKey) {
        saver = false
        do kotlinx.coroutines.delay(5 * 60_000L) while (cr.ticovibes.app.FiestaHost.active) // en la fiesta nadie toca el control
        saver = true
    }
    @Suppress("DEPRECATION")
    val owner = androidx.compose.ui.platform.LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val obs = androidx.lifecycle.LifecycleEventObserver { _, ev ->
            if (ev == androidx.lifecycle.Lifecycle.Event.ON_RESUME) lastKey = System.nanoTime()
        }
        owner.lifecycle.addObserver(obs)
        onDispose { owner.lifecycle.removeObserver(obs) }
    }

    Box(Modifier.fillMaxSize().onPreviewKeyEvent { e ->
        when (e.type) {
            KeyEventType.KeyDown -> { val wake = hide || chromeAnim < 0.5f || saver; lastKey = System.nanoTime(); if (wake) swallowUp = true; wake }
            KeyEventType.KeyUp -> if (swallowUp) { swallowUp = false; true } else false
            else -> false
        }
    }) {
        val lib = videoLib ?: library
        Box(Modifier.fillMaxSize().padding(top = if (heroTab) 0.dp else 76.dp)) {
            when {
                tab == TvTab.Perfil -> Box(Modifier.padding(horizontal = 24.dp)) { settings() }
                tab == TvTab.Musica -> TvMusic(music, library, lib, api, prefs, nav)
                tab == TvTab.EnVivo -> Box(Modifier.padding(horizontal = 24.dp)) { RadioTab(api) } // TV en vivo + radio
                library == null && loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                lib == null -> Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(error ?: "No se pudo cargar la biblioteca", color = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.height(16.dp))
                    TvButton("Reintentar", Icons.Filled.Refresh, onClick = onReload)
                }
                tab == TvTab.MiLista -> MyListGrid(lib, myList, api, prefs, nav, toggleList)
                tab == TvTab.Buscar -> TvSearch(library, lib, api, prefs, nav, myList, toggleList, tabFocus)
                else -> Browse(lib, if (tab == TvTab.Series) true else if (tab == TvTab.Peliculas) false else null,
                    api, prefs, refreshTick, nav, explore, myList, toggleList, entry, tabFocus, barTick, chrome, wake = { lastKey = System.nanoTime() }, offline = offline) { atTop = it }
            }
        }
        // Barra de arriba (encima de la portada), como en Netflix.
        Column(Modifier.fillMaxWidth().graphicsLayer { alpha = chrome() }.background(Brush.verticalGradient(0f to CR.AzulNoche, 0.6f to CR.AzulNoche.copy(alpha = 0.8f), 1f to Color.Transparent))) {
            offlineBar()
            // Al subir a la barra, la portada vuelve sola a su lugar (arriba del todo).
            Row(Modifier.fillMaxWidth().onFocusChanged { if (it.hasFocus) barTick++ }
                .padding(start = 28.dp, end = 28.dp, top = 12.dp, bottom = 18.dp), verticalAlignment = Alignment.CenterVertically) {
                FlagStripe(Modifier.width(34.dp), height = 5.dp)
                Spacer(Modifier.width(22.dp))
                TvTab.entries.filter { it != TvTab.Perfil }.forEach { t ->
                    val on = t == tab
                    Row(
                        (if (t == TvTab.Inicio) Modifier.focusRequester(first) else Modifier)
                            .then(if (on) Modifier.focusRequester(tabFocus) else Modifier)
                            .then(toContent)
                            .padding(horizontal = 2.dp)
                            .tvFocusable(RoundedCornerShape(6.dp), grow = 1.05f) { tab = t }
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (t == TvTab.Buscar) Icon(Icons.Filled.Search, "Buscar", tint = if (on) CR.Blanco else CR.Texto2)
                        else Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(t.label, fontSize = 17.sp, color = if (on) CR.Blanco else CR.Texto2, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal)
                            Box(Modifier.padding(top = 3.dp).width(26.dp).height(3.dp).background(if (on) CR.Rojo else Color.Transparent))
                        }
                    }
                }
                Spacer(Modifier.weight(1f))
                // Ver juntos: unirse con el código (o a una sesión abierta) a lo que otra persona está viendo.
                val together = cr.ticovibes.app.VerJuntos.code != null
                Row(Modifier.padding(end = 10.dp).then(toContent).tvFocusable(RoundedCornerShape(6.dp), grow = 1.05f) { verJuntos = true }
                    .padding(horizontal = 12.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (together) Icons.Filled.Groups else Icons.Filled.Group, null, tint = if (together) CR.Rojo else CR.Texto2)
                    Spacer(Modifier.width(6.dp))
                    Text("Ver juntos", fontSize = 17.sp, color = if (together) CR.Blanco else CR.Texto2)
                }
                Box(Modifier.then(toContent).tvFocusable(RoundedCornerShape(24.dp)) { tab = TvTab.Perfil }.padding(3.dp)) { Avatar(me, api, 36.dp) }
            }
        }
        if (saver) TvScreensaver(api)
    }
}

// ---------- Inicio, Series y Películas ----------

@Composable
private fun Browse(lib: Library, which: Boolean?, api: Api, prefs: Prefs, refreshTick: Int, nav: Nav, explore: Api.Explore?,
                   myList: List<String>, toggleList: (Title) -> Unit, entry: TvEntry? = null,
                   tabFocus: FocusRequester? = null, barTick: Int = 0, chrome: () -> Float = { 1f }, wake: () -> Unit = {},
                   offline: Boolean = false, onTop: (Boolean) -> Unit = {}) {
    val all = remember(lib, which) { titlesOf(lib, which) }
    var genre by rememberSaveable(which) { mutableStateOf<String?>(null) }
    val g = genre
    val shelf = remember(all, g) { if (g == null) all else all.filter { g in it.genres } }
    val catalog = rememberCatalogBrowse(api, which, shelf, refreshTick, offline || cr.ticovibes.app.data.Route.away, genre = g)
    val genres = remember(all, lib.catalogGenres) {
        lib.catalogGenres.ifEmpty { all.flatMap { it.genres }.groupingBy { it }.eachCount().entries.sortedByDescending { it.value }.map { it.key } }
    }
    if (all.isEmpty()) {
        Box(Modifier.fillMaxSize().padding(top = 90.dp), Alignment.Center) {
            Text(if (cr.ticovibes.app.data.Route.away) "Fuera de casa solo se ve lo que descargó en este aparato." else "Todavía no hay nada aquí.", color = CR.Texto2)
        }
        return
    }
    fun wanted(t: Title?) = t?.takeIf { which == null || it.isShow == which }
    fun byKey(key: String) = wanted(lib.title(key))
    fun titleOfItem(id: String) = wanted(lib.titleOfItem(id))
    // mark: en la cuadrícula de un género, el género elegido es adonde baja la barra de arriba.
    val hasGenres = which != null && genres.isNotEmpty()
    val genreFocus = remember { FocusRequester() }
    val genreBar: @Composable (Boolean) -> Unit = { mark ->
        if (hasGenres) Row(Modifier.horizontalScroll(rememberScrollState())) {
            (listOf<String?>(null) + genres).forEach { g ->
                UnderlineTab(g ?: "Todos", g == genre, modifier = if (g != genre) Modifier else if (mark) Modifier.tvEntry(entry) else Modifier.focusRequester(genreFocus)) { genre = g }
            }
        }
    }
    // Un género elegido: todos los de ese género en una cuadrícula.
    if (g != null) {
        val list = catalog.rows
        LazyVerticalGrid(GridCells.Adaptive(300.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 28.dp, end = 28.dp, top = 80.dp, bottom = 60.dp)) {
            item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
                Column {
                    Text("${if (which == true) "Series" else "Películas"}: $g", fontSize = 30.sp, fontWeight = FontWeight.Black)
                    genreBar(true)
                }
            }
            items(list.size) { i -> NfCard(list[i], api, nav, grow = false) }
            item(span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) { CatalogBrowseControls(catalog) }
        }
        return
    }

    val day = (System.currentTimeMillis() / 86_400_000L).toInt()
    // Portada que rota como la del Fire TV: varios títulos del día; cada uno muestra su imagen, luego su tráiler,
    // y al terminar (o a los 10 s si no tiene tráiler) pasa al siguiente. Puntos abajo de los botones.
    val heroes = remember(all, day) {
        val pool = all.filter { it.backdropPath != null }.ifEmpty { all }
        List(minOf(6, pool.size)) { k -> pool[(day + k * 7919) % pool.size] }.distinctBy { it.key }
    }
    var heroIdx by rememberSaveable(which) { mutableIntStateOf(0) }
    val hero = heroes[heroIdx % heroes.size]
    // Dónde está el control: en la portada (inHero) o en las filas (ficha arriba con el título enfocado).
    var inHero by remember { mutableStateOf(true) }
    var focused by remember { mutableStateOf<Title?>(null) }
    var trailerDoneFor by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(hero.key, inHero) {
        if (!inHero || heroes.size < 2) return@LaunchedEffect
        val plays = TrailerRef.of(hero) != null && !cr.ticovibes.app.data.Route.away
        if (plays) kotlinx.coroutines.withTimeoutOrNull(200_000) { snapshotFlow { trailerDoneFor }.first { it == hero.key } }
        else kotlinx.coroutines.delay(10_000)
        kotlinx.coroutines.delay(800)
        heroIdx = (heroIdx + 1) % heroes.size
        wake() // el título nuevo se muestra con sus letras, como en el Fire TV
    }
    var hideTick by remember { mutableIntStateOf(0) }
    val continuing = remember(lib, lib.revision, refreshTick, which, hideTick) {
        prefs.continueWatching().mapNotNull { lib.byId(it) }.filter { which == null || it.isEpisode == which }.distinctBy { it.seriesKey ?: it.id }.take(20)
    }
    val mine = myList.mapNotNull { byKey(it) }
    val topIds = explore?.topVideo.orEmpty().mapNotNull { titleOfItem(it) }.distinctBy { it.key }
    val newest = remember(all) { all.sortedByDescending { it.added }.take(20) }
    LaunchedEffect(api.baseUrl, api.authHeader, refreshTick) { Descubrir.load(api, force = true) }
    val recs = recRows(::byKey)
    // "Porque viste…": si el servidor aún no recomienda nada, lo último que vio y otros títulos con los mismos géneros.
    val because = remember(continuing, all, lib.revision) {
        val seen = continuing.firstNotNullOfOrNull { titleOfItem(it.id) } ?: return@remember null
        val like = all.filter { it.key != seen.key && it.genres.any { x -> x in seen.genres } }.take(15)
        if (like.isEmpty()) null else seen to like
    }

    // Columnas de la cuadrícula A-Z: tarjetas de unos 300 dp, como en Mi lista.
    val azCols = ((androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp - 48) / 300).coerceIn(2, 6)
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    val scope = rememberCoroutineScope()
    // Fondo fijo de pantalla completa (imagen + tráiler) DETRÁS de la lista, como Netflix: dentro de la lista
    // el video de YouTube salía en una franja angosta arriba. Se desvanece al bajar.
    val heroPx = with(androidx.compose.ui.platform.LocalDensity.current) { heroHeight().toPx() }
    val bgAlpha by remember { derivedStateOf {
        if (listState.firstVisibleItemIndex > 0) 0f else (1f - listState.firstVisibleItemScrollOffset / heroPx).coerceIn(0f, 1f)
    } }
    val density = androidx.compose.ui.platform.LocalDensity.current
    val screenH = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp.dp
    val panelH = screenH * 0.48f
    if (inHero) HeroBackground(hero, api, Modifier.fillMaxSize().graphicsLayer { alpha = bgAlpha }, chrome) { trailerDoneFor = hero.key }
    else InfoPanel(focused ?: hero, api, panelH)
    // Las letras solo se esconden si la portada está a la vista (no al estar más abajo en la lista).
    LaunchedEffect(listState) {
        snapshotFlow { listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset < 200 }.collect { onTop(it) }
    }
    DisposableEffect(Unit) { onDispose { onTop(true) } }
    // Foco en la barra de arriba: la lista vuelve al principio (antes Reproducir quedaba a media pantalla).
    LaunchedEffect(barTick) { if (barTick > 0) { inHero = true; listState.animateScrollToItem(0, 0) } }
    // En las filas la lista empieza debajo de la ficha (lo de arriba queda oculto) y la fila enfocada se queda fija ahí.
    val listTop by animateDpAsState(if (inHero) 0.dp else panelH, label = "ficha")
    val titlePx = with(density) { 52.dp.toPx() }
    val listSpec = remember { PinSpec(titlePx) { !inHero } }
    val leftSpec = remember { LeftPinSpec(with(density) { 24.dp.toPx() }) }
    // En la tele Compose usa «pivote»: al enfocar Reproducir movía toda la portada y luego volvía (un brinco).
    // Aquí la lista solo se mueve si lo enfocado no cabe; las filas de tarjetas siguen como antes.
    CompositionLocalProvider(androidx.compose.foundation.gestures.LocalBringIntoViewSpec provides listSpec, LocalRowSpec provides leftSpec,
        LocalCardFocus provides { t: Title -> focused = t; inHero = false }) {
    // Inicio: filas en el orden del administrador (temporada, canales 24/7, escenas…). Server viejo: como antes.
    val serverRows = if (which == null) rememberHomeRows(api, refreshTick) else null
    val own = if (which == null) rememberOwnChannels(api, refreshTick) else emptyList()
    val scenes = if (which == null) rememberSharedScenes(api, refreshTick) else emptyList()
    ResolveIds(api, lib, remember(lib, refreshTick, myList, serverRows, explore, Descubrir.recs, own, scenes) {
        (homeIds(lib, prefs, myList, serverRows, explore) + own.mapNotNull { it.now?.itemId } + scenes.map { it.itemId }).distinct()
    }, series = true)
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val continuingRow: LazyListScope.() -> Unit = {
        if (continuing.isNotEmpty()) row(if (prefs.userName.isBlank()) "Continuar viendo" else "Continuar viendo para ${prefs.userName}") {
            items(continuing, key = { "c" + it.id }) { item ->
                val t = titleOfItem(item.id) ?: return@items
                // Botón ☰ del control: quitarlo de esta fila (el minuto se guarda).
                val ctx = androidx.compose.ui.platform.LocalContext.current
                NfCard(t, api, nav, tag = if (which == null) kindTag(t) else null, progress = prefs.progress(item.id),
                    sub = (item.episodeLabel()?.let { "$it · ${item.title}" } ?: "Seguir viendo") + "  ·  ☰ quitar",
                    onMenu = {
                        scope.launch { hideFromContinue(item, lib, prefs, api); hideTick++ }
                        android.widget.Toast.makeText(ctx, "Quitado de Continuar viendo (el minuto se guarda)", android.widget.Toast.LENGTH_SHORT).show()
                    }) {
                    scope.launchOrSay(ctx) { val q = loadQueue(api, lib, item); if (sameSession(ctx, api)) nav.play(q, q.indexOfFirst { it.id == item.id }.coerceAtLeast(0), true) }
                }
            }
        }
    }
    LazyColumn(Modifier.fillMaxSize().padding(top = listTop).clipToBounds(), state = listState, contentPadding = PaddingValues(bottom = 60.dp)) {
        item { Hero({ inHero = true; scope.launch { kotlinx.coroutines.delay(60); listState.animateScrollToItem(0, 0) } }, hero, lib, api, prefs, nav, hero.key in myList, { toggleList(hero) }, { genreBar(false) }, entry, tabFocus, if (hasGenres) genreFocus else null, chrome,
            dots = heroes.size to heroIdx % heroes.size) }
        val rows = serverRows
        if (which == null && rows != null) {
            val used = mutableSetOf("Mi lista", "Nuevo en TicoVibes")
            rows.forEach { r ->
                when (r.kind) {
                    "continuar" -> continuingRow()
                    "titulos" -> if (used.add(r.title)) {
                        val list = r.ids.mapNotNull { byKey("m:$it") ?: byKey("s:$it") }
                        if (list.isNotEmpty()) row(r.title) { items(list, key = { "h${r.key}" + it.key }) { NfCard(it, api, nav, tag = kindTag(it)) } }
                    }
                    "canales" -> if (own.isNotEmpty() && used.add(r.title)) row(r.title) {
                        items(own, key = { "own" + it.id }) { c ->
                            val report = LocalCardFocus.current
                            val t = c.now?.itemId?.let { titleOfItem(it) }
                            Box(Modifier.onFocusChanged { f -> if (f.hasFocus && t != null) report?.invoke(t) }) {
                                OwnChannelCard(c, api, 300.dp) { scope.launch { playOwnChannel(ctx, api, c.id) } }
                            }
                        }
                    }
                    "escenas" -> if (scenes.isNotEmpty() && used.add(r.title)) row(r.title) {
                        items(scenes, key = { "e" + it.id }) { sc ->
                            val report = LocalCardFocus.current
                            val t = titleOfItem(sc.itemId)
                            Box(Modifier.onFocusChanged { f -> if (f.hasFocus && t != null) report?.invoke(t) }) { SceneCard(sc, api, 300.dp) }
                        }
                    }
                    "recomendadas" -> {
                        if (recs.isNotEmpty()) recs.forEach { (title, list) ->
                            if (used.add(title)) row(title) { items(list.take(20), key = { "r$title" + it.key }) { NfCard(it, api, nav, tag = kindTag(it)) } }
                        } else because?.let { (seen, like) ->
                            row("Porque viste ${seen.name}") { items(like, key = { "b" + it.key }) { NfCard(it, api, nav, tag = kindTag(it)) } }
                        }
                    }
                    "recientes" -> row("Nuevo en TicoVibes") { items(newest, key = { "n" + it.key }) { NfCard(it, api, nav, tag = newTag(it)) } }
                }
            }
            if (mine.isNotEmpty()) row("Mi lista") { items(mine, key = { "l" + it.key }) { NfCard(it, api, nav, tag = kindTag(it)) } }
            top10(topIds.filter { it.isShow }, "Top 10 series entre tus amigos", api, nav)
            top10(topIds.filter { !it.isShow }, "Top 10 películas entre tus amigos", api, nav)
            val watching = explore?.watching.orEmpty().mapNotNull { w -> titleOfItem(w.id)?.let { w.name to it } }.distinctBy { (n, t) -> n + t.key }
            if (watching.isNotEmpty()) row("Lo que están viendo los demás") {
                items(watching, key = { (n, t) -> "w$n${t.key}" }) { (n, t) -> NfCard(t, api, nav, tag = kindTag(t), sub = "Lo está viendo $n") }
            }
            genres.take(6).filter { it !in used }.forEach { gn -> genreRow(gn, null, lib, all, refreshTick, api, nav) }
            return@LazyColumn
        }
        continuingRow()
        if (mine.isNotEmpty()) row("Mi lista") { items(mine, key = { "l" + it.key }) { NfCard(it, api, nav, tag = if (which == null) kindTag(it) else null) } }
        if (which != false) top10(topIds.filter { it.isShow }, "Top 10 series entre tus amigos", api, nav)
        if (which != true) top10(topIds.filter { !it.isShow }, "Top 10 películas entre tus amigos", api, nav)
        if (recs.isNotEmpty()) recs.forEach { (title, list) ->
            row(title) { items(list.take(20), key = { "r$title" + it.key }) { NfCard(it, api, nav, tag = if (which == null) kindTag(it) else null) } }
        } else because?.let { (seen, like) ->
            row("Porque viste ${seen.name}") { items(like, key = { "b" + it.key }) { NfCard(it, api, nav, tag = if (which == null) kindTag(it) else null) } }
        }
        row("Nuevo en TicoVibes") { items(newest, key = { "n" + it.key }) { NfCard(it, api, nav, tag = newTag(it)) } }
        if (which == null) {
            val watching = explore?.watching.orEmpty().mapNotNull { w -> titleOfItem(w.id)?.let { w.name to it } }.distinctBy { (n, t) -> n + t.key }
            if (watching.isNotEmpty()) row("Lo que están viendo los demás") {
                items(watching, key = { (n, t) -> "w$n${t.key}" }) { (n, t) -> NfCard(t, api, nav, tag = kindTag(t), sub = "Lo está viendo $n") }
            }
        }
        genres.take(6).filter { gn -> recs.none { it.first == gn } }.forEach { gn -> genreRow(gn, which, lib, all, refreshTick, api, nav) }
        // Todo el catálogo de la A a la Z al final de Series y de Películas (igual que en el celular, PR 104).
        if (which != null) {
            item(key = "todas") {
                Text(if (which) "Todas las series de la A a la Z" else "Todas las películas de la A a la Z", fontSize = 22.sp, fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(start = 30.dp, top = 22.dp, bottom = 6.dp))
            }
            val az = catalog.rows
            items(az.chunked(azCols), key = { "az" + it.first().key }) { line ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp)) {
                    line.forEach { t -> Box(Modifier.weight(1f)) { NfCard(t, api, nav, grow = false) } }
                    repeat(azCols - line.size) { Spacer(Modifier.weight(1f)) }
                }
            }
            item(key = "az-controls") { CatalogBrowseControls(catalog) }
        }
    }
    }
}

private fun kindTag(t: Title) = if (t.isShow) "SERIE" else "PELÍCULA"

/** Lista vertical de la portada: solo se mueve lo justo para que lo enfocado quepa (sin «pivote»). */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
private val NoJumpSpec = object : androidx.compose.foundation.gestures.BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float {
        val end = offset + size
        return when {
            offset >= 0f && end <= containerSize -> 0f
            offset < 0f || size > containerSize -> offset
            else -> end - containerSize
        }
    }
}
/**
 * Lista de la portada: en las filas, la fila enfocada queda siempre arriba (debajo de la ficha), como el menú del
 * Fire TV; en la portada solo se mueve lo justo ([NoJumpSpec]).
 */
private class PinSpec(val titlePx: Float, val pin: () -> Boolean) : androidx.compose.foundation.gestures.BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float =
        if (pin()) offset - titlePx else NoJumpSpec.calculateScrollDistance(offset, size, containerSize)
}
/** Filas de tarjetas: la tarjeta enfocada queda a la izquierda y la fila corre (como el Fire TV). */
private class LeftPinSpec(val padPx: Float) : androidx.compose.foundation.gestures.BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float = offset - padPx
}
/** Avisa qué tarjeta tiene el foco (para la ficha de arriba). Si es null, la tarjeta crece como antes. */
private val LocalCardFocus = staticCompositionLocalOf<((Title) -> Unit)?> { null }

/** El modo normal de la tele, para las filas de tarjetas dentro de la lista. */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
private val LocalRowSpec = staticCompositionLocalOf<androidx.compose.foundation.gestures.BringIntoViewSpec?> { null }

private fun LazyListScope.row(title: String, content: LazyListScope.() -> Unit) {
    item(key = "t:$title") { TitledRow(title, content) }
}

private fun LazyListScope.genreRow(genre: String, which: Boolean?, lib: Library, all: List<Title>, tick: Int, api: Api, nav: Nav) {
    item(key = "g:$genre") {
        val list = rememberGenreTitles(api, lib, all, genre, which, tick)
        if (list.size >= 2) TitledRow(genre) { items(list, key = { "g$genre" + it.key }) { NfCard(it, api, nav, tag = if (which == null) kindTag(it) else null) } }
    }
}

@Composable
private fun TitledRow(title: String, content: LazyListScope.() -> Unit) {
    Column {
        Text(title, fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 30.dp, top = 22.dp, bottom = 6.dp))
        val spec = LocalRowSpec.current
        if (spec == null) LazyRow(contentPadding = PaddingValues(horizontal = 24.dp), verticalAlignment = Alignment.Top, content = content)
        else CompositionLocalProvider(androidx.compose.foundation.gestures.LocalBringIntoViewSpec provides spec) {
            LazyRow(contentPadding = PaddingValues(horizontal = 24.dp), verticalAlignment = Alignment.Top, content = content)
        }
    }
}

private fun LazyListScope.top10(list: List<Title>, title: String, api: Api, nav: Nav) {
    if (list.isEmpty()) return
    row(title) {
        itemsIndexed(list.take(10), key = { _, t -> "top" + t.key }) { i, t ->
            Row(Modifier.padding(end = 10.dp), verticalAlignment = Alignment.Bottom) {
                Text("${i + 1}", fontSize = 130.sp, fontWeight = FontWeight.Black, lineHeight = 120.sp,
                    style = TextStyle(drawStyle = Stroke(width = 5f)), color = CR.Texto2, modifier = Modifier.offset(x = 14.dp))
                val report = LocalCardFocus.current
                Box(Modifier.width(120.dp).aspectRatio(2f / 3f).onFocusChanged { if (it.hasFocus) report?.invoke(t) }.tvFocusable(RoundedCornerShape(6.dp)) { t.open(nav) }) {
                    Poster(t.name, t.poster(api), api, Modifier.fillMaxSize())
                }
            }
        }
    }
}

@Composable
private fun heroHeight() = (androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp * 0.86f).dp.coerceAtLeast(430.dp)

/** Fondo de la portada en pantalla completa: imagen, tráiler sin sonido ni subtítulos (agrandado para quitar barras negras) y degradados. */
@Composable
private fun HeroBackground(t: Title, api: Api, modifier: Modifier, chrome: () -> Float = { 1f }, onTrailerDone: () -> Unit = {}) {
    // En el Fire TV el video de YouTube dentro de una WebView no se dibuja bien (salía en una franja o negro):
    // de fondo va la imagen con un acercamiento lento, y solo los tráileres propios (archivo) se reproducen.
    // El de YouTube se ve con el botón «Tráiler».
    val zoomAnim = androidx.compose.animation.core.rememberInfiniteTransition(label = "fondo")
    val s by zoomAnim.animateFloat(1f, 1.08f, androidx.compose.animation.core.infiniteRepeatable(
        androidx.compose.animation.core.tween(20_000), androidx.compose.animation.core.RepeatMode.Reverse), label = "acercar")
    Box(modifier.clipToBounds()) {
        Poster(t.name, t.image(api), api, Modifier.fillMaxSize().graphicsLayer { scaleX = s; scaleY = s })
        key(t.key) { HeroTrailer(t, api, Modifier.fillMaxSize(), zoom = 1.3f, muteButton = false, probar = true, onDone = onTrailerDone) }
        // Degradado oscuro desde la izquierda y desde abajo para leer el título, la descripción y los botones.
        // Los degradados se van con las letras cuando no se toca el control.
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = chrome() }.background(Brush.horizontalGradient(0f to CR.AzulNoche, 0.45f to CR.AzulNoche.copy(alpha = 0.55f), 0.75f to Color.Transparent)))
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = chrome() }.background(Brush.verticalGradient(0.35f to Color.Transparent, 0.86f to CR.AzulNoche.copy(alpha = 0.85f), 1f to CR.AzulNoche)))
    }
}

/**
 * Ficha de arriba cuando el control está en las filas (como el Fire TV): título, datos y descripción a la izquierda
 * y la imagen del título enfocado a la derecha, que se funde hacia la izquierda y hacia abajo.
 */
@Composable
private fun InfoPanel(t: Title, api: Api, height: androidx.compose.ui.unit.Dp) {
    Box(Modifier.fillMaxSize()) {
        androidx.compose.animation.Crossfade(t, label = "ficha") { cur ->
            Box(Modifier.fillMaxWidth().height(height + 40.dp)) {
                Poster(cur.name, cur.image(api), api, Modifier.align(Alignment.TopEnd).fillMaxWidth(0.62f).fillMaxHeight())
                Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(0.3f to CR.AzulNoche, 0.55f to CR.AzulNoche.copy(alpha = 0.6f), 0.75f to Color.Transparent)))
                Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.6f to Color.Transparent, 1f to CR.AzulNoche)))
                Column(Modifier.padding(start = 40.dp, top = 84.dp).widthIn(max = 620.dp)) {
                    Text(cur.name, fontSize = 34.sp, lineHeight = 38.sp, fontWeight = FontWeight.Black, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(cur.meta(), color = CR.Texto2, fontSize = 15.sp, modifier = Modifier.padding(top = 4.dp))
                    cur.overview?.let { Text(it, fontSize = 15.sp, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 8.dp)) }
                }
            }
        }
    }
}

/** Portada grande: imagen de fondo, tipo, título, datos y los botones Reproducir, Más información y Mi lista. */
@Composable
private fun Hero(onFocus: () -> Unit, t: Title, lib: Library, api: Api, prefs: Prefs, nav: Nav, inList: Boolean, onList: () -> Unit, genreBar: @Composable () -> Unit, entry: TvEntry?,
                 tabFocus: FocusRequester? = null, genreFocus: FocusRequester? = null, chrome: () -> Float = { 1f },
                 dots: Pair<Int, Int> = 1 to 0) {
    val openTrailer = rememberTrailerOpener(api)
    val trailer = TrailerRef.of(t)
    val play = rememberPlayTitle(api, lib, prefs, nav)
    // Flecha arriba en la portada: de los botones al género elegido (Series/Películas) o directo a la pestaña
    // de la barra; antes se perdía detrás de la barra y había que darle la vuelta por la derecha.
    // Casi toda la pantalla (como Netflix): «Continuar viendo» asoma abajo. La imagen y el tráiler van en
    // HeroBackground, detrás de la lista; aquí solo los textos y botones.
    // Al pararse en un botón de la portada, la lista vuelve arriba para que se vea entera.
    Box(Modifier.fillMaxWidth().height(heroHeight()).upTo(tabFocus).onFocusChanged { if (it.hasFocus) onFocus() }.graphicsLayer { alpha = chrome() }) {
        Box(Modifier.padding(start = 20.dp, top = 76.dp)) { genreBar() }
        // El texto va a 620 dp de ancho, pero la fila de botones puede ser más ancha (si no, «Tráiler» se partía en dos).
        Column(Modifier.align(Alignment.BottomStart).padding(start = 40.dp, bottom = 28.dp).widthIn(max = 1100.dp)) {
            Text(if (t.isShow) "S E R I E" else "P E L Í C U L A", color = CR.Rojo, fontWeight = FontWeight.Black, fontSize = 13.sp)
            Text(t.name, fontSize = 46.sp, lineHeight = 48.sp, fontWeight = FontWeight.Black, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 620.dp))
            // Lema de TMDB en español, debajo del título (si TMDB no lo tiene en español, no viene).
            t.tagline?.takeIf { it.isNotBlank() }?.let {
                Text(it, color = CR.Texto2, fontSize = 18.sp, fontStyle = androidx.compose.ui.text.font.FontStyle.Italic,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(bottom = 4.dp).widthIn(max = 620.dp))
            }
            Text(t.meta(), color = CR.Texto2, fontSize = 15.sp, modifier = Modifier.widthIn(max = 620.dp))
            t.overview?.let { Text(it, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 8.dp).widthIn(max = 620.dp)) }
            Spacer(Modifier.height(14.dp))
            Row(Modifier.upTo(genreFocus)) {
                if (t.show?.episodes?.isEmpty() == true) {
                    TvButton("Ver", Icons.Filled.PlayArrow, modifier = Modifier.tvEntry(entry)) { play(t) }
                } else {
                    val (q, i) = playTarget(t, prefs)
                    val ep = q[i]
                    val resume = prefs.position(ep.id) > 0
                    val label = when {
                        t.isShow -> (if (resume) "Continuar " else "Ver ") + (ep.episodeLabel() ?: "")
                        resume -> "Seguir viendo"
                        else -> "Reproducir"
                    }
                    TvButton(label.trim(), Icons.Filled.PlayArrow, modifier = Modifier.tvEntry(entry)) { nav.play(q, i, true) }
                }
                Spacer(Modifier.width(12.dp))
                TvButton("Más información", Icons.Filled.Info, primary = false) { t.open(nav) }
                Spacer(Modifier.width(12.dp))
                TvButton(if (inList) "En Mi lista" else "Mi lista", if (inList) Icons.Filled.Check else Icons.Filled.Add, primary = false, onClick = onList)
                if (trailer != null) {
                    Spacer(Modifier.width(12.dp))
                    TvButton("Tráiler", TrailerIcon, primary = false) { openTrailer(trailer) }
                }
                Spacer(Modifier.width(12.dp))
                RateButtons(t.id, api, compact = true, tint = Color.White)
            }
            // Puntos de la portada que rota (cuál de los títulos del día se ve).
            if (dots.first > 1) Row(Modifier.padding(top = 12.dp, start = 4.dp)) {
                repeat(dots.first) { k ->
                    Box(Modifier.padding(end = 6.dp).size(if (k == dots.second) 18.dp else 7.dp, 7.dp)
                        .background(if (k == dots.second) Color.White else Color.White.copy(alpha = 0.4f), RoundedCornerShape(4.dp)))
                }
            }
        }
    }
}

/**
 * Tarjeta ancha (16:9). Al pararse encima con el control se ensancha y muestra el año, la duración,
 * los géneros y la descripción, como las tarjetas nuevas de Netflix.
 */
@Composable
private fun NfCard(t: Title, api: Api, nav: Nav, tag: String? = null, progress: Float = 0f, sub: String? = null,
                   grow: Boolean = true, onMenu: (() -> Unit)? = null, onClick: (() -> Unit)? = null) {
    var focused by remember { mutableStateOf(false) }
    // En la portada de Inicio/Series/Películas la ficha va arriba (como el Fire TV): la tarjeta no crece.
    val report = LocalCardFocus.current
    val grows = grow && report == null
    val w by animateDpAsState(if (focused && grows) 420.dp else 300.dp, label = "ancho")
    Column(Modifier.then(if (grow) Modifier.width(w) else Modifier.fillMaxWidth()).padding(7.dp).animateContentSize()) {
        Box(Modifier.fillMaxWidth().height(162.dp).onFocusChanged { focused = it.hasFocus; if (it.hasFocus) report?.invoke(t) }
            .then(if (onMenu == null) Modifier else Modifier.onPreviewKeyEvent { e ->
                val k = e.nativeKeyEvent.keyCode
                if (k != android.view.KeyEvent.KEYCODE_MENU) return@onPreviewKeyEvent false
                if (e.nativeKeyEvent.action == android.view.KeyEvent.ACTION_UP) onMenu()
                true
            })
            .tvFocusable(RoundedCornerShape(8.dp), grow = 1f) { onClick?.invoke() ?: t.open(nav) }) {
            Poster(t.name, t.image(api), api, Modifier.fillMaxSize())
            BadgeStrip(t.badges, Modifier.align(Alignment.TopEnd).padding(8.dp))
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.5f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.75f))))
            if (tag != null) Text(tag, fontSize = 10.sp, fontWeight = FontWeight.Black, color = if (tag.startsWith("N") || tag.startsWith("E")) CR.OnAcento else Color.White,
                modifier = Modifier.padding(8.dp).background(if (tag.startsWith("N") || tag.startsWith("E")) CR.Rojo else Color.Black.copy(alpha = 0.65f), RoundedCornerShape(3.dp))
                    .padding(horizontal = 6.dp, vertical = 2.dp))
            Text(t.name, fontWeight = FontWeight.Black, fontSize = 18.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.align(Alignment.BottomStart).padding(10.dp))
            if (progress > 0f) LinearProgressIndicator(progress = { progress }, color = CR.Rojo, trackColor = Color.Black.copy(alpha = 0.5f),
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(4.dp))
        }
        if (focused && report == null) {
            Column(Modifier.fillMaxWidth().background(CR.AzulPanel, RoundedCornerShape(bottomStart = 8.dp, bottomEnd = 8.dp)).padding(12.dp)) {
                if (sub != null) Text(sub, fontWeight = FontWeight.Bold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(t.meta(), color = CR.Texto2, fontSize = 13.sp)
                t.overview?.let { Text(it, fontSize = 13.sp, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp)) }
            }
        } else if (sub != null) Text(sub, color = CR.Texto2, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
    }
}

// ---------- Mi lista y Buscar ----------

@Composable
private fun MyListGrid(lib: Library, myList: List<String>, api: Api, prefs: Prefs, nav: Nav, toggle: (Title) -> Unit) {
    ResolveIds(api, lib, remember(myList) { myList.map { it.drop(2) } })
    val list = myList.mapNotNull { lib.title(it) }
    Column(Modifier.fillMaxSize().padding(horizontal = 24.dp)) {
        Text("Mi lista", fontSize = 30.sp, fontWeight = FontWeight.Black, modifier = Modifier.padding(start = 6.dp))
        if (list.isEmpty()) Text("Toque “Mi lista” en una película o serie para guardarla aquí.", color = CR.Texto2, modifier = Modifier.padding(6.dp))
        LazyVerticalGrid(GridCells.Adaptive(300.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 60.dp)) {
            items(list.size) { i -> NfCard(list[i], api, nav, tag = kindTag(list[i]), grow = false) }
        }
    }
}

/** Lo que encontró el servidor para lo escrito en Buscar. */
private class TvFound(val titles: List<Title> = emptyList(), val albums: List<org.json.JSONObject> = emptyList(),
                      val songs: List<MediaItem> = emptyList(), val failed: Boolean = false)

@Composable
private fun TvSearch(library: Library?, lib: Library, api: Api, prefs: Prefs, nav: Nav, myList: List<String>, toggle: (Title) -> Unit,
                     barFocus: FocusRequester) {
    var q by rememberSaveable { mutableStateOf("") }
    val n = q.trim().lowercase()
    val all = remember(lib) { titlesOf(lib, null) }
    // Con el arranque liviano busca el servidor en todo el catálogo; si no, sale de la biblioteca que ya se tiene.
    var remote by remember(api.baseUrl, api.authHeader) { mutableStateOf<TvFound?>(null) }
    LaunchedEffect(api.baseUrl, api.authHeader, n, lib, library) {
        remote = null
        if (n.isEmpty() || (!lib.catalogOnly && library?.catalogOnly != true)) return@LaunchedEffect
        kotlinx.coroutines.delay(300)
        try {
            val titles = if (!lib.catalogOnly) emptyList() else
                api.catalogPage("movies", limit = 30, q = n).rows.map { Title(MediaItem.fromJson(it), null) } +
                api.catalogPage("shows", limit = 30, q = n).rows.map { summaryTitle(it) }
            val groups = if (library?.catalogOnly != true) emptyList() else api.catalogPage("albums", limit = 20, q = n).rows
            val tracks = if (library?.catalogOnly != true) emptyList() else api.catalogPage("music", limit = 12, q = n).rows.map { MediaItem.fromJson(it) }
            remote = TvFound(titles, groups, tracks)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (_: Exception) { remote = TvFound(failed = true) }
    }
    val videos = if (n.isEmpty()) emptyList() else if (lib.catalogOnly) remote?.titles.orEmpty() else all.filter { it.name.lowercase().contains(n) }
    val albums = if (n.isEmpty() || library == null || library.catalogOnly) emptyList() else library.albums.entries.filter { (f, t) -> (albumTitle(f, t) + " " + t.first().artistName()).lowercase().contains(n) }.take(20)
    val songs = if (n.isEmpty() || library == null) emptyList() else if (library.catalogOnly) remote?.songs.orEmpty() else library.music.filter { it.title.lowercase().contains(n) }.take(12)
    val searching = n.isNotEmpty() && remote == null && (lib.catalogOnly || library?.catalogOnly == true)
    // Por lo que trata y por frases dichas (IaUi.kt): la frase abre el video en ese minuto.
    val ia = rememberIaSearch(q, api, lib)
    val videoKeys = videos.map { it.key }.toSet()
    val iaTitles = ia?.titles.orEmpty().filter { it.key !in videoKeys }
    val frases = ia?.frases.orEmpty()
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 60.dp)) {
        item {
            Column(Modifier.padding(horizontal = 30.dp)) {
                Text("Buscar", fontSize = 30.sp, fontWeight = FontWeight.Black)
                // En la tele el cuadro de texto no toma el foco al pasar encima (abría el teclado solo y no dejaba
                // volver a subir a la barra): es un botón que abre el teclado al apretar OK.
                var editing by remember { mutableStateOf(false) }
                val box = remember { FocusRequester() }
                val field = remember { FocusRequester() }
                val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
                LaunchedEffect(editing) { if (editing) { runCatching { field.requestFocus() }; keyboard?.show() } }
                BackHandler(enabled = editing) { editing = false; runCatching { box.requestFocus() } }
                Box(Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(vertical = 8.dp)
                    .focusRequester(box).focusProperties { up = barFocus }
                    .tvFocusable(RoundedCornerShape(8.dp), grow = 1.02f) { editing = true }) {
                    OutlinedTextField(q, { q = it }, placeholder = { Text("Películas, series, artistas, álbumes, canciones…") }, singleLine = true,
                        keyboardActions = closeKeyboard { editing = false }, leadingIcon = { Icon(Icons.Filled.Search, null) },
                        shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()
                            .focusProperties { canFocus = editing; up = barFocus }.focusRequester(field)
                            .onFocusChanged { if (editing && !it.hasFocus) editing = false })
                }
            }
        }
        if (n.isEmpty()) row("Lo más nuevo") { items(all.sortedByDescending { it.added }.take(12), key = { "x" + it.key }) { NfCard(it, api, nav, tag = kindTag(it)) } }
        if (n.isNotEmpty() && !searching && videos.isEmpty() && albums.isEmpty() && songs.isEmpty() && remote?.albums.orEmpty().isEmpty() && iaTitles.isEmpty() && frases.isEmpty()) item {
            Text(if (remote?.failed == true) "No se pudo buscar. Revise la conexión." else "Nada coincide con “${q.trim()}”.", color = CR.Texto2, modifier = Modifier.padding(30.dp))
        }
        if (videos.isNotEmpty()) row("Películas y series") { items(videos, key = { "v" + it.key }) { NfCard(it, api, nav, tag = kindTag(it)) } }
        if (iaTitles.isNotEmpty()) row(if (ia?.mode == "ia") "Por lo que trata (con IA)" else "Por lo que trata") {
            items(iaTitles, key = { "ia" + it.key }) { NfCard(it, api, nav, tag = kindTag(it)) }
        }
        if (frases.isNotEmpty()) {
            item { Text("Frases dichas", fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 30.dp, top = 22.dp, bottom = 6.dp)) }
            items(frases.size, key = { i -> "f$i" }) { i -> val h = frases[i]
                Box(Modifier.padding(horizontal = 24.dp).widthIn(max = 900.dp)) { FraseRow(h) { openFrase(ctx, api, scope, h) } }
            }
        }
        if (albums.isNotEmpty()) row("Álbumes") {
            items(albums, key = { "a" + it.key }) { (folder, tracks) ->
                MediaCard(albumTitle(folder, tracks), tracks.first().artistName(), api.posterUrl(tracks.first()), api, icon = Icons.Filled.Album, aspect = 1f) { nav.openAlbum(folder) }
            }
        }
        remote?.albums?.takeIf { it.isNotEmpty() && n.isNotEmpty() }?.let { found ->
            row("Álbumes") {
                items(found, key = { "a" + it.getString("id") }) { a ->
                    MediaCard(a.getString("title"), a.optString("artist"), api.absolute("/art/" + a.getString("coverId")), api, icon = Icons.Filled.Album, aspect = 1f) { nav.openAlbum(a.getString("id")) }
                }
            }
        }
        if (songs.isNotEmpty() && library != null) {
            item { Text("Canciones", fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 30.dp, top = 22.dp, bottom = 6.dp)) }
            items(songs, key = { "s" + it.id }) { s ->
                Box(Modifier.padding(horizontal = 24.dp).widthIn(max = 900.dp)) {
                    SongRow(s, api, leadingArt = true, number = null, nav = nav) {
                        val q2 = library.albums[s.folder] ?: listOf(s); nav.play(q2, q2.indexOf(s).coerceAtLeast(0), false)
                    }
                }
            }
        }
    }
}

// ---------- Música ----------

@Composable
private fun TvMusic(musicLib: @Composable () -> Unit, library: Library?, videoLib: Library?, api: Api, prefs: Prefs, nav: Nav) {
    var sec by rememberSaveable { mutableIntStateOf(0) }
    Column(Modifier.fillMaxSize().padding(horizontal = 24.dp)) {
        Row(Modifier.padding(bottom = 4.dp)) {
            // La radio se mudó a «En vivo» en la barra de arriba (junto con la TV).
            // La tele es la pantalla ideal para Adivina la canción en grupo y para controlar los grupos de varios cuartos.
            listOf("Escuchar ahora", "Mi biblioteca", "Fiesta y karaoke", "Adivina la canción", "Mis aparatos").forEachIndexed { i, l -> UnderlineTab(l, sec == i) { sec = i } }
        }
        Box(Modifier.fillMaxSize()) {
            when {
                library == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator(color = CR.Dorado) }
                sec == 1 -> musicLib()
                sec == 2 -> TvFiestaStart(library, api)
                sec == 3 -> AdivinaScreen(api)
                sec == 4 -> Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) { Box(Modifier.widthIn(max = 760.dp)) { AparatosPanel() } }
                else -> ExploreTab(library, videoLib ?: library, api, prefs, nav, cr.ticovibes.app.MyMusic.songs, musicOnly = true)
            }
        }
    }
}
