# Documentación de comandos (PammCake / `pcake`)

Esta documentación describe únicamente los comandos solicitados: `add`, `init`, `save`, `watch`.

> CLI: el binario publicado por el paquete es `pcake` (ver `package.json`).

## Requisitos y supuestos

- Sistema operativo: **Windows**. Actualmente los comandos `init`, `save` y `watch` usan rutas del estilo `~/AppData/Roaming/Minecraft Bedrock/...`.
- Ejecuta los comandos desde la **raíz del proyecto**, donde existan:
  - `pcake.config.json`
  - `addon/BP` y `addon/RP` (Behavior Pack y Resource Pack)

### Archivo `pcake.config.json`

Los comandos `save` y `watch` usan este archivo para formar el nombre del pack de desarrollo.

Campos relevantes:

- `name`: nombre del addon/proyecto
- `identifier`: identificador corto (se usa para diferenciar instalaciones)

El nombre final que se copia a Minecraft queda con este formato:

- Behavior Pack: `${name}[${identifier}] - BP`
- Resource Pack: `${name}[${identifier}] - RP`

Ejemplo:

```json
{
  "name": "MiAddon",
  "identifier": "dev"
}
```

---

## `pcake init`

Inicializa un proyecto base (a partir de un ejemplo) y crea los manifiestos/lenguajes de BP y RP.

### Uso

```bash
pcake init <project_name> -b
```

### Argumentos

- `<project_name>`: nombre del proyecto. Se usa para el nombre del pack y para los textos de idioma.

### Opciones

- `-b`, `--basic`: crea un proyecto base en la carpeta actual y genera `addon/BP` y `addon/RP`.
- `-s`, `--studio`: **opción declarada**, pero actualmente **no está implementada** en el handler.

### Qué crea/modifica

Cuando usas `-b`:

- Copia el ejemplo desde `assets/example_project/` a la carpeta actual.
- Genera `pcake.config.json` con:
  - `name = <project_name>`
  - `identifier = "dev"`
- Crea:
  - `addon/BP/manifest.json`
  - `addon/RP/manifest.json`
  - `addon/*/texts/languages.json`
  - `addon/*/texts/en_US.lang`
  - `addon/*/pack_icon.png`

### Salida esperada

- Mensajes del tipo: `Proyecto "<name> - BP" Creado!` y `Proyecto "<name> - RP" Creado!`.

### Notas importantes

- Sin `-b`, actualmente el comando no ejecuta la inicialización (esto puede cambiar si se implementa el flujo no-básico).

---

## `pcake add`

Agrega componentes al proyecto (scripts, configuración de TypeScript o módulos internos de PammCake).

### Uso

```bash
pcake add <thing>
```

### Argumentos

- `<thing>`:
  - `scripts`: agrega módulo `script` a `manifest.json` del BP y crea `addon/BP/scripts/index.js`.
  - `typescript`: hace lo anterior y además configura TypeScript.
  - cualquier otro valor: se trata como un nombre de módulo interno y se copia a `addon/BP/scripts/_pcake_modules/<thing>`.

### Comportamiento

- Requiere que existan `addon/BP` y `addon/RP`.
- Intenta leer `pcake.config.json` (si falla, aborta con error).

#### `pcake add scripts`

- Modifica el `manifest.json` del **Behavior Pack**:
  - agrega un módulo `script` con `uuid` nuevo
  - agrega (o crea) `dependencies` con `@minecraft/server` versión `2.4.0`
- Crea `addon/BP/scripts/index.js` con un placeholder.

#### `pcake add typescript`

Además de lo anterior:

- Instala TypeScript como devDependency:
  - Ejecuta `npm install --save-dev typescript`
- Actualiza `package.json`:
  - agrega/actualiza el script `save` a: `tsc && pcake save`
- Crea `tsconfig.json` (compila a `./addon/BP`).
- Crea `scripts/index.ts`.

#### `pcake add <module>`

