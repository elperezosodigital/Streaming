sub init()
    m.top.observeField("focusedChild", "onFocusChange")
end sub

sub onAudio()
    a = m.top.audio
    if a = invalid then return
    a.observeFieldScoped("contentIndex", "paint")
    a.observeFieldScoped("position", "paintTime")
    a.observeFieldScoped("state", "paintState")
    paint()
    paintState()
end sub

function current() as Object
    a = m.top.audio
    if a = invalid or a.content = invalid then return invalid
    if a.contentIsPlaylist
        i = a.contentIndex
        if i < 0 then i = 0
        return a.content.getChild(i)
    end if
    return a.content
end function

sub paint()
    c = current()
    if c = invalid then return
    m.top.findNode("cover").uri = c.HDPosterUrl
    m.top.findNode("blur").uri = c.HDPosterUrl
    m.top.findNode("title").text = c.title
    m.top.findNode("artist").text = c.description
    al = ""
    if c.hasField("album") then al = c.album
    m.top.findNode("album").text = al
    paintTime()
end sub

sub paintTime()
    a = m.top.audio
    c = current()
    if c = invalid then return
    d = 0
    if c.hasField("durationSec") then d = c.durationSec
    if d > 0
        frac = a.position / d
        if frac > 1 then frac = 1
        m.top.findNode("bar").width = 800 * frac
        m.top.findNode("time").text = tvClock(a.position) + " / " + tvClock(d)
    else
        m.top.findNode("bar").width = 0
        m.top.findNode("time").text = tvClock(a.position)
    end if
end sub

sub paintState()
    s = m.top.audio.state
    t = ""
    if s = "paused" then t = "En pausa"
    if s = "buffering" then t = "Cargando…"
    if s = "error" then t = "No se pudo reproducir esta canción"
    m.top.findNode("state").text = t
end sub

sub onFocusChange()
end sub

function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press then return false
    a = m.top.audio
    if a = invalid then return false
    if key = "OK" or key = "play"
        if a.state = "playing"
            a.control = "pause"
        else
            a.control = "resume"
        end if
        return true
    else if key = "fastforward"
        m.top.action = { type: "audioNext" }
        return true
    else if key = "rewind"
        m.top.action = { type: "audioPrev" }
        return true
    else if key = "right"
        a.seek = a.position + 15
        return true
    else if key = "left"
        p = a.position - 15
        if p < 0 then p = 0
        a.seek = p
        return true
    end if
    return false
end function
