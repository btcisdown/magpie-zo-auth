const PROVIDER = "zo"
const PROVIDER_NAME = "Zo"
const API = "https://api.zo.computer"
const MODELS_URL = `${API}/models/available`
const ASK_URL = `${API}/zo/ask`
const NPM = "@ai-sdk/openai-compatible"
const VERSION = "0.1.0"
const MAX_KEY = 4096
const MAX_BODY = 2 * 1024 * 1024
const MAX_INPUT = 1_048_576

function keyOf(value) {
  const key = String(value ?? "").trim().replace(/^Bearer\s+/i, "")
  if (!key || key.length > MAX_KEY || /[\r\n\s]/.test(key) || !key.startsWith("zo_sk_")) {
    throw new Error("Zo API keys must start with zo_sk_")
  }
  return key
}

function modelOf(value) {
  const model = String(value ?? "").replace(/^zo\//, "")
  if (!/^[a-z0-9][a-z0-9._:/-]{1,255}$/i.test(model)) throw new Error("A valid Zo model is required")
  return model
}

async function readText(response, stage) {
  const text = await response.text()
  if (text.length > MAX_BODY) throw new Error(`${stage} response was too large`)
  return text
}

async function jsonFetch(url, key, init = {}, stage) {
  const response = await fetch(url, {
    ...init,
    headers: { accept: "application/json", authorization: `Bearer ${key}`, ...init.headers },
  })
  const text = await readText(response, stage)
  if (!response.ok) throw new Error(`Zo ${stage} returned HTTP ${response.status}`)
  try { return JSON.parse(text) } catch { throw new Error(`Zo ${stage} returned invalid JSON`) }
}

function textContent(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) throw new Error("Text message content is required")
  return content.map((part) => {
    if (part?.type !== "text" || typeof part.text !== "string") throw new Error("Only text content is supported")
    return part.text
  }).join("\n")
}

function transcript(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 256) throw new Error("messages must be a non-empty array")
  let length = 0
  const parts = []
  for (const message of messages) {
    const role = message?.role
    if (!["system", "user", "assistant", "tool"].includes(role)) throw new Error("Unsupported message role")
    let text
    if (message.tool_calls) text = `[Previous tool calls were not executed by Zo.]\n${JSON.stringify(message.tool_calls)}`
    else if (role === "tool") text = `[Previous tool result; Zo cannot execute native tools through this adapter.]\n${String(message.content ?? "")}`
    else text = textContent(message.content)
    length += text.length
    if (length > MAX_INPUT) throw new Error("Conversation text exceeds 1 MiB")
    parts.push(`${role.toUpperCase()}:\n${text}`)
  }
  return parts.join("\n\n")
}

function inputOf(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  if (messages.length === 1 && messages[0]?.role === "user" && typeof messages[0]?.content === "string") return messages[0].content
  return transcript(messages)
}

function askBody(body) {
  const model = modelOf(body?.model)
  const input = inputOf(body)
  return {
    input,
    model_name: model,
    memory_mode: "off",
    stream: body?.stream !== false,
  }
}

function parseSseBlock(block) {
  let event = "message"
  const data = []
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim()
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
  }
  if (!data.length) return null
  const raw = data.join("\n")
  try { return { event, data: JSON.parse(raw) } } catch { return { event, data: raw } }
}

async function* sseEvents(body) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let split
    while ((split = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const block = buffer.slice(0, split)
      buffer = buffer.slice(split + (buffer[split] === "\r" ? 4 : 2))
      const event = parseSseBlock(block)
      if (event) yield event
    }
  }
  buffer += decoder.decode()
  if (buffer.trim()) {
    const event = parseSseBlock(buffer)
    if (event) yield event
  }
}

function eventName(event) { return String(event?.event ?? "").toLowerCase() }
function eventText(event) {
  const name = eventName(event)
  if (!name.includes("frontendmodelresponse") && !["message", "content", "text"].includes(name)) return ""
  const data = event?.data
  if (typeof data === "string") return data
  if (typeof data?.content === "string") return data.content
  if (typeof data?.text === "string") return data.text
  if (typeof data?.output === "string") return data.output
  return ""
}
function eventDone(event) { return ["end", "done", "complete", "completed"].includes(eventName(event)) }
function eventError(event) {
  const name = eventName(event)
  return name === "error" || name === "failed" || (event?.data && typeof event.data === "object" && typeof event.data.error === "string")
}

function jsonError(message, status = 502, headers = {}) {
  return new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json", ...headers } })
}

