sub init()
    m.buttons = m.top.findNode("buttons")
    m.tracks = m.top.findNode("tracks")
    tvListFonts(m.buttons, 28)
    c = CreateObject("roSGNode", "ContentNode")
    for each l in ["   Reproducir", "   Aleatorio"]
        n = c.createChild("ContentNode")
        n.title = l
    end for
    m.buttons.content = c
    m.buttons.observeField("itemSelected", "onButton")
    m.tracks.observeField("itemSelected", "onTrack")
    m.top.observeField("focusedChild", "onFocusChange")
end sub

sub onAlbum()
    a = m.top.album
    if a = invalid then return
    m.top.findNode("cover").uri = a.HDPosterUrl
    m.top.findNode("blur").uri = a.HDPosterUrl
    m.top.findNode("title").text = a.title
    sub1 = ""
    if a.hasField("info") then sub1 = a.info
    n = a.getChildCount()
    count = n.toStr() + " canciones"
    if n = 1 then count = "1 canción"
    if sub1 <> "" then sub1 = sub1 + "  ·  "
    m.top.findNode("sub").text = sub1 + count
    t = m.top.findNode("title")
    m.top.findNode("sub").translation = [96, 660 + t.boundingRect().height + 8]
    c = CreateObject("roSGNode", "ContentNode")
    for i = 0 to n - 1
        t = a.getChild(i).clone(false)
        t.addFields({ num: i + 1 })
        c.appendChild(t)
    end for
    m.tracks.content = c
end sub

sub onButton()
    m.top.action = { type: "playTracks", list: m.top.album, index: 0, shuffle: (m.buttons.itemSelected = 1) }
end sub

sub onTrack()
    m.top.action = { type: "playTracks", list: m.top.album, index: m.tracks.itemSelected, shuffle: false }
end sub

sub onFocusChange()
    if m.top.hasFocus() then m.buttons.setFocus(true)
end sub

function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press then return false
    if key = "right" and m.buttons.hasFocus()
        m.tracks.setFocus(true)
        return true
    else if key = "left" and m.tracks.hasFocus()
        m.buttons.setFocus(true)
        return true
    end if
    return false
end function
