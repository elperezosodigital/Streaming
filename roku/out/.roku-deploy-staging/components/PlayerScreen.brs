sub init()
    m.video = m.top.findNode("video")
    m.skip = m.top.findNode("skip")
    m.skipText = m.top.findNode("skipText")
    m.skipBg = m.top.findNode("skipBg")
    m.saveTimer = m.top.findNode("save")
    m.video.notificationInterval = 1
    m.video.observeField("state", "onState")
    m.video.observeField("position", "onPosition")
    m.saveTimer.observeField("fire", "saveProgress")
    m.top.observeField("focusedChild", "onFocusChange")
    m.skipMode = ""
    m.skipDismissed = ""
end sub

' ---------- Qué dirección usar ----------

function canDirect(it as Object) as Boolean
    ext = it.ext
    if Left(ext, 1) <> "." then ext = "." + ext
    if ext <> ".mp4" and ext <> ".m4v" and ext <> ".mov" and ext <> ".mkv" then return false
    v = it.vcodec
    a = it.acodec
    okAudio = (a = "aac" or a = "ac3" or a = "eac3" or a = "mp3" or a = "flac" or a = "opus")
    if not okAudio then return false
    di = CreateObject("roDeviceInfo")
    container = "mp4"
    if ext = ".mkv" then container = "mkv"
    if v = "h264"
        r = di.CanDecodeVideo({ Codec: "h264", Container: container })
    else if v = "hevc" or v = "h265"
        r = di.CanDecodeVideo({ Codec: "hevc", Profile: "main 10", Container: container })
    else
        return false
    end if
    return r <> invalid and r.result = true
end function

sub onItem()
    it = m.top.item
    if it = invalid then return
    m.mode = "hls"
    if m.top.quality = "auto" and canDirect(it) then m.mode = "direct"
    m.started = false
    startPlayback(m.top.from)
end sub

sub startPlayback(from as Float)
    it = m.top.item
    base = m.top.base
    token = m.top.token
    c = CreateObject("roSGNode", "ContentNode")
    if it.kind = "episode"
        c.title = it.showName
        c.secondaryTitle = "T" + it.season.toStr() + ":E" + it.episode.toStr() + "  " + it.epTitle
    else
        c.title = it.title
    end if
    if m.mode = "direct"
        c.url = tvUrl(base, "/stream/" + it.itemId + "?direct=1", token)
        if it.ext = ".mkv" or it.ext = "mkv"
            c.streamFormat = "mkv"
        else
            c.streamFormat = "mp4"
        end if
    else
        q = m.top.quality
        if q = "auto" then q = "1080"
        c.url = tvUrl(base, "/hls/" + it.itemId + "/" + q + "/index.m3u8", token)
        c.streamFormat = "hls"
    end if
    ' Subtítulos del servidor (WebVTT). Los forzados en español se ponen solos.
    tracks = []
    forced = ""
    if it.subs <> invalid
        for each s in it.subs
            url = tvUrl(base, "/api/subs/" + it.itemId + "/" + s.n.toStr(), token)
            lang = s.lang
            if lang = "" then lang = "und"
            tracks.push({ Language: lang, TrackName: url, Description: s.label })
            l = LCase(lang)
            if s.forced and (l = "es" or l = "spa" or l = "es-419") then forced = url
        end for
    end if
    if tracks.count() > 0 then c.SubtitleTracks = tracks
    if from > 5 then c.PlayStart = from
    m.video.content = c
    if forced <> ""
        m.video.globalCaptionMode = "On"
        m.video.subtitleTrack = forced
    end if
    m.video.control = "play"
    m.video.setFocus(true)
    m.saveTimer.control = "start"
end sub

sub onLive()
    l = m.top.live
    if l = invalid then return
    m.mode = "live"
    c = CreateObject("roSGNode", "ContentNode")
    c.title = l.title
    c.url = l.url
    c.streamFormat = "hls"
    c.live = true
    m.video.content = c
    m.video.control = "play"
    m.video.setFocus(true)
end sub

' ---------- Estados ----------

sub onState()
    st = m.video.state
    if st = "playing"
        m.started = true
    else if st = "error"
        if m.mode = "direct"
            ' La tele no pudo con el original: seguir con la versión convertida desde el mismo punto.
            posSec = m.video.position
            if posSec < 1 then posSec = m.top.from
            m.mode = "hls"
            startPlayback(posSec)
            return
        end if
        m.saveTimer.control = "stop"
        m.top.action = { type: "error", message: "No se pudo reproducir: " + m.video.errorMsg }
    else if st = "finished"
        if m.mode = "live" then return
        saveProgress(true)
        m.saveTimer.control = "stop"
        if m.top.nextItem <> invalid
            m.top.action = { type: "next", item: m.top.nextItem }
        else
            m.top.action = { type: "close" }
        end if
    end if
end sub

sub onPosition()
    if m.mode = "live" or m.top.item = invalid then return
    it = m.top.item
    posSec = m.video.position
    mode = ""
    if it.intro <> invalid and it.intro.count() = 2
        if posSec >= it.intro[0] and posSec < it.intro[1] - 2 then mode = "intro"
    end if
    if mode = "" and m.top.nextItem <> invalid
        dur = m.video.duration
        if dur <= 0 then dur = it.durationSec
        cr = it.credits
        if cr <= 0 and dur > 0 then cr = dur - 30
        if cr > 0 and posSec >= cr then mode = "next"
    end if
    if mode = m.skipDismissed then mode = ""
    if mode <> m.skipMode
        m.skipMode = mode
        if mode = ""
            m.skip.visible = false
            if m.skip.isInFocusChain() then m.video.setFocus(true)
        else
            if mode = "intro"
                m.skipText.text = "Omitir intro"
            else
                m.skipText.text = "Siguiente capítulo ▶"
            end if
            m.skip.visible = true
            m.skip.setFocus(true)
        end if
    end if
end sub

sub saveProgress(finished = false as Boolean)
    it = m.top.item
    if it = invalid or m.mode = "live" or not m.started then return
    posSec = m.video.position
    dur = m.video.duration
    if dur <= 0 then dur = it.durationSec
    if finished and dur > 0 then posSec = dur
    if posSec < 1 then return
    t = CreateObject("roSGNode", "ApiTask")
    t.request = { url: m.top.base + "/api/progress/" + it.itemId, method: "POST", token: m.top.token, body: { t: Int(posSec), duration: Int(dur) } }
    t.control = "RUN"
    m.lastTask = t
    it.progressT = posSec
    if finished
        it.progressT = 0
        if it.hasField("watched") then it.watched = true
    end if
end sub

sub onFocusChange()
    if m.top.hasFocus()
        if m.skip.visible
            m.skip.setFocus(true)
        else
            m.video.setFocus(true)
        end if
    end if
end sub

function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press then return false
    if m.skip.isInFocusChain()
        if key = "OK"
            if m.skipMode = "intro"
                m.video.seek = m.top.item.intro[1]
            else if m.skipMode = "next"
                saveProgress(true)
                m.video.control = "stop"
                m.top.action = { type: "next", item: m.top.nextItem }
            end if
            m.skipDismissed = m.skipMode
            m.skip.visible = false
            m.video.setFocus(true)
            return true
        end if
        ' Cualquier otra tecla: se quita el botón y el control vuelve al video.
        m.skipDismissed = m.skipMode
        m.skip.visible = false
        m.video.setFocus(true)
        if key = "back" then return true
        return false
    end if
    if key = "back"
        saveProgress()
        m.saveTimer.control = "stop"
        m.video.control = "stop"
        m.top.action = { type: "close" }
        return true
    end if
    return false
end function
