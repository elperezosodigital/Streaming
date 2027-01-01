' Escena principal: entrar, cargar la biblioteca y moverse entre pantallas (pila con Atrás).

sub init()
    m.top.backgroundColor = "0x0B0D12FF"
    m.top.backgroundUri = ""
    m.screens = m.top.findNode("screens")
    m.loading = m.top.findNode("loading")
    m.loadingText = m.top.findNode("loadingText")
    m.spinner = m.top.findNode("spinner")
    m.spinner.poster.uri = "pkg:/images/spinner.png"
    m.spinner.poster.width = 80
    m.spinner.poster.height = 80
    m.audio = m.top.findNode("audio")
    m.audio.notificationInterval = 1
    m.audio.observeField("contentIndex", "onAudioChange")
    m.audio.observeField("state", "onAudioChange")
    m.stack = []
    m.remote = false
    m.beaconSent = false
    m.lastQuery = ""
    m.quality = tvRegRead("quality")
    if m.quality = "" then m.quality = "auto"
    start()
end sub

' ---------- Entrar ----------

sub start()
    m.server = tvRegRead("server")
    m.token = tvRegRead("token")
    if m.server = "" or m.token = ""
        showLogin("")
        return
    end if
    setLoading("Buscando el servidor…")
    urls = [m.server]
    saved = tvRegJson("routes")
    if saved <> invalid and type(saved) = "roArray"
        for each u in saved
            if u <> m.server then urls.push(u)
        end for
    end if
    m.routeTask = CreateObject("roSGNode", "ApiTask")
    m.routeTask.observeField("response", "onRoute")
    m.routeTask.request = { mode: "route", urls: urls }
    m.routeTask.control = "RUN"
end sub

sub onRoute()
    url = m.routeTask.response.url
    if url = ""
        setLoading("No encuentro el servidor de TicoVibes." + Chr(10) + "Revisa que esté encendido. Presiona OK para intentar otra vez o * para cambiar la dirección.")
        m.spinner.visible = false
        m.waitRetry = true
        return
    end if
    m.base = url
    loadLibrary()
end sub

sub showLogin(message as String)
    cancelCatalog()
    m.remote = false
    m.remoteTree = invalid
    m.catalogScreen = invalid
    m.home = invalid
    clearStack()
    m.loading.visible = false
    s = CreateObject("roSGNode", "LoginScreen")
    s.server = tvRegRead("server")
    s.message = message
    pushScreen(s)
end sub

sub onLoggedIn(a as Object)
    m.server = a.base
    m.base = a.base
    m.token = a.token
    m.user = a.user
    tvRegWrite("server", a.base)
    tvRegWrite("token", a.token)
    ' Guarda las otras direcciones del servidor (casa, Tailscale, internet) para cambiarse sola.
    m.setupTask = CreateObject("roSGNode", "ApiTask")
    m.setupTask.observeField("response", "onSetup")
    m.setupTask.request = { url: a.base + "/api/setup" }
    m.setupTask.control = "RUN"
    loadLibrary()
end sub

sub onSetup()
    j = m.setupTask.response.json
    if j = invalid then return
    list = []
    if j.lanUrls <> invalid
        for each u in j.lanUrls
            list.push(tvNormalizeServer(u))
        end for
    end if
    if j.privateUrl <> invalid then list.push(tvNormalizeServer(j.privateUrl))
    if j.publicUrl <> invalid then list.push(tvNormalizeServer(j.publicUrl))
    tvRegWrite("routes", FormatJson(list))
end sub

sub logout()
    t = CreateObject("roSGNode", "ApiTask")
    t.request = { url: m.base + "/api/logout", method: "POST", token: m.token }
    t.control = "RUN"
    m.logoutTask = t
    tvRegWrite("token", "")
    m.token = ""
    m.audio.control = "stop"
    showLogin("Cerraste la sesión.")
end sub

' ---------- Biblioteca ----------

