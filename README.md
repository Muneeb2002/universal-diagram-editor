# GLSP Universal Editor (Ecore)

A client–server diagram editor built on Eclipse GLSP for Ecore metamodels and instance models. It includes a standalone web client and a Node.js server.

## Project structure

```
glsp-client-server-editor/
├── glsp-client/                        # GLSP client and app
│   ├── packages/                       # Core client framework
│   └── universal-editor-standalone/    # Standalone web app
├── glsp-server/                        # GLSP server
│   ├── packages/                       # Core server framework
│   ├── universal-editor-server/        # Development server (TypeScript)
│   └── universal-editor-server-bundled/# Bundled server (deploy)
└── README.md
```

## Architecture

- **Client** (`glsp-client/`): Browser app (TypeScript, Sprotty, Webpack). Renders Ecore diagrams, toolbar, sidebar, shape mapping dialog, instance management.
- **Server** (`glsp-server/`): Node.js GLSP server (TypeScript). Handles metamodel/instance model, diagram state, and persistence.

```
┌─────────────────────┐     WebSocket      ┌─────────────────────┐
│   Browser client    │ ◄────────────────► │   Node.js server    │
│   (port 3000 etc.)  │                    │   (port 8081)       │
└─────────────────────┘                    └─────────────────────┘
```

## Quick start

### Prerequisites

- **Node.js** ≥ 20  
- **Yarn** ≥ 1.7.0  

### 1. Build

```bash
# Client
cd glsp-client
yarn install
yarn build
cd universal-editor-standalone
yarn install
yarn build

# Server
cd ../../glsp-server
yarn install
yarn build

cd universal-editor-server
yarn build
```

### 2. Start the server

```bash
# Changed: the build steps above leave the terminal in glsp-server/universal-editor-server.
yarn start:websocket
```

Server listens on **ws://localhost:8081** (WebSocket).

### 3. Run the client

After building the client, open the app in a browser:

- **Option A:** Open **`glsp-client/universal-editor-standalone/app/index.html`** in your browser (double‑click or File → Open).
- **Option B:** Serve the app over HTTP, then open the URL (e.g. for CORS or local dev):
  ```bash
  # Changed: serve the standalone root so both the app bundle and sibling css directory are available.
  npx serve glsp-client/universal-editor-standalone -p 3000
  ```
  Then open **http://localhost:3000/app/** in a browser.

## Docker deployment

With Docker and Docker Compose installed, run this from the repository root.

```sh
docker compose up -d --build --wait
```

Open [http://localhost:3000/app/](http://localhost:3000/app/). The web container serves the editor and proxies its `/ecore` WebSocket to the GLSP container. The browser uses the page's host and port, so the same images work behind HTTPS without a rebuild.

The Compose stack listens on loopback by default. To put the editor on a website, route the site's HTTPS reverse proxy to `127.0.0.1:3000` and forward WebSocket upgrades along with HTTP traffic. For a path such as `/editor/`, link to `/editor/app/` and strip `/editor` when proxying requests. Apply the website's access controls to both the page and its WebSocket endpoint. The GLSP server accepts model saves from connected editor sessions and has no built-in sign-in.

The `models` Docker volume starts with the repository samples and keeps server-side saves when containers are replaced. Set `EDITOR_PORT` in a local `.env` file if port 3000 is already in use.

```sh
docker compose logs -f
docker compose down
```

To publish the images, set `WEB_IMAGE` and `GLSP_IMAGE` in `.env` to your registry image names, including a version tag. Sign in to the registry and run the following commands.

```sh
docker compose build
docker compose push
```

On the deployment host, use the same `compose.yaml` and image names.

```sh
docker compose pull
docker compose up -d --no-build --wait
```

## Development

Run the complete development environment from the repository root:

```powershell
.\dev.cmd
```

The script installs missing dependencies, watches all client and server TypeScript projects, rebuilds the browser bundle, restarts the WebSocket server when its compiled code changes, and serves the client at **http://localhost:3000/app/**. Press **Ctrl+C** in that terminal to stop every process. Refresh the browser after client changes.

Optional ports can be supplied directly:

```powershell
.\dev.cmd -ClientPort 3001 -ServerPort 8082
```

Dependency installation is skipped automatically when `node_modules` exists. To force the launcher to skip installation checks:

```powershell
.\dev.cmd -SkipInstall
```

## Ports

| Role              | Default        |
|-------------------|----------------|
| Client (if served)| http://localhost:3000 |
| Server WebSocket  | ws://localhost:8081  |
| Server HTTP       | http://localhost:5007 (if used) |

## Features

- **Ecore metamodel editing**: Load/save Ecore JSON, create/edit/delete EClasses, EEnums, attributes, references, inheritance.
- **Instance mode**: Create and edit instance models from a loaded metamodel.
- **Shape mapping**: Map classes/enums to visual shapes (rectangle, circle, arrow, line, custom SVG) and persist mappings.
- **Graphical model editor**: Define custom shapes (rectangle, circle, line, arrow, custom SVG, combined shapes) for mapping.
- **Layout**: Diagram layout and manual positioning with persisted positions.

## Configuration

- **Client**: Webpack and TypeScript in `glsp-client/universal-editor-standalone`. Server URL is configured for the build (e.g. Webpack DefinePlugin).
- **Server**: Port and WebSocket/HTTP in `glsp-server/universal-editor-server-bundled` (e.g. `--port 8081`, `-w` for WebSocket).

## Troubleshooting

**Port in use**

```bash
lsof -i :3000
lsof -i :8081
# kill -9 <PID> if needed
```

**Clean rebuild**

```bash
yarn clean
rm -rf node_modules
yarn install
yarn build
```

**Connection issues**

- Ensure the server is running and the client is built with the correct server host/port.
- In the browser, check the WebSocket connection (e.g. DevTools → Network → WS).

## Documentation

- [Client](glsp-client/README.md) – Client framework and universal-editor-standalone
- [Server](glsp-server/README.md) – Server framework and universal-editor-server
- [Eclipse GLSP](https://www.eclipse.org/glsp/)
- [Sprotty](https://github.com/eclipse/sprotty)

## License

Based on Eclipse GLSP; see project and Eclipse GLSP licensing terms.
