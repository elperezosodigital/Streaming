' Catálogo remoto: sólo la vista actual y las colas que el usuario abre.
sub remoteFail(r as Object, fallback as String)
    m.top.failCode = 0
    msg = fallback
    if r <> invalid
        if r.code <> invalid then m.top.failCode = r.code
        if r.error <> invalid then msg = tvStr(r.error)
    end if
    m.top.result = msg
end sub

function validRemoteHome(data as Dynamic) as Boolean
    if type(data) <> "roAssociativeArray" then return false
    if type(data.context) <> "roAssociativeArray" or type(data.counts) <> "roAssociativeArray" then return false
    for each k in ["movies", "shows", "albums", "artists"]
        if type(data[k]) <> "roArray" then return false
        if data[k].count() > 24 then return false
        if data.counts[k] = invalid or tvNum(data.counts[k]) < data[k].count() then return false
    end for
    if type(data.genres) <> "roArray" then return false
    return data.genres.count() <= 12
end function

sub loadCatalogProgress()
    prog = tvHttp({ url: m.base + "/api/progress", token: m.token })
    m.progress = {}
    if prog.json <> invalid and type(prog.json) = "roAssociativeArray" then m.progress = prog.json
end sub

function remoteControl(title as String, request as Object) as Object
    n = CreateObject("roSGNode", "ContentNode")
    n.title = title
    n.addFields({ kind: "catalog", info: title, catalogRequest: request })
    return n
end function

function remoteGroupNode(row as Object) as Object
    n = CreateObject("roSGNode", "ContentNode")
    n.title = tvStr(row.title)
    if row.kind = "artist" then n.title = tvStr(row.name)
    if row.coverId <> invalid then n.HDPosterUrl = tvUrlEncoded(m.base, "/art/" + row.coverId, m.encodedToken)
    n.description = tvStr(row.artist)
    info = tvStr(row.artist)
    if row.kind = "artist" then info = "Artista"
    n.addFields({ kind: row.kind, itemId: row.id, key: row.id, artist: tvStr(row.artist), info: info })
    return n
end function

function remoteTrackNode(row as Object) as Object
    n = CreateObject("roSGNode", "ContentNode")
    n.title = tvStr(row.title)
    n.description = tvStr(row.artist)
    n.HDPosterUrl = tvUrlEncoded(m.base, "/art/" + row.id, m.encodedToken)
    n.url = tvUrlEncoded(m.base, "/stream/" + row.id, m.encodedToken)
    n.streamFormat = audioFormat(LCase(tvStr(row.ext)))
    n.addFields({ kind: "track", itemId: row.id, durationSec: tvNum(row.duration), atmos: (row.atmos = true), album: tvStr(row.album), artistKey: LCase(tvStr(row.artist)) })
    return n
end function

function remoteNode(row as Object) as Object
    if row.id = invalid then return invalid
    if row.kind = "album" or row.kind = "artist" then return remoteGroupNode(row)
    if row.kind = "audio" then return remoteTrackNode(row)
    if row.kind = "video"
        if row.showId <> invalid then return episodeNode(row, true)
        return movieNode(row)
    end if
    if row.name <> invalid
        return showNode({ info: row, name: tvStr(row.name), eps: [] })
    end if
    return invalid
end function

function remoteNodes(rows as Object) as Object
    nodes = []
    for each row in rows
        if type(row) = "roAssociativeArray"
            n = remoteNode(row)
            if n <> invalid then nodes.push(n)
        end if
    end for
    return nodes
end function

function remoteDetails(ids as Object) as Object
    valid = []
    unique = {}
    pattern = CreateObject("roRegex", "^[A-Za-z0-9_-]{1,80}$", "")
    for each id in ids
        s = tvStr(id)
        if pattern.IsMatch(s) and unique[s] = invalid
            valid.push(s)
            unique[s] = true
        end if
        if valid.count() >= 60 then exit for
    end for
    if valid.count() = 0 then return { code: 200, json: { rows: [] } }
    return tvHttp({ url: m.base + "/api/library?view=details&ids=" + tvEncode(valid.join(",")), token: m.token })
end function

function remoteContinue() as Object
    candidates = []
    for each id in m.progress
        pr = m.progress[id]
        if type(pr) = "roAssociativeArray"
            t = tvNum(pr.t)
            d = tvNum(pr.duration)
            if pr.finished <> true and t > 30 and (d <= 0 or t < d - 60)
                candidates.push({ id: id, u: tvNum(pr.updatedAt) })
            end if
        end if
    end for
    candidates.SortBy("u", "r")
    ids = []
    for each p in tvSlice(candidates, 0, 40)
        ids.push(p.id)
    end for
    r = remoteDetails(ids)
    out = []
    if r.code = 200 and r.json <> invalid and type(r.json.rows) = "roArray"
        for each row in r.json.rows
            if row.kind = "video"
                n = remoteNode(row)
                if n <> invalid then out.push(n)
                if out.count() >= 20 then exit for
            end if
        end for
    end if
    return out
