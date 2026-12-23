# Changelog

All notable changes to LiteChat are documented here.

## [0.5.3] - 2026-12-23

### Added

- **Search filters & inline operators:** added a **Search filters** popover in the sidebar synced two-way with inline query operators (`folder:`, `has:file` / `has:image` / `has:attachment`, `from:user` / `from:assistant`, `in:title`, `is:starred`), supporting both combined and filter-only queries (e.g., `has:file`, `folder:Work`).
- **In-chat search match navigator:** opening a search hit displays a floating match toolbar (`1 / N`) to step through every matching message in the conversation via buttons or keyboard shortcuts (`F3` / `Shift+F3`, `⌘G` / `Ctrl+G`, `Esc` to dismiss), paired with per-chat match count badges (`N matches`) and a result counter in the sidebar.
- **Attachment filename & folder search:** the search index now covers attachment filenames (shown with highlighted attachment badges on results) and nested folder breadcrumb paths.

### Changed

- **Broader chat search recall & ranking:** added `camelCase` / `PascalCase` sub-token splitting (`highlight` → `searchHighlight`), safe English verb/adjective inflections (`bake` ↔ `baking`, `migrate` ↔ `migrated`), and length-gated compound-suffix matching (`burger` → `cheeseburger`), grouping broad compound matches under a **Related matches** divider while keeping quoted phrases strictly exact.
- **Search UX polish:** keyboard arrow navigation (`↑` / `↓`) keeps the selected result scrolled into view, empty states display contextual hints, and in-chat match highlights remain active until search is cleared or the match navigator is dismissed.
- **Dependencies:** updated `vite` from `8.3.5` to `8.4.5`.

### Fixed

- **Stale user-message highlights on chat switch:** moved user-message search highlighting from imperative DOM text-node mutation to declarative Svelte rendering and scoped thread item keys per conversation ID so clearing search and switching chats never leaves stale highlighted prompt text behind.

## [0.5.2] - 2026-12-22

### Changed

- Standardized Response Tailoring terminology across documentation, tests, and code to **Response Tailor** / **response tailoring**.

### Fixed

- Intermediate assistant tool-call steps (e.g., pre-search text emitted alongside `web_search` or `calculator` calls) no longer render **Copy response** or **Tailor response** buttons, and `POST /api/chat/tailor` now rejects tool-call turns so only final assistant responses can be copied or tailored.
- Whitespace-only assistant tool-call rounds now merge cleanly into the surrounding thinking/tool block instead of splitting into an empty message.

## [0.5.1] - 2026-12-22

### Added

- **Multi-select & daisy-chained Response Tailor:** replaced the two-step category menu with a flat Response Tailor popover where you can combine multiple presets at once (`Condense + Humanize`) and daisy-chain refinements across tailored versions (`Condense + Humanize → Custom`) with `⌘↵` / `Ctrl+↵`. **Length** (Condense, Expand, TL;DR), **Format** (Paragraph, Bullet, Table, Action Items), and **Tone** (Professional, Casual) act as mutually exclusive axes with automatic conflict swapping, while **Style** (Humanize, ELI5) and **Custom** tailors stack freely. Active tailors inherit cleanly, individual presets or custom instructions can be removed (reverting to Original if all are cleared), **Reset** starts fresh from Original, and custom tailors in **Settings → Tailors** can optionally specify a replaced category.
- **Thinking block soft-follow, Latest chip & status verbs:** the *Thinking* box now soft-follows the live reasoning stream and shows a floating **Latest** chip when scrolled up (both while streaming and on long finished blocks). Closing *Thinking* mid-stream keeps it collapsed across tokens and tool rounds, displaying a state-reactive spinner and playful verb next to *Assistant* (200 unique verbs across 10 selectable themes, configurable in **Settings → Visual**).
- **Automatic background model refresh:** LiteChat now silently refreshes the active server's live `/models` list on startup, storage folder switch, and when activating an existing server in **Manage servers** via `POST /api/servers/refresh`, updating models, context windows, and vision metadata without clobbering observed vision outcomes, stored API keys, or cached models when offline.
- **Hover tooltips across message controls:** added sleek delayed CSS tooltips (`data-tip`) for token/speed/time stats, **Copy prompt** / **Copy response** / **Copy code** (with instant `"Copied!"` feedback), **Tailor response**, and **Remove tailored version**.

