import assert from "node:assert/strict"
import { _internal } from "./index.mjs"

assert.equal(_internal.keyOf("zo_sk_fixture"), "zo_sk_fixture")
assert.equal(_internal.keyOf("Bearer zo_sk_fixture"), "zo_sk_fixture")
for (const value of ["", "api_key", "zo_bad key", "Bearer nope", "zo_sk_\nfixture"]) assert.throws(() => _internal.keyOf(value))

assert.equal(_internal.modelOf("zo/zo:openai/gpt-5.4"), "zo:openai/gpt-5.4")
assert.equal(_internal.modelOf("zo:anthropic/claude-sonnet"), "zo:anthropic/claude-sonnet")

const body = _internal.askBody({
  model: "zo/zo:openai/gpt-5.4",
  stream: true,
  messages: [{ role: "user", content: "ping" }],
})
assert.deepEqual(body, {
  input: "ping",
  model_name: "zo:openai/gpt-5.4",
  memory_mode: "off",
  stream: true,
})

const history = _internal.askBody({
  model: "zo:openai/gpt-5.4",
  stream: false,
  tools: [{ type: "function", function: { name: "read" } }],
  messages: [
    { role: "system", content: "Be concise." },
    { role: "user", content: "hi" },
    { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call-1", content: "tool output" },
  ],
})
assert.match(history.input, /Previous tool calls were not executed by Zo/)
assert.match(history.input, /Previous tool result; Zo cannot execute native tools/)
assert.equal(history.stream, false)

assert.deepEqual(_internal.parseSseBlock("event: FrontendModelResponse\ndata: {\"content\":\"Hi\"}"), { event: "FrontendModelResponse", data: { content: "Hi" } })
assert.equal(_internal.eventText({ event: "FrontendModelResponse", data: { content: "Hi" } }), "Hi")
assert.equal(_internal.eventDone({ event: "End", data: {} }), true)
assert.equal(_internal.eventDone({ event: "message", data: {} }), false)

const models = _internal.modelMap({ models: [
  { model_name: "zo:openai/gpt-5.4", label: "GPT 5.4", vendor: "OpenAI", type: "free", context_window: 128000 },
  { model_name: "zo:anthropic/claude-sonnet", label: "Claude Sonnet", vendor: "Anthropic", type: "subscribers" },
] })
assert.equal(models["zo:openai/gpt-5.4"].name, "GPT 5.4 (Free)")
assert.equal(models["zo:anthropic/claude-sonnet"].name, "Claude Sonnet (Subscriber)")
console.log("PASS: Zo Magpie plugin fixtures")
