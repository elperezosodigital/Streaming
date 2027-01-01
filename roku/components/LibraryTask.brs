' Baja la biblioteca (/api/library), el progreso y lo que hay en vivo, y arma las filas de cada pestaña.
' Todo se arma aquí (fuera de la pantalla) para que la tele no se trabe con bibliotecas grandes.

sub init()
    m.top.functionName = "doWork"
end sub

sub doWork()
    m.base = m.top.base
    m.token = m.top.token
    m.encodedToken = tvEncode(m.token)
    m.progress = {}
    m.showsInfo = {}
    if m.top.mode = "page"
        remotePage(m.top.request)
        return
    else if m.top.mode = "detail"
        remoteDetail(m.top.request)
        return
    else if m.top.mode = "favorites"
        remoteFavorites(m.top.request)
        return
    end if
    initial = tvHttp({ url: m.base + "/api/library?view=home&boot=1", token: m.token, timeout: 30000 })
    if initial.code = 200 and validRemoteHome(initial.json)
        remoteHome(initial.json)
        return
    end if
    ' Sólo un servidor viejo puede ignorar view o rechazar su valor. Errores de red/auth no descargan todo.
    if initial.code = 200 and initial.json <> invalid and type(initial.json.items) = "roArray"
        lib = initial
    else if initial.code = 400 or initial.code = 404
        lib = loadLibraryPages(m.base, m.token)
    else
        remoteFail(initial, "No se pudo cargar el inicio")
        return
    end if
    if lib.error <> invalid or lib.json = invalid
        err = lib.error
        if err = invalid then err = "El servidor no mandó la biblioteca"
        m.top.failCode = lib.code
        m.top.result = err
        return
    end if
    loadCatalogProgress()

    data = lib.json
    if data.me <> invalid then m.top.me = data.me
    items = data.items
    if items = invalid then items = []
    showsInfo = {}
    m.showsInfo = showsInfo
    if data.shows <> invalid
        for each s in data.shows
            if s.id <> invalid then showsInfo[s.id] = s
        end for
    end if

    movies = []
    episodes = []
    tracks = []
    byId = {}
    for each it in items
        if it.id <> invalid
            byId[it.id] = it
            if it.kind = "audio"
                tracks.push(it)
            else if it.kind = "video"
                if it.showId <> invalid
                    episodes.push(it)
                else if it.category <> "show"
                    movies.push(it)
                end if
            end if
            it._mt = tvNum(it.mtime)
        end if
    end for
    m.byId = byId

    ' ----- Series: temporadas y capítulos -----
    showMap = {}
    for each e in episodes
        sid = e.showId
        if showMap[sid] = invalid
            info = showsInfo[sid]
            if info = invalid then info = { id: sid, name: e.showName }
            showMap[sid] = { info: info, eps: [], _mt: 0, name: tvStr(info.name) }
        end if
        s = showMap[sid]
        e._order = tvNum(e.season) * 10000 + tvNum(e.episode)
        s.eps.push(e)
        if e._mt > s._mt then s._mt = e._mt
    end for
    shows = []
    showsIndex = CreateObject("roSGNode", "ContentNode")
    for each sid in showMap
        s = showMap[sid]
        s.eps.SortBy("_order")
        shows.push(s)
        showsIndex.appendChild(showTree(s))
    end for
    m.top.showsIndex = showsIndex

    ' ----- Portada (títulos con imagen de fondo, lo más nuevo primero) -----
    movies.SortBy("_mt", "r")
    shows.SortBy("_mt", "r")
    heroes = CreateObject("roSGNode", "ContentNode")
    mi = 0
    si = 0
    while heroes.getChildCount() < 6 and (mi < movies.count() or si < shows.count())
        if mi < movies.count()
            if movies[mi].backdrop <> invalid then heroes.appendChild(movieNode(movies[mi]))
            mi = mi + 1
        end if
        if heroes.getChildCount() < 6 and si < shows.count()
            if shows[si].info.backdrop <> invalid then heroes.appendChild(showNode(shows[si]))
            si = si + 1
        end if
    end while
    m.top.heroes = heroes

    ' ----- Inicio -----
    home = CreateObject("roSGNode", "ContentNode")
    addRow(home, "Continuar viendo", continueNodes())
    mixed = []
    i = 0
    while mixed.count() < 30 and (i < movies.count() or i < shows.count())
        if i < movies.count() then mixed.push({ t: "m", v: movies[i] })
        if i < shows.count() then mixed.push({ t: "s", v: shows[i] })
        i = i + 1
    end while
    addRow(home, "Agregado recientemente", mixedNodes(mixed))
    addRow(home, "Películas nuevas", movieNodes(movies, 30))
    addRow(home, "Series con capítulos nuevos", showNodes(shows, 30))
    ' Mejor valoradas (TMDB)
    rated = []
    for each mv in movies
        mv._r = tvNum(mv.rating)
        if mv._r > 0 then rated.push({ t: "m", v: mv, _r: mv._r })
    end for
    for each sh in shows
        r = tvNum(sh.info.rating)
        if r > 0 then rated.push({ t: "s", v: sh, _r: r })
    end for
    rated.SortBy("_r", "r")
    addRow(home, "Las mejor calificadas", mixedNodes(tvSlice(rated, 0, 30)))
    ' Géneros que más se repiten
    genres = topGenres(movies, shows, 8)
    for each g in genres
        gm = []
        for each mv in movies
            if hasGenre(mv.genres, g) then gm.push({ t: "m", v: mv })
        end for
        for each sh in shows
            if hasGenre(sh.info.genres, g) then gm.push({ t: "s", v: sh })
        end for
        addRow(home, g, mixedNodes(tvSlice(gm, 0, 30)))
    end for
    m.top.homeRows = home

    ' ----- Películas -----
    mrows = CreateObject("roSGNode", "ContentNode")
    addRow(mrows, "Recién agregadas", movieNodes(movies, 30))
    for each g in topGenres(movies, [], 10)
        gm = []
        for each mv in movies
            if hasGenre(mv.genres, g) then gm.push(mv)
        end for
        addRow(mrows, g, movieNodes(gm, 30))
    end for
    az = []
    for each mv in movies
        mv._t = LCase(tvStr(mv.title))
        az.push(mv)
    end for
    az.SortBy("_t")
    addAZRows(mrows, az, "m")
    mindex = CreateObject("roSGNode", "ContentNode")
    for each mv in az
        n = movieNode(mv)
        n.id = mv.id
        mindex.appendChild(n)
    end for
    m.top.moviesIndex = mindex
    m.top.movieRows = mrows

    ' ----- Series -----
    srows = CreateObject("roSGNode", "ContentNode")
    addRow(srows, "Con capítulos nuevos", showNodes(shows, 30))
    for each g in topGenres([], shows, 10)
        gs = []
        for each sh in shows
            if hasGenre(sh.info.genres, g) then gs.push(sh)
        end for
        addRow(srows, g, showNodes(gs, 30))
    end for
    saz = []
    for each sh in shows
        sh._t = LCase(sh.name)
        saz.push(sh)
    end for
    saz.SortBy("_t")
    addAZRows(srows, saz, "s")
    m.top.showRows = srows

    ' ----- Música: álbumes -----
    albums = {}
    for each t in tracks
        artist = tvStr(t.albumArtist)
        if artist = "" then artist = tvStr(t.artist)
        albumName = tvStr(t.album)
        if albumName = "" then albumName = "Sin álbum"
        key = LCase(artist + "|" + albumName)
        if albums[key] = invalid then albums[key] = { key: key, name: albumName, artist: artist, tracks: [], _mt: 0, year: t.year }
        a = albums[key]
        t._order = tvNum(t.disc) * 1000 + tvNum(t.track)
        a.tracks.push(t)
        if t._mt > a._mt then a._mt = t._mt
    end for
    albumList = []
    albumsIndex = CreateObject("roSGNode", "ContentNode")
    artists = {}
    for each k in albums
        a = albums[k]
        a.tracks.SortBy("_order")
        a._t = LCase(a.name)
        albumList.push(a)
        albumsIndex.appendChild(albumTree(a))
        ak = LCase(a.artist)
        if artists[ak] = invalid then artists[ak] = { name: a.artist, cover: a.tracks[0].id, n: 0, _t: ak }
        artists[ak].n = artists[ak].n + a.tracks.count()
    end for
    m.top.albumsIndex = albumsIndex
    musicRows = CreateObject("roSGNode", "ContentNode")
    albumList.SortBy("_mt", "r")
    addRow(musicRows, "Agregado recientemente", albumNodes(albumList, 30))
    ' Artistas con más canciones
    artistList = []
    for each k in artists
        artistList.push(artists[k])
    end for
    artistList.SortBy("n", "r")
    arow = []
    for each ar in tvSlice(artistList, 0, 30)
        n = CreateObject("roSGNode", "ContentNode")
        n.title = ar.name
        n.HDPosterUrl = tvUrlEncoded(m.base, "/art/" + ar.cover, m.encodedToken)
        n.addFields({ kind: "artist", key: ar._t })
        arow.push(n)
    end for
    addRow(musicRows, "Artistas", arow)
    albumList.SortBy("_t")
    addAZRows(musicRows, albumList, "a")
    m.top.musicRows = musicRows

    buildLiveRows()

    m.top.result = "ok"