sub setLoading(text as String)
    m.loading.visible = true
    m.spinner.visible = true
    m.spinner.control = "start"
    m.loadingText.text = text
    m.loading.setFocus(true)
end sub

sub loadLibrary()
    cancelCatalog()
    m.remote = false
    m.remoteTree = invalid
    m.catalogScreen = invalid
    m.home = invalid
    clearStack()
    setLoading("Cargando tu biblioteca…")
    m.libTask = CreateObject("roSGNode", "LibraryTask")
    m.libTask.base = m.base
    m.libTask.token = m.token
    m.libTask.observeField("result", "onLibrary")
    m.libTask.control = "RUN"
end sub

sub onLibrary()
    t = m.libTask
    if t.result <> "ok"
        if t.failCode = 401
            tvRegWrite("token", "")
            showLogin("Tu sesión se cerró. Entra otra vez.")
            return
        end if
        setLoading(t.result + Chr(10) + "Presiona OK para intentar otra vez.")
        m.spinner.visible = false
        m.waitRetry = true
        return
    end if
    m.waitRetry = false
    m.remote = t.remote
    if t.me <> invalid then m.user = t.me
    m.showsIndex = t.showsIndex
    m.albumsIndex = t.albumsIndex
    m.moviesIndex = t.moviesIndex
    m.showById = {}
    for i = 0 to m.showsIndex.getChildCount() - 1
        m.showById[m.showsIndex.getChild(i).id] = i
    end for
    m.albumByKey = {}
    for i = 0 to m.albumsIndex.getChildCount() - 1
        m.albumByKey[m.albumsIndex.getChild(i).id] = i
    end for
    m.movieById = {}
    for i = 0 to m.moviesIndex.getChildCount() - 1
        m.movieById[m.moviesIndex.getChild(i).id] = i
    end for
    hasVideo = (t.movieRows.getChildCount() > 0 or t.showRows.getChildCount() > 0)
    sections = []
    if hasVideo
        sections.push({ name: "Inicio", rows: t.homeRows, emptyText: "" })
        if t.showRows.getChildCount() > 0 then sections.push({ name: "Series", rows: t.showRows, emptyText: "" })
        if t.movieRows.getChildCount() > 0 then sections.push({ name: "Películas", rows: t.movieRows, emptyText: "" })
        sections.push({ name: "Mi lista", rows: myListRows(), emptyText: "Todavía no tienes nada en Mi lista. Abre una película o serie y elige «Agregar a Mi lista»." })
    end if
    musicEmpty = "No hay música en el servidor todavía."
    if not hasVideo then musicEmpty = "Fuera de casa solo se puede escuchar música."
    sections.push({ name: "Música", rows: t.musicRows, emptyText: musicEmpty })
    if t.liveRows.getChildCount() > 0 then sections.push({ name: "En vivo", rows: t.liveRows, emptyText: "" })
    m.sections = sections
    m.loading.visible = false
    m.spinner.control = "stop"
    home = CreateObject("roSGNode", "HomeScreen")
    home.heroes = t.heroes
    home.sections = sections
    pushScreen(home)
    m.home = home
    onAudioChange()
    if not m.beaconSent
        m.top.signalBeacon("AppLaunchComplete")
        m.beaconSent = true
    end if
    if m.pendingLaunch <> invalid
        a = m.pendingLaunch
        m.pendingLaunch = invalid
        playById(a.contentId)
    end if
end sub

' ---------- Mi lista (guardada en la tele, por persona) ----------

function myListKey() as String
    id = ""
    if m.user <> invalid and m.user.id <> invalid then id = m.user.id
    return "mylist_" + id
end function

function myList() as Object
    l = tvRegJson(myListKey())
    if l = invalid or type(l) <> "roArray" then l = []
    return l
end function

function inMyList(id as String) as Boolean
    for each x in myList()
        if x = id then return true
    end for
    return false
end function

