package cr.ticovibes.app.ui

import cr.ticovibes.app.data.resolve
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Login
import cr.ticovibes.app.data.MediaItem
import cr.ticovibes.app.data.Prefs
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Ficha de película y serie: versiones (4K, doblada…), extras, saga con lo que falta, insignias, las dos
// calificaciones, «Quitar de Continuar viendo» y entrar en una tele con un código. Igual que en la web y el iPhone.

// ---------- Insignias y calificaciones ----------

private fun badgeColor(b: String) = when (b) {
    "4K" -> Color(0xFF1E5AA8); "HDR" -> Color(0xFF8A5A00); "Dolby Vision" -> Color(0xFF5B2D8C)
    "Atmos" -> Color(0xFF0E6B5C); "Nuevo" -> CR.Rojo; else -> Color.Black.copy(alpha = 0.7f)
}

/** Insignias del póster (4K, HDR, Dolby Vision, Atmos, Nuevo): rectángulos pequeños, sin forma de pastilla. */
@Composable
fun BadgeStrip(badges: List<String>, modifier: Modifier = Modifier, short: Boolean = true) {
    if (badges.isEmpty()) return
    Row(modifier) {
        badges.forEach { b ->
            Text(if (short && b == "Dolby Vision") "DV" else b, fontSize = 10.sp, fontWeight = FontWeight.Black, color = Color.White, maxLines = 1,
                modifier = Modifier.padding(end = 3.dp).background(badgeColor(b), RoundedCornerShape(3.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
        }
    }
}

/** «★ 7,8 TMDB · 👍 90 % familia»: las dos calificaciones, si existen. */
fun ratingsText(rating: Double?, familyPct: Int?): String? =
    listOfNotNull(rating?.let { "★ " + "%.1f".format(it).replace('.', ',') + " TMDB" }, familyPct?.let { "👍 $it % familia" })
        .joinToString("  ·  ").ifBlank { null }

// ---------- Quitar de «Continuar viendo» sin perder el progreso ----------

/** Esconde de la fila (aquí y en el servidor) todo lo de ese título; el minuto se guarda. */
suspend fun hideFromContinue(item: MediaItem, lib: cr.ticovibes.app.data.Library?, prefs: Prefs, api: Api) {
    val key = item.seriesKey ?: item.id
    // Para saber qué más es de esa serie hay que conocer todo lo empezado; si no se puede, se quita solo este.
    try { api.resolve(lib, prefs.continueWatching()) }
    catch (e: kotlinx.coroutines.CancellationException) { throw e }
    catch (_: Exception) { }
    val ids = prefs.continueWatching().filter { id -> (lib?.byId(id) ?: return@filter id == item.id).let { (it.seriesKey ?: it.id) == key } }
        .ifEmpty { listOf(item.id) }
    prefs.hideFromContinue(ids.flatMap { lib?.versionIds(it) ?: listOf(it) }.distinct() + item.versions.map { it.id })
    ids.map { lib?.byId(it)?.id ?: it }.distinct().forEach { runCatching { api.hideProgress(it) } }
}

@Composable
fun HideFromContinueButton(item: MediaItem, lib: cr.ticovibes.app.data.Library?, prefs: Prefs, api: Api, onDone: () -> Unit = {}) {
    val scope = rememberCoroutineScope()
    var done by remember(item.id) { mutableStateOf(false) }
    TvButton(if (done) "Quitado de Continuar viendo" else "Quitar de Continuar viendo", if (done) Icons.Filled.Check else Icons.Filled.Close, primary = false) {
        if (done) return@TvButton
        done = true
        scope.launch { hideFromContinue(item, lib, prefs, api); onDone() }
    }
}

// ---------- Varias versiones de un título ----------

/** Selector de versión de una película: botones rectangulares, la elegida en rojo. */
@Composable
fun MovieVersionPicker(item: MediaItem, prefs: Prefs) {
    if (item.versions.size < 2) return
    val key = prefs.versionKey(item)
    var chosen by remember(item.id) { mutableStateOf(prefs.preferredVersion(item).id) }
    Text("Versión", color = CR.Texto2, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 10.dp, bottom = 4.dp))
    Row(Modifier.horizontalScroll(rememberScrollState())) {
        item.versions.forEach { v ->
            val label = listOfNotNull(v.versionLabel ?: "Original", formatSize(v.size).ifBlank { null }).joinToString(" · ")
            TvButton(label, if (v.id == chosen) Icons.Filled.Check else null, primary = v.id == chosen) {
                chosen = v.id
                prefs.setVersionPref(key, v.versionLabel)
            }
            Spacer(Modifier.width(8.dp))
        }
    }
}

/** Selector de versión de una serie: vale para todos los episodios que la tengan. */
@Composable
fun EpisodeVersionPicker(episodes: List<MediaItem>, prefs: Prefs) {
    val labels = remember(episodes) { episodes.flatMap { e -> e.versions.mapNotNull { it.versionLabel } }.distinct() }
    if (labels.size < 2) return
    val key = prefs.versionKey(episodes.first())
    var chosen by remember(key) { mutableStateOf(prefs.versionPref(key)) }
    Text("Versión de los episodios", color = CR.Texto2, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 10.dp, bottom = 4.dp))
    Row(Modifier.horizontalScroll(rememberScrollState())) {
        (listOf<String?>(null) + labels).forEach { l ->
            TvButton(l ?: "La mejor que haya", if (l == chosen) Icons.Filled.Check else null, primary = l == chosen) {
                chosen = l
                prefs.setVersionPref(key, l)
            }
            Spacer(Modifier.width(8.dp))
        }
    }
}

// ---------- Extras (escenas eliminadas, detrás de cámaras, entrevistas, cortos) ----------

@Composable
fun ExtrasSection(extras: List<MediaItem>, prefs: Prefs, nav: Nav) {
    if (extras.isEmpty()) return
    Text("Extras", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 18.dp, bottom = 4.dp))
    extras.forEach { x ->
        ListRow(x.title, listOfNotNull(x.extraType, x.durationSec.takeIf { it > 0 }?.let { s -> if (s >= 60) "${s / 60} min" else "$s s" }).joinToString(" · "),
            null, prefs.progress(x.id), prefs.isWatched(x.id)) { nav.play(listOf(x), 0, true) }
    }
}

