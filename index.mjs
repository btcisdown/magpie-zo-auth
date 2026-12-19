const PROVIDER = "zo"
const PROVIDER_NAME = "Zo Computer"
const API = "https://api.zo.computer"
const AUTH = "https://auth.zo.computer"
const DEVICE_URL = `${AUTH}/zo-system-api/oauth/device_authorization`
const TOKEN_URL = `${AUTH}/zo-system-api/oauth/token`
const SESSION_URL = `${API}/zo-system-api/v1/session`
const INVOKE_URL = `${API}/zo-system-api/v1/invoke`
const RESOURCE = `${API}/zo-system-api`
const CLIENT_ID = "magpie-zo-auth"
const NPM = "@ai-sdk/openai-compatible"
const VERSION = "0.3.0"
const MAX_BODY = 2 * 1024 * 1024
const MAX_INPUT = 1_048_576

function text(value, name, max = 4096) {
  const output = String(value ?? "").trim()
  if (!output || output.length > max || /[\r\n]/.test(output)) throw new Error(`Zo returned an invalid ${name}`)
  return output
}

function expiry(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value < 30 || value > 86_400) throw new Error("Zo returned an invalid token expiry")
  return Date.now() + value * 1000
}

async function readBody(response, stage) {
  const body = await response.text()
  if (body.length > MAX_BODY) throw new Error(`Zo ${stage} response was too large`)
  return body
}

async function jsonBody(response, stage) {
  const body = await readBody(response, stage)
  try { return body ? JSON.parse(body) : {} } catch { throw new Error(`Zo ${stage} returned invalid JSON`) }
}

async function formPost(url, fields, signal, stage) {
  const response = await fetch(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    signal,
  })
  const data = await jsonBody(response, stage)
  if (!response.ok) {
    const error = data?.error_description ?? data?.error?.message ?? data?.error ?? `HTTP ${response.status}`
    throw new Error(`Zo ${stage} failed: ${String(error).slice(0, 500)}`)
  }
  return data
}

async function jsonPost(url, auth, payload, signal, stage) {
  const headers = {
    accept: "application/json",
    authorization: `Bearer ${text(auth.access, "access token", 32768)}`,
    "content-type": "application/json",
    "x-magpie-client": `magpie-zo-auth/${VERSION}`,
    "zo-workspace-id": text(auth.workspaceId, "workspace id", 200),
  }
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal })
  const data = await jsonBody(response, stage)
  if (!response.ok) {
    const message = data?.error?.message ?? data?.error ?? `HTTP ${response.status}`
    const error = new Error(`Zo ${stage} failed: ${String(message).slice(0, 500)}`)
    error.status = response.status
    throw error
  }
  if (data?.error) throw new Error(`Zo ${stage} failed: ${String(data.error.message ?? data.error).slice(0, 500)}`)
  return data?.result ?? data
}

async function session(access, signal) {
  const response = await fetch(SESSION_URL, {
    headers: { accept: "application/json", authorization: `Bearer ${text(access, "access token", 32768)}` },
    signal,
  })
  const data = await jsonBody(response, "session discovery")
  if (!response.ok) throw new Error(`Zo session discovery failed: ${String(data?.error?.message ?? data?.error ?? `HTTP ${response.status}`).slice(0, 500)}`)
  return data
}

function jwtClaims(value) {
  try {
    const part = String(value).split(".")[1]
    if (!part) return {}
    const normalized = part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - part.length % 4) % 4)
    return JSON.parse(atob(normalized))
  } catch { return {} }
}

function sessionAccount(tokens, view) {
  const workspace = view?.workspaces?.[0]
  if (!workspace?.workspace_id) throw new Error("Zo sign-in returned no accessible workspace")
  const claims = jwtClaims(tokens.id_token)
  const subject = String(claims.sub ?? view?.approving_subject?.id ?? workspace.subject?.id ?? "zo")
  return {
    access: text(tokens.access_token, "access token", 32768),
    refresh: text(tokens.refresh_token, "refresh token", 32768),
    expires: expiry(tokens.expires_in),
    accountId: `${subject}:${workspace.workspace_id}`.slice(0, 320),
    workspaceId: text(workspace.workspace_id, "workspace id", 200),
    workspaceName: String(workspace.name ?? workspace.workspace_id).slice(0, 200),
    email: typeof claims.email === "string" ? claims.email.slice(0, 320) : undefined,
    name: typeof claims.name === "string" ? claims.name.slice(0, 160) : undefined,
  }
}