sub toggleMyList(item as Object)
    l = myList()
    out = []
    found = false
    for each x in l
        if x = item.itemId
            found = true
        else
            out.push(x)
        end if
    end for
    if not found then out.unshift(item.itemId)
    tvRegWrite(myListKey(), FormatJson(out))
    if m.sections <> invalid
        for each s in m.sections
            if s.name = "Mi lista" then s.rows = myListRows()
        end for
        m.home.sections = m.sections
    end if
end sub

function myListRows() as Object
    root = CreateObject("roSGNode", "ContentNode")
    row = CreateObject("roSGNode", "ContentNode")
    row.title = "Mi lista"
    if m.remote
        n = sceneCatalogControl("Abrir Mi lista", { mode: "favorites", offset: 0 })
        row.appendChild(n)
        root.appendChild(row)
        return root
    end if
    for each id in myList()
        n = invalid
        if m.movieById[id] <> invalid
            n = m.moviesIndex.getChild(m.movieById[id]).clone(false)
        else if m.showById[id] <> invalid
            n = m.showsIndex.getChild(m.showById[id]).clone(false)
        end if
        if n <> invalid then row.appendChild(n)
    end for
    if row.getChildCount() > 0 then root.appendChild(row)
    return root
end function

' ---------- Pantallas ----------

sub pushScreen(s as Object)
    if m.stack.count() > 0 then m.stack.peek().visible = false
    s.observeField("action", "onAction")
    m.screens.appendChild(s)
    m.stack.push(s)
    s.setFocus(true)
end sub

sub popScreen()
    if m.stack.count() = 0 then return
    s = m.stack.pop()
    if m.catalogScreen <> invalid and s.isSameNode(m.catalogScreen) then m.catalogScreen = invalid
    s.unobserveField("action")
    m.screens.removeChild(s)
    if m.stack.count() > 0
        top = m.stack.peek()
        top.visible = true
        if top.subtype() = "DetailScreen"
            top.inMyList = inMyList(top.item.itemId)
            top.refresh = true
        end if
        top.setFocus(true)
    end if
end sub

sub clearStack()
    while m.stack.count() > 0
        s = m.stack.pop()
        s.unobserveField("action")
        m.screens.removeChild(s)
    end while
end sub

sub onAction(ev as Object)
    a = ev.getData()
    if a = invalid or a.type = invalid then return
    t = a.type
    if t = "loggedIn"
        onLoggedIn(a)
    else if t = "open"
        openItem(a.item)
    else if t = "play"
        from = 0
        if a.from <> invalid then from = a.from
        playItem(a.item, from)
    else if t = "next"
        popScreen()
        playItem(a.item, 0)
    else if t = "close"
        popScreen()
    else if t = "error"
        popScreen()
        showMessage("Algo salió mal", a.message)
    else if t = "mylist"
        toggleMyList(a.item)
        top = m.stack.peek()
        if top.subtype() = "DetailScreen" then top.inMyList = inMyList(a.item.itemId)
    else if t = "playTracks"
        playTracks(a.list, a.index, a.shuffle)
    else if t = "audioNext"
        skipAudio(1)
    else if t = "audioPrev"
        skipAudio(-1)
    else if t = "search"
        askSearch()
    else if t = "profile"
        showProfile()
    end if
end sub

