<div align="center">

<img src="docs/assets/logo.svg" height="120" alt="LiteChat logo">

# LiteChat

**Your models. Your machine. A chat UI that stays out of the way.**

<!-- Keep the version badge in sync with package.json on release -->

[![Version](https://img.shields.io/badge/version-0.5.2-007fff)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f)](LICENSE)
![Svelte 5](https://img.shields.io/badge/Svelte-5-ff3e00?logo=svelte&logoColor=white)
![Node ≥20.19](https://img.shields.io/badge/Node-%E2%89%A520.19-339933?logo=nodedotjs&logoColor=white)
![Platform: macOS | Linux](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-555555)

A locally hosted, GPT-style web chat for local and OpenAI-compatible LLM servers — built for speed, privacy, and zero clutter.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.webp">
  <img alt="Dropping a PDF into LiteChat and streaming a structured answer with collapsible thinking" src="docs/assets/hero-light.webp" width="100%">
</picture>

</div>

---

## Why LiteChat

### Private and local-first
Everything runs on your own machine — no accounts, no telemetry, and nothing uploaded anywhere except to the LLM server you configure. Conversations live as plain JSON files on disk, and server API keys are encrypted locally at rest with AES-256-GCM.

### Any OpenAI-compatible server
Connect to [llama.cpp](https://github.com/ggml-org/llama.cpp), [Ninfer](https://github.com/0xNIN/ninfer), [Basalt](https://github.com/jesdga95/basalt), [Strata](https://github.com/Niko1221/Strata), [OpenRouter](https://openrouter.ai), [OrcaRouter](https://www.orcarouter.ai), [LiteLLM](https://github.com/BerriAI/litellm), or any OpenAI-compatible endpoint. Save multiple servers, validate connections before saving, and switch between local and cloud models in a click.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/servers-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/servers-light.webp">
  <img alt="LiteChat multi-server manager with Home llama.cpp, OpenRouter, and Office LiteLLM" src="docs/assets/servers-light.webp" width="100%">
</picture>

### Attachments and vision
Drop, pick, or paste (`⌘V` / `Ctrl+V`) PDFs, Word/Excel/PowerPoint docs, EPUBs, ZIPs, code, and images straight into the composer. Vision-capable models inspect charts, screenshots, and photos inline — no plugins or separate pipelines required.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/vision-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/vision-light.webp">
  <img alt="Analyzing a pasted chart image inline with a vision model" src="docs/assets/vision-light.webp" width="100%">
</picture>

### Response Tailoring
Need an answer shorter, punchier, or turned into bullets without re-prompting from scratch? Open the **Response Tailor** under any reply to stack presets (`Condense + Bullet`, `Humanize`, `ELI5`, `Table`, or your own saved tailors), daisy-chain refinements, and flip between versions (`‹ 1/N ›`) while keeping the original intact.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tailor-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/tailor-light.webp">
  <img alt="Response Tailor popover with Condense + Bullet active and the 2/2 version switcher" src="docs/assets/tailor-light.webp" width="100%">
</picture>

### One-click launch and updates
No Docker compose files or background daemons to babysit. Double-click the fox app on macOS — or run a single script on Linux — to launch or update LiteChat without ever touching your chats.

<table>
  <tr>
    <td align="center" width="124">
      <img src="docs/assets/app-icon.png" width="76" alt="LiteChat macOS app icon"><br>
      <sub><b>LiteChat.app</b></sub>
    </td>
    <td>
      <b>macOS:</b> double-click <code>LiteChat.app</code> to launch (opens in a dedicated Chrome app window) and <code>Update LiteChat.app</code> to pull new versions.<br><br>
      <b>Linux:</b>
      <pre><code>./start.sh    # install deps, launch, and open the browser
./update.sh   # stop server, pull latest, and update deps</code></pre>
    </td>
  </tr>
</table>

### Sync through your own cloud folder
Take your chat history across computers without creating an account. Point **Settings → Storage** at an iCloud Drive, Google Drive, or OneDrive folder — conversations, nested folders, and preferences sync automatically while encrypted API keys stay strictly on each machine.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/storage-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/storage-light.webp">
  <img alt="Settings Storage tab configured with an iCloud Drive sync folder" src="docs/assets/storage-light.webp" width="100%">
</picture>

---

## Get started (3 steps)

**1. Prerequisites** (one-time):

- **Node.js 20.19 or newer (22 LTS recommended)**
  - macOS: install [Homebrew](https://brew.sh) if you don't have it, then run `brew install node`
  - Linux: your distro's Node.js 22 package, or [nvm](https://github.com/nvm-sh/nvm)
- **An LLM server** that exposes `POST /v1/chat/completions` (with streaming and
  function calling) and `GET /v1/models`.

**2. Get the code:**

```sh
git clone https://github.com/markrad180/litechat.git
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

---

## Learn more

- **[Usage & Settings](docs/USAGE.md)** — models, built-in `web_search` / `web_fetch` / `calculator` tools, collapsible *Thinking* view, Response Tailor, nested folders, `⌘K` chat search, and all settings tabs
- **[Data & Security](docs/DATA-AND-SECURITY.md)** — syncable data folder vs. machine-local `~/.litechat/`, AES-256-GCM API key encryption, and localhost security model
- **[Development & Manual Setup](docs/DEVELOPMENT.md)** — running manually, production builds, Windows (Git Bash), unit & Playwright tests, and regenerating README visuals
- **[Changelog](CHANGELOG.md)** — release history

## License

[MIT](LICENSE)