function accountFrom(tokens, view) { return { type: "success", ...sessionAccount(tokens, view) } }

async function startDevice(signal) {
  const data = await formPost(DEVICE_URL, {
    client_id: CLIENT_ID,
    resource: RESOURCE,
    scope: "openid profile email offline_access",
  }, signal, "device authorization")
  return {
    deviceCode: text(data.device_code, "device code", 4096),
    userCode: text(data.user_code, "user code", 64),
    url: text(data.verification_uri_complete ?? data.verification_uri, "verification URL", 2048),
    expiresIn: Number(data.expires_in),
    interval: Math.max(2, Number(data.interval ?? 2)),
  }
}

function delay(seconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Zo sign-in was cancelled"))
    const timer = setTimeout(resolve, seconds * 1000)
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("Zo sign-in was cancelled")) }, { once: true })
  })
}

async function pollDevice(flow, signal) {
  const deadline = Date.now() + Math.max(60, flow.expiresIn) * 1000
  let interval = flow.interval
  while (Date.now() < deadline) {
    await delay(interval, signal)
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        client_id: CLIENT_ID,
        device_code: flow.deviceCode,
        resource: RESOURCE,
      }),
      signal,
    })
    const data = await jsonBody(response, "device token exchange")
    if (response.ok) return accountFrom(data, await session(data.access_token, signal))
    const error = String(data?.error ?? "")
    if (error === "authorization_pending") continue
    if (error === "slow_down") { interval += 5; continue }
    if (error === "access_denied") throw new Error("Zo sign-in was denied")
    if (error === "expired_token") throw new Error("Zo sign-in code expired")
    throw new Error(`Zo device sign-in failed: ${String(data?.error_description ?? error).slice(0, 500)}`)
  }
  throw new Error("Zo sign-in code expired")
}

async function refresh(auth, signal) {
  const tokens = await formPost(TOKEN_URL, {
    grant_type: "refresh_token",
    client_id: CLIENT_ID,
    refresh_token: text(auth.refresh, "refresh token", 32768),
    resource: RESOURCE,
    scope: "openid profile email offline_access",
  }, signal, "token refresh")
  const view = await session(tokens.access_token, signal)
  const result = sessionAccount(tokens, view)
  return { ...result, workspaceId: auth.workspaceId ?? result.workspaceId, workspaceName: auth.workspaceName ?? result.workspaceName }
}

