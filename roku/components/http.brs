' HTTP con JSON. Solo se puede llamar desde una tarea (Task).
function tvHttp(r as Object) as Object
    t = CreateObject("roUrlTransfer")
    port = CreateObject("roMessagePort")
    t.SetMessagePort(port)
    t.SetUrl(r.url)
    if Left(LCase(r.url), 5) = "https"
        t.SetCertificatesFile("common:/certs/ca-bundle.crt")
        t.InitClientCertificates()
    end if
    t.EnableEncodings(true)
    t.RetainBodyOnError(true)
    t.AddHeader("Accept", "application/json")
    t.AddHeader("X-Device", "Roku")
    if r.token <> invalid and r.token <> "" then t.AddHeader("Authorization", "Bearer " + r.token)
    method = "GET"
    if r.method <> invalid then method = UCase(r.method)
    if method = "GET"
        ok = t.AsyncGetToString()
    else
        t.SetRequest(method)
        t.AddHeader("Content-Type", "application/json")
        body = "{}"
        if r.body <> invalid then body = FormatJson(r.body)
        ok = t.AsyncPostFromString(body)
    end if
    if not ok then return { code: 0, error: "No se pudo conectar" }
    timeout = 20000
    if r.timeout <> invalid then timeout = r.timeout
    msg = wait(timeout, port)
    if type(msg) <> "roUrlEvent"
        t.AsyncCancel()
        return { code: 0, error: "El servidor no contesta" }
    end if
    code = msg.GetResponseCode()
    text = msg.GetString()
    json = invalid
    if text <> invalid and text <> "" then json = ParseJson(text)
    out = { code: code, json: json }
    if code < 200 or code > 299
        err = "Error " + code.toStr()
        if code < 0 then err = "No se pudo conectar con el servidor"
        if json <> invalid and type(json) = "roAssociativeArray" and json.error <> invalid then err = json.error
        out.error = err
    end if
    return out
end function

' Prueba las direcciones en orden (casa primero) y devuelve la primera que contesta /api/ping.
function tvPickRoute(urls as Object) as String
    if urls = invalid then return ""
    for each u in urls
        if u <> invalid and u <> ""
            r = tvHttp({ url: u + "/api/ping", timeout: 3500 })
            if r.code >= 200 and r.code < 300 then return u
        end if
    end for
    return ""
end function
