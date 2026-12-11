const T = require("../ui/term");
const theme = require("../ui/theme");

// Prefijo: un bloque rosa que se disuelve en dither, seguido de la marca.
const badge = () => `${T.fg(theme.pink, "█▓▒░")} ${T.fg(theme.muted, "pcake")}`;

const line = (icon, color, message) =>
    console.log(`${badge()} ${icon} ${T.fg(color, String(message))}`);

const logger = {
    Log: (message) => line(T.fg(theme.pink, "·"), theme.white, message),
    Warn: (message) => line(T.fg(theme.warn, "▲"), theme.warn, message),
    Error: (error) => line(T.fg(theme.err, "✗"), theme.err, error),
    Success: (message) => line(T.fg(theme.ok, "✓"), theme.ok, message),
    /** Línea con hora, para procesos largos como `watch`. */
    Time: (message, color = theme.white) => {
        const time = new Date().toLocaleTimeString();
        console.log(`${badge()} ${T.fg(theme.faint, time)} ${T.fg(color, String(message))}`);
    },
};

module.exports = logger;
