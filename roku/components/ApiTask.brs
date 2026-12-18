sub init()
    m.top.functionName = "doWork"
end sub

sub doWork()
    r = m.top.request
    if r = invalid then return
    if r.mode = "route"
        m.top.response = { url: tvPickRoute(r.urls) }
        return
    end if
    m.top.response = tvHttp(r)
end sub