// ---------- Sagas (colecciones de TMDB) y las películas que faltan ----------

/** Las sagas se piden una vez y se guardan mientras la app está abierta. */
object Sagas {
    var list by mutableStateOf<List<Api.Saga>?>(null)
    private var loadedFor: String? = null
    suspend fun load(api: Api, force: Boolean = false) {
        if (!force && loadedFor == api.baseUrl + api.authHeader && list != null) return
        runCatching { api.sagas() }.onSuccess { list = it; loadedFor = api.baseUrl + api.authHeader }
    }
}

/** La saga de una película: las que hay (para abrirlas) y las que faltan, con botón para pedirlas. */
@Composable
fun SagaSection(item: MediaItem, lib: cr.ticovibes.app.data.Library?, api: Api, nav: Nav) {
    val cid = item.collectionId ?: return
    LaunchedEffect(cid, api.baseUrl, api.authHeader) { Sagas.load(api) }
    val saga = Sagas.list?.firstOrNull { it.id == cid } ?: return
    ResolveIds(api, lib, saga.items)
    val owned = saga.items.mapNotNull { lib?.byId(it) }.distinctBy { it.id }
    Text("${saga.name} · tienes ${saga.items.size} de ${saga.total}", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold,
        modifier = Modifier.padding(top = 18.dp, bottom = 6.dp))
    Row(Modifier.horizontalScroll(rememberScrollState())) {
        owned.forEach { m ->
            MediaCard(m.title, m.year?.toString(), api.posterUrl(m), api, width = 120.dp, badges = m.badges) { if (m.id != item.id) nav.openMovie(m) }
        }
        saga.missing.forEach { x -> MissingCard(x, saga, api) }
    }
}