- Busca el módulo en `lib/modules/<module>`.
- Si existe, copia el contenido a: `addon/BP/scripts/_pcake_modules/<module>`.
- Si no existe, informa que el módulo no está disponible en esta versión.

### Ejemplos

```bash
pcake add scripts
pcake add typescript
pcake add easydata
```

---

## `pcake save`

Copia el contenido local (`addon/BP` y `addon/RP`) a las carpetas de desarrollo de Minecraft Bedrock.

### Uso

```bash
pcake save [--server]
```

### Opciones

- `-s`, `--server`: guarda en una carpeta local `./server/` en lugar de `AppData/.../com.mojang`.
- `-r`, `--resource`: **opción declarada**, pero actualmente **no se utiliza** en el código.

### Comportamiento

- Requiere:
  - `pcake.config.json` con `name` y `identifier`
  - `addon/BP` y `addon/RP`

#### Guardado normal (sin `--server`)

- Copia a:
  - `%USERPROFILE%/AppData/Roaming/Minecraft Bedrock/Users/Shared/games/com.mojang/development_behavior_packs/${name}[${identifier}] - BP`
  - `%USERPROFILE%/AppData/Roaming/Minecraft Bedrock/Users/Shared/games/com.mojang/development_resource_packs/${name}[${identifier}] - RP`

Antes de copiar, elimina el destino si existe.

#### Guardado a servidor local (`--server`)

- Copia a:
  - `./server/development_behavior_packs/${name}[${identifier}] - BP`
  - `./server/development_resource_packs/${name}[${identifier}] - RP`

> Nota: el comando asume que esas carpetas existen o pueden crearse durante la copia.

### Ejemplos

```bash
pcake save
pcake save --server
```

---

## `pcake watch`

Vigila cambios en `addon/BP` y `addon/RP` y sincroniza automáticamente hacia las carpetas de desarrollo de Minecraft.

### Uso

```bash
pcake watch
```

### Opciones

- `-r`, `--resource`: **opción declarada**, pero actualmente **no se utiliza** en el código.

### Comportamiento

- Requiere:
  - `pcake.config.json` con `name` y `identifier`
  - `addon/BP` y `addon/RP`

- Al detectar cambios, sincroniza carpetas con esta estrategia:
  1) vacía el destino (`emptyDir`)
  2) copia todo desde el origen

- Destinos:
  - BP: `%USERPROFILE%/AppData/Roaming/Minecraft Bedrock/Users/Shared/games/com.mojang/development_behavior_packs/${name}[${identifier}] - BP`
  - RP: `%USERPROFILE%/AppData/Roaming/Minecraft Bedrock/Users/Shared/games/com.mojang/development_resource_packs/${name}[${identifier}] - RP`

### Compilaciones especiales (BP)

Cuando cambias un archivo dentro de `addon/BP`, si el archivo es un **archivo** y su extensión es:

- `.pcakemenu`: ejecuta `MenuCompiler()`
- `.pcakecopyguy`: ejecuta `CopyGuyCompile(<ruta_del_archivo>)`

### Ejemplo

```bash
pcake watch
```

### Notas de rendimiento

- En proyectos grandes, vaciar y recopi ar todo en cada cambio puede ser costoso; si necesitas sincronización incremental, habría que ajustar la estrategia de copia.

---

## Interfaz

Ejecuta `pcake` sin argumentos para ver la portada animada y la lista de comandos.

La interfaz usa color truecolor y animaciones con dithering (Bayer 8×8). Se desactivan solas cuando la salida no es una terminal (pipes, CI). También puedes controlarlas a mano:

- `--no-anim` o `PCAKE_NO_ANIM=1`: sin animaciones.
- `NO_COLOR=1`: sin colores (salida de texto plano).

El código del UI vive en `lib/src/ui/` (`dither.js` es el motor de dithering, `splash.js` la portada, `components.js` y `spinner.js` las piezas reutilizables).

---

## `pcake ai`

