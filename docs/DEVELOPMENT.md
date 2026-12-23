# Development & Manual Setup

[← Back to README](../README.md)

## Technical / manual setup

If you'd rather run it by hand:

```sh
npm install
npm run dev        # http://localhost:5173
```

Production build (binds localhost explicitly — the default `node build`
listens on all network interfaces, which you don't want for this app):

```sh
npm run build
HOST=127.0.0.1 node build   # http://localhost:3000
```

Windows: use Git Bash and the manual steps above.

## Tests

```sh
npm test              # unit tests (Vitest — no LLM required)
npm run check         # svelte-check & TypeScript
npx playwright test   # end-to-end tests against a local mock server
```

## Regenerating README visuals

The screenshots and hero animation in `docs/assets/` are captured against a
local scripted mock server using a scratch data folder under `data/` (never
touching your real conversations or server config). Requires `cwebp` and
`img2webp` (`brew install webp` on macOS):

```sh
npm run readme:shots
```