### Changed

- **Upgraded chat search engine:** replaced basic substring scanning with a live-updated in-memory inverted index and 4-stage BM25 ranking pipeline supporting quoted phrases (`"dark mode"`), word-boundary and live prefix matching, compound join / hyphenated split (`svelte kit` ↔ `sveltekit`), code/symbol tokens (`c++`, `$state`, `foo(bar)`), Unicode diacritic/smart-quote folding, Damerau-Levenshtein typo rescue (labeled *Closest matches*), stopword relaxation for longer queries, and instant `Enter`-to-open. Jumping to a message hit now targets the first matched phrase or densest word cluster.
- **Tailor prompt fidelity:** chained rewrites always pass `<original_response>` as the factual authority alongside `<current_version>` so facts, links, and code blocks aren't lost across multi-step refinements.
- **Live streaming phases:** the blinking output caret now hides when the model pauses output to think again after tool calls, and multi-round reasoning inserts clean paragraph breaks.

### Fixed

- Eliminated false *"This chat was updated on disk"* banners triggered by LiteChat's own background auto-titling, attachment uploads/deletes, or stopped-stream saves.
- Fixed the sync banner's **Reload** button so clicking it actually reloads the currently open conversation from disk.
- Remapped `parentVersion` indices when deleting an earlier tailored version so remaining version lineages stay consistent.
- Clicking **Thinking** to collapse it while streaming no longer snaps back open on the next reasoning token.

## [0.5.0] - 2026-12-08

### Added

- **Response tailoring:** rewrite any assistant reply in place from the pencil-in-square button on the stats row. Opens a compact, horizontally blooming pill menu grouped into **Length** (Condense, Expand, TL;DR, ELI5), **Format** (Paragraph, Bullet, Table, Action Items), **Tone** (Humanize, Professional, Casual), and **Custom** (one-off instructions or saved presets managed in **Settings → Tailors**). Modified replies show a unified accent-tinted pill with version switching (`‹ 1/N ›`), original preservation, chaining, and version removal, while keeping your scroll position anchored under the cursor.
- **Nested folders:** organize chats into alphabetically sorted folders up to 5 levels deep with drag-and-drop, inline rename for folders and chats, non-destructive folder deletion (chats and subfolders move up a level), and unified `⋯` / right-click menus across the sidebar and search results.
- **Pinned & starred conversations:** pin chats to a Pinned section at the top of the sidebar (with folder breadcrumbs), star chats with accent-colored stars, and filter to starred chats from the sidebar toggle without changing activity ordering.
- **Chat search:** search chat titles and message bodies from the sidebar (`⌘K` / `Ctrl+K`) with ranked snippet previews, starred filtering, keyboard navigation, and jump-to-message word highlighting that stays visible until you scroll away.
- **Clipboard images & files:** paste screenshots, copied images, or Finder/Explorer files straight into the message box (or anywhere outside inputs) without breaking rich-text or spreadsheet paste.
- **Custom data directory (cloud-sync ready):** choose a custom folder (e.g., Google Drive, OneDrive, iCloud Drive) in **Settings → Storage** via the native OS folder picker or path input, with safe copy, move, load-existing, start-fresh, reset, open-in-file-manager, and delete-local-data actions — plus zero-restart hot-reloading, unmounted-drive recovery, and focus-triggered sync refresh.
- **Configurable thread width:** pick **Narrow** (720px), **Fit** (default: 720px prose with tables and code blocks expanding up to 1040px), or **Wide** (1120px) in **Settings → Visual**, responsive to sidebar resizing.
- **Formatted Markdown tables:** GFM tables render in horizontally scrollable, frosted-glass containers with crisp header contrast in both light and dark mode.

### Changed