@Composable
private fun MissingCard(x: Api.SagaMissing, saga: Api.Saga, api: Api) {
    val scope = rememberCoroutineScope()
    var status by remember(x.tmdbId) { mutableStateOf(x.requestStatus) }
    var msg by remember(x.tmdbId) { mutableStateOf<String?>(null) }
    Column(Modifier.width(132.dp).padding(6.dp)) {
        Box(Modifier.fillMaxWidth().aspectRatio(2f / 3f)) {
            Poster(x.title, x.image, api, Modifier.fillMaxSize())
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f)))
            Text("TE FALTA", fontSize = 10.sp, fontWeight = FontWeight.Black, color = Color.White,
                modifier = Modifier.padding(6.dp).background(Color.Black.copy(alpha = 0.7f), RoundedCornerShape(3.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
        }
        Text(x.title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
        x.year?.let { Text("$it", style = MaterialTheme.typography.bodySmall, color = CR.Texto2) }
        Spacer(Modifier.height(4.dp))
        if (status != null) Text(if (status == "agregado") "Ya está agregada" else "Pedida", color = CR.Dorado, style = MaterialTheme.typography.bodySmall)
        else TvButton("Pedir", Icons.Filled.Add, primary = false) {
            scope.launch {
                runCatching { api.createRequest("pelicula", "", x.title, "Falta de la saga «${saga.name}»", x.year?.toString(), x.image, "tmdb:movie:${x.tmdbId}") }
                    .onSuccess { status = "pendiente" }.onFailure { msg = it.message ?: "No se pudo pedir" }
            }
        }
        msg?.let { Text(it, color = CR.Rojo, style = MaterialTheme.typography.bodySmall) }
    }
}

// ---------- Entrar en una tele con un código ----------

/**
 * Fire TV: muestra un código de 6 letras; la persona lo aprueba desde su celular (Perfil → «Entrar en una tele»)
 * y la tele queda con su sesión. El código vence a los 10 minutos (se puede pedir otro).
 */
@Composable
fun TvCodeLogin(api: Api, onLoggedIn: (Login) -> Unit, onBack: () -> Unit) {
    var code by remember { mutableStateOf<Api.TvCode?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var round by remember { mutableIntStateOf(0) }
    LaunchedEffect(round) {
        code = null; error = null
        val c = runCatching { api.tvCode(android.os.Build.MODEL ?: "Tele") }.getOrElse { error = it.message ?: "No se pudo pedir el código"; return@LaunchedEffect }
        code = c
        val until = System.currentTimeMillis() + c.expiresIn * 1000L
        while (System.currentTimeMillis() < until) {
            delay(3000)
            val r = runCatching { api.tvCodeStatus(c.secret) }
            r.getOrNull()?.let { onLoggedIn(it); return@LaunchedEffect }
            if (r.isFailure && r.exceptionOrNull()?.message == "El código venció") break
        }
        code = null; error = "El código venció. Pida otro."
    }
    Column(Modifier.fillMaxSize().padding(40.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text("Entrar con un código", fontSize = 30.sp, fontWeight = FontWeight.Black)
        Spacer(Modifier.height(10.dp))
        Text("En su celular abra TicoVibes → Perfil → «Entrar en una tele» y escriba este código:", color = CR.Texto2, textAlign = TextAlign.Center)
        Spacer(Modifier.height(24.dp))
        val c = code
        if (c != null) Text(c.code.chunked(3).joinToString(" "), fontSize = 64.sp, fontWeight = FontWeight.Black, letterSpacing = 8.sp, color = CR.Dorado)
        else Text(error ?: "Pidiendo el código…", color = if (error != null) CR.Rojo else CR.Texto2)
        Spacer(Modifier.height(10.dp))
        if (c != null) Text("Vence en 10 minutos. La tele entra sola apenas lo apruebe.", color = CR.Texto2)
        Spacer(Modifier.height(24.dp))
        Row {
            TvButton("Otro código", null, primary = false) { round++ }
            Spacer(Modifier.width(12.dp))
            TvButton("Volver", null, primary = false, onClick = onBack)
        }
    }
}

/** Celular: Perfil → «Entrar en una tele». Se escribe el código que muestra la tele y queda con esta sesión. */
@Composable
fun TvApproveCard(api: Api) {
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf<String?>(null) }
    Text("Entrar en una tele", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
    Text("En la tele toque «Entrar con un código» y escriba aquí las 6 letras que salen.", color = CR.Texto2, style = MaterialTheme.typography.bodySmall)
    Spacer(Modifier.height(6.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(code, { code = it.uppercase().filter { ch -> ch.isLetterOrDigit() }.take(6) }, singleLine = true,
            placeholder = { Text("ABC123") }, shape = RoundedCornerShape(6.dp), modifier = Modifier.width(170.dp))
        Spacer(Modifier.width(10.dp))
        TvButton("Aprobar", Icons.Filled.PlayArrow) {
            if (code.length < 6) { msg = "El código tiene 6 letras"; return@TvButton }
            scope.launch {
                runCatching { api.approveTvCode(code) }
                    .onSuccess { msg = "Listo: $it quedó con su sesión."; code = "" }
                    .onFailure { msg = if (it is cr.ticovibes.app.data.NotFoundException) "Ese código no existe o ya venció" else it.message ?: "No se pudo aprobar" }
            }
        }
    }
    msg?.let { Text(it, color = CR.Dorado, modifier = Modifier.padding(top = 4.dp)) }
    Spacer(Modifier.height(14.dp))
}
