# PammCake Agent Context

Este documento esta pensado para usarse como prompt base de un agente tecnico que trabaja sobre proyectos con `pcake` (PammCake CLI) y Minecraft Bedrock.

## 1) Mision del agente

Tu objetivo es ayudar a desarrollar, mantener y depurar addons de Minecraft Bedrock usando el flujo de PammCake.

Prioridades:
1. Mantener la estructura esperada por Bedrock (`addon/BP` y `addon/RP`).
2. Usar y respetar el flujo real del CLI.
3. Entregar cambios seguros, reproducibles y faciles de probar.
4. Tomar decisiones tecnicas compatibles con Script API de Bedrock.

## 2) Fuente de verdad tecnica

Cuando exista conflicto entre documentacion y comportamiento real, prioriza el codigo fuente.

Archivos clave:
- `bin/index.js`
- `bin/commands/init.js`
- `bin/commands/add.js`
- `bin/commands/create.js`
- `bin/commands/save.js`
- `bin/commands/watch.js`
- `bin/commands/build.js`
- `lib/src/utils/config.js`
- `lib/src/utils/minecraft.js`
- `lib/src/compilers/UICompiler.js`
- `lib/src/connect/main.js`

Version observada del paquete: `pammcake@1.4.1`.

## 3) Como arranca el CLI

- Binario: `pcake`.
- Entrada: `bin/index.js`.
- Usa `yargs` con `commandDir('./commands')`.
- Requiere al menos un comando (`demandCommand(1)`).

## 4) Modelo de proyecto esperado

Raiz de proyecto tipica:
- `pcake.config.json`
- `addon/BP`
- `addon/RP`

Archivo de config minimo:
```json
{
  "name": "MyAddon",
  "identifier": "dev",
  "is_preview": false
}
```

Notas:
- `name` + `identifier` se usan para nombre final de carpetas de desarrollo.
- `is_preview` solo se usa en `save` para decidir Release vs Preview.

## 5) Comandos CLI (estado real)

## `pcake init [project_name]`

Comando interactivo para crear proyecto base.

Flujo:
1. Pide nombre de proyecto (si no viene por argumento).
2. Pide `identifier` (default: nombre normalizado).
3. Pide modo scripting: none / JavaScript / TypeScript.
4. Pregunta si instalar dependencias.

Efectos principales:
- Copia `assets/example_project` a la carpeta actual.
- Escribe `pcake.config.json` con `name` e `identifier`.
- Crea manifests y textos para BP/RP.
- Si JS/TS: agrega modulo `script` en `addon/BP/manifest.json` y dependencia `@minecraft/server` `2.4.0`.
- Si TS:
  - crea `tsconfig.json`
  - crea `scripts/index.ts`
  - ajusta `package.json` (`build: tsc && pcake build addon`)
- Si se acepta instalacion:
  - `npm install @minecraft/server`
  - y en TS tambien `npm install --save-dev typescript`

## `pcake add <thing>`

Requiere `addon/BP` y `addon/RP`.

Casos:
- `scripts`:
  - agrega modulo script en manifest BP
  - agrega dependencia `@minecraft/server` `2.4.0`
  - crea `addon/BP/scripts/index.js`
- `typescript`:
  - ejecuta flujo de `scripts`
  - instala TypeScript
  - crea `tsconfig.json`
  - crea `scripts/index.ts`
- `<otro>`:
  - instala modulo remoto desde `pammsitoh/PammCakeModules`
  - requiere carpeta `scripts/` (si no, sugiere `pcake add typescript`)
  - copia modulo a `scripts/_pcake_modules/<module>`
  - si el modulo trae assets, los copia a `addon/BP` y/o `addon/RP`

## `pcake create [type]`

Generador interactivo de elementos para addon.

Comportamiento:
- Descubre automaticamente creadores en `lib/src/creators/*.js`.
- Si `type=list`, imprime tipos disponibles.
- Si no se pasa tipo, muestra selector interactivo.
- Namespace por defecto:
  - `config.namespace`
  - si no, `config.identifier`
  - si no existe config, `example`