Agente de IA a pantalla completa (al estilo de opencode) que trabaja sobre tu proyecto: lee y edita archivos, ejecuta comandos (`pcake save`, `tsc`, scripts de la skill), busca en el código y en la web, y lleva una lista de tareas. Usa **tus propias API keys**.

```bash
pcake ai                         # abre la interfaz
pcake ai "crea un ítem de hueso" # abre y envía el primer mensaje
pcake ai -c                      # continúa la última conversación de esta carpeta
pcake ai -p "¿qué hace este addon?"   # sin interfaz (scripts); --yes permite herramientas con permiso
pcake ai -m anthropic/claude-opus-5-5 # elegir modelo al abrir
pcake ai --add-skill <carpeta>   # registrar una skill (carpeta con SKILL.md)
```

### Conectar modelos

Dentro de la interfaz:

- `/connect`: elige un proveedor y pega tu API key. Anthropic, OpenAI, OpenRouter, Google Gemini, Groq, DeepSeek, xAI, Mistral, Ollama y LM Studio (locales), o cualquier API compatible con OpenAI (URL propia).
  Con Anthropic también puedes usar `ant auth login` o `ANTHROPIC_API_KEY` sin guardar nada.
- `/models`: lista los modelos de los proveedores conectados. Escribe para filtrar, o `proveedor/modelo` para uno que no aparezca.

Las claves se guardan en `~/.pcake/auth.json` (solo para tu usuario). También se leen de las variables de entorno habituales (`OPENAI_API_KEY`, `GEMINI_API_KEY`…).

### Comandos de la interfaz

| Comando | Qué hace |
|---|---|
| `/models` | elegir el modelo |
| `/connect` | conectar o desconectar proveedores |
| `/new` | nueva conversación |
| `/sessions` | abrir una conversación anterior |
| `/skills` | activar o desactivar skills, o agregar una carpeta |
| `/effort` | esfuerzo de razonamiento (modelos de Anthropic) |
| `/compact` | resumir la conversación para liberar contexto |
| `/ver <ruta>` | ver un modelo de Blockbench en 3D (`.geo.json` o `.bbmodel`) |
| `/minecraft [puerto] · /minecraft off` | conectar Minecraft Bedrock por WebSocket (también `/mc`) |
| `/help` | atajos |

