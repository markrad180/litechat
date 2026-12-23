# Usage & Settings

[← Back to README](../README.md)

## Usage

- **Models & tools:** pick a model with the chip above the composer (each
  conversation remembers its own model). Toggle **Web** (`web_search`/`web_fetch`;
  `calculator` is always on) and **Reasoning** (`Off`, `Low`, `Medium`, `High`,
  `Ultra` / wire `xhigh`). The **Vision** pill lights up when an image is staged
  on a vision-capable model.
- **Streaming & soft-follow:** tokens stream live with collapsible *Thinking*
  blocks that have their own soft-follow and **Latest** chip. Collapsing
  *Thinking* mid-stream keeps it closed and shows a playful rotating status
  verb next to *Assistant* while the model reasons. Scrolling up in the chat
  stops auto-follow so you can read freely; click the floating **Latest** chip
  to glide back down. Press Stop mid-stream to keep the partial reply.
- **Attachments & clipboard paste:** attach documents (PDF, DOCX, XLSX, PPTX,
  EPUB, ZIP, code, plain text) and images (PNG, JPG, WebP) via the paperclip
  button, drag-and-drop anywhere in the window, or paste directly from the
  clipboard (`⌘V` / `Ctrl+V`).
- **Response tailoring:** click the pencil-in-square button under any assistant
  response to open the **Response Tailor** and rewrite it in place with 11 built-in
  presets (**Length**: Condense, Expand, TL;DR; **Format**: Paragraph, Bullet,
  Table, Action Items; **Tone**: Professional, Casual; **Style**: Humanize,
  ELI5), a one-off instruction, or your own saved custom tailors. Combine
  multiple presets at once (`Condense + Humanize`), daisy-chain refinements
  across versions (`Condense + Humanize → Custom`), swap conflicting axes
  automatically, reset to Original, flip between versions (`‹ 1/N ›`), or
  delete tailored versions while keeping the Original intact.
- **Folders, pinning & starring:** organize chats into up to 5 levels of nested
  folders via drag-and-drop or the `⋯` / right-click menu. Pin important chats to
  the top of the sidebar, star chats, and filter to starred chats with the `★`
  toggle.
- **Chat search:** press `⌘K` / `Ctrl+K` (or click the sidebar search box) to
  search titles, messages, attachment filenames, and folder names with ranked
  snippets, quoted phrases (`"..."`), prefix type-ahead, code/symbol &
  camelCase matching, light verb/adjective inflections, compound-suffix recall
  (*Related matches*), and typo-tolerant fallback (*Closest matches*). Use the
  **Search filters** popover or type inline operators (`folder:`, `has:file` /
  `has:image` / `has:attachment`, `from:user` / `from:assistant`, `in:title`,
  `is:starred`) to narrow results — including filter-only queries. Press `Enter`
  or click a hit to jump to the matched phrase or densest word cluster and step
  through every matching message in the chat with the floating match navigator
  (`1 / N`, `F3` / `Shift+F3` or `⌘G` / `Ctrl+G`, `Esc` to dismiss). Right-click
  or use `⋯` on search results to organize chats directly from search.
- **Markdown & tables:** assistant replies render GFM markdown, syntax-highlighted
  code blocks with copy buttons, and formatted frosted-glass tables.
- **Theme & About:** toggle light/dark mode from the moon/sun icon at the bottom
  of the sidebar; long-press the **LiteChat** logo for the About dialog.

## Settings

Click the gear icon at the bottom of the sidebar to open **Settings**:

- **Servers:** open the multi-server manager (`Add`, `Test`, `Refresh`, switch
  active server, delete) and configure the universal **Context reserve** (% of
  context window kept free for output, default 11%). Active servers also
  refresh their live model list automatically in the background on startup and
  server switch.
- **Visual:** pick the **Thread width** (**Narrow** 720px, **Fit** default
  720px prose / 1040px tables & code, or **Wide** 1120px), choose an accent
  color from the 30-color palette, and enable/disable any of the 10 **Thinking
  status themes** (200 verbs).
- **Tailors:** create, edit, and delete reusable custom response-tailoring
  presets (with optional category replacement for **Length**, **Format**, or
  **Tone**), and inspect the 11 built-in presets.
- **Storage:** inspect and open your active data folder, switch to a custom
  local or cloud-synced directory (`Copy`, `Move`, `Load existing`, `Start fresh`,
  or `Reset to default`), or clear local chats and folders.