end sub

sub buildLiveRows()
    ' ----- En vivo: TV y radio -----
    live = CreateObject("roSGNode", "ContentNode")
    tvr = tvHttp({ url: m.base + "/api/tv", token: m.token })
    ch = []
    if tvr.json <> invalid and tvr.json.channels <> invalid
        for each c in tvr.json.channels
            n = CreateObject("roSGNode", "ContentNode")
            n.title = tvStr(c.name)
            if c.logo <> invalid then n.HDPosterUrl = tvUrlEncoded(m.base, c.logo, m.encodedToken)
            n.addFields({ kind: "channel", itemId: c.id, info: "Canal en vivo" })
            ch.push(n)
        end for
    end if
    addRow(live, "TV en vivo", ch)
    rr = tvHttp({ url: m.base + "/api/radio", token: m.token })
    st = []
    if rr.json <> invalid and rr.json.stations <> invalid
        for each s in rr.json.stations
            n = CreateObject("roSGNode", "ContentNode")
            n.title = tvStr(s.name)
            if s.logo <> invalid then n.HDPosterUrl = tvUrlEncoded(m.base, s.logo, m.encodedToken)
            stream = "/radio/" + s.id
            if s.stream <> invalid then stream = s.stream
            fmt = "es.aac-adts"
            codec = LCase(tvStr(s.codec))
            if Instr(1, codec, "mp3") > 0 or Instr(1, codec, "mpeg") > 0 then fmt = "mp3"
            n.addFields({ kind: "station", info: "Radio en vivo", itemId: s.id, streamUrl: tvUrlEncoded(m.base, stream, m.encodedToken), fmt: fmt })
            st.push(n)
        end for
    end if
    addRow(live, "Radio", st)
    m.top.liveRows = live