sub openItem(item as Object)
    if item = invalid then return
    k = item.kind
    if k = "catalog"
        startCatalog(item.catalogRequest)
        return
    end if
    if m.remote
        if k = "movie" or k = "show" or k = "album" or k = "artist" or k = "episode"
            req = { mode: "detail", id: item.itemId, intent: "open" }
            if k = "episode" then req.intent = "play"
            startCatalog(req)
            return
        end if
    end if
    if k = "movie"
        d = CreateObject("roSGNode", "DetailScreen")
        d.inMyList = inMyList(item.itemId)
        d.item = item
        pushScreen(d)
    else if k = "show"
        idx = m.showById[item.itemId]
        if idx = invalid then return
        tree = m.showsIndex.getChild(idx)
        d = CreateObject("roSGNode", "DetailScreen")
        d.inMyList = inMyList(item.itemId)
        d.tree = tree
        d.item = tree
        pushScreen(d)
    else if k = "episode"
        playItem(item, item.progressT)
    else if k = "album"
        idx = invalid
        if item.hasField("key") then idx = m.albumByKey[item.key]
        if idx = invalid then return
        s = CreateObject("roSGNode", "AlbumScreen")
        s.album = m.albumsIndex.getChild(idx)
        pushScreen(s)
    else if k = "artist"
        s = CreateObject("roSGNode", "AlbumScreen")
        s.album = artistNode(item)
        pushScreen(s)
    else if k = "track"
        root = CreateObject("roSGNode", "ContentNode")
        root.appendChild(item.clone(false))
        playTracks(root, 0, false)
    else if k = "channel"
        m.liveTask = CreateObject("roSGNode", "ApiTask")
        m.liveTask.observeField("response", "onLiveInfo")
        m.liveTask.request = { url: m.base + "/api/tv/" + item.itemId + "/live", token: m.token }
        m.liveName = item.title
        m.liveTask.control = "RUN"
    else if k = "station"
        c = CreateObject("roSGNode", "ContentNode")
        c.title = item.title
        c.description = "Radio en vivo"
        c.url = item.streamUrl
        c.streamFormat = item.fmt
        c.HDPosterUrl = item.HDPosterUrl
        c.live = true
        m.audio.contentIsPlaylist = false
        m.audio.content = c
        m.audio.control = "play"
        showNowPlaying()
    end if
end sub

' Todas las canciones de un artista, álbum por álbum.
function artistNode(item as Object) as Object
    root = CreateObject("roSGNode", "ContentNode")
    root.title = item.title
    root.HDPosterUrl = item.HDPosterUrl
    root.addFields({ info: "Artista" })
    for i = 0 to m.albumsIndex.getChildCount() - 1
        al = m.albumsIndex.getChild(i)
        if LCase(al.artist) = item.key
            for j = 0 to al.getChildCount() - 1
                root.appendChild(al.getChild(j).clone(false))
            end for
        end if
    end for
    return root
end function

sub onLiveInfo()
    r = m.liveTask.response
    j = r.json
    if j <> invalid and j.type = "hls" and j.url <> invalid
        p = CreateObject("roSGNode", "PlayerScreen")
        pushScreen(p)
        m.audio.control = "stop"
        p.live = { url: j.url, title: m.liveName }
    else if j <> invalid and j.type = "youtube"
        showMessage(m.liveName, "Este canal transmite por YouTube y no se puede ver en Roku. Ábrelo en la app del celular o en la web.")
    else
        msg = "Este canal no está transmitiendo ahora."
        if j <> invalid and j.reason <> invalid then msg = j.reason
        showMessage(m.liveName, msg)
    end if
end sub

sub playItem(item as Object, from as Float)
    if item = invalid then return
    k = item.kind
    if k = "show"
        if m.remote
            startCatalog({ mode: "detail", id: item.itemId, intent: "open" })
            return
        end if
        idx = m.showById[item.itemId]
        if idx = invalid then return
        d = CreateObject("roSGNode", "DetailScreen")
        d.tree = m.showsIndex.getChild(idx)
        ' Abre la ficha y deja que «Reproducir» elija el capítulo.
        d.item = d.tree
        pushScreen(d)
        return
    end if
    if k = "album"
        if m.remote
            startCatalog({ mode: "detail", id: item.itemId, intent: "play" })
            return
        end if
        idx = m.albumByKey[item.key]
        if idx <> invalid then playTracks(m.albumsIndex.getChild(idx), 0, false)
        return
    end if
    if k <> "movie" and k <> "episode"
        openItem(item)
        return
    end if
    ' En «Continuar viendo» el capítulo es una copia: usar el del árbol para que el progreso quede al día.
    if k = "episode"
        real = findEpisode(item.showId, item.itemId)
        if real <> invalid then item = real
    end if
    m.audio.control = "stop"
    p = CreateObject("roSGNode", "PlayerScreen")
    p.base = m.base
    p.token = m.token
    p.quality = m.quality
    p.from = from
    if k = "episode" then p.nextItem = nextEpisodeOf(item)
    pushScreen(p)
    p.item = item