function modelOf(value) {
  const model = String(value ?? "").replace(/^zo\//, "")
  if (!/^[a-z0-9][a-z0-9._:/-]{1,255}$/i.test(model)) throw new Error("A valid Zo model is required")
  return model
}

function contentText(content) {
  if (content == null) return ""
  if (typeof content === "string") return content
  if (!Array.isArray(content)) throw new Error("Text message content is required")
  return content.map((part) => {
    if (part?.type === "text" && typeof part.text === "string") return part.text
    if (part?.type === "image_url" || part?.type === "image" || part?.type === "input_image") throw new Error("Image input is not supported by the Zo adapter")
    throw new Error("Only text content is supported")
  }).join("\n")
}

function toolDefinitions(body) {
  const tools = []
  const seen = new Set()
  const add = (fn) => {
    if (!fn || typeof fn !== "object") return
    const name = String(fn.name ?? "").trim()
    if (!name || name.length > 160 || /\s/.test(name) || seen.has(name)) return
    let description = typeof fn.description === "string" ? fn.description.slice(0, 8000) : ""
    let parameters = fn.parameters && typeof fn.parameters === "object" ? fn.parameters : { type: "object", properties: {} }
    try { JSON.stringify(parameters) } catch { parameters = { type: "object", properties: {} } }
    seen.add(name)
    tools.push({ name, description, parameters })
  }
  if (Array.isArray(body?.tools)) {
    for (const tool of body.tools) {
      if (tool?.type === "function" && tool.function) add(tool.function)
      else if (tool?.name && (tool?.parameters || tool?.description)) add(tool)
    }
  }
  if (Array.isArray(body?.functions)) for (const fn of body.functions) add(fn)
  return tools
}

function toolOptions(body) {
  const tools = toolDefinitions(body)
  const allowed = new Set(tools.map((tool) => tool.name))
  let enabled = tools.length > 0 && body?.tool_choice !== "none"
  let mode = "auto"
  let forced = null
  const choice = body?.tool_choice
  if (enabled && choice === "required") mode = "required"
  else if (enabled && choice && typeof choice === "object") {
    const name = String(choice?.function?.name ?? choice?.name ?? "").trim()
    if (name && allowed.has(name)) { mode = "forced"; forced = name }
  }
  return { tools, allowed, enabled, mode, forced }
}

function toolInstructions(options) {
  if (!options.enabled) return ""
  const definitions = options.tools.map((tool) => JSON.stringify({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  })).join("\n")
  const requirement = options.mode === "required"
    ? "You must call at least one tool in this reply."
    : options.mode === "forced"
      ? `You must call the tool "${options.forced}" in this reply.`
      : "Use a tool whenever you need to inspect or change anything on the computer. If no tool is needed, reply normally without <tool_call> tags."
  return `# Tool calling
You can call the following local tools on the user's computer. The tools are executed by the client, not by you.
To call one or more tools, output each call as a JSON object inside a <tool_call>...</tool_call> block, for example:
<tool_call>{"name":"tool_name","arguments":{"key":"value"}}</tool_call>

Each tool call's "name" must exactly match one of the tool names below, and "arguments" must be a JSON object matching that tool's parameters schema. Do not wrap tool calls in Markdown code fences.
After a tool call, wait for the client's <tool_response> message with the result, then continue the task.
Available tools:
${definitions}

${requirement}`
}

function renderToolCalls(calls) {
  return calls.map((call) => {
    const fn = call?.function ?? call ?? {}
    let args = fn.arguments ?? fn.parameters ?? {}
    if (typeof args === "string") {
      try { args = JSON.parse(args) } catch { args = {} }
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) args = {}
    return `<tool_call>${JSON.stringify({ name: String(fn.name ?? "").trim(), arguments: args })}</tool_call>`
  }).join("\n")
}

function normalizeArguments(value) {
  let args = value
  if (typeof args === "string") {
    const trimmed = args.trim()
    if (!trimmed) return {}
    try { args = JSON.parse(trimmed) } catch { return null }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return null
  return args
}

function parseToolPayload(raw, options) {
  let value = String(raw ?? "").trim()
  if (!value) return []
  const fenced = value.match(/^```(?:json|jsonc)?\s*([\s\S]*?)\s*```$/i)
  if (fenced) value = fenced[1].trim()
  let data
  try { data = JSON.parse(value) } catch { return [] }
  const items = Array.isArray(data) ? data : Array.isArray(data?.tool_calls) ? data.tool_calls : [data]
  const calls = []
  for (const item of items) {
    const fn = item?.function && typeof item.function === "object" ? item.function : item
    const name = String(fn?.name ?? item?.tool_name ?? "").trim()
    if (!name || name.length > 160 || !options.allowed.has(name)) continue
    if (options.mode === "forced" && options.forced && name !== options.forced) continue
    const rawArgs = fn?.arguments ?? item?.arguments ?? item?.input ?? item?.args
    const args = rawArgs === undefined ? {} : normalizeArguments(rawArgs)
    if (!args) continue
    calls.push({ name, arguments: args })
  }
  return calls
}

function splitToolCalls(text, options) {
  const source = String(text ?? "")
  if (!options?.enabled) return { content: source, toolCalls: [] }
  const calls = []
  const spans = []
  const tag = /<\|?tool_call\|?>\s*([\s\S]*?)\s*<\|?\/tool_call\|?>/gi
  let match
  while ((match = tag.exec(source))) {
    const parsed = parseToolPayload(match[1], options)
    if (parsed.length) { calls.push(...parsed); spans.push([match.index, tag.lastIndex]) }
  }
  if (!calls.length) {
    const fence = /```(?:json|jsonc)?\s*([\s\S]*?)```/gi
    while ((match = fence.exec(source))) {
      const parsed = parseToolPayload(match[1], options)
      if (parsed.length) { calls.push(...parsed); spans.push([match.index, fence.lastIndex]) }
    }
  }
  if (!calls.length) {
    const trimmed = source.trim()
    if (/^[\[{]/.test(trimmed) || /^```/.test(trimmed)) {
      const parsed = parseToolPayload(trimmed, options)
      if (parsed.length) { calls.push(...parsed); spans.push([0, source.length]) }
    }
  }
  if (!calls.length) return { content: source, toolCalls: [] }
  let content = ""
  let cursor = 0
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (start < cursor) continue
    content += source.slice(cursor, start)
    cursor = end
  }
  content = (content + source.slice(cursor)).trim()
  const toolCalls = calls.map((call) => ({
    id: `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`,
    type: "function",
    function: { name: call.name, arguments: JSON.stringify(call.arguments) },
  }))
  return { content, toolCalls }
}

function historyCallNames(messages) {
  const names = new Map()
  for (const message of messages) {
    if (!Array.isArray(message?.tool_calls)) continue
    for (const call of message.tool_calls) {
      if (call?.id && call?.function?.name) names.set(String(call.id), String(call.function.name))
    }
  }
  return names
}

function zoMessages(messages, options = {}) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 256) throw new Error("messages must be a non-empty array")
  const toolProtocol = typeof options?.toolProtocol === "string" ? options.toolProtocol : ""
  const callNames = historyCallNames(messages)
  let length = toolProtocol.length
  let instructions = ""
  const result = []
  let lastWasTool = false
  for (const message of messages) {
    const role = message?.role
    const raw = contentText(message?.content)
    let value = raw
    let mappedRole = role
    if (role === "developer") mappedRole = "system"
    if (role === "assistant") {
      const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : []
      if (calls.length) {
        const rendered = renderToolCalls(calls)
        value = raw ? `${raw}\n${rendered}` : rendered
      }
    } else if (role === "tool" || role === "function") {
      const name = message?.name ?? (message?.tool_call_id ? callNames.get(String(message.tool_call_id)) : undefined)
      const nameAttr = typeof name === "string" && name ? ` name="${name.slice(0, 160).replace(/"/g, "&quot;")}"` : ""
      const idAttr = message?.tool_call_id ? ` call_id="${String(message.tool_call_id).slice(0, 160).replace(/"/g, "&quot;")}"` : ""
      value = `<tool_response${nameAttr}${idAttr}>\n${raw}\n</tool_response>`
      mappedRole = "user"
    }
    length += value.length
    if (length > MAX_INPUT) throw new Error("Conversation text exceeds 1 MiB")
    if (mappedRole === "system") instructions = instructions ? `${instructions}\n\n${value}` : value
    else if (mappedRole === "user" || mappedRole === "assistant") {
      const isToolResult = role === "tool" || role === "function"
      if (isToolResult && lastWasTool && result.length && result[result.length - 1].role === "user") {
        result[result.length - 1].content[0].text += `\n\n${value}`
      } else {
        result.push({ role: mappedRole, content: [{ type: "text", text: value }] })
      }
    } else throw new Error("Unsupported message role")
    lastWasTool = role === "tool" || role === "function"
  }
  if (toolProtocol) instructions = instructions ? `${instructions}\n\n${toolProtocol}` : toolProtocol
  if (!result.length || result[result.length - 1].role !== "user") throw new Error("Zo requires the conversation to end with a user message")
  return { instructions, messages: result }
}

function generateInput(body, auth) {
  const toolOpts = toolOptions(body)
  const toolProtocol = toolInstructions(toolOpts)
  const converted = zoMessages(Array.isArray(body?.messages) ? body.messages : [], { toolProtocol })
  const input = {
    workspace_id: text(auth.workspaceId, "workspace id", 200),
    model: modelOf(body?.model),
  }
  if (converted.messages.length === 1 && !converted.instructions) input.prompt = converted.messages[0].content[0].text
  else input.messages = converted.messages
  if (converted.instructions) input.instructions = converted.instructions
  const requestedMax = Number.isInteger(body?.max_tokens) && body.max_tokens > 0 ? body.max_tokens : 0
  input.max_output_tokens = Math.max(32768, requestedMax)
  if (typeof body?.temperature === "number") input.temperature = body.temperature
  if (typeof body?.top_p === "number") input.top_p = body.top_p
  if (typeof body?.reasoning_effort === "string") input.reasoning = body.reasoning_effort
  return input
}

function invokePayload(result) { return result?.result ?? result }

async function invoke(auth, action, input, signal, options = {}) {
  return invokePayload(await jsonPost(INVOKE_URL, auth, { action, input, options: { version: 1, ...options } }, signal, action))
}

function mapUsage(usage) {
  if (!usage || typeof usage !== "object") return undefined
  const input = Number(usage.input_tokens)
  const output = Number(usage.output_tokens)
  const total = input + output
  return Number.isFinite(total) ? { prompt_tokens: input, completion_tokens: output, total_tokens: total } : undefined
}

function responseText(result) {
  if (typeof result?.text === "string" && result.text.length > 0) return result.text
  if (typeof result?.output === "string" && result.output.length > 0) return result.output
  if (result?.output && typeof result.output === "object") {
    for (const value of [result.output.text, result.output.content, result.output.result]) {
      if (typeof value === "string" && value.length > 0) return value
    }
    return JSON.stringify(result.output)
  }
  if (typeof result?.reasoning === "string" && result.reasoning.length > 0) return result.reasoning
  return ""
}

function resultShape(result) {
  const output = result?.output
  const textValue = result?.text
  return JSON.stringify({
    keys: result && typeof result === "object" ? Object.keys(result).slice(0, 24) : [],
    status: result?.status,
    finish_reason: result?.finish_reason,
    model: typeof result?.model === "string" ? result.model : undefined,
    text_type: typeof textValue,
    text_length: typeof textValue === "string" ? textValue.length : undefined,
    output_type: typeof output,
    output_keys: output && typeof output === "object" && !Array.isArray(output) ? Object.keys(output).slice(0, 16) : undefined,
    output_length: typeof output === "string" ? output.length : undefined,
    reasoning_type: typeof result?.reasoning,
    reasoning_length: typeof result?.reasoning === "string" ? result.reasoning.length : undefined,
    usage: result?.usage && typeof result.usage === "object" ? {
      input_tokens: result.usage.input_tokens,
      output_tokens: result.usage.output_tokens,
      reasoning_tokens: result.usage.reasoning_tokens,
    } : undefined,
  })
}

function jsonError(message, status = 502, headers = {}) {
  return new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json", ...headers } })
}

function chunk(id, created, model, delta, finishReason = null) {
  return `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
}

function responseForStream(id, created, model, content, toolCalls) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      const write = (value) => controller.enqueue(encoder.encode(value))
      if (toolCalls.length) {
        if (content) write(chunk(id, created, model, { role: "assistant", content }))
        else write(chunk(id, created, model, { role: "assistant" }))
        toolCalls.forEach((call, index) => {
          write(chunk(id, created, model, { tool_calls: [{ index, id: call.id, type: "function", function: call.function }] }))
        })
        write(chunk(id, created, model, {}, "tool_calls"))
      } else {
        write(chunk(id, created, model, { role: "assistant", content }))
        write(chunk(id, created, model, {}, "stop"))
      }
      write("data: [DONE]\n\n")
      controller.close()
    },
  })
}

async function zoFetch(getAuth, _input, init) {
  const auth = await getAuth()
  if (!auth || auth.type !== "oauth") return jsonError("Zo sign-in required", 401, { "x-magpie-sign-in": "expired" })
  let body
  try { body = JSON.parse(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body)) } catch { return jsonError("Zo plugin received invalid JSON", 400) }
  let input
  try { input = generateInput(body, auth) } catch (error) { return jsonError(error instanceof Error ? error.message : "Invalid Zo request", 400) }
  let result
  try { result = await invoke(auth, "zo.model.generate_text", input, init?.signal) } catch (error) {
    if (error?.status === 401) return jsonError("Zo rejected the access token", 401, { "x-magpie-sign-in": "expired" })
    if (error?.status === 409 && /not enough credit|credit|quota_exceeded/i.test(error.message)) {
      return jsonError(`Zo workspace credit unavailable: ${error.message.replace(/^Zo zo\.model\.generate_text failed:\s*/i, "")}`, 402)
    }
    return jsonError(error instanceof Error ? error.message : "Zo request failed", error?.status >= 400 ? error.status : 502)
  }
  if (result?.status === "accepted") return jsonError("Zo returned a background run; direct chat requires a synchronous model response")
  const answer = responseText(result)
  if (!answer) {
    const reason = result?.finish_reason === "length" ? " before producing text (finish_reason=length)" : ""
    return jsonError(`Zo returned an empty response${reason} (${resultShape(result)})`)
  }
  const id = `chatcmpl-${crypto.randomUUID()}`
  const created = Math.floor(Date.now() / 1000)
  const model = String(body.model ?? input.model)
  const usage = mapUsage(result.usage)
  let parsed
  try { parsed = splitToolCalls(answer, toolOptions(body)) } catch { parsed = { content: answer, toolCalls: [] } }
  if (body.stream === false) {
    const message = { role: "assistant", content: parsed.toolCalls.length ? (parsed.content || null) : answer }
    if (parsed.toolCalls.length) message.tool_calls = parsed.toolCalls
    const response = {
      id,
      object: "chat.completion",
      created,
      model,
      choices: [{ index: 0, message, finish_reason: parsed.toolCalls.length ? "tool_calls" : "stop" }],
    }
    if (usage) response.usage = usage
    return new Response(JSON.stringify(response), { status: 200, headers: { "content-type": "application/json" } })
  }
  const stream = responseForStream(id, created, model, parsed.toolCalls.length ? parsed.content : answer, parsed.toolCalls)
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } })
}

function modelInfo(model) {
  const id = String(model?.id ?? "")
  if (!/^[a-z0-9][a-z0-9._:/-]{1,255}$/i.test(id) || !Array.isArray(model?.capabilities) || !model.capabilities.includes("text")) return null
  const name = String(model.display_name ?? id)
  const context = Number(model.context_window_tokens)
  const output = Number(model.max_output_tokens)
  const free = Array.isArray(model.prices) && model.prices.length > 0 && model.prices.every((price) => String(price?.usd) === "0")
  return [id, {
    name: free ? `${name} (Free)` : name,
    limit: { context: Number.isInteger(context) && context > 0 ? context : 128_000, output: Number.isInteger(output) && output > 0 ? output : 64_000 },
    reasoning: Array.isArray(model.reasoning_levels) && model.reasoning_levels.length > 0,
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
  }]
}

function modelMap(payload) { return Object.fromEntries((Array.isArray(payload?.models) ? payload.models : []).map(modelInfo).filter(Boolean)) }

export default async function ZoPlugin() {
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= { name: PROVIDER_NAME, npm: NPM, api: API, models: {} }
    },
    auth: {
      provider: PROVIDER,
      icon: "https://zo.computer/favicon.ico",
      methods: [{
        type: "oauth",
        label: "Sign in with Zo",
        async authorize(_inputs, { signal } = {}) {
          const flow = await startDevice(signal)
          return {
            url: flow.url,
            instructions: `Approve this Zo sign-in and confirm code ${flow.userCode}.`,
            method: "auto",
            async callback(_value, options = {}) { return pollDevice(flow, options.signal ?? signal) },
          }
        },
      }],
      refresh: async (auth, _provider, { signal } = {}) => refresh(auth, signal),
      loader: async (getAuth) => ({ baseURL: API, fetch: (input, init) => zoFetch(getAuth, input, init) }),
      usage: async (getAuth, _provider, { signal } = {}) => {
        try {
          const auth = await getAuth()
          const data = await invoke(auth, "zo.billing.get_credit_balance", { workspace_id: auth.workspaceId }, signal)
          return { plan: data?.plan?.name ?? data?.plan?.tier, windows: [{ name: "Remaining credit", used: data?.credit?.remaining?.amount, resetsAt: data?.period?.end }] }
        } catch (error) { return { error: error instanceof Error ? error.message : "Zo usage unavailable", windows: [] } }
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (!auth || auth.type !== "oauth") return provider.models
        try { return modelMap(await invoke(auth, "zo.model.list", { workspace_id: auth.workspaceId }, undefined, { query: { limit: 200 } })) || provider.models } catch { return provider.models }
      },
    },
  }
}

export const _internal = {
  modelOf,
  contentText,
  toolDefinitions,
  toolOptions,
  toolInstructions,
  renderToolCalls,
  splitToolCalls,
  zoMessages,
  generateInput,
  responseText,
  modelInfo,
  modelMap,
  jwtClaims,
  expiry,
}