- **Encrypted local API key storage:** server API keys are now encrypted at rest with AES-256-GCM in machine-local `~/.litechat/secrets.enc` (`0600`) and are never written in plaintext to `config.json`. Existing plaintext keys migrate automatically on first load. Model capability caches also moved to machine-local `~/.litechat/model-cache.json`.
- **Links open in new tabs:** external markdown and HTML links in assistant responses open in a new tab with `rel="noopener noreferrer"`, and dangerous protocols (`javascript:`, `data:`, `vbscript:`) are blocked.
- **UI polish:** Settings now uses a modern 4-tab sliding segmented control (`Servers`, `Visual`, `Tailors`, `Storage`), stats metrics use fixed column widths with tabular numerals so controls don't shift horizontally when flipping versions, the search bar matches the New Chat button geometry, and sidebar section headers stay visible whenever a section has items.

### Fixed

- Partial `PUT /api/config` updates no longer drop existing optional settings (`sidebarWidth`, `composerHeight`, `contextReserve`, `customTailors`, `threadWidth`).
- Dragging conversations or folders inside the sidebar no longer triggers the full-window file-drop overlay.

## [0.4.2] - 2026-11-28

### Added

- A "Latest" chip floats over the bottom of the chat whenever you're scrolled above the newest message: one click glides you back and resumes following. A soft gradient above the composer fade makes the scrolled-past text dissolve out of view.

### Changed

- Streaming now soft-follows: the chat tracks new content only while you sit at the bottom. Scrolling up during the thinking phase or during the reply itself — lets go immediately and the stream keeps typing behind you; scrolling back down resumes the follow. Previously every streamed token yanked you back to the bottom, so you couldn't read anything while the model worked.
- On macOS with Chrome installed, `start.sh` opens LiteChat as a Chrome app window (no tab strip; its own private profile at `~/.litechat/chrome-profile`), which a page may close — so the power button now really closes the window. Without Chrome, the app opens in your default browser as before.

### Fixed

- Stopping the app no longer strands the tab. Browsers forbid a page from closing a tab the user opened, so after the server confirms dead, the page swaps to a clear "LiteChat has stopped — you can close this tab" screen instead of freezing on a dead server.

## [0.4.1] - 2026-11-28

### Changed

- Vision is no longer probed and costs no tokens. The Vision pill lights from the server's `/models` metadata or from the first image turn that succeeds, and unknown models are sent images optimistically. When a model's upstream rejects an image request, the model is remembered as text-only: later image attaches are refused up front with a clear hint (documents are unaffected). Reasoning-effort discovery is unchanged.
- Capability data (model list, context window, vision, reasoning) moved to its own `data/config.model-cache.json`, keeping `config.json` to servers and settings; an app upgrade wipes a stale cache on its own.
- The Servers panel no longer counts models with vision — the composer's pill and the attach-time refusal carry the signal.
- Text attachment cap raised from 150k characters to 2M (~2,000 pages).

### Fixed

- Changing a conversation's model alone no longer re-sorts the sidebar.
- Attachment downloads carry their filename per RFC 6266, so non-ASCII names survive the download.

## [0.4.0] - 2026-10-01

### Added

- Server management: a Servers panel to add, switch between, refresh, and delete multiple model servers. Each tile shows its model count and how many accept images; the active server is highlighted.
- Add-server validates before saving: "Test" runs a live check (fetch `/models` + a per-model vision probe) and shows the result inline without persisting; "Add" only saves once the server answers. Backed by a new `/api/servers/validate` endpoint.
- A first-run "Connect a model server" gate when no server is configured (replaces the old onboarding screen).

### Changed

- Rebranded to the Azure fox: app icon, updater icon, and favicon now use the blue fox mark.
- Vision probing moved into a shared `probe` module reused by the model picker and the server flow.

## [0.3.1] - 2026-10-01

### Added

- The live thinking block auto-scrolls as the model reasons, so a long turn never looks frozen.
- "Vision off" indicator: when a model is confirmed not to accept images, the composer dock shows a dimmed Vision chip, and images already staged get removed (with a red chip explaining why) so no turn can fail on an image the model can't read.
- Reasoning "Off" now actually disables thinking on models that support it: the capability probe also checks the `none` effort, and Off sends `reasoning_effort: "none"` when the model accepts it. On servers without that value, Off falls back to hiding the thinking as before.

