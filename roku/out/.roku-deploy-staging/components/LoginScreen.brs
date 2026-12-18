sub init()
    m.fields = m.top.findNode("fields")
    m.msg = m.top.findNode("msg")
    tvListFonts(m.fields, 30)
    m.email = tvRegRead("email")
    m.pin = ""
    m.fields.observeField("itemSelected", "onSelect")
    m.top.observeField("focusedChild", "onFocusChange")
    paint()
end sub

sub paint()
    c = CreateObject("roSGNode", "ContentNode")
    server = m.top.server
    if server = "" then server = "(escribe la dirección)"
    email = m.email
    if email = "" then email = "(tu correo)"
    pin = ""
    for i = 1 to Len(m.pin)
        pin = pin + "•"
    end for
    if pin = "" then pin = "(tu PIN)"
    for each l in ["   Servidor:  " + server, "   Correo:  " + email, "   PIN:  " + pin, "   Entrar"]
        n = c.createChild("ContentNode")
        n.title = l
    end for
    f = m.fields.itemFocused
    m.fields.content = c
    if f > 0 then m.fields.jumpToItem = f
end sub

sub onMessage()
    m.msg.text = m.top.message
end sub

sub onFocusChange()
    if m.top.hasFocus() then m.fields.setFocus(true)
end sub

sub onSelect()
    i = m.fields.itemSelected
    if i = 0
        ask("Dirección del servidor", "Ej.: 192.168.1.223:8080 (la de la casa) o la dirección de internet", m.top.server, false, "server")
    else if i = 1
        ask("Tu correo", "El mismo con el que entras en el celular", m.email, false, "email")
    else if i = 2
        ask("Tu PIN", "", "", true, "pin")
    else
        login()
    end if
end sub

sub ask(title as String, hint as String, value as String, secure as Boolean, target as String)
    d = CreateObject("roSGNode", "StandardKeyboardDialog")
    d.title = title
    if hint <> "" then d.message = [hint]
    d.text = value
    d.buttons = ["Listo", "Cancelar"]
    if secure then d.textEditBox.secureMode = true
    if target = "pin" then d.keyboardDomain = "numeric"
    if target = "email" then d.keyboardDomain = "email"
    m.dialogTarget = target
    d.observeFieldScoped("buttonSelected", "onDialogButton")
    m.top.getScene().dialog = d
    m.dialog = d
end sub

sub onDialogButton()
    d = m.dialog
    if d.buttonSelected = 0
        v = d.text.Trim()
        if m.dialogTarget = "server"
            m.top.server = tvNormalizeServer(v)
        else if m.dialogTarget = "email"
            m.email = v
        else
            m.pin = v
        end if
    end if
    d.close = true
    paint()
    ' Al terminar un campo, pasa solo al siguiente.
    if d.buttonSelected = 0
        nx = m.fields.itemFocused + 1
        if nx > 3 then nx = 3
        m.fields.jumpToItem = nx
    end if
end sub

sub login()
    if m.top.server = ""
        m.top.message = "Primero escribe la dirección del servidor."
        return
    end if
    if m.email = "" or m.pin = ""
        m.top.message = "Escribe tu correo y tu PIN."
        return
    end if
    m.top.message = "Entrando…"
    m.task = CreateObject("roSGNode", "ApiTask")
    m.task.observeField("response", "onLogin")
    m.task.request = { url: m.top.server + "/api/login", method: "POST", body: { email: m.email, pin: m.pin, device: "Roku" } }
    m.task.control = "RUN"
end sub

sub onLogin()
    r = m.task.response
    if r.error <> invalid or r.json = invalid or r.json.token = invalid
        err = r.error
        if err = invalid then err = "No se pudo entrar"
        m.top.message = err
        return
    end if
    tvRegWrite("email", m.email)
    m.pin = ""
    m.top.message = ""
    m.top.action = { type: "loggedIn", base: m.top.server, token: r.json.token, user: r.json.user }
end sub
