sub init()
    m.labels = m.top.findNode("labels")
    m.line = m.top.findNode("line")
    m.top.observeField("focusedChild", "paint")
end sub

sub build()
    m.labels.removeChildrenIndex(m.labels.getChildCount(), 0)
    x = 0
    m.xs = []
    m.ws = []
    for each t in m.top.tabs
        l = CreateObject("roSGNode", "TvLabel")
        l.bold = true
        l.size = 30
        l.text = t
        l.translation = [x, 0]
        m.labels.appendChild(l)
        w = l.boundingRect().width
        if w < 40 then w = Len(t) * 17
        m.xs.push(x)
        m.ws.push(w)
        x = x + w + 56
    end for
    paint()
end sub

sub paint()
    n = m.labels.getChildCount()
    if n = 0 then return
    focused = m.top.isInFocusChain()
    for i = 0 to n - 1
        l = m.labels.getChild(i)
        if i = m.top.index
            l.color = &hFFFFFFFF
        else
            l.color = &h8E93A3FF
        end if
    end for
    i = m.top.index
    if i >= 0 and i < n
        m.line.visible = true
        m.line.width = m.ws[i]
        m.line.translation = [190 + m.xs[i], 92]
        if focused
            m.line.color = &hCE1126FF
            m.line.height = 5
        else
            m.line.color = &h5A6070FF
            m.line.height = 3
        end if
    end if
end sub

sub onNowPlaying()
    m.top.findNode("np").text = m.top.nowPlaying
end sub

function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press then return false
    n = m.labels.getChildCount()
    if key = "right" and m.top.index < n - 1
        m.top.index = m.top.index + 1
        return true
    else if key = "left" and m.top.index > 0
        m.top.index = m.top.index - 1
        return true
    else if key = "OK"
        m.top.selected = m.top.index
        return true
    end if
    return false
end function