end sub

function findEpisode(showId as String, id as String) as Object
    tree = sceneSeriesTree(showId)
    if tree = invalid then return invalid
    for s = 0 to tree.getChildCount() - 1
        season = tree.getChild(s)
        for e = 0 to season.getChildCount() - 1
            if season.getChild(e).itemId = id then return season.getChild(e)
        end for
    end for
    return invalid
end function

function nextEpisodeOf(ep as Object) as Object
    tree = sceneSeriesTree(ep.showId)
    if tree = invalid then return invalid
    takeNext = false
    for s = 0 to tree.getChildCount() - 1
        season = tree.getChild(s)
        for e = 0 to season.getChildCount() - 1
            x = season.getChild(e)
            if takeNext then return x
            if x.itemId = ep.itemId then takeNext = true
        end for
    end for
    return invalid
end function

sub playById(id as String)
    if m.remote
        startCatalog({ mode: "detail", id: id, intent: "play" })
        return
    end if
    if m.movieById[id] <> invalid
        playItem(m.moviesIndex.getChild(m.movieById[id]), 0)
        return
    end if
    for i = 0 to m.showsIndex.getChildCount() - 1
        ep = findEpisode(m.showsIndex.getChild(i).id, id)
        if ep <> invalid
            playItem(ep, ep.progressT)
            return
        end if
    end for
end sub

sub onLaunchArgs()
    a = m.top.launchArgs
    if a = invalid or a.contentId = invalid then return
    if m.home = invalid
        m.pendingLaunch = a
    else
        playById(a.contentId)
    end if
end sub

' ---------- Música ----------

sub playTracks(list as Object, index as Integer, shuffle as Boolean)
    if list = invalid or list.getChildCount() = 0 then return
    ' Desde la canción elegida hasta el final (como en Apple Music).
    nodes = []
    first = index
    if shuffle then first = 0
    for i = first to list.getChildCount() - 1
        nodes.push(list.getChild(i).clone(false))
    end for
    if shuffle
        for i = nodes.count() - 1 to 1 step -1
            j = Rnd(i + 1) - 1
            tmp = nodes[i]
            nodes[i] = nodes[j]
            nodes[j] = tmp
        end for
    end if
    c = CreateObject("roSGNode", "ContentNode")
    c.appendChildren(nodes)
    m.audio.control = "stop"
    m.audio.contentIsPlaylist = true
    m.audio.content = c
    m.audio.control = "play"
    showNowPlaying()
end sub

sub skipAudio(delta as Integer)
    if not m.audio.contentIsPlaylist or m.audio.content = invalid then return
    i = m.audio.contentIndex + delta
    n = m.audio.content.getChildCount()
    if i < 0 then i = 0
    if i >= n then return
    m.audio.nextContentIndex = i
    m.audio.control = "skipcontent"
end sub

sub showNowPlaying()
    if m.stack.count() > 0 and m.stack.peek().subtype() = "NowPlayingScreen" then return
    s = CreateObject("roSGNode", "NowPlayingScreen")
    s.audio = m.audio
    pushScreen(s)
end sub

sub onAudioChange()
    if m.home = invalid then return
    text = ""
    st = m.audio.state
    if (st = "playing" or st = "paused" or st = "buffering") and m.audio.content <> invalid
        c = m.audio.content
        if m.audio.contentIsPlaylist
            i = m.audio.contentIndex
            if i < 0 then i = 0
            c = c.getChild(i)
        end if
        if c <> invalid
            text = "♪ " + c.title
            if c.description <> "" then text = text + " · " + c.description
            if st = "paused" then text = "❚❚ " + c.title
            text = text + "   (✱ para abrir)"
        end if
    end if
    m.home.nowPlaying = text
