# PammCake — Notas del proyecto

## Constraints & Preferences
- El addon del usuario usa Script API (`@minecraft/server`)
- Minecraft requiere WebSockets no-encriptados (switch "Require Encrypted WebSockets" desactivado)
- `npm link` activo para desarrollo local

---

## Decisiones clave

| Decisión | Motivo |
|---|---|
| `fse.copy` sin `emptyDir` previo en watch | Evita crash de Minecraft al detectar carpeta vacía |
| `reload all` general / `reload` solo en scripts | `reload` es suficiente para scripts JS; `reload all` recarga assets |

---

## Contexto crítico

### Estructura PlayerMessage (Minecraft actual)
```json
{
  "header": { "eventName": "PlayerMessage", "messagePurpose": "event", "version": 17104896 },
  "body":   { "message": "...", "sender": "...", "receiver": "", "type": "chat" }
}
```

---

## Archivos relevantes

| Archivo | Descripción |
|---|---|
| `bin/commands/watch.js` | Sync automático BP/RP + WebSocket + TypeScript + git polling |
| `bin/commands/save.js` | Copia addon a Minecraft o `./server/` |
| `bin/commands/build.js` | Empaqueta `.mcaddon` / `.zip` |
| `bin/commands/create.js` | Crea elementos (block, entity, item, etc.) |
| `lib/src/connect/main.js` | Clase `ToolConnect` (WebSocket server) |
| `lib/index.js` | Exporta `toolConnect` y `ToolConnect` |
| `lib/src/utils/minecraft.js` | `getMinecraftPath()` |
| `lib/src/utils/config.js` | `readConfig()`, `addonFoldersExist()` |
| `package.json` | Versión `1.4.1` |