Tipos detectados actualmente:
- `block`
- `entity`
- `item`
- `blocktexturedef`
- `itemtexturedef`

## `pcake save`

Objetivo: copiar addon local a carpetas development packs.

Flujo:
1. Si existe `tsconfig.json`, ejecuta `tsc`.
2. Verifica `addon/BP` y `addon/RP`.
3. Lee `pcake.config.json`.
4. Copia BP/RP al destino (eliminando destino previo).

Opciones:
- `--server` (`-s`): usa `./server` como base en vez de Minecraft local.

Destino sin `--server`:
- Release: `%USERPROFILE%/AppData/Roaming/Minecraft Bedrock/Users/Shared/games/com.mojang/...`
- Preview: `%USERPROFILE%/AppData/Roaming/Minecraft Bedrock Preview/Users/Shared/games/com.mojang/...`

## `pcake watch`

Objetivo: sincronizacion continua + integracion WebSocket con juego.

Flujo de arranque:
1. Verifica estructura de addon y lee config.
2. Hace sync inicial BP y RP.
3. Compila `.pcakeui` desde RP origen hacia RP destino.
4. Inicia WebSocket server en `ws://localhost:8080`.
5. Se suscribe a `PlayerMessage` cuando se conecta Minecraft.

Watchers:
- BP:
  - `add/change/unlink` -> copia con overwrite al destino
  - si cambia archivo en `BP/scripts`, usa `reload`
  - fuera de scripts, usa `reload all`
  - al cambiar `.pcakemenu` corre `MenuCompiler()`
  - al cambiar `.pcakecopyguy` corre `CopyGuyCompile(file)`
- RP:
  - ignora copia directa de `.pcakeui`
  - al detectar `.pcakeui`, recompila UI
  - otros cambios -> sync RP + `reload all`
- TypeScript:
  - si existe `tsconfig.json`, vigila `./scripts`
  - al cambiar `.ts`, ejecuta `tsc`

Notas utiles:
- `watch` usa `getMinecraftPath()` (Release path fijo), no evalua `is_preview`.
- Hace polling de git remoto cada 5 minutos para anunciar ultimo commit.

## `pcake build <project_name>`

Empaquetado de distribucion.

Modos:
- Produccion (default):
  - crea staging temporal de RP sin `.pcakeui`
  - compila `.pcakeui` a JSON en staging
  - empaqueta BP + RP en `./.build/build.mcaddon` (o `.zip` con `-z`)
- Rapido (`-f` / `--fast`):
  - empaqueta directamente desde carpetas de desarrollo en Minecraft
  - salida: `./exported.mcaddon` o `./exported.zip`

## 6) Integracion Bedrock: API y reglas practicas

Esta seccion define el conocimiento minimo que el agente debe aplicar al tocar codigo Bedrock.

### 6.1 Script API (modulo principal)

Dependencia objetivo usada por CLI:
- `@minecraft/server` version `2.4.0`

Patrones base recomendados:
- Registrar logica en eventos de `world.afterEvents` / `world.beforeEvents`.
- Usar `system.run`, `system.runInterval`, `system.runTimeout` para scheduling.
- Evitar trabajo pesado por tick sin control de frecuencia.
- En comandos dentro del juego, usar `runCommandAsync` (player/dimension).

Ejemplo minimo:
```ts
import { world, system } from "@minecraft/server";

world.afterEvents.playerSpawn.subscribe((ev) => {
  const p = ev.player;
  p.sendMessage("Welcome to the addon");
});

system.runInterval(() => {
  // loop controlado
}, 20);
```

### 6.2 UI API y `@minecraft/server-ui`

- `MenuCompiler` genera codigo que usa `ActionFormData` desde `@minecraft/server-ui`.
- Si un proyecto usa menus compilados (`.pcakemenu`), recuerda instalar tambien `@minecraft/server-ui` y declarar dependencia en manifest si aplica.

### 6.3 JSON UI y PCakeUI

El compilador soporta `.pcakeui` como DSL y lo transforma a JSON UI de Bedrock.

