# magpie-zo-auth

Magpie/OpenCode provider plugin for current Zo Computer / Zo Cloud model access.

## Install from GitHub

```powershell
magpie plugin add github:btcisdown/magpie-zo-auth#v0.3.0
magpie plugin login zo
```

## Sign in

This version uses Zo's current OAuth device flow. It does not require a `zo_sk_...` API key from the legacy Settings → Advanced page.

1. Run `magpie plugin login zo`.
2. Open the Zo approval page that Magpie launches.
3. Confirm the displayed device code.
4. Magpie stores the Zo refresh token locally and refreshes five-minute Zo Cloud access tokens as needed.

The sign-in selects the first workspace returned by Zo. The current workspace ID is kept with the account so model discovery and requests use the same workspace.

## What it supports

- OAuth 2.1 device authorization with Zo Cloud refreshable credentials.
- Workspace discovery through `GET /zo-system-api/v1/session`.
- Model discovery through `zo.model.list`.
- Text generation through `zo.model.generate_text`.
- Free-model labels from zero-priced model entries.
- Credit-balance usage reporting when the account has billing-read permission.
- OpenAI-compatible chat responses for Magpie and OpenCode.
- Emulated OpenAI tool calling for Zo's text-only `generate_text` action. OpenAI `tools` are rendered into the instructions and assistant `tool_calls` / `tool` results are preserved as tagged history. Tool calls emitted by the model are converted back into OpenAI `tool_calls` (JSON and streaming) so OpenCode/Magpie can execute them locally on the PC.
- Explicit failures for image input, unsupported content, background runs, invalid workspaces, and incomplete model results.
- Zo workspace credit exhaustion (HTTP 409) is reported as a terminal 402 `Zo workspace credit unavailable` error.

Zo's current API uses `https://api.zo.computer/zo-system-api/v1/invoke`; the old `/zo/ask` and `zo_sk_...` API-key flow is retained in older documentation but is not the path this plugin uses.

## Tool calling

`zo.model.generate_text` does not accept native tool definitions, so the adapter keeps tool definitions, tool-call history, and tool results as text using `<tool_call>` and `<tool_response>` blocks. The model is instructed to answer tool requests with `<tool_call>{"name":"...","arguments":{...}}</tool_call>`, and the plugin parses those blocks into standard OpenAI `tool_calls`. No local tool is executed by the plugin itself; OpenCode/Magpie executes the returned tool call.

## Checks

```powershell
node --check index.mjs
node test.mjs
npm pack --dry-run
```

Current Zo authentication reference: https://zo.computer/docs/guide/authentication
