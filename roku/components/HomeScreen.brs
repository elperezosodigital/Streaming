sub init()
    m.bar = m.top.findNode("bar")
    m.rows = m.top.findNode("rows")
    m.backdrop = m.top.findNode("backdrop")
    m.side = m.top.findNode("side")
    m.title = m.top.findNode("title")
    m.meta = m.top.findNode("meta")
    m.tagline = m.top.findNode("tagline")
    m.plot = m.top.findNode("plot")
    m.empty = m.top.findNode("empty")
    m.rotate = m.top.findNode("rotate")
    m.settle = m.top.findNode("settle")
    m.heroIndex = 0
    m.top.extraTabs = ["Buscar", "Perfil"]
    m.rows.rowLabelFont = "font:MediumBoldSystemFont"
    m.rows.rowLabelFont.size = 30
    m.bar.observeField("index", "onTab")
    m.bar.observeField("selected", "onTabSelected")
    m.rows.observeField("rowItemFocused", "onItemFocused")
    m.rows.observeField("rowItemSelected", "onItemSelected")
    m.rotate.observeField("fire", "onRotate")
    m.settle.observeField("fire", "showFocused")
    m.top.observeField("focusedChild", "onFocusChange")
end sub

sub onSections()
    names = []
    for each s in m.top.sections
        names.push(s.name)
    end for
    for each t in m.top.extraTabs
        names.push(t)
    end for
    m.tabNames = names
    m.bar.tabs = names
    idx = m.bar.index
    if idx >= m.top.sections.count() then idx = 0
    m.bar.index = idx
    onTab()
end sub

' Cambia el contenido de la pestaña al moverse por la barra (como en Netflix).
sub onTab()
    i = m.bar.index
    if m.top.sections = invalid then return
    if i >= m.top.sections.count()
        ' Buscar y Perfil se abren con OK.
        return
    end if
    sec = m.top.sections[i]
    m.current = sec
    content = sec.rows
    if content = invalid or content.getChildCount() = 0
        m.rows.visible = false
        m.empty.visible = true
        m.empty.text = sec.emptyText
        clearHero()
        return
    end if
    m.empty.visible = false
    m.rows.visible = true
    sizes = []
    heights = []
    for r = 0 to content.getChildCount() - 1
        row = content.getChild(r)
        kind = ""
        if row.getChildCount() > 0
            c = row.getChild(0)
            if c.hasField("kind") then kind = c.kind
        end if
        if kind = "album" or kind = "artist" or kind = "track"
            sizes.push([260, 330])
            heights.push(330)
        else if kind = "channel" or kind = "station"
            sizes.push([300, 236])
            heights.push(236)
        else
            sizes.push([230, 345])
            heights.push(345)
        end if
    end for
    m.rows.rowItemSize = sizes
    spacing = []
    for each h in heights
        spacing.push([22, 0])
    end for
    m.rows.rowItemSpacing = spacing
    m.rows.rowHeights = heights
    m.rows.content = content
    m.rows.jumpToRowItem = [0, 0]
    if sec.name = "Inicio" and m.top.heroes <> invalid and m.top.heroes.getChildCount() > 0
        m.heroIndex = 0
        showHero(m.top.heroes.getChild(0))
        m.rotate.control = "start"
    else
        m.rotate.control = "stop"
        showHero(content.getChild(0).getChild(0))
    end if
end sub

sub onTabSelected()
    i = m.bar.selected
    if i < m.top.sections.count()
        if m.rows.visible then m.rows.setFocus(true)
        return
    end if
    name = m.tabNames[i]
    if name = "Buscar"
        m.top.action = { type: "search" }
    else if name = "Perfil"
        m.top.action = { type: "profile" }
    end if
end sub

sub onRotate()
    if m.bar.isInFocusChain() and m.current <> invalid and m.current.name = "Inicio"
        h = m.top.heroes
        if h = invalid or h.getChildCount() = 0 then return
        m.heroIndex = (m.heroIndex + 1) mod h.getChildCount()
        showHero(h.getChild(m.heroIndex))
    end if
end sub

sub onItemFocused()
    ' Espera un momento para no cargar cada imagen al pasar rápido.
    m.settle.control = "stop"
    m.settle.control = "start"
end sub

sub showFocused()
    item = focusedItem()
    if item <> invalid then showHero(item)
end sub

function focusedItem() as Object
    f = m.rows.rowItemFocused
    c = m.rows.content
    if f = invalid or c = invalid or f.count() < 2 then return invalid
    row = c.getChild(f[0])
    if row = invalid then return invalid
    return row.getChild(f[1])
end function

sub clearHero()
    m.title.text = ""
    m.meta.text = ""
    m.tagline.text = ""
    m.plot.text = ""
    m.backdrop.uri = ""
    m.side.visible = false
end sub

sub showHero(item as Object)
    if item = invalid then return
    m.title.text = item.title
    info = ""
    if item.hasField("info") then info = item.info
    m.meta.text = info
    tl = ""
    if item.hasField("tagline") then tl = item.tagline
    m.tagline.text = tl
    plot = item.description
    if plot = info then plot = ""
    m.plot.text = plot
    ' Acomoda las líneas una debajo de la otra.
    y = 0
    m.title.translation = [0, y]
    y = y + m.title.boundingRect().height + 12
    m.meta.translation = [0, y]
    y = y + 44
    m.tagline.visible = (tl <> "")
    if tl <> ""
        m.tagline.translation = [0, y]
        y = y + 44
    end if
    m.plot.translation = [0, y]
    back = ""
    if item.hasField("backdrop") then back = item.backdrop
    kind = ""
    if item.hasField("kind") then kind = item.kind
    if back <> ""
        m.backdrop.uri = back
        m.backdrop.visible = true
        m.side.visible = false
    else
        m.backdrop.visible = false
        m.side.visible = true
        m.side.uri = item.HDPosterUrl
        if kind = "album" or kind = "artist" or kind = "channel" or kind = "station" or kind = "track"
            m.side.width = 380
            m.side.height = 380
            m.side.translation = [1440, 150]
        else
            m.side.width = 280
            m.side.height = 420
            m.side.translation = [1540, 120]
        end if
    end if
end sub

sub onItemSelected()
    item = focusedItem()
    if item <> invalid then m.top.action = { type: "open", item: item }
end sub

sub onFocusChange()
    if m.top.hasFocus()
        ' La escena nos dio el foco: se lo pasamos a lo que corresponde.
        if m.rows.visible and m.lastInRows = true
            m.rows.setFocus(true)
        else
            m.bar.setFocus(true)
        end if
    end if
    if m.top.isInFocusChain() then m.lastInRows = m.rows.isInFocusChain()
end sub

function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press then return false
    if m.bar.isInFocusChain()
        if key = "down" and m.rows.visible and m.bar.index < m.top.sections.count()
            m.rows.setFocus(true)
            showFocused()
            return true
        end if
        return false
    end if
    if m.rows.isInFocusChain()
        if key = "up" or key = "back"
            m.bar.setFocus(true)
            if key = "back" then m.rows.jumpToRowItem = [0, 0]
            return true
        else if key = "play"
            item = focusedItem()
            if item <> invalid then m.top.action = { type: "play", item: item }
            return true
        end if
    end if
    return false
end function
