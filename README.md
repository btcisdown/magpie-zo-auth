# magpie-zo-auth

Magpie/OpenCode provider plugin for Zo Computer's documented API.

## Install from GitHub

```powershell
magpie plugin add github:btcisdown/magpie-zo-auth#v0.1.0
magpie plugin login zo
```

## Sign in

1. Open Zo Computer.
2. Go to **Settings → Advanced**.
3. Create an API access token.
4. Copy the `zo_sk_...` token immediately.
5. Paste it into Magpie's **Zo API key** prompt.

The key is stored in Magpie's plugin auth store. It is never bundled with the plugin, read from browser cookies, or copied from Zo desktop files.

## What it supports

- Dynamic model discovery through `GET https://api.zo.computer/models/available`.
- Free and subscriber model labels from Zo's catalog.
- Text requests through `POST https://api.zo.computer/zo/ask`.
- Zo's documented `FrontendModelResponse` / `End` SSE stream.
- OpenAI-compatible chat responses for Magpie and OpenCode.
- Historical tool-call and tool-result messages flattened into text context. Zo itself remains text-only through this adapter.
- Explicit failures for image input, unsupported content, invalid keys, and incomplete streams.

The adapter sends `memory_mode: "off"` so Zo workspace memory is not silently injected into an OpenCode conversation that already contains its own history.

## Checks

```powershell
node --check index.mjs
node test.mjs
npm pack --dry-run
```

Zo API documentation: https://old.zo.computer/guide/api