end sub

' ---------- Filas ----------

sub addRow(parent as Object, title as String, nodes as Object)
    if nodes = invalid or nodes.count() = 0 then return
    row = CreateObject("roSGNode", "ContentNode")
    row.title = title
    row.appendChildren(nodes)
    parent.appendChild(row)
end sub

' «Todas A–Z» en filas de 40 con las letras de cada tramo.
sub addAZRows(parent as Object, list as Object, t as String)
    size = 40
    i = 0
    while i < list.count()
        part = tvSlice(list, i, i + size)
        first = UCase(Left(part[0]._t, 1))
        last = UCase(Left(part[part.count() - 1]._t, 1))
        label = "Todas (" + first + "–" + last + ")"
        if t = "a" then label = "Álbumes (" + first + "–" + last + ")"
        if list.count() <= size
            label = "Todas de la A a la Z"
            if t = "a" then label = "Todos los álbumes"
        end if
        nodes = []
        for each v in part
            if t = "m"
                nodes.push(movieNode(v))
            else if t = "s"
                nodes.push(showNode(v))
            else
                nodes.push(albumNode(v))
            end if
        end for
        addRow(parent, label, nodes)
        i = i + size
    end while
end sub

function movieNodes(list as Object, max as Integer) as Object
    out = []
    for each v in list
        if out.count() >= max then exit for
        out.push(movieNode(v))
    end for
    return out
end function

