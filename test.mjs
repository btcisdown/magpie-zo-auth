import assert from "node:assert/strict"
import { _internal } from "./index.mjs"

assert.equal(_internal.modelOf("zo/anthropic/claude-sonnet-5-5"), "anthropic/claude-sonnet-5-5")
assert.equal(_internal.modelOf("openai/gpt-5.4"), "openai/gpt-5.4")
for (const value of ["", "bad model", "./bad", "a\\b"]) assert.throws(() => _internal.modelOf(value))

assert.equal(_internal.expiry(300) > Date.now(), true)
const claim = Buffer.from(JSON.stringify({ sub: "usr_1", email: "test@example.com" })).toString("base64url")
assert.deepEqual(_internal.jwtClaims(`header.${claim}.signature`), { sub: "usr_1", email: "test@example.com" })

const plain = _internal.generateInput({
  model: "zo/anthropic/claude-sonnet-5-5",
  messages: [{ role: "user", content: "ping" }],
}, { workspaceId: "wsp_fixture" })
assert.deepEqual(plain, {
  workspace_id: "wsp_fixture",
  model: "anthropic/claude-sonnet-5-5",
  prompt: "ping",
  max_output_tokens: 32768,
})

assert.equal(_internal.responseText({ text: "hello", output: null }), "hello")
assert.equal(_internal.responseText({ text: "", output: "fallback" }), "fallback")
assert.equal(_internal.responseText({ text: "", output: { content: "nested" } }), "nested")
assert.equal(_internal.generateInput({ model: "openai/gpt-5.4", messages: [{ role: "user", content: "ping" }], max_tokens: 32 }, { workspaceId: "wsp_fixture" }).max_output_tokens, 32768)

const history = _internal.generateInput({
  model: "zo/openai/gpt-5.4",
  messages: [
    { role: "system", content: "Be concise." },
    { role: "user", content: "hi" },
    { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call-1", content: "tool output" },
    { role: "user", content: "continue" },
  ],
}, { workspaceId: "wsp_fixture" })
assert.equal(history.instructions, "Be concise.")
assert.equal(history.messages.at(-1).role, "user")
assert.match(history.messages[1].content[0].text, /Previous tool calls were not executed by Zo/)
assert.match(history.messages[2].content[0].text, /Previous tool result; Zo cannot execute native tools/)

const models = _internal.modelMap({ models: [
  { id: "anthropic/claude-sonnet-5-5", display_name: "Claude Sonnet", capabilities: ["text"], context_window_tokens: 200000, max_output_tokens: 64000, reasoning_levels: ["high"], prices: [{ usd: "0" }] },
  { id: "openai/gpt-5.4", display_name: "GPT 5.4", capabilities: ["text", "structured_output"], context_window_tokens: 128000, max_output_tokens: 32000, reasoning_levels: [], prices: [{ usd: "0.01" }] },
  { id: "voyage/rerank-3", display_name: "Voyage", capabilities: ["rerank"], context_window_tokens: 32000, prices: [] },
] })
assert.equal(models["anthropic/claude-sonnet-5-5"].name, "Claude Sonnet (Free)")
assert.equal(models["openai/gpt-5.4"].name, "GPT 5.4")
assert.equal(models["voyage/rerank-3"], undefined)
console.log("PASS: Zo Magpie OAuth plugin fixtures")
