package cr.ticovibes.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MusicNote
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cr.ticovibes.app.data.Api
import cr.ticovibes.app.data.Library
import org.json.JSONArray
import org.json.JSONObject

private val MESES = listOf("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre")
private fun num(n: Int) = String.format(java.util.Locale("es", "CR"), "%,d", n)
private fun hora(h: Int) = "${(h + 11) % 12 + 1}:00 ${if (h < 12) "a. m." else "p. m."}"
private fun fecha(iso: String): String {
    val p = iso.split("-").mapNotNull { it.toIntOrNull() }
    return if (p.size == 3) "${p[2]} de ${MESES[p[1] - 1]}" else iso
}
private fun JSONArray?.objs(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).map { getJSONObject(it) }
private fun JSONObject.str(k: String): String? = if (isNull(k)) null else optString(k).ifBlank { null }

/** Tu año en TicoVibes: el resumen anual de lo que escuchó cada persona, con los colores de su tema. */
@Composable
fun ResumenScreen(api: Api, library: Library?, nav: Nav) {
    // La semana, el mes o «un día como hoy» abiertos desde aquí (null = el resumen del año).
    var sub by remember { mutableStateOf<String?>(null) }
    var year by remember { mutableStateOf<Int?>(null) }
    var data by remember { mutableStateOf<JSONObject?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(year, api.baseUrl) {
        data = null
        runCatching { api.resumen(year) }.onSuccess { data = it; failed = false }.onFailure { failed = true }
    }
    sub?.let { ResumenSub(it, library, api, nav) { sub = null }; return }
    val r = data
    if (r == null) {
        Box(Modifier.fillMaxSize(), Alignment.Center) {
            if (failed) Text("No se pudo cargar tu resumen.", color = CR.Texto2) else CircularProgressIndicator(color = CR.Dorado)
        }
        return
    }
    val plays = r.optInt("plays")
    val topArtists = r.optJSONArray("topArtists").objs()
    val topSongs = r.optJSONArray("topSongs").objs()
    val topAlbums = r.optJSONArray("topAlbums").objs()
    val genres = r.optJSONArray("topGenres").objs()
    val house = r.optJSONObject("house")
    val years = r.optJSONArray("years")?.let { a -> (0 until a.length()).map { a.getInt(it) } }.orEmpty()

    LazyColumn(Modifier.fillMaxSize().widthIn(max = 720.dp), contentPadding = PaddingValues(12.dp, 12.dp, 12.dp, 110.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item {
            RsCard {
                Kicker(if (r.optBoolean("complete")) "Tu año completo" else "Tu año hasta hoy")
                Text("Este fue tu ${r.optInt("year")}", fontSize = 30.sp, fontWeight = FontWeight.Black, textAlign = TextAlign.Center)
                if (plays == 0) Text("Todavía no has escuchado música este año en TicoVibes. Dale play y aquí se va armando tu resumen.",
                    color = CR.Texto2, textAlign = TextAlign.Center)
                if (years.size > 1) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    years.forEach { y -> TvButton(y.toString(), null, primary = y == r.optInt("year")) { year = y } }
                }
            }
        }
        // La semana, el mes y «un día como hoy» (también en Música).
        item { ResumenTabs { sub = it } }
        if (plays == 0) return@LazyColumn
        item {
            RsCard {
                Kicker("Escuchaste")
                Text(num(r.optInt("minutes")), fontSize = 64.sp, fontWeight = FontWeight.Black, color = CR.Rojo)
                Text("minutos de música", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                Text("${num(plays)} reproducciones de ${r.optInt("songs")} canciones, ${r.optInt("artists")} artistas y ${r.optInt("albums")} álbumes.",
                    color = CR.Texto2, textAlign = TextAlign.Center)
                if (house != null && house.optInt("people") > 1 && house.optInt("listenedMoreThan") > 0)
                    Note("Escuchaste más que ${house.optInt("listenedMoreThan")} de tus ${house.optInt("people") - 1} amigos.")
            }
        }
        r.optJSONObject("firstSong")?.let { f ->
            item {
                RsCard {
                    Kicker("Así arrancó tu año")
                    Art(f.optString("id"), f.optString("title"), api, 170)
                    Text(f.optString("title"), fontSize = 22.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                    Text(f.optString("artist"), color = CR.Texto2)
                }
            }
        }
        topArtists.firstOrNull()?.let { a ->
            item {
                RsCard {
                    Kicker("Tu artista del año")
                    a.str("cover")?.let { Art(it, a.optString("name"), api, 190) }
                    Text(a.optString("name"), fontSize = 32.sp, fontWeight = FontWeight.Black, color = CR.Rojo, textAlign = TextAlign.Center)
                    Text("${num(a.optInt("minutes"))} minutos · ${a.optInt("plays")} reproducciones", color = CR.Texto2)
                    if (house?.optBoolean("topFan") == true) Note("Ninguno de tus amigos escuchó a ${a.optString("name")} tanto como tú.")
                }
            }
        }
        if (topArtists.size > 1) item {
            RsCard { Kicker("Tus artistas"); Ranking(topArtists.map { Triple(it.optString("name"), "${it.optInt("minutes")} min", it.str("cover")) }, api) }
        }
        item {
            RsCard {
                Kicker("Tus canciones")
                Ranking(topSongs.map { s -> val n = s.optInt("plays"); Triple(s.optString("title"), "${s.optString("artist")} · $n ${if (n == 1) "vez" else "veces"}", s.optString("id")) }, api)
                val ids = topSongs.map { it.optString("id") }
                val withSongs = rememberWithSongs(api, library)
                if (ids.any { library?.catalogOnly == true || library?.byId(it) != null }) TvButton("Escuchar tu top", Icons.Filled.PlayArrow) { withSongs(ids) { nav.play(it, 0, false) } }
            }
        }
        if (topAlbums.isNotEmpty()) item {
            RsCard { Kicker("Discos de cabecera"); Ranking(topAlbums.map { Triple(it.optString("name"), "${it.optString("artist")} · ${it.optInt("minutes")} min", it.str("cover")) }, api) }
        }
        if (genres.isNotEmpty()) item {
            RsCard {
                Kicker("Tus géneros")
                genres.forEach { g ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(g.optString("name"), Modifier.width(110.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Box(Modifier.weight(1f)) {
                            Box(Modifier.fillMaxWidth(maxOf(0.04f, g.optInt("share") / 100f)).height(12.dp).background(CR.Rojo, RoundedCornerShape(3.dp)))
                        }
                        Text("${g.optInt("share")}%", Modifier.width(48.dp), color = CR.Texto2, textAlign = TextAlign.End)
                    }
                }
            }
        }
        item {
            RsCard {
                val months = r.optJSONArray("months")?.let { a -> (0 until a.length()).map { a.getInt(it) } }.orEmpty().ifEmpty { List(12) { 0 } }
                val max = maxOf(1, months.maxOrNull() ?: 1)
                val top = months.indexOf(months.maxOrNull() ?: 0)
                Kicker("Tus momentos")
                Text("Tu mes fue ${MESES[top]}", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                Row(Modifier.fillMaxWidth().height(120.dp), horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.Bottom) {
                    months.forEachIndexed { i, m ->
                        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                            Box(Modifier.fillMaxWidth().height((96f * m / max).coerceAtLeast(3f).dp)
                                .background(if (i == top) CR.Rojo else CR.Texto2.copy(alpha = 0.3f), RoundedCornerShape(topStart = 3.dp, topEnd = 3.dp)))
                            Text(MESES[i].take(1).uppercase(), color = CR.Texto2, fontSize = 11.sp)
                        }
                    }
                }
                r.optJSONObject("favoriteTime")?.let { Fact("En la ${it.optString("part")}", "sobre todo a las ${hora(it.optInt("hour"))}") }
                r.optJSONObject("bestDay")?.let { Fact(fecha(it.optString("date")), "tu día con más música: ${it.optInt("minutes")} min") }
                if (r.optInt("streak") > 1) Fact("${r.optInt("streak")} días seguidos", "tu racha más larga escuchando")
            }
        }
        val station = r.optJSONObject("station")
        val video = r.optJSONObject("video")
        if (station != null || video != null) item {
            RsCard {
                Kicker("Además")
                station?.let { val t = it.optInt("times"); Fact(it.optString("name"), "tu emisora: la pusiste $t ${if (t == 1) "vez" else "veces"}") }
                video?.let { v ->
                    val m = v.optInt("movies")
                    if (m > 0) Fact("$m ${if (m == 1) "película" else "películas"}", "vistas completas")
                    v.optJSONObject("topShow")?.let { s -> Fact(s.optString("name"), "tu serie del año · ${v.optInt("episodes")} episodios terminados") }
                }
            }
        }
        r.optJSONObject("style")?.let { s ->
            item {
                RsCard {
                    Kicker("Tu estilo")
                    Text(s.optString("name"), fontSize = 32.sp, fontWeight = FontWeight.Black, color = CR.Rojo, textAlign = TextAlign.Center)
                    Text(s.optString("text"), color = CR.Texto2, textAlign = TextAlign.Center)
                }
            }
        }
    }
}

@Composable
private fun RsCard(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().background(CR.AzulPanel, RoundedCornerShape(16.dp))) {
        // Franja con los colores del tema arriba de cada tarjeta.
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).height(5.dp)) {
            CR.Tarjetas.forEach { c -> Box(Modifier.weight(1f).fillMaxHeight().background(c)) }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 22.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    }
}

@Composable
private fun Kicker(text: String) {
    Text(text.uppercase(), color = CR.Dorado, fontSize = 12.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
}

@Composable
private fun Note(text: String) {
    Row(Modifier.fillMaxWidth().background(CR.AzulNoche.copy(alpha = 0.6f), RoundedCornerShape(8.dp)).height(IntrinsicSize.Min)) {
        Box(Modifier.width(4.dp).fillMaxHeight().background(CR.Rojo))
        Text(text, Modifier.padding(10.dp))
    }
}

@Composable
private fun Fact(title: String, sub: String) {
    Column(Modifier.fillMaxWidth().background(CR.AzulNoche.copy(alpha = 0.6f), RoundedCornerShape(10.dp)).padding(12.dp)) {
        Text(title, fontWeight = FontWeight.Bold)
        Text(sub, color = CR.Texto2)
    }
}

@Composable
private fun Art(id: String, title: String, api: Api, size: Int) {
    Poster(title, "${api.baseUrl}/art/$id", api, Modifier.size(size.dp).background(CR.AzulNoche, RoundedCornerShape(12.dp)), icon = Icons.Filled.MusicNote)
}

@Composable
private fun Ranking(rows: List<Triple<String, String, String?>>, api: Api) {
    Column(Modifier.fillMaxWidth()) {
        rows.forEachIndexed { i, (title, sub, cover) ->
            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("${i + 1}", Modifier.width(30.dp), color = CR.Rojo, fontSize = 20.sp, fontWeight = FontWeight.Black, textAlign = TextAlign.Center)
                if (cover != null) { Art(cover, title, api, 44); Spacer(Modifier.width(12.dp)) }
                Column(Modifier.weight(1f)) {
                    Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(sub, color = CR.Texto2, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}
