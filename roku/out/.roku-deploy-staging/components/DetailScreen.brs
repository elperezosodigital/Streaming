sub init()
    m.backdrop = m.top.findNode("backdrop")
    m.side = m.top.findNode("side")
    m.title = m.top.findNode("title")
    m.meta = m.top.findNode("meta")
    m.tagline = m.top.findNode("tagline")
    m.plot = m.top.findNode("plot")
    m.extra = m.top.findNode("extra")
    m.buttons = m.top.findNode("buttons")
    m.seasons = m.top.findNode("seasons")
    m.episodes = m.top.findNode("episodes")
    tvListFonts(m.buttons, 28)
    tvListFonts(m.seasons, 24)
    m.buttons.observeField("itemSelected", "onButton")
    m.seasons.observeField("itemFocused", "onSeason")
    m.episodes.observeField("itemSelected", "onEpisode")
    m.top.observeField("focusedChild", "onFocusChange")
end sub

sub onItem()
    it = m.top.item
    if it = invalid then return
    m.isShow = (it.kind = "show")
    m.title.text = it.title
    m.meta.text = it.info
    m.tagline.text = it.tagline
    m.tagline.visible = (it.tagline <> "")
    m.plot.text = it.description
    ex = []
    if it.hasField("genresText") and it.genresText <> "" then ex.push(it.genresText)
    if it.hasField("castText") and it.castText <> "" then ex.push(it.castText)
    m.extra.text = ex.join("    ")
    y = m.title.boundingRect().height + 10
    m.meta.translation = [0, y]
    y = y + 44
    if it.tagline <> ""
        m.tagline.translation = [0, y]
        y = y + 44
    end if
    m.plot.translation = [0, y]
    m.extra.translation = [0, y + m.plot.boundingRect().height + 14]
    if it.backdrop <> ""
        m.backdrop.uri = it.backdrop
        m.side.visible = false
    else
        m.backdrop.uri = ""
        m.side.uri = it.HDPosterUrl
        m.side.visible = true
    end if
    m.seasons.visible = m.isShow
    m.episodes.visible = m.isShow
    if m.isShow
        m.buttons.translation = [96, 560]
        m.buttons.itemSize = [300, 60]
        buildSeasons()
    else
        m.buttons.translation = [96, 600]
        m.buttons.itemSize = [520, 64]
    end if
    paintButtons()
end sub

' Para series: el próximo capítulo a ver (el que va a medias o el siguiente al último terminado).
function nextEpisode() as Object
    tree = m.top.tree
    if tree = invalid then return invalid
    lastDone = invalid
    first = invalid
    for s = 0 to tree.getChildCount() - 1
        season = tree.getChild(s)
        for e = 0 to season.getChildCount() - 1
            ep = season.getChild(e)
            if first = invalid and season.season > 0 then first = ep
            if ep.progressT > 0 and not ep.watched then return ep
            if ep.watched then lastDone = { s: s, e: e }
        end for
    end for
    if lastDone <> invalid
        season = tree.getChild(lastDone.s)
        if lastDone.e + 1 < season.getChildCount() then return season.getChild(lastDone.e + 1)
        if lastDone.s + 1 < tree.getChildCount() and tree.getChild(lastDone.s + 1).getChildCount() > 0 then return tree.getChild(lastDone.s + 1).getChild(0)
    end if
    if first = invalid and tree.getChildCount() > 0 then first = tree.getChild(0).getChild(0)
    return first
end function

sub paintButtons()
    it = m.top.item
    if it = invalid then return
    m.actions = []
    labels = []
    if m.isShow
        m.next = nextEpisode()
        if m.next <> invalid
            label = "Reproducir T" + m.next.season.toStr() + ":E" + m.next.episode.toStr()
            if m.next.progressT > 0 then label = "Continuar T" + m.next.season.toStr() + ":E" + m.next.episode.toStr()
            labels.push(label)
            m.actions.push("playNext")
        end if
    else
        if it.progressT > 0
            labels.push("Continuar desde " + tvClock(it.progressT))
            m.actions.push("resume")
            labels.push("Ver desde el principio")
            m.actions.push("start")
        else
            labels.push("Reproducir")
            m.actions.push("start")
        end if
    end if
    if m.top.inMyList
        labels.push("Quitar de Mi lista")
    else
        labels.push("Agregar a Mi lista")
    end if
    m.actions.push("mylist")
    c = CreateObject("roSGNode", "ContentNode")
    for each l in labels
        n = c.createChild("ContentNode")
        n.title = "   " + l
    end for
    focusedBefore = m.buttons.itemFocused
    m.buttons.content = c
    if focusedBefore > 0 and focusedBefore < labels.count() then m.buttons.jumpToItem = focusedBefore
end sub

sub buildSeasons()
    tree = m.top.tree
    if tree = invalid then return
    c = CreateObject("roSGNode", "ContentNode")
    start = 0
    for s = 0 to tree.getChildCount() - 1
        n = c.createChild("ContentNode")
        n.title = "   " + tree.getChild(s).title
        ' Empieza en la temporada del próximo capítulo.
    end for
    m.seasons.content = c
    nx = nextEpisode()
    if nx <> invalid
        for s = 0 to tree.getChildCount() - 1
            if tree.getChild(s).season = nx.season then start = s
        end for
    end if
    m.seasons.jumpToItem = start
    showSeason(start)
end sub

sub onSeason()
    showSeason(m.seasons.itemFocused)
end sub

sub showSeason(i as Integer)
    tree = m.top.tree
    if tree = invalid or i < 0 or i >= tree.getChildCount() then return
    m.seasonIndex = i
    season = tree.getChild(i)
    ' MarkupList necesita su propio contenido: copias livianas que apuntan al capítulo real.
    c = CreateObject("roSGNode", "ContentNode")
    for e = 0 to season.getChildCount() - 1
        ep = season.getChild(e)
        n = ep.clone(false)
        c.appendChild(n)
    end for
    m.episodes.content = c
end sub

sub onButton()
    a = m.actions[m.buttons.itemSelected]
    it = m.top.item
    if a = "playNext"
        m.top.action = { type: "play", item: m.next, from: m.next.progressT }
    else if a = "resume"
        m.top.action = { type: "play", item: it, from: it.progressT }
    else if a = "start"
        m.top.action = { type: "play", item: it, from: 0 }
    else if a = "mylist"
        m.top.action = { type: "mylist", item: it }
    end if
end sub

sub onEpisode()
    season = m.top.tree.getChild(m.seasonIndex)
    ep = season.getChild(m.episodes.itemSelected)
    m.top.action = { type: "play", item: ep, from: ep.progressT }
end sub

sub onFocusChange()
    if m.top.hasFocus() then m.buttons.setFocus(true)
end sub

function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press or not m.isShow then return false
    if m.buttons.hasFocus()
        if key = "down" or key = "right"
            m.episodes.setFocus(true)
            return true
        end if
    else if m.episodes.hasFocus()
        if key = "left"
            m.seasons.setFocus(true)
            return true
        else if key = "up"
            m.buttons.setFocus(true)
            return true
        end if
    else if m.seasons.hasFocus()
        if key = "right"
            m.episodes.setFocus(true)
            return true
        else if key = "up"
            m.buttons.setFocus(true)
            return true
        end if
    end if
    return false
end function
