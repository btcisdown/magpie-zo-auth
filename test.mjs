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
assert.match(history.messages[1].content[0].text, /<tool_call>{"name":"read","arguments":\{\}}<\/tool_call>/)
assert.match(history.messages[2].content[0].text, /^<tool_response name="read" call_id="call-1">/)
assert.match(history.messages[2].content[0].text, /tool output/)

const withTools = _internal.generateInput({
  model: "zo/openai/gpt-5.4",
  tools: [{
    type: "function",
    function: {
      name: "write_file",
      description: "Write a file on the local PC",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
    },
  }],
  tool_choice: "auto",
  messages: [{ role: "system", content: "Be concise." }, { role: "user", content: "create a file" }],
}, { workspaceId: "wsp_fixture" })
assert.match(withTools.instructions, /Be concise\./)
assert.match(withTools.instructions, /# Tool calling/)
assert.match(withTools.instructions, /"name":"write_file"/)
assert.match(withTools.instructions, /<tool_call>/)
assert.equal(withTools.messages[0].role, "user")
assert.equal(withTools.messages[0].content[0].text, "create a file")

const noTools = _internal.generateInput({
  model: "zo/openai/gpt-5.4",
  tools: [{ type: "function", function: { name: "write_file", parameters: { type: "object" } } }],
  tool_choice: "none",
  messages: [{ role: "user", content: "just answer" }],
}, { workspaceId: "wsp_fixture" })
assert.equal(noTools.instructions, undefined)
assert.equal(noTools.prompt, "just answer")

const options = _internal.toolOptions({
  model: "zo/openai/gpt-5.4",
  tools: [
    { type: "function", function: { name: "write_file", parameters: { type: "object" } } },
    { type: "function", function: { name: "read_file", parameters: { type: "object" } } },
  ],
})
const tagged = _internal.splitToolCalls(
  'Checking the file.\n<tool_call>{"name":"write_file","arguments":{"path":"C:\\\\temp\\\\a.txt","content":"hello"}}</tool_call>',
  options,
)
assert.equal(tagged.content, "Checking the file.")
assert.equal(tagged.toolCalls.length, 1)
assert.equal(tagged.toolCalls[0].type, "function")
assert.match(tagged.toolCalls[0].id, /^call_[0-9a-f]{24}$/)
assert.equal(tagged.toolCalls[0].function.name, "write_file")
assert.deepEqual(JSON.parse(tagged.toolCalls[0].function.arguments), { path: "C:\\temp\\a.txt", content: "hello" })

const multiple = _internal.splitToolCalls(
  '<tool_call>{"name":"read_file","arguments":{"path":"a"}}</tool_call>\n<tool_call>{"name":"write_file","arguments":{"path":"b","content":"c"}}</tool_call>',
  options,
)
assert.equal(multiple.content, "")
assert.equal(multiple.toolCalls.length, 2)
assert.deepEqual(multiple.toolCalls.map((call) => call.function.name), ["read_file", "write_file"])

const fenced = _internal.splitToolCalls('```json\n{"name":"write_file","arguments":{"path":"x","content":"y"}}\n```', options)
assert.equal(fenced.toolCalls.length, 1)
assert.equal(fenced.toolCalls[0].function.name, "write_file")

const direct = _internal.splitToolCalls('{"name":"read_file","arguments":{"path":"x"}}', options)
assert.equal(direct.toolCalls.length, 1)

const unknown = _internal.splitToolCalls('<tool_call>{"name":"delete_everything","arguments":{}}</tool_call>', options)
assert.equal(unknown.toolCalls.length, 0)
assert.match(unknown.content, /delete_everything/)

const forcedOptions = _internal.toolOptions({
  model: "zo/openai/gpt-5.4",
  tools: [
    { type: "function", function: { name: "write_file", parameters: { type: "object" } } },
    { type: "function", function: { name: "read_file", parameters: { type: "object" } } },
  ],
  tool_choice: { type: "function", function: { name: "write_file" } },
})
assert.equal(_internal.toolOptions({ tools: [], tool_choice: "auto" }).enabled, false)
assert.match(_internal.toolInstructions(forcedOptions), /You must call the tool "write_file"/)
const forcedWrong = _internal.splitToolCalls('<tool_call>{"name":"read_file","arguments":{"path":"a"}}</tool_call>', forcedOptions)
assert.equal(forcedWrong.toolCalls.length, 0)
const forcedRight = _internal.splitToolCalls('<tool_call>{"name":"write_file","arguments":{"path":"a","content":"b"}}</tool_call>', forcedOptions)
assert.equal(forcedRight.toolCalls.length, 1)

const models = _internal.modelMap({ models: [
  { id: "anthropic/claude-sonnet-5-5", display_name: "Claude Sonnet", capabilities: ["text"], context_window_tokens: 200000, max_output_tokens: 64000, reasoning_levels: ["high"], prices: [{ usd: "0" }] },
  { id: "openai/gpt-5.4", display_name: "GPT 5.4", capabilities: ["text", "structured_output"], context_window_tokens: 128000, max_output_tokens: 32000, reasoning_levels: [], prices: [{ usd: "0.01" }] },
  { id: "voyage/rerank-3", display_name: "Voyage", capabilities: ["rerank"], context_window_tokens: 32000, prices: [] },
] })
assert.equal(models["anthropic/claude-sonnet-5-5"].name, "Claude Sonnet (Free)")
assert.equal(models["openai/gpt-5.4"].name, "GPT 5.4")
assert.equal(models["openai/gpt-5.4"].tool_call, true)
assert.equal(models["voyage/rerank-3"], undefined)
console.log("PASS: Zo Magpie OAuth plugin fixtures")
