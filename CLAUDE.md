# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Qué es

Servidor MCP sobre stdio que maneja varias cuentas de Gmail a la vez. Cada
herramienta recibe la cuenta como parámetro, así que un mismo cliente MCP puede
leer la personal y la de trabajo en la misma sesión sin reautenticar.

## Comandos

| Comando | Acción |
|---|---|
| `npm run build` | Compila TypeScript a `dist/` (`postbuild` hace `chmod +x dist/index.js`) |
| `npm start` | Arranca el server ya compilado desde `dist/index.js` |
| `npm run dev` | Arranca desde fuente con `ts-node`, sin compilar |
| `npm run setup` | Flujo OAuth de todas las cuentas de `config.json` |
| `npm run setup -- personal` | Flujo OAuth de una sola cuenta, por nombre |

No hay suite de tests ni linter. `npm run build` (`tsc` en modo `strict`) es la
única verificación automática que existe: córrela antes de dar por buena una tarea.

**El build está roto ahora mismo.** `tsc` falla en `src/index.ts:10` con
`TS2589: Type instantiation is excessively deep` y un `TS2769` sobre
`server.tool()`. Causa: los rangos `^` resolvieron `@modelcontextprotocol/sdk` a
1.29.0 (declarado `^1.12.0`), cuya firma `ZodRawShapeCompat` no acepta los
`ZodDefault` que produce zod 3.25.76 (declarado `^3.23.8`). El typecheck además
tarda minutos por la recursión de tipos. Arreglarlo pasa por fijar las dos
versiones a un par compatible, no por castear en `index.ts`, donde ya hay un
`as any` tapando parte del problema.

## Arquitectura

Cinco módulos, cada uno con una responsabilidad, y las dependencias van en una
dirección: `index` → `tools` → `gmail-client` → `auth` → `config`.

**`config.ts`** carga y valida `config.json` más las variables de `.env`, y exporta
un `CONFIG` congelado. Falla en el arranque con un mensaje accionable si falta el
archivo o está mal formado, en vez de dejar que reviente más adelante.
`accountByKey()` resuelve una cuenta por nombre o por email, indistintamente: es
lo que permite que las herramientas acepten `"personal"` o
`"yo@gmail.com"` sin distinguir.

**`auth.ts`** es `OAuth2ClientManager`, que cachea un `OAuth2Client` por cuenta en
memoria y persiste un refresh token por cuenta en un archivo dentro de
`GMAIL_TOKEN_PATH`. Para el alta de cuentas levanta un servidor HTTP efímero en el
puerto del `redirectUri` y abre el navegador, que es el flujo de `npm run setup`.

**`gmail-client.ts`** es la capa que habla con `googleapis` y la que hace el
trabajo de verdad: normaliza los mensajes de Gmail al tipo `Email`, resuelve o crea
labels por nombre, y agrupa todas las llamadas tras un `RateLimiter` con
concurrencia limitada por `rateLimiting.maxRequestsPerSecond`. **Toda llamada a la
API de Gmail tiene que pasar por `this.call()`**, o se salta el límite y Google
empieza a devolver 429.

**`tools.ts`** declara el array `TOOLS`. Cada entrada es nombre, descripción,
esquema Zod de entrada y handler. Los helpers `ok()` y `fail()` normalizan el
formato de respuesta MCP, y `accountField` es el campo de cuenta compartido. Añadir
una herramienta es añadir un elemento a este array, nada más.

**`index.ts`** instancia el `McpServer`, recorre `TOOLS` para registrarlas y
conecta el `StdioServerTransport`. Es deliberadamente tonto.

### Herramientas expuestas

`list_inbox`, `read_email`, `search_emails`, `send_email`, `draft_response`,
`apply_labels`, `move_to_folder`, `delete_emails`, `auto_archive`,
`summarize_daily`.

### stdout es el canal MCP

El transporte es stdio, así que **todo log va a `stderr`** (`console.error`).
Un `console.log` en el camino del servidor corrompe el protocolo y el cliente MCP
deja de entender las respuestas. `console.log` solo es aceptable en `setup.ts`,
que es un CLI aparte y no habla MCP.

## Configuración

`config.json` (no versionado, plantilla en `config.json.example`) define las
cuentas, el rate limiting y el auto archivado. Las rutas y el redirect URI vienen
de `.env` (plantilla en `.env.example`):

| Variable | Para qué |
|---|---|
| `GMAIL_CREDENTIALS_PATH` | Cliente OAuth2 de Google Cloud, tipo "Desktop app" |
| `GMAIL_TOKEN_PATH` | Directorio de refresh tokens, uno por cuenta |
| `GMAIL_OAUTH_REDIRECT_URI` | Callback loopback del setup, debe estar autorizado en el cliente OAuth |
| `GMAIL_MCP_CONFIG_PATH` | Ubicación alternativa de `config.json` |

`config.json`, `credentials.json`, `tokens/` y `.env` están en `.gitignore`.
Nunca los versiones.

## Restricciones

- **Scopes:** el server pide `gmail.modify` y `gmail.readonly`. `deleteEmail()` con
  `permanent = true` llama a `messages.delete`, que exige el scope
  `https://mail.google.com/` y por tanto falla con los scopes actuales. O se añade
  ese scope (y se reautentican todas las cuentas), o el borrado permanente se
  quita. No lo des por funcionando.
- Toda llamada a la API de Gmail pasa por el `RateLimiter` de `gmail-client.ts`.
- Nada de logs por `stdout` en el camino del servidor.
- Añadir una herramienta es añadir una entrada a `TOOLS`, no tocar `index.ts`.
- Los cambios de configuración se reflejan en `config.json.example` y `.env.example`.

## Git workflow

This repo has no `dev` or `stg` branch: `main` is the only long-lived branch and
every change reaches it through a PR. Claude may commit, push and open pull
requests here, but only through this flow, with one branch and one PR per task:

1. `git fetch`, then create the task branch from an up-to-date `main`, named
   `<type>/<short-kebab-description>` (types: `feature`, `fix`, `chore`,
   `refactor`, `docs`, `test`, `security`).
2. Commit with a Conventional Commits message in English,
   `<type>(<scope>): <imperative summary>`, always with a scope. Run the build
   first (`npm run build`); never commit red.
3. Push only the task branch and open the PR with base `main`.
4. Never push to or merge into `main`, and never merge a PR unless the user
   says so explicitly.