function showNodes(list as Object, max as Integer) as Object
    out = []
    for each v in list
        if out.count() >= max then exit for
        out.push(showNode(v))
    end for
    return out
end function

function albumNodes(list as Object, max as Integer) as Object
    out = []
    for each v in list
        if out.count() >= max then exit for
        out.push(albumNode(v))
    end for
    return out
end function

function mixedNodes(list as Object) as Object
    out = []
    for each x in list
        if x.t = "m"
            out.push(movieNode(x.v))
        else
            out.push(showNode(x.v))
        end if
    end for
    return out
end function

function continueNodes() as Object
    list = []
    for each id in m.progress
        p = m.progress[id]
        it = m.byId[id]
        if it <> invalid and it.kind = "video" and type(p) = "roAssociativeArray"
            t = tvNum(p.t)
            d = tvNum(p.duration)
            if d <= 0 then d = tvNum(it.duration)
            done = (p.finished = true)
            if not done and t > 30 and (d <= 0 or t < d - 60)
                list.push({ it: it, u: tvNum(p.updatedAt) })
            end if
        end if
    end for
    list.SortBy("u", "r")
    out = []
    for each x in tvSlice(list, 0, 20)
        if x.it.showId <> invalid
            out.push(episodeNode(x.it, true))
        else
            out.push(movieNode(x.it))
        end if
    end for
    return out
end function

' ---------- Nodos ----------

function progressOf(id as String) as Object
    p = m.progress[id]
    if p = invalid or type(p) <> "roAssociativeArray" then return { t: 0, done: false }
    return { t: tvNum(p.t), done: (p.finished = true) }
end function

function metaLine(year as Dynamic, rating as Dynamic, age as Dynamic, extra as String) as String
    parts = []
    y = tvStr(year)
    if y <> "" and y <> "0" then parts.push(y)
    if age <> invalid then parts.push(tvStr(age) + "+")
    r = tvNum(rating)
    if r > 0 then parts.push("★ " + Left(Str(r).Trim(), 3))
    if extra <> "" then parts.push(extra)
    return parts.join("  ·  ")
end function

function movieNode(it as Object) as Object
    n = CreateObject("roSGNode", "ContentNode")
    n.title = tvStr(it.title)
    n.description = tvStr(it.plot)
    n.HDPosterUrl = tvUrlEncoded(m.base, "/art/" + it.id, m.encodedToken)
    back = ""
    if it.backdrop <> invalid then back = tvUrlEncoded(m.base, it.backdrop, m.encodedToken)
    pr = progressOf(it.id)
    extra = tvDuration(it.duration)
    if it.hdr = true then extra = extra + "  ·  HDR"
    if tvNum(it.width) >= 3000 then extra = extra + "  ·  4K"
    n.addFields({
        kind: "movie", itemId: it.id, backdrop: back, info: metaLine(it.year, it.rating, it.age, extra),
        tagline: tvStr(it.tagline), genresText: genresText(it.genres), castText: castText(it.cast, it.director),
        ext: LCase(tvStr(it.ext)), vcodec: LCase(tvStr(it.videoCodec)), acodec: LCase(tvStr(it.audioCodec)),
        durationSec: tvNum(it.duration), progressT: pr.t, subs: subsOf(it), intro: [], credits: 0
    })
    return n
end function

function showNode(s as Object) as Object
    info = s.info
    n = CreateObject("roSGNode", "ContentNode")
    n.title = s.name
    n.description = tvStr(info.plot)
    n.HDPosterUrl = tvUrlEncoded(m.base, "/art/" + info.id, m.encodedToken)
    back = ""
    if info.backdrop <> invalid then back = tvUrlEncoded(m.base, info.backdrop, m.encodedToken)
    seasons = {}
    for each e in s.eps
        seasons[tvStr(e.season)] = true
    end for
    ns = seasons.count()
    if ns = 0 and info.seasonCount <> invalid then ns = Int(tvNum(info.seasonCount))
    extra = ns.toStr() + " temporadas"
    if ns = 1 then extra = "1 temporada"
    n.addFields({
        kind: "show", itemId: info.id, backdrop: back, info: metaLine(info.year, info.rating, info.age, extra),
        tagline: tvStr(info.tagline), genresText: genresText(info.genres), castText: castText(info.cast, invalid)
    })
    return n
