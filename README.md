# LiteChat

A locally hosted, GPT-like web chat for local and OpenAI-compatible LLM servers
([llama.cpp](https://github.com/ggml-org/llama.cpp), [Ninfer](https://github.com/0xNIN/ninfer),
OpenRouter, LiteLLM, or any OpenAI-compatible endpoint). Everything runs on your
own machine — nothing is uploaded anywhere except to the server you configure.
The server streams responses to the browser and runs a small agent loop with
three built-in tools: `web_search`, `web_fetch`, and `calculator`.

## Get started (3 steps)

**1. Prerequisites** (one-time):

- **Node.js 20.19 or newer (22 LTS recommended)**
  - macOS: install [Homebrew](https://brew.sh) if you don't have it, then run `brew install node`
  - Linux: your distro's Node.js 22 package, or [nvm](https://github.com/nvm-sh/nvm)
- **An LLM server** that exposes `POST /v1/chat/completions` (with streaming and
  function calling) and `GET /v1/models`.

**2. Get the code:**

```sh
git clone <repo-url>
cd litechat
```

**3. Launch:**

- **macOS:** double-click the fox icon **`LiteChat.app`** in the folder.
- **Linux:** run `./start.sh` in a terminal.

That's it. The script installs dependencies, starts the app, and opens
[http://localhost:5173](http://localhost:5173) automatically (on macOS with Chrome
installed, it opens in a dedicated Chrome app window). A terminal window stays
open showing the server — close it or use the in-app power button to stop the app.

### First launch

LiteChat guides you through adding a server: enter your server's base URL
(e.g. `http://localhost:8080/v1`), optionally an API key, test the connection to
discover models, and save. You can add and switch between multiple servers at any
time from **Settings → Servers → Manage servers**.

## Updating

When a new version is pushed to the repo:

- **macOS:** double-click **`Update LiteChat.app`**
- **Linux:** `./update.sh`

The script stops any running server, pulls the latest code, and updates
dependencies. Launch `LiteChat.app` (or `./start.sh`) afterward. Your
conversations and settings are **never touched**.

## Your data

LiteChat splits your data into a **data folder** (syncable across machines) and
**machine-local state** (never synced):

**Data folder** (default `data/` next to the code, ignored by git; configurable
to any local or cloud-synced folder such as Google Drive, OneDrive, or iCloud
Drive in **Settings → Storage**):

- `config.json` — server URLs, theme, accent, thread width, layout sizes, and custom tailors (no API keys)
- `folders.json` — nested folder hierarchy and collapse state
- `conversations/` — one JSON file per conversation
- `conversations/<id>/attachments/` — attached files (raw bytes + extracted text caches)

**Machine-local folder (`~/.litechat/`):**

- `secrets.enc` & `.key` — server API keys encrypted at rest with AES-256-GCM (`0600`)
- `storage.json` — pointer to your custom data folder (when configured)
- `model-cache.json` — re-derivable per-server model lists, context windows, and capabilities
- `chrome-profile/` — dedicated macOS Chrome app-window profile

You can clear all chats, folders, and attachments from **Settings → Storage → Delete local storage…**
(keeping server settings intact), or click the folder path to open it directly in
Finder / Explorer.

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

## Security notes

- Single-user app — there is no login. It relies on the server binding to
  **localhost only**, so other devices on your network can't reach it.
- Server API keys are encrypted locally with AES-256-GCM in `~/.litechat/secrets.enc`
  (owner-only `0600` permissions on POSIX), are never written in plaintext to
  `config.json`, and are never exposed to the browser. Existing plaintext keys
  migrate automatically on first load.
- External links in assistant responses open in a new tab with `rel="noopener noreferrer"`;
  dangerous URL protocols (`javascript:`, `data:`, `vbscript:`) are blocked.
- The `web_fetch` tool blocks localhost/private-IP URLs so fetched web content
  can't be used to probe your local network.
- Keep your data folder private if you care about your chat history.

## Usage

- **Models & tools:** pick a model with the chip above the composer (each
  conversation remembers its own model). Toggle **Web** (`web_search`/`web_fetch`;
  `calculator` is always on) and **Reasoning** (`Off`, `Low`, `Medium`, `High`,
  `Ultra` / wire `xhigh`). The **Vision** pill lights up when an image is staged
  on a vision-capable model.
- **Streaming & soft-follow:** tokens stream live with collapsible *Thinking*
  blocks. Scrolling up stops auto-follow so you can read freely; click the
  floating **Latest** chip to glide back down. Press Stop mid-stream to keep
  the partial reply.
- **Attachments & clipboard paste:** attach documents (PDF, DOCX, XLSX, PPTX,
  EPUB, ZIP, code, plain text) and images (PNG, JPG, WebP) via the paperclip
  button, drag-and-drop anywhere in the window, or paste directly from the
  clipboard (`⌘V` / `Ctrl+V`).
- **Response tailoring:** click the pencil-in-square button under any assistant
  response to rewrite it in place with 11 built-in presets (**Length**: Condense,
  Expand, TL;DR, ELI5; **Format**: Paragraph, Bullet, Table, Action Items;
  **Tone**: Humanize, Professional, Casual), a one-off instruction, or your own
  saved custom tailors. Flip between versions (`‹ 1/N ›`) or delete tailored
  versions while keeping the Original intact.
- **Folders, pinning & starring:** organize chats into up to 5 levels of nested
  folders via drag-and-drop or the `⋯` / right-click menu. Pin important chats to
  the top of the sidebar, star chats, and filter to starred chats with the `★`
  toggle.
- **Chat search:** press `⌘K` / `Ctrl+K` (or click the sidebar search box) to
  search titles and messages. Clicking a message hit jumps straight to the
  matched word and keeps it highlighted until you scroll away. Right-click or
  use `⋯` on search results to organize chats directly from search.
- **Markdown & tables:** assistant replies render GFM markdown, syntax-highlighted
  code blocks with copy buttons, and formatted frosted-glass tables.
- **Theme & About:** toggle light/dark mode from the moon/sun icon at the bottom
  of the sidebar; long-press the **LiteChat** logo for the About dialog.

### Settings

Click the gear icon at the bottom of the sidebar to open **Settings**:

- **Servers:** open the multi-server manager (`Add`, `Test`, `Refresh`, switch
  active server, delete) and configure the universal **Context reserve** (% of
  context window kept free for output, default 11%).
- **Visual:** pick the **Thread width** (**Narrow** 720px, **Fit** default
  720px prose / 1040px tables & code, or **Wide** 1120px) and choose an accent
  color from the 30-color palette.
- **Tailors:** create, edit, and delete reusable custom response-tailoring
  presets, and inspect the 11 built-in presets.
- **Storage:** inspect and open your active data folder, switch to a custom
  local or cloud-synced directory (`Copy`, `Move`, `Load existing`, `Start fresh`,
  or `Reset to default`), or clear local chats and folders.

## Tests

```sh
npm test              # unit tests (Vitest — no LLM required)
npm run check         # svelte-check & TypeScript
npx playwright test   # end-to-end tests against a local mock server
```
