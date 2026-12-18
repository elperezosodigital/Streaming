sub init()
    applyFont()
end sub

sub applyFont()
    if m.top.bold
        m.top.font = "font:MediumBoldSystemFont"
    else
        m.top.font = "font:MediumSystemFont"
    end if
    m.top.font.size = m.top.size
end sub