end function

function episodeNode(e as Object, withShow as Boolean) as Object
    n = CreateObject("roSGNode", "ContentNode")
    label = "T" + tvStr(e.season) + ":E" + tvStr(e.episode)
    title = tvStr(e.title)
    back = ""
    if withShow
        n.title = tvStr(e.showName) + " · " + label
        n.HDPosterUrl = tvUrlEncoded(m.base, "/art/" + e.showId, m.encodedToken)
        si = m.showsInfo[e.showId]
        if si <> invalid and si.backdrop <> invalid then back = tvUrlEncoded(m.base, si.backdrop, m.encodedToken)
    else
        n.title = tvStr(e.episode) + ". " + title
        n.HDPosterUrl = tvUrlEncoded(m.base, "/art/" + e.id, m.encodedToken)
    end if
    n.description = tvStr(e.plot)
    pr = progressOf(e.id)
    intro = []
    if e.intro <> invalid and type(e.intro) = "roArray" and e.intro.count() = 2 then intro = [tvNum(e.intro[0]), tvNum(e.intro[1])]
    n.addFields({
        kind: "episode", itemId: e.id, backdrop: back, showId: tvStr(e.showId), showName: tvStr(e.showName), epTitle: title,
        season: Int(tvNum(e.season)), episode: Int(tvNum(e.episode)), info: label + "  ·  " + tvDuration(e.duration),
        ext: LCase(tvStr(e.ext)), vcodec: LCase(tvStr(e.videoCodec)), acodec: LCase(tvStr(e.audioCodec)),
        durationSec: tvNum(e.duration), progressT: pr.t, watched: pr.done, subs: subsOf(e), intro: intro, credits: tvNum(e.credits)
    })
    return n
end function

' Serie -> temporadas -> capítulos (para la pantalla de la serie y para «Siguiente capítulo»).
function showTree(s as Object) as Object
    root = showNode(s)
    root.id = s.info.id
    cur = invalid
    curNum = -1
    for each e in s.eps
        sn = Int(tvNum(e.season))
        if cur = invalid or sn <> curNum
            cur = CreateObject("roSGNode", "ContentNode")
            cur.title = "Temporada " + sn.toStr()
            if sn = 0 then cur.title = "Especiales"
            cur.addFields({ season: sn })
            root.appendChild(cur)
            curNum = sn
        end if
        cur.appendChild(episodeNode(e, false))
    end for
    return root
end function

function albumNode(a as Object) as Object
    n = CreateObject("roSGNode", "ContentNode")
    n.title = a.name
    n.description = a.artist
    n.HDPosterUrl = tvUrlEncoded(m.base, "/art/" + a.tracks[0].id, m.encodedToken)
    n.addFields({ kind: "album", key: a.key, artist: a.artist, info: a.artist })
    return n
end function

function albumTree(a as Object) as Object
    root = albumNode(a)
    root.id = a.key
    y = tvStr(a.year)
    if y <> "" and y <> "0" then root.info = a.artist + "  ·  " + y
    for each t in a.tracks
        n = CreateObject("roSGNode", "ContentNode")
        n.title = tvStr(t.title)
        n.url = tvUrlEncoded(m.base, "/stream/" + t.id, m.encodedToken)
        n.streamFormat = audioFormat(LCase(tvStr(t.ext)))
        n.HDPosterUrl = root.HDPosterUrl
        n.description = tvStr(t.artist)
        n.addFields({ kind: "track", itemId: t.id, durationSec: tvNum(t.duration), atmos: (t.atmos = true), album: a.name, artistKey: LCase(a.artist) })
        root.appendChild(n)
    end for
    return root
end function

function audioFormat(ext as String) as String
    if ext = ".flac" or ext = "flac" then return "flac"
    if ext = ".mp3" or ext = "mp3" then return "mp3"
    if ext = ".wma" or ext = "wma" then return "wma"
    if ext = ".wav" or ext = "wav" then return "wav"
    if ext = ".ac3" or ext = "ac3" then return "ac3"
    return "mp4"
end function

