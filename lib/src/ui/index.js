/**
 * UI de PCake: dithering, portada animada y componentes de terminal.
 *
 *   const ui = require("../../lib/src/ui");
 *   await ui.splash();
 *   ui.header("build", "empaquetando addon");
 *   const sp = new ui.Spinner("Compilando...").start();
 */
module.exports = {
    ...require("./components"),
    ...require("./spinner"),
    ...require("./splash"),
    ...require("./pipeline"),
    ...require("./live"),
    fx: require("./fx"),
    theme: require("./theme"),
    term: require("./term"),
    dither: require("./dither"),
};