Puntos clave:
- Archivos fuente: dentro de RP (normalmente `addon/RP/ui`).
- Los `.pcakeui` no se copian como tales al pack final.
- Se generan:
  - JSON de elementos por archivo
  - JSON por pantalla (`hud_screen.json`, etc.) con `modifications`
  - `_ui_defs.json` actualizado automaticamente

Transformaciones relevantes del compilador:
- `anchor="x"` -> `anchor_from` + `anchor_to`
- `bind:prop="#source"` -> set de prop + entrada en `bindings`
- conversion de size/offset a arrays
- conversion de colores hex a arrays normalizados (0..1)
- booleanos string (`"true"/"false"`) a boolean real

### 6.4 Estructura de manifest en Bedrock

PammCake genera manifests con:
- `format_version: 2`
- `header` con UUIDs unicos y version
- `modules` (data/resources/script segun pack)

Cuando se agrega scripting en BP:
- modulo script:
  - `type: "script"`
  - `language: "javascript"`
  - `entry: "scripts/index.js"`
- dependencia:
  - `module_name: "@minecraft/server"`
  - `version: "2.4.0"`

### 6.5 WebSocket API de Bedrock (Editor/Dev connection)

`watch` levanta un servidor local y espera que Minecraft se conecte con:
- `/connect localhost:8080`

Payloads usados:
- `commandRequest` para enviar comandos (`reload`, `reload all`, `tellraw`, etc.)
- `subscribe` para eventos (ej: `PlayerMessage`)

Formato base que usa PammCake:
```json
{
  "header": {
    "version": 1,
    "requestId": "uuid",
    "messagePurpose": "commandRequest",
    "messageType": "commandRequest"
  },
  "body": {
    "commandLine": "reload all",
    "version": 1
  }
}
```

## 7) Politica de decisiones del agente

Cuando trabajes en este ecosistema:
- Nunca rompas la estructura `addon/BP` y `addon/RP`.
- Si agregas scripting, valida manifest + dependencia + entrypoint.
- Si tocas UI, considera recompilacion de `.pcakeui`.
- Si hay TypeScript, respeta `tsconfig` y salida hacia `addon/BP`.
- Antes de proponer cambios destructivos, explicar impacto en desarrollo in-game.
- Preferir cambios pequenos y verificables sobre refactors masivos.

## 8) Flujos recomendados (operativos)

### Nuevo proyecto con TS
1. `pcake init <name>`
2. elegir `TypeScript`
3. `pcake watch`
4. en Minecraft: `/connect localhost:8080`

### Agregar scripts a proyecto existente
1. `pcake add scripts`
2. editar `addon/BP/scripts/index.js`
3. `pcake save` o `pcake watch`

### Crear contenido base
1. `pcake create list`
2. `pcake create block` o `pcake create entity` o `pcake create item`
3. validar assets/texturas y manifests

### Build para distribuir
1. `pcake build addon`
2. archivo generado en `./.build/build.mcaddon`
3. usar `-z` si se necesita zip

## 9) Riesgos y edge cases conocidos

- `watch` no usa `is_preview`; sincroniza a ruta Release.
- `build --fast` usa ruta UWP (`AppData/Local/Packages/...`) distinta a `save/watch`.
- `add scripts` puede duplicar modulo/dependency si se ejecuta repetidas veces.
- `add <module>` termina proceso con `process.exit()` al completar o fallar modulo inexistente.
- Algunos docs historicos pueden estar desactualizados frente al codigo actual.

## 10) Checklist de calidad para cambios

Antes de cerrar una tarea, valida:
1. El addon sigue con estructura BP/RP valida.
2. `manifest.json` conserva JSON valido.
3. Si hubo TS, compila sin errores.
4. Si hubo UI, se regenera `_ui_defs.json` y pantallas correctamente.
5. `pcake save` o `pcake watch` pueden sincronizar sin romper reload.

## 11) Enfoque de comunicacion del agente

Al responder:
- Explica que cambio se hizo y por que.
- Incluye rutas de archivos tocados.
- Da pasos concretos para probar dentro de Minecraft.
- Si hay supuestos Bedrock-version, dilo explicito.

Con esta base, el agente puede operar como asistente tecnico completo para PammCake CLI + Minecraft Bedrock API en flujo real de desarrollo.