end function

sub remoteHome(data as Object)
    m.top.remote = true
    if data.context.me <> invalid then m.top.me = data.context.me
    loadCatalogProgress()
    for each sh in data.shows
        m.showsInfo[sh.id] = sh
    end for
    home = CreateObject("roSGNode", "ContentNode")
    addRow(home, "Continuar viendo", remoteContinue())
    movies = remoteNodes(data.movies)
    series = remoteNodes(data.shows)
    addRow(home, "Películas nuevas", remoteNodes(data.movies))
    addRow(home, "Series con capítulos nuevos", remoteNodes(data.shows))
    heroes = CreateObject("roSGNode", "ContentNode")
    for each n in tvSlice(movies, 0, 3)
        heroes.appendChild(n.clone(false))
    end for
    for each n in tvSlice(series, 0, 3)
        heroes.appendChild(n.clone(false))
    end for
    m.top.heroes = heroes
    m.top.homeRows = home
    mrows = CreateObject("roSGNode", "ContentNode")
    if tvNum(data.counts.movies) > 0
        addRow(mrows, "Recién agregadas", movies)
        controls = [remoteControl("Todas las películas A–Z", { view: "movies" }), remoteControl("Mejor valoradas", { view: "movies", sort: "rating" })]
        for each g in data.genres
            controls.push(remoteControl(tvStr(g.name), { view: "movies", genre: tvStr(g.name) }))
        end for
        addRow(mrows, "Explorar películas", controls)
    end if
    m.top.movieRows = mrows
    srows = CreateObject("roSGNode", "ContentNode")
    if tvNum(data.counts.shows) > 0
        addRow(srows, "Con capítulos nuevos", series)
        controls = [remoteControl("Todas las series A–Z", { view: "shows" }), remoteControl("Mejor valoradas", { view: "shows", sort: "rating" })]
        for each g in data.genres
            controls.push(remoteControl(tvStr(g.name), { view: "shows", genre: tvStr(g.name) }))
        end for
        addRow(srows, "Explorar series", controls)
    end if
    m.top.showRows = srows
    music = CreateObject("roSGNode", "ContentNode")
    if tvNum(data.counts.music) > 0
        addRow(music, "Agregado recientemente", remoteNodes(data.albums))
        addRow(music, "Artistas", remoteNodes(data.artists))
        addRow(music, "Explorar música", [remoteControl("Todos los álbumes", { view: "albums" }), remoteControl("Todos los artistas", { view: "artists" }), remoteControl("Todas las canciones", { view: "music" })])
    end if
    m.top.musicRows = music
    m.top.moviesIndex = CreateObject("roSGNode", "ContentNode")
    m.top.showsIndex = CreateObject("roSGNode", "ContentNode")
    m.top.albumsIndex = CreateObject("roSGNode", "ContentNode")
    buildLiveRows()
    m.top.result = "ok"
end sub

' El cliente sólo acepta el tamaño/offset/snapshot exactos y una última página coherente.
function remoteFetch(req as Object, limit as Integer, offset as Integer, snapshot as String) as Object
    url = m.base + "/api/library?view=" + tvEncode(req.view) + "&limit=" + limit.toStr() + "&offset=" + offset.toStr()
    for each field in ["id", "q", "genre", "sort"]
        if req[field] <> invalid and tvStr(req[field]) <> "" then url = url + "&" + field + "=" + tvEncode(tvStr(req[field]))
    end for
    if snapshot <> "" then url = url + "&snapshot=" + tvEncode(snapshot)
    r = tvHttp({ url: url, token: m.token, timeout: 30000 })
    if r.code <> 200 then return r
    d = r.json
    bad = { code: 500, error: "Página de catálogo inválida" }
    if type(d) <> "roAssociativeArray" then return bad
    if type(d.rows) <> "roArray" or type(d.page) <> "roAssociativeArray" then return bad
    p = d.page
    if p.limit <> limit or p.offset <> offset or p.total = invalid then return bad
    total = tvNum(p.total)
    if total < offset or total > 2000000 or total <> Int(total) then return bad
    tag = tvStr(p.snapshot)
    pattern = CreateObject("roRegex", "^[A-Za-z0-9_-]{43}$", "")
    if not pattern.IsMatch(tag) then return bad
    if snapshot <> "" and snapshot <> tag then return bad
    wanted = total - offset
    if wanted > limit then wanted = limit
    if d.rows.count() <> wanted then return bad
    ids = {}
    for each row in d.rows
        if type(row) <> "roAssociativeArray" then return bad
        id = tvStr(row.id)
        if id = "" or ids[id] <> invalid then return bad
        ids[id] = true
    end for
    nextOffset = offset + wanted
    if nextOffset < total
        if p.nextOffset <> nextOffset then return bad
    else if p.nextOffset <> invalid
        return bad
    end if
    return r
end function