end sub

' ---------- Buscar ----------

sub askSearch()
    d = CreateObject("roSGNode", "StandardKeyboardDialog")
    d.title = "Buscar"
    d.message = ["Películas, series, álbumes, artistas o canciones"]
    d.buttons = ["Buscar", "Cancelar"]
    d.text = m.lastQuery
    d.observeFieldScoped("buttonSelected", "onSearchDialog")
    m.searchDialog = d
    m.top.dialog = d
end sub

sub onSearchDialog()
    d = m.searchDialog
    q = d.text.Trim()
    ok = (d.buttonSelected = 0)
    d.close = true
    if not ok or q = "" then return
    m.lastQuery = q
    runSearch(q)
end sub

sub runSearch(q as String)
    if m.remote
        root = CreateObject("roSGNode", "ContentNode")
        row = CreateObject("roSGNode", "ContentNode")
        row.title = "Buscar en el catálogo"
        row.appendChildren([
            sceneCatalogControl("Películas", { view: "movies", q: q }),
            sceneCatalogControl("Series", { view: "shows", q: q }),
            sceneCatalogControl("Álbumes", { view: "albums", q: q }),
            sceneCatalogControl("Artistas", { view: "artists", q: q }),
            sceneCatalogControl("Canciones", { view: "music", q: q })
        ])
        root.appendChild(row)
        s = CreateObject("roSGNode", "HomeScreen")
        s.extraTabs = []
        s.sections = [{ name: "Resultados para «" + q + "»", rows: root, emptyText: "" }]
        pushScreen(s)
        return
    end if
    lq = LCase(q)
    root = CreateObject("roSGNode", "ContentNode")
    addResultRow(root, "Películas", m.moviesIndex, lq, 0)
    addResultRow(root, "Series", m.showsIndex, lq, 0)
    addResultRow(root, "Álbumes", m.albumsIndex, lq, 0)
    ' Artistas y canciones.
    artists = CreateObject("roSGNode", "ContentNode")
    artists.title = "Artistas"
    songs = CreateObject("roSGNode", "ContentNode")
    songs.title = "Canciones"
    seen = {}
    for i = 0 to m.albumsIndex.getChildCount() - 1
        al = m.albumsIndex.getChild(i)
        ak = LCase(al.artist)
        if ak <> "" and Instr(1, ak, lq) > 0 and seen[ak] = invalid and artists.getChildCount() < 30
            seen[ak] = true
            n = artists.createChild("ContentNode")
            n.title = al.artist
            n.HDPosterUrl = al.HDPosterUrl
            n.addFields({ kind: "artist", key: ak })
        end if
        for j = 0 to al.getChildCount() - 1
            if songs.getChildCount() >= 40 then exit for
            tr = al.getChild(j)
            if Instr(1, LCase(tr.title), lq) > 0
                n = tr.clone(false)
                n.description = al.title
                songs.appendChild(n)
            end if
        end for
    end for
    if artists.getChildCount() > 0 then root.appendChild(artists)
    if songs.getChildCount() > 0 then root.appendChild(songs)
    s = CreateObject("roSGNode", "HomeScreen")
    s.extraTabs = []
    s.sections = [{ name: "Resultados para «" + q + "»", rows: root, emptyText: "No encontré nada con «" + q + "»." }]
    pushScreen(s)
end sub

sub addResultRow(root as Object, title as String, index as Object, lq as String, dummy as Integer)
    row = CreateObject("roSGNode", "ContentNode")
    row.title = title
    for i = 0 to index.getChildCount() - 1
        n = index.getChild(i)
        hay = LCase(n.title)
        if n.hasField("artist") then hay = hay + " " + LCase(n.artist)
        if Instr(1, hay, lq) > 0
            row.appendChild(n.clone(false))
            if row.getChildCount() >= 40 then exit for
        end if
    end for
    if row.getChildCount() > 0 then root.appendChild(row)
