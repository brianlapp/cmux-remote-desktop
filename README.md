# Cmux Remote Desktop

Mac desktop remote-control UI for a `cmux` instance running on another machine.

It talks to `cmux-relay` over Tailscale, mirrors workspaces/surfaces, sends text and keys back to the selected terminal surface, and provides a widescreen command-center layout inspired by the iPhone Cmux Remote app.

## Requirements

- A Mac running `cmux` and `cmux-relay`.
- This Mac and the remote Mac on the same Tailscale tailnet.
- Node.js 20 or newer.

## Run

```bash
npm install
npm start
```

Configure your relay target:

```bash
cp .env.example .env.local
$EDITOR .env.local
```

Override it when needed:

```bash
CMUX_RELAY_HOST=your-mini.tailnet.ts.net CMUX_RELAY_PORT=4399 npm start
```

Then open:

```text
http://127.0.0.1:43991
```

`./launch.sh` starts the local server and opens an app-style browser window.
The launcher prefers BrowserOS, then falls back to Chrome-compatible browsers.

## Views

- Chat view parses cmux/Codex prompt markers into `You` and `Agent` transcript sections.
- Raw view preserves the terminal text exactly for inspection.
- Manual scroll position is retained in both views while refreshes continue.

## Tests

```bash
npm test
```

The browser layout/scroll tests expect a running viewer:

```bash
npm run test:browser
```

Set `CMUX_VIEWER_URL` if the viewer is not on `http://127.0.0.1:43991`.