Teclas: `enter` envía, `ctrl+j` (o `alt+enter`, o `\` + `enter`) agrega una línea, `esc` interrumpe al agente, `pgup`/`pgdn` desplazan, `ctrl+c` dos veces sale. La rueda del mouse se activa sola fuera de Windows; en Windows, con `PCAKE_AI_MOUSE=1`.

### Modelos 3D en el chat

El agente tiene la herramienta `view_model`: renderiza un modelo de Blockbench (Bedrock `.geo.json` o `.bbmodel`) en 3D con su textura, con medios bloques de color. El modelo entra girando y después se rota con `←` `→` (con la entrada vacía). La textura se busca sola en el resource pack (archivos de `entity/` o `attachables/` que usan esa geometría, o por nombre).

Con modelos de Anthropic, el agente además recibe una imagen con 4 vistas (frente, lado, atrás y 3/4) para revisar lo que hizo. Tú puedes ver cualquier modelo sin pasar por el agente con `/ver ruta/al/modelo.geo.json`.

### Minecraft en el chat

`/minecraft` abre un servidor WebSocket (puerto 8080, o el siguiente libre). En el juego, con trucos activados, escribe `/connect localhost:8080`. Desde ese momento:

- El agente tiene las herramientas `minecraft_command`, `minecraft_events`, `minecraft_status` y `minecraft_subscribe`, las mismas que `pcake mcp`: puede hacer `reload`, invocar tus mobs o darte ítems para probar lo que hizo.
- Cada comando pide permiso; con "no volver a preguntar" quedan permitidos todos los de la sesión.
- El chat del juego aparece en la conversación, y el estado sale en la cabecera (`mc ●`) y en la barra lateral.

`/minecraft off` lo cierra. Sin `/minecraft`, el agente no ve estas herramientas.

### Permisos

- Leer y buscar dentro del proyecto y de la skill: sin preguntar.
- Editar, crear archivos, ejecutar comandos o abrir webs: pregunta. Puedes responder *sí*, *sí, siempre en esta sesión*, *no* o *no, y decirle qué hacer*.
- Nunca: leer `.env`, ni `~/.pcake` (tus claves), ni lo que bloqueen las reglas `permissions.deny` de la skill (`config/settings.json`, mismo formato que Claude Code).

### Skills

Una skill es una carpeta con `SKILL.md` (como las de Claude Code). Todas las skills están activas a la vez y el agente las trata como **una sola**: todas entran enteras en sus instrucciones. Con `/skills` puedes apagar alguna (se recuerda en `disabledSkills`), y `pcake ai --skill a,b` usa solo esas en una sesión. Las reglas de permisos (`config/settings.json`) de todas las skills se respetan siempre, también las de las apagadas. Se buscan en:

- las carpetas registradas con `--add-skill` o `/skills` (se guardan en `~/.pcake/config.json`)
- `~/.pcake/skills/`
- `.pcake/skills/` dentro del proyecto

Las skills no van dentro del paquete de pammcake: pueden traer información interna de tu equipo.

Si la carpeta del proyecto tiene `AGENTS.md`, `PCAKE.md` o `CLAUDE.md`, el agente también sigue esas instrucciones.

### Archivos

`~/.pcake/` (o `PCAKE_HOME`): `auth.json` (claves), `config.json` (modelo, skills, proveedores propios), `sessions/` (conversaciones), `history.json` (historial de mensajes). El código vive en `lib/src/ai/`.

---

## `pcake mcp`

Servidor [MCP](https://modelcontextprotocol.io) conectado a Minecraft Bedrock por WebSocket. Un agente (Claude Code, Claude Desktop, Cursor, opencode...) puede mandar comandos al mundo abierto y leer el chat y los eventos del juego.

```bash
pcake mcp                 # consola en vivo (si lo abres en una terminal)
pcake mcp --port 8090     # otro puerto (por defecto 8080; si está ocupado prueba los siguientes)
pcake mcp --subscribe PlayerMessage,BlockPlaced
```

### Conectar el juego

En el mundo, con los trucos activados, escribe `/connect localhost:8080`. En **Ajustes › General**, "Requerir WebSockets cifrados" tiene que estar desactivado.

### Conectar un agente

El cliente MCP es quien arranca `pcake mcp`, y le habla por stdio:

```bash
claude mcp add minecraft -- pcake mcp            # macOS / Linux
claude mcp add minecraft -- cmd /c pcake mcp     # Windows
```

En otros clientes (`mcpServers` en JSON): `{ "command": "pcake", "args": ["mcp"] }`.

| Herramienta | Qué hace |
|---|---|
| `minecraft_status` | ¿Está conectado? Puerto, suscripciones. Con `wait` espera la conexión |
| `minecraft_command` | Uno (`command`) o varios (`commands`) comandos, con la respuesta del juego |
| `minecraft_events` | Chat y eventos recientes. `since` para leer solo lo nuevo, `wait` para esperar |
| `minecraft_subscribe` | Suscribirse o desuscribirse de un evento (`BlockPlaced`, `ItemUsed`...) |

### Consola

Si lo abres a mano en una terminal, `pcake mcp` muestra el chat y los eventos en vivo, y lo que escribas se manda al juego como comando (↑/↓ recorren el historial). No hace falta para usarlo desde un agente.

Ojo: `pcake watch` también usa el puerto 8080. Si los dos están abiertos, `pcake mcp` toma el siguiente libre (`minecraft_status` dice cuál).

El código vive en `lib/src/mcp/` (`bridge.js` el WebSocket, `server.js` el protocolo MCP).
