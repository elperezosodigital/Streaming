sub onContent()
    c = m.top.itemContent
    if c = invalid then return
    num = ""
    if c.hasField("num") then num = c.num.toStr()
    m.top.findNode("num").text = num
    m.top.findNode("title").text = c.title
    badge = ""
    if c.hasField("atmos") and c.atmos then badge = "DOLBY ATMOS"
    m.top.findNode("badge").text = badge
    d = 0
    if c.hasField("durationSec") then d = c.durationSec
    m.top.findNode("dur").text = tvClock(d)
end sub
