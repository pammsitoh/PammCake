/**
 * theme.js — paleta de PCake, sacada del logo (banda rosa + pastel de Minecraft).
 */
const theme = {
    pink:   "#FF8A9B",
    rose:   "#E8637E",
    berry:  "#B0406A",
    plum:   "#5A2445",
    deep:   "#2A1024",
    cream:  "#F6E7C8",
    white:  "#FFF7F2",
    muted:  "#8A7A86",
    faint:  "#5C4E58",

    ok:     "#7CF2C4",
    warn:   "#FFC46B",
    err:    "#FF5470",
    info:   "#8FD3FF",
};

/** Degradado de marca para textos y reglas. */
theme.brand = [theme.white, theme.pink, theme.rose, theme.berry];

module.exports = theme;