function chunk(id, created, model, delta, finishReason = null) {
  return `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
}

async function zoFetch(getAuth, _input, init) {
  const auth = await getAuth()
  if (!auth || auth.type !== "api") return jsonError("Zo API sign-in required", 401, { "x-magpie-sign-in": "expired" })
  let body
  try {
    const raw = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body)
    body = JSON.parse(raw)
  } catch { return jsonError("Zo plugin received invalid JSON", 400) }

  let request
  try { request = askBody(body) } catch (error) { return jsonError(error instanceof Error ? error.message : "Invalid Zo request", 400) }

  const headers = new Headers(init?.headers)
  headers.set("accept", request.stream ? "text/event-stream" : "application/json")
  headers.set("content-type", "application/json")
  headers.set("authorization", `Bearer ${keyOf(auth.key)}`)
  headers.set("x-magpie-client", `magpie-zo-auth/${VERSION}`)
  const upstream = await fetch(ASK_URL, { method: "POST", headers, body: JSON.stringify(request), signal: init?.signal })

  if (upstream.status === 401) return jsonError("Zo rejected the API key", 401, { "x-magpie-sign-in": "expired" })
  if (!upstream.ok) {
    const text = await readText(upstream, "request")
    return new Response(text || JSON.stringify({ error: { message: `Zo request returned HTTP ${upstream.status}` } }), { status: upstream.status, headers: { "content-type": "application/json" } })
  }
  if (!upstream.body) return jsonError("Zo returned an empty response")

  const id = `chatcmpl-${crypto.randomUUID()}`
  const created = Math.floor(Date.now() / 1000)
  const model = String(body.model ?? request.model_name)

  if (!request.stream) {
    const text = await readText(upstream, "request")
    let result
    try { result = JSON.parse(text) } catch { return jsonError("Zo returned invalid JSON") }
    if (typeof result?.error === "string") return jsonError(result.error, 502)
    const answer = typeof result?.output === "string" ? result.output : JSON.stringify(result?.output ?? "")
    if (!answer) return jsonError("Zo returned an empty response")
    return new Response(JSON.stringify({ id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } })
  }

  const stream = new ReadableStream({
    async start(controller) {
      let answer = ""
      let done = false
      let started = false
      try {
        for await (const event of sseEvents(upstream.body)) {
          if (eventError(event)) throw new Error(typeof event.data === "string" ? event.data : JSON.stringify(event.data))
          const text = eventText(event)
          if (text) {
            answer += text
            controller.enqueue(new TextEncoder().encode(chunk(id, created, model, started ? { content: text } : { role: "assistant", content: text })))
            started = true
          }
          if (eventDone(event)) done = true
        }
        if (!done || !answer) throw new Error(`Zo returned an incomplete response (done=${done}, text=${answer.length})`)
        controller.enqueue(new TextEncoder().encode(chunk(id, created, model, {}, "stop")))
        controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"))
        controller.close()
      } catch (error) {
        controller.error(error instanceof Error ? error : new Error("Zo stream failed"))
      }
    },
  })
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } })
}

function modelInfo(model) {
  const id = String(model?.model_name ?? "")
  if (!/^[a-z0-9][a-z0-9._:/-]{1,255}$/i.test(id)) return null
  const label = String(model?.label ?? id)
  const tier = model?.type === "free" ? " (Free)" : model?.type === "subscribers" ? " (Subscriber)" : ""
  const context = Number(model?.context_window)
  return [id, {
    name: `${label}${tier}`,
    limit: { context: Number.isInteger(context) && context > 0 ? context : 128_000, output: 64_000 },
    reasoning: /reason|thinking|o[0-9]/i.test(`${id} ${label}`),
    tool_call: false,
    modalities: { input: ["text"], output: ["text"] },
  }]
}

function modelMap(payload) {
  const entries = Array.isArray(payload?.models) ? payload.models.map(modelInfo).filter(Boolean) : []
  return Object.fromEntries(entries)
}

async function availableModels(key, signal) {
  return jsonFetch(MODELS_URL, key, { signal }, "model discovery")
}

export default async function ZoPlugin() {
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= { name: PROVIDER_NAME, npm: NPM, api: API, models: {} }
    },
    auth: {
      provider: PROVIDER,
      icon: "https://zo.computer/favicon.ico",
      methods: [{ type: "api", label: "Zo API key", placeholder: "zo_sk_…" }],
      loader: async (getAuth) => ({
        baseURL: API,
        fetch: (input, init) => zoFetch(getAuth, input, init),
      }),
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (!auth || auth.type !== "api") return provider.models
        try { return modelMap(await availableModels(keyOf(auth.key))) || provider.models } catch { return provider.models }
      },
    },
  }
}

export const _internal = {
  keyOf,
  modelOf,
  transcript,
  inputOf,
  askBody,
  parseSseBlock,
  eventText,
  eventDone,
  modelInfo,
  modelMap,
}