### Changed

- The composer's resize grip is always visible (previously it only appeared once the box clipped or was pinned), and tapping anywhere in the message box focuses the input.

### Fixed

- Resizing the composer from the default height no longer jumps: the first drag snapped from 72px to 96px because of stale size constants; growth and collapse are now continuous.

## [0.3.0] - 2026-09-25

### Added

- Stop generating: while a reply is streaming, the send button becomes a stop button — abort it and the partial reply stays and is saved.
- Per-model capability probe: selecting a model checks the server for vision support and accepted reasoning efforts (a tiny test image + one-token completion probes, cached per endpoint).
- Vision chip in the composer dock for models that accept images; it lights up when an image is attached and will ride along with the next message.
- Image lightbox: click a thumbnail in any message for a full-size view.
- Image thumbnails on your message appear immediately while the reply streams.

### Changed

- Images attach to the message that added them: each image is sent once, and old turns with images can now be auto-trimmed.
- Reasoning levels the selected model doesn't accept are dimmed in the picker, and the request is clamped to its accepted set — no more mid-turn 400s from unsupported efforts.
- Composer: the text box now spans the full width with the attach and send/stop buttons on the row below.

### Fixed

- WebP images are converted to PNG before upload so servers that can't decode WebP don't reject the whole message.
- Short user messages no longer wrap to two lines.
- Web search/fetch tools can no longer hang forever (30-second cap) and respond to stop.
- Confirmed non-vision models reject image attachments with a clear chip instead of a server error.

## [0.2.1] - 2026-09-25

### Fixed

- "Update LiteChat.app" no longer starts the server. It now only stops a running server, pulls the latest code, and updates dependencies — launch LiteChat.app separately to start the app.
- The `/favicon.ico` 404 in the browser console: the app now serves a favicon.
- All npm audit vulnerabilities are resolved: `xlsx` (SheetJS) moved to the patched 0.20.3 release from SheetJS's official CDN (npm's copy was stuck at vulnerable 0.18.5), and the `cookie` dependency via `@sveltejs/kit` is pinned to the patched 0.7.x line.
- Dependency installation no longer prints audit/funding reports to the terminal.

## [0.2.0] - 2026-09-25

### Added

- File attachments: pick files with the attach button or drag them anywhere in the app (full-window drop zone). Stored per conversation under `data/conversations/<id>/attachments/`.
- Text extraction from PDF, DOCX, XLSX, PPTX, EPUB, ZIP, code, and plain-text files; extracted text is stuffed into the model's context each turn.
- Images (PNG/JPG/WEBP) are sent to vision models and shown as thumbnails in messages.
- Per-conversation limits (20 MB per file, 8 MB per image, 20 files, 200 MB total) with per-file error chips.
- About dialog: long-press the "LiteChat" logo for the version and links to the GitHub repo, README, changelog, and license.
- Model picker: search filter, a Retry button when the server is unreachable, and online providers/routers (OpenRouter, LiteLLM) — not just local servers.
- Preferences (theme, accent, sidebar width, composer height) are stored with your data folder instead of the browser, with a one-time migration from browser storage — they now survive browser changes and reinstalls.
- MIT license.

### Changed

- Composer: the attach button moved to the left of the message box.
- The message box is resizable: a grip appears when text clips — drag it up to expand; the height is remembered across reloads.
- The sidebar width is remembered across reloads.
- The sidebar only shows chats that have messages: starting a new chat no longer adds a "New chat" row until the first message is sent.
- The version moved out of the Settings menu into the About dialog.
- "Stop server" became "Stop app" and now closes the tab itself.
- The context indicator and auto-trim switch off when the server reports no context size.
- Copy buttons are now icons.

## [0.1.0] - 2026-09-24

### Added

- Initial release: local GPT-like web chat for local LLM servers (llama.cpp, Ninfer, or any OpenAI-compatible endpoint).
- Onboarding flow, model picker, web tools toggle, reasoning levels.
- Light/dark themes with selectable accent colors.
- Conversation sidebar with auto-titled chats and delete.
- Markdown and syntax-highlighted code rendering.
