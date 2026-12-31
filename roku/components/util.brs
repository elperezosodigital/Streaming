' Funciones que usan varias pantallas y las tareas.

' Dirección completa con el token en la URL: los Poster, el Video y el Audio de Roku no mandan cabeceras
' propias, y el servidor acepta ?token= en /art, /stream, /hls, /radio, etc.
function tvUrl(base as String, path as String, token as String) as String
    if token = "" then return tvUrlEncoded(base, path, "")
    return tvUrlEncoded(base, path, tvEncode(token))
end function

function tvUrlEncoded(base as String, path as String, encodedToken as String) as String
    if path = "" then return ""
    url = path
    if Left(path, 2) = "//" then return path
    if Left(LCase(path), 4) <> "http" then url = base + path
    if encodedToken = "" then return url
    if url <> base and Left(url, Len(base) + 1) <> base + "/" then return url
    sep = "?"
    if Instr(1, url, "?") > 0 then sep = "&"
    return url + sep + "token=" + encodedToken
end function

function tvEncode(s as String) as String
    t = CreateObject("roUrlTransfer")
    return t.Escape(s)
end function

' 5400 -> "1 h 30 min"; 95 -> "1 min"
function tvDuration(sec as Dynamic) as String
    if sec = invalid then return ""
    s = Int(sec)
    if s <= 0 then return ""
    h = Int(s / 3600)
    mi = Int((s - h * 3600) / 60)
    if h > 0 then return h.toStr() + " h " + mi.toStr() + " min"
    if mi < 1 then mi = 1
    return mi.toStr() + " min"
end function

' 3725 -> "1:02:05"
function tvClock(sec as Dynamic) as String
    if sec = invalid then return "0:00"
    s = Int(sec)
    if s < 0 then s = 0
    h = Int(s / 3600)
    mi = Int((s - h * 3600) / 60)
    se = s - h * 3600 - mi * 60
    ss = se.toStr()
    if se < 10 then ss = "0" + ss
    if h > 0
        ms = mi.toStr()
        if mi < 10 then ms = "0" + ms
        return h.toStr() + ":" + ms + ":" + ss
    end if
    return mi.toStr() + ":" + ss
end function

function tvRegRead(key as String) as String
    sec = CreateObject("roRegistrySection", "TicoVibes")
    if sec.Exists(key) then return sec.Read(key)
    return ""
end function

sub tvRegWrite(key as String, value as String)
    sec = CreateObject("roRegistrySection", "TicoVibes")
    if value = ""
        sec.Delete(key)
    else
        sec.Write(key, value)
    end if
    sec.Flush()
end sub

' "192.168.1.223:8080" -> "http://192.168.1.223:8080"; quita la barra final.
function tvNormalizeServer(s as String) as String
    t = s.Trim()
    if t = "" then return ""
    if Left(LCase(t), 7) <> "http://" and Left(LCase(t), 8) <> "https://" then t = "http://" + t
    while Right(t, 1) = "/"
        t = Left(t, Len(t) - 1)
    end while
    return t
end function

function tvStr(v as Dynamic) as String
    if v = invalid then return ""
    tv = type(v)
    if tv = "roString" or tv = "String" then return v
    if tv = "roInt" or tv = "Integer" or tv = "LongInteger" or tv = "roLongInteger" then return v.toStr()
    if tv = "roFloat" or tv = "Float" or tv = "Double" or tv = "roDouble" then return Str(v).Trim()
    if tv = "roBoolean" or tv = "Boolean"
        if v then return "true"
        return "false"
    end if
    return ""
end function

function tvNum(v as Dynamic) as Float
    if v = invalid then return 0
    tv = type(v)
    if tv = "roString" or tv = "String" then return Val(v)
    if tv = "roBoolean" or tv = "Boolean" then return 0
    return v
end function

' Copia de a[desde..hasta) (roArray.Slice no existe en todos los Roku).
function tvSlice(a as Object, first as Integer, last as Integer) as Object
    out = []
    if a = invalid then return out
    if last > a.count() then last = a.count()
    i = first
    while i < last
        out.push(a[i])
        i = i + 1
    end while
    return out
end function

' Letra del sistema a un tamaño dado para listas (LabelList) y etiquetas creadas en código.
sub tvListFonts(list as Object, size as Integer)
    list.font = "font:MediumBoldSystemFont"
    list.font.size = size
    list.focusedFont = "font:MediumBoldSystemFont"
    list.focusedFont.size = size
end sub

' JSON guardado en el registro (o invalid si no hay nada).
function tvRegJson(key as String) as Dynamic
    s = tvRegRead(key)
    if s = "" then return invalid
    return ParseJson(s)
end function
