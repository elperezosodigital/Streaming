sub init()
    m.bg = m.top.findNode("bg")
    m.poster = m.top.findNode("poster")
    m.fallback = m.top.findNode("fallback")
    m.prog = m.top.findNode("prog")
    m.progBg = m.top.findNode("progBg")
    m.caption = m.top.findNode("caption")
    m.caption2 = m.top.findNode("caption2")
    m.poster.observeField("loadStatus", "onLoad")
end sub

sub onContent()
    c = m.top.itemContent
    if c = invalid then return
    m.kind = ""
    if c.hasField("kind") then m.kind = c.kind
    m.fallback.text = c.title
    m.fallback.visible = true
    m.poster.uri = c.HDPosterUrl
    if m.kind = "channel" or m.kind = "station"
        m.poster.loadDisplayMode = "scaleToFit"
    else
        m.poster.loadDisplayMode = "scaleToZoom"
    end if
    layout()
end sub

sub onLoad()
    if m.poster.loadStatus = "ready" then m.fallback.visible = false
end sub

sub layout()
    w = m.top.width
    h = m.top.height
    if w <= 0 or h <= 0 then return
    c = m.top.itemContent
    withCaption = (m.kind = "album" or m.kind = "artist" or m.kind = "track" or m.kind = "channel" or m.kind = "station")
    ph = h
    if withCaption then ph = w
    if m.kind = "channel" or m.kind = "station" then ph = Int(w * 0.62)
    m.bg.width = w
    m.bg.height = ph
    pad = 0
    if m.kind = "channel" or m.kind = "station" then pad = 24
    m.poster.translation = [pad, pad]
    m.poster.width = w - pad * 2
    m.poster.height = ph - pad * 2
    m.poster.loadWidth = w
    m.poster.loadHeight = ph
    m.fallback.width = w - 20
    m.fallback.height = ph
    m.fallback.translation = [10, 0]
    m.caption.visible = withCaption
    m.caption2.visible = withCaption and (m.kind = "album" or m.kind = "track")
    if withCaption and c <> invalid
        m.caption.text = c.title
        m.caption.width = w
        m.caption.translation = [0, ph + 10]
        m.caption2.text = c.description
        m.caption2.width = w
        m.caption2.translation = [0, ph + 40]
    end if
    ' Barrita roja de lo que va visto.
    showProg = false
    if c <> invalid and c.hasField("progressT") and c.hasField("durationSec")
        if c.progressT > 0 and c.durationSec > 0
            showProg = true
            frac = c.progressT / c.durationSec
            if frac > 1 then frac = 1
            m.progBg.width = w - 24
            m.progBg.height = 8
            m.progBg.translation = [12, ph - 20]
            m.prog.width = (w - 24) * frac
            m.prog.height = 8
            m.prog.translation = [12, ph - 20]
        end if
    end if
    m.prog.visible = showProg
    m.progBg.visible = showProg
end sub

sub onFocus()
    if m.top.rowListHasFocus
        m.caption.color = &hFFFFFFFF
    else
        m.caption.color = &hD8DBE4FF
    end if
end sub
