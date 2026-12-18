sub onContent()
    c = m.top.itemContent
    if c = invalid then return
    m.top.findNode("thumb").uri = c.HDPosterUrl
    m.top.findNode("title").text = c.title
    d = tvDuration(c.durationSec)
    if c.watched then d = d + "  ·  Visto"
    m.top.findNode("dur").text = d
    m.top.findNode("plot").text = c.description
    show = c.progressT > 0 and c.durationSec > 0 and not c.watched
    m.top.findNode("progBg").visible = show
    p = m.top.findNode("prog")
    p.visible = show
    if show
        frac = c.progressT / c.durationSec
        if frac > 1 then frac = 1
        p.width = 296 * frac
    end if
end sub