end sub

' ---------- Perfil ----------

sub showProfile()
    name = ""
    if m.user <> invalid and m.user.name <> invalid then name = m.user.name
    q = "Automática"
    if m.quality <> "auto" then q = m.quality + "p"
    d = CreateObject("roSGNode", "StandardMessageDialog")
    d.title = name
    info = CreateObject("roAppInfo")
    d.message = ["Servidor: " + m.base, "Calidad del video: " + q, "TicoVibes para Roku " + info.GetVersion()]
    d.buttons = ["Calidad: " + q, "Volver a cargar la biblioteca", "Cerrar sesión", "Cambiar de servidor", "Cancelar"]
    d.observeFieldScoped("buttonSelected", "onProfileButton")
    m.profileDialog = d
    m.top.dialog = d
end sub

sub onProfileButton()
    b = m.profileDialog.buttonSelected
    m.profileDialog.close = true
    if b = 0
        order = ["auto", "1080", "720", "480"]
        nq = "auto"
        for i = 0 to order.count() - 1
            if order[i] = m.quality then nq = order[(i + 1) mod order.count()]
        end for
        m.quality = nq
        tvRegWrite("quality", nq)
        showProfile()
    else if b = 1
        loadLibrary()
    else if b = 2
        logout()
    else if b = 3
        tvRegWrite("token", "")
        tvRegWrite("server", "")
        tvRegWrite("routes", "")
        m.audio.control = "stop"
        showLogin("")
    end if
end sub

sub showMessage(title as String, text as String)
    d = CreateObject("roSGNode", "StandardMessageDialog")
    d.title = title
    d.message = [text]
    d.buttons = ["Aceptar"]
    d.observeFieldScoped("buttonSelected", "onMessageButton")
    m.msgDialog = d
    m.top.dialog = d
end sub

sub onMessageButton()
    m.msgDialog.close = true
end sub

sub askExit()
    d = CreateObject("roSGNode", "StandardMessageDialog")
    d.title = "¿Salir de TicoVibes?"
    d.buttons = ["Salir", "Cancelar"]
    d.observeFieldScoped("buttonSelected", "onExitButton")
    m.exitDialog = d
    m.top.dialog = d
end sub

sub onExitButton()
    b = m.exitDialog.buttonSelected
    m.exitDialog.close = true
    if b = 0 then m.top.exitApp = true
end sub

' ---------- Teclas que nadie más usó ----------

function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press then return false
    if m.loading.visible
        if key = "back" and m.catalogTask <> invalid
            cancelCatalog()
            hideCatalogLoading()
            return true
        end if
        if key = "OK" and m.waitRetry = true
            m.waitRetry = false
            start()
            return true
        else if key = "options" and m.waitRetry = true
            m.waitRetry = false
            showLogin("")
            return true
        end if
        if key = "back"
            m.top.exitApp = true
            return true
        end if
        return false
    end if
    if key = "options" and m.audio.content <> invalid and (m.audio.state = "playing" or m.audio.state = "paused")
        showNowPlaying()
        return true
    end if
    if key = "back"
        if m.stack.count() > 1
            popScreen()
            return true
        end if
        askExit()
        return true
    end if
    return false
end function

' ---------- Catálogo remoto: una pantalla / una ficha por petición ----------
function sceneCatalogControl(title as String, request as Object) as Object
    n = CreateObject("roSGNode", "ContentNode")
    n.title = title
    n.addFields({ kind: "catalog", info: title, catalogRequest: request })
    return n
end function

sub cancelCatalog()
    if m.catalogTask <> invalid
        m.catalogTask.unobserveField("result")
        m.catalogTask.control = "STOP"
        m.catalogTask = invalid
    end if
end sub

