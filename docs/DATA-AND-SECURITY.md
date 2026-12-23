# Data & Security

[← Back to README](../README.md)

## Your data

LiteChat splits your data into a **data folder** (syncable across machines) and
**machine-local state** (never synced):

**Data folder** (default `data/` next to the code, ignored by git; configurable
to any local or cloud-synced folder such as Google Drive, OneDrive, or iCloud
Drive in **Settings → Storage**):

- `config.json` — server URLs, theme, accent, thread width, layout sizes, custom tailors, and thinking status themes (no API keys)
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
