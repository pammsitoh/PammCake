#!/usr/bin/env node

const yargs = require("yargs/yargs");
const { hideBin } = require("yargs/helpers");

yargs(hideBin(process.argv))
    .scriptName("pcake")
    .commandDir("./commands")
    .option("anim", {
        type: "boolean",
        default: true,
        description: "Animaciones de la interfaz (usa --no-anim para desactivarlas)",
    })
    .help()
    .version(false)
    .argv;