sub hideCatalogLoading()
    m.loading.visible = false
    m.spinner.control = "stop"
    if m.stack.count() > 0 then m.stack.peek().setFocus(true)
end sub

sub startCatalog(req as Object)
    cancelCatalog()
    if req.mode = "favorites"
        req.ids = myList()
    end if
    t = CreateObject("roSGNode", "LibraryTask")
    t.base = m.base
    t.token = m.token
    t.request = req
    mode = "page"
    if req.mode <> invalid then mode = req.mode
    t.mode = mode
    t.observeField("result", "onCatalogResult")
    m.catalogTask = t
    setLoading("Cargando…")
    t.control = "RUN"
end sub

sub onCatalogResult()
    t = m.catalogTask
    if t = invalid then return
    if t.result = "" then return
    if t.base <> m.base or t.token <> m.token
        cancelCatalog()
        hideCatalogLoading()
        return
    end if
    t.unobserveField("result")
    m.catalogTask = invalid
    req = t.request
    hideCatalogLoading()
    if t.result <> "ok"
        if t.failCode = 401
            tvRegWrite("token", "")
            m.token = ""
            showLogin("Tu sesión se cerró. Entra otra vez.")
        else
            showMessage("Catálogo", t.result + ". Vuelve a seleccionar el título para reintentar.")
        end if
        return
    end if
    if t.mode = "detail"
        item = t.catalogItem
        if item = invalid then return
        if item.kind = "show"
            m.remoteTree = item
            if req.intent = "play" and req.id <> item.itemId
                ep = findEpisode(item.itemId, req.id)
                if ep <> invalid
                    playItem(ep, ep.progressT)
                    return
                end if
            end if
            d = CreateObject("roSGNode", "DetailScreen")
            d.inMyList = inMyList(item.itemId)
            d.tree = item
            d.item = item
            pushScreen(d)
        else if item.kind = "album" or item.kind = "artist"
            if req.intent = "play"
                playTracks(item, 0, false)
            else
                a = CreateObject("roSGNode", "AlbumScreen")
                a.album = item
                pushScreen(a)
            end if
        else if item.kind = "movie"
            if req.intent = "play"
                playItem(item, item.progressT)
            else
                d = CreateObject("roSGNode", "DetailScreen")
                d.inMyList = inMyList(item.itemId)
                d.item = item
                pushScreen(d)
            end if
        else if item.kind = "track"
            root = CreateObject("roSGNode", "ContentNode")
            root.appendChild(item)
            playTracks(root, 0, false)
        end if
        return
    end if
    name = "Catálogo"
    if t.mode = "favorites" then name = "Mi lista"
    if req.view = "movies" then name = "Películas"
    if req.view = "shows" then name = "Series"
    if req.view = "albums" then name = "Álbumes"
    if req.view = "artists" then name = "Artistas"
    if req.view = "music" then name = "Canciones"
    if tvStr(req.genre) <> "" then name = tvStr(req.genre)
    if tvStr(req.q) <> "" then name = name + ": " + tvStr(req.q)
    sections = [{ name: name, rows: t.catalogRows, emptyText: "No hay resultados." }]
    replacePage = false
    if req.replace = true and m.catalogScreen <> invalid and m.stack.count() > 0
        replacePage = m.stack.peek().isSameNode(m.catalogScreen)
    end if
    if replacePage
        m.catalogScreen.sections = sections
        m.catalogScreen.setFocus(true)
    else
        s = CreateObject("roSGNode", "HomeScreen")
        s.extraTabs = []
        s.sections = sections
        pushScreen(s)
        m.catalogScreen = s
    end if
end sub

function sceneSeriesTree(id as String) as Object
    if m.remote
        if m.remoteTree <> invalid and m.remoteTree.itemId = id then return m.remoteTree
        return invalid
    end if
    idx = m.showById[id]
    if idx = invalid then return invalid
    return m.showsIndex.getChild(idx)
end function
