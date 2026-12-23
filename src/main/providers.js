// Model providers: Ollama, any OpenAI-compatible API, and Anthropic.
const store = require('./store')

function config(providerId) {
  const preset = store.PROVIDER_PRESETS[providerId]
  if (!preset) throw new Error(`Unknown provider: ${providerId}`)
  const saved = store.getSettings().providers[providerId] || {}
  return {
    id: providerId,
    kind: preset.kind,
    baseUrl: String(saved.baseUrl || preset.baseUrl).replace(/\/+$/, ''),
    key: store.getKey(providerId),
  }
}

function headers(cfg) {
  const h = { 'Content-Type': 'application/json' }
  if (cfg.kind === 'anthropic') {
    h['x-api-key'] = cfg.key
    h['anthropic-version'] = '2023-06-01'
  } else if (cfg.key) {
    h.Authorization = `Bearer ${cfg.key}`
  }
  return h
}

async function failText(res) {
  let body = ''
  try {
    body = await res.text()
  } catch {}
  try {
    const j = JSON.parse(body)
    body = j.error?.message || j.error || body
  } catch {}
  return `${res.status} ${res.statusText}: ${String(body).slice(0, 400)}`
}

// Yields the response body one text line at a time.
async function* lines(res) {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let at
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      if (line) yield line
    }
  }
  if (buffer.trim()) yield buffer.trim()
}

// What Ollama says a model can do (vision, thinking, tools) and its context
// window. Older Ollama versions do not report this, so failures give empty values.
const showCache = new Map()
async function ollamaShow(cfg, name, digest) {
  const cacheKey = `${cfg.baseUrl}|${name}|${digest || ''}`
  if (showCache.has(cacheKey)) return showCache.get(cacheKey)
  const out = { capabilities: [], contextLength: 0 }
  try {
    const res = await fetch(`${cfg.baseUrl}/api/show`, {
      method: 'POST',
      headers: headers(cfg),
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({ model: name }),
    })
    if (res.ok) {
      const j = await res.json()
      if (Array.isArray(j.capabilities)) out.capabilities = j.capabilities
      for (const [k, v] of Object.entries(j.model_info || {})) {
        if (k.endsWith('.context_length') && Number(v) > 0) out.contextLength = Number(v)
      }
      showCache.set(cacheKey, out)
    }
  } catch {}
  return out
}

// Chat messages may carry images as data URLs in `images`. Each kind of
// provider wants them in a different shape.
const splitDataUrl = url => {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url || '')
  return m ? { mime: m[1], data: m[2] } : null
}

function shapeMessages(kind, messages) {
  return messages.map(m => {
    const images = (m.images || []).map(splitDataUrl).filter(Boolean)
    if (!images.length) return { role: m.role, content: m.content }
    if (kind === 'ollama') return { role: m.role, content: m.content, images: images.map(i => i.data) }
    if (kind === 'anthropic') {
      return {
        role: m.role,
        content: [
          ...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } })),
          { type: 'text', text: m.content || 'Describe the image.' },
        ],
      }
    }
    return {
      role: m.role,
      content: [
        { type: 'text', text: m.content || 'Describe the image.' },
        ...images.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } })),
      ],
    }
  })
}