function subsOf(it as Object) as Object
    out = []
    if it.subtitles = invalid or type(it.subtitles) <> "roArray" then return out
    i = 0
    for each s in it.subtitles
        label = tvStr(s.label)
        if label = "" then label = "Subtítulo " + (i + 1).toStr()
        out.push({ n: i, lang: tvStr(s.lang), label: label, forced: (s.forced = true) })
        i = i + 1
    end for
    return out
end function

function genresText(g as Dynamic) as String
    if g = invalid or type(g) <> "roArray" then return ""
    return g.join(", ")
end function

function castText(cast as Dynamic, director as Dynamic) as String
    parts = []
    if cast <> invalid and type(cast) = "roArray" and cast.count() > 0 then parts.push("Reparto: " + tvSlice(cast, 0, 4).join(", "))
    d = tvStr(director)
    if d <> "" then parts.push("Dirección: " + d)
    return parts.join("   ")
end function

function hasGenre(g as Dynamic, name as String) as Boolean
    if g = invalid or type(g) <> "roArray" then return false
    for each x in g
        if x = name then return true
    end for
    return false
end function

function topGenres(movies as Object, shows as Object, max as Integer) as Object
    count = {}
    for each mv in movies
        if mv.genres <> invalid and type(mv.genres) = "roArray"
            for each g in mv.genres
                if count[g] = invalid then count[g] = 0
                count[g] = count[g] + 1
            end for
        end if
    end for
    for each sh in shows
        if sh.info.genres <> invalid and type(sh.info.genres) = "roArray"
            for each g in sh.info.genres
                if count[g] = invalid then count[g] = 0
                count[g] = count[g] + 1
            end for
        end if
    end for
    list = []
    for each g in count
        if count[g] >= 3 then list.push({ g: g, n: count[g] })
    end for
    list.SortBy("n", "r")
    out = []
    for each x in tvSlice(list, 0, max)
        out.push(x.g)
    end for
    return out
end function


' Usa una instantánea estable. Si cambia durante la descarga, vuelve al contrato completo.
function loadLibraryPages(base as String, token as String) as Object
    first = tvHttp({ url: base + "/api/library?limit=1000", token: token, timeout: 90000 })
    if first.error <> invalid or first.json = invalid then return first
    if first.json.page = invalid then return first
    data = first.json
    expected = data.page
    failed = false
    if expected.catalogTag = invalid or expected.limit = invalid or expected.totalItems = invalid or expected.totalShows = invalid
        failed = true
    else if expected.limit < 1 or expected.limit > 2000 or expected.totalItems < 0 or expected.totalItems > 2000000 or expected.totalShows < 0 or expected.totalShows > 2000000
        failed = true
    end if
    offset = 0
    showOffset = 0
    part = first
    while not failed
        page = part.json.page
        if page = invalid or part.json.items = invalid or part.json.shows = invalid
            failed = true
            exit while
        end if
        if page.catalogTag <> expected.catalogTag or page.limit <> expected.limit or page.totalItems <> expected.totalItems or page.totalShows <> expected.totalShows or page.offset <> offset or page.showOffset <> showOffset
            failed = true
            exit while
        end if
        ni = part.json.items.Count()
        ns = part.json.shows.Count()
        wantItems = expected.totalItems - offset
        if wantItems > expected.limit then wantItems = expected.limit
        wantShows = expected.totalShows - showOffset
        if wantShows > expected.limit then wantShows = expected.limit
        if ni <> wantItems or ns <> wantShows
            failed = true
            exit while
        end if
        if offset <> 0 or showOffset <> 0
            data.items.Append(part.json.items)
            data.shows.Append(part.json.shows)
        end if
        offset = offset + ni
        showOffset = showOffset + ns
        if offset = expected.totalItems and showOffset = expected.totalShows then exit while
        url = base + "/api/library?limit=" + expected.limit.toStr() + "&offset=" + offset.toStr() + "&showOffset=" + showOffset.toStr() + "&snapshot=" + tvEncode(expected.catalogTag)
        part = tvHttp({ url: url, token: token, timeout: 90000 })
        if part.error <> invalid or part.json = invalid
            if part.code = 401 then return part
            failed = true
        end if
    end while
    if failed then return tvHttp({ url: base + "/api/library", token: token, timeout: 90000 })
    data.Delete("page")
    return first
end function