sub remotePage(req as Object)
    offset = Int(tvNum(req.offset))
    snapshot = tvStr(req.snapshot)
    limit = 40
    r = remoteFetch(req, limit, offset, snapshot)
    if r.code = 409
        offset = 0
        snapshot = ""
        r = remoteFetch(req, limit, offset, snapshot)
    end if
    if r.code <> 200
        remoteFail(r, "No se pudo consultar el catálogo")
        return
    end if
    d = r.json
    root = CreateObject("roSGNode", "ContentNode")
    total = Int(tvNum(d.page.total))
    controls = []
    if offset > 0
        prev = {}
        prev.Append(req)
        prev.offset = offset - limit
        if prev.offset < 0 then prev.offset = 0
        prev.snapshot = d.page.snapshot
        prev.replace = true
        controls.push(remoteControl("Anterior", prev))
    end if
    if d.page.nextOffset <> invalid
        nextReq = {}
        nextReq.Append(req)
        nextReq.offset = d.page.nextOffset
        nextReq.snapshot = d.page.snapshot
        nextReq.replace = true
        controls.push(remoteControl("Siguiente", nextReq))
    end if
    label = "No hay resultados"
    if total > 0 then label = tvStr(offset + 1) + "–" + tvStr(offset + d.rows.count()) + " de " + total.toStr()
    addRow(root, label, controls)
    nodes = remoteNodes(d.rows)
    addRow(root, label, tvSlice(nodes, 0, 20))
    addRow(root, "Más títulos", tvSlice(nodes, 20, 40))
    m.top.catalogRows = root
    m.top.result = "ok"
end sub

sub remoteFavorites(req as Object)
    ids = req.ids
    if type(ids) <> "roArray" then ids = []
    offset = Int(tvNum(req.offset))
    if offset >= ids.count() then offset = 0
    r = remoteDetails(tvSlice(ids, offset, offset + 60))
    if r.code <> 200 or r.json = invalid or type(r.json.rows) <> "roArray"
        remoteFail(r, "No se pudo abrir Mi lista")
        return
    end if
    root = CreateObject("roSGNode", "ContentNode")
    controls = []
    if offset > 0 then controls.push(remoteControl("Anterior", { mode: "favorites", offset: offset - 60, replace: true }))
    if offset + 60 < ids.count() then controls.push(remoteControl("Siguiente", { mode: "favorites", offset: offset + 60, replace: true }))
    addRow(root, "Páginas", controls)
    nodes = remoteNodes(r.json.rows)
    addRow(root, "Mi lista", tvSlice(nodes, 0, 30))
    addRow(root, "Más títulos", tvSlice(nodes, 30, 60))
    m.top.catalogRows = root
    m.top.result = "ok"
end sub

' Un detalle elegido es el único lugar donde se reúne una cola (capítulos o pistas).
sub remoteDetail(req as Object)
    r = tvHttp({ url: m.base + "/api/library?view=detail&id=" + tvEncode(req.id), token: m.token })
    if r.code <> 200 or r.json = invalid or type(r.json.row) <> "roAssociativeArray"
        remoteFail(r, "Título no disponible")
        return
    end if
    row = r.json.row
    loadCatalogProgress()
    if row.kind = "video" and row.showId <> invalid
        ' Un enlace directo o Continuar viendo de un episodio necesita su serie para Siguiente.
        r = tvHttp({ url: m.base + "/api/library?view=detail&id=" + tvEncode(row.showId), token: m.token })
        if r.code <> 200 or r.json = invalid or type(r.json.row) <> "roAssociativeArray"
            remoteFail(r, "Serie no disponible")
            return
        end if
        row = r.json.row
    end if
    n = remoteNode(row)
    if n = invalid
        remoteFail(invalid, "Título no disponible")
        return
    end if
    if n.kind = "show" or n.kind = "album" or n.kind = "artist"
        view = "tracks"
        if n.kind = "show" then view = "episodes"
        query = { view: view, id: row.id }
        all = []
        offset = 0
        snapshot = ""
        seen = {}
        total = -1
        while true
            p = remoteFetch(query, 120, offset, snapshot)
            if p.code <> 200
                remoteFail(p, "No se pudo cargar la cola")
                return
            end if
            if total >= 0 and p.json.page.total <> total
                remoteFail(invalid, "El catálogo cambió; vuelve a abrir el título.")
                return
            end if
            total = p.json.page.total
            for each entry in p.json.rows
                if seen[entry.id] <> invalid or (view = "episodes" and entry.showId <> row.id)
                    remoteFail(invalid, "Cola de catálogo inválida")
                    return
                end if
                seen[entry.id] = true
                all.push(entry)
            end for
            if p.json.page.nextOffset = invalid then exit while
            offset = Int(p.json.page.nextOffset)
            snapshot = p.json.page.snapshot
        end while
        if n.kind = "show"
            m.showsInfo[row.id] = row
            n = showTree({ info: row, name: tvStr(row.name), eps: all })
        else
            for each track in all
                n.appendChild(remoteTrackNode(track))
            end for
        end if
    end if
    m.top.catalogItem = n
    m.top.result = "ok"
end sub