async function listModels(providerId) {
  const cfg = config(providerId)
  if (cfg.kind === 'ollama') {
    const res = await fetch(`${cfg.baseUrl}/api/tags`, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error(await failText(res))
    const data = await res.json()
    return Promise.all(
      (data.models || []).map(async m => ({
        id: m.name,
        size: m.size,
        detail: [m.details?.parameter_size, m.details?.quantization_level].filter(Boolean).join(' · '),
        ...(await ollamaShow(cfg, m.name, m.digest)),
      })),
    )
  }
  const res = await fetch(`${cfg.baseUrl}/models`, { headers: headers(cfg), signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(await failText(res))
  const data = await res.json()
  return (data.data || []).map(m => ({ id: m.id })).sort((a, b) => a.id.localeCompare(b.id))
}

function ollamaOptions(options) {
  const out = {}
  if (typeof options.temperature === 'number') out.temperature = options.temperature
  if (options.contextLength > 0) out.num_ctx = options.contextLength
  if (options.gpuMode === 'cpu') out.num_gpu = 0
  if (options.gpuMode === 'gpu') out.num_gpu = 999
  return out
}

// Streams one chat reply. Calls onDelta(text) for each piece and resolves
// with stats when the reply is complete.
async function chatStream({ providerId, model, messages: rawMessages, options = {}, signal, onDelta }) {
  const cfg = config(providerId)
  const messages = shapeMessages(cfg.kind, rawMessages)

  if (cfg.kind === 'ollama') {
    const res = await fetch(`${cfg.baseUrl}/api/chat`, {
      method: 'POST',
      headers: headers(cfg),
      signal,
      body: JSON.stringify({ model, messages, stream: true, options: ollamaOptions(options) }),
    })
    if (!res.ok) throw new Error(await failText(res))
    let stats = {}
    for await (const line of lines(res)) {
      const j = JSON.parse(line)
      if (j.error) throw new Error(j.error)
      if (j.message?.content) onDelta(j.message.content)
      if (j.done) {
        stats = {
          tokens: j.eval_count,
          promptTokens: j.prompt_eval_count,
          tokensPerSecond: j.eval_duration ? j.eval_count / (j.eval_duration / 1e9) : undefined,
        }
      }
    }
    return stats
  }

  if (cfg.kind === 'anthropic') {
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n')
    const res = await fetch(`${cfg.baseUrl}/messages`, {
      method: 'POST',
      headers: headers(cfg),
      signal,
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        stream: true,
        ...(system ? { system } : {}),
        messages: messages.filter(m => m.role !== 'system'),
      }),
    })
    if (!res.ok) throw new Error(await failText(res))
    for await (const line of lines(res)) {
      if (!line.startsWith('data:')) continue
      const j = JSON.parse(line.slice(5))
      if (j.type === 'error') throw new Error(j.error?.message || 'Provider error')
      if (j.type === 'content_block_delta' && j.delta?.text) onDelta(j.delta.text)
    }
    return {}
  }

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: headers(cfg),
    signal,
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
    }),
  })
  if (!res.ok) throw new Error(await failText(res))
  for await (const line of lines(res)) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (payload === '[DONE]') break
    let j
    try {
      j = JSON.parse(payload)
    } catch {
      continue
    }
    if (j.error) throw new Error(j.error.message || 'Provider error')
    const text = j.choices?.[0]?.delta?.content
    if (text) onDelta(text)
  }
  return {}
}

async function complete(request) {
  let text = ''
  await chatStream({ ...request, onDelta: t => (text += t) })
  return text
}

// Turns a recorded answer into text with an OpenAI-compatible
// /audio/transcriptions endpoint (OpenAI, Groq, or a local Whisper server).
async function transcribe({ providerId, model, bytes, mime }) {
  const cfg = config(providerId)
  if (cfg.kind !== 'openai') throw new Error('Speech-to-text needs an OpenAI-compatible provider.')
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: mime || 'audio/webm' }), 'answer.webm')
  form.append('model', model || 'whisper-1')
  const res = await fetch(`${cfg.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: cfg.key ? { Authorization: `Bearer ${cfg.key}` } : {},
    body: form,
    signal: AbortSignal.timeout(120000),
  })
  if (!res.ok) throw new Error(await failText(res))
  return String((await res.json()).text || '').trim()
}

// --- Ollama model management ---

async function ollamaPs() {
  const cfg = config('ollama')
  const res = await fetch(`${cfg.baseUrl}/api/ps`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error(await failText(res))
  const data = await res.json()
  return (data.models || []).map(m => ({
    name: m.name,
    size: m.size,
    gpuPercent: m.size ? Math.round(((m.size_vram || 0) / m.size) * 100) : 0,
  }))
}

async function ollamaPull(name, onProgress, signal) {
  const cfg = config('ollama')
  const res = await fetch(`${cfg.baseUrl}/api/pull`, {
    method: 'POST',
    headers: headers(cfg),
    signal,
    body: JSON.stringify({ model: name, stream: true }),
  })
  if (!res.ok) throw new Error(await failText(res))
  for await (const line of lines(res)) {
    const j = JSON.parse(line)
    if (j.error) throw new Error(j.error)
    onProgress({
      status: j.status,
      percent: j.total ? Math.round(((j.completed || 0) / j.total) * 100) : undefined,
    })
  }
}

async function ollamaDelete(name) {
  const cfg = config('ollama')
  const res = await fetch(`${cfg.baseUrl}/api/delete`, {
    method: 'DELETE',
    headers: headers(cfg),
    body: JSON.stringify({ model: name }),
  })
  if (!res.ok) throw new Error(await failText(res))
}

module.exports = { listModels, chatStream, complete, transcribe, ollamaPs, ollamaPull, ollamaDelete }
