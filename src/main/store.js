// Local storage: plain JSON files in the app's data folder.
// settings.json, keys.json (encrypted), memory.json, sessions/<id>.json
const fs = require('fs')
const path = require('path')
const { app, safeStorage } = require('electron')

const PROVIDER_PRESETS = {
  ollama: { label: 'Ollama (local)', kind: 'ollama', baseUrl: 'http://localhost:11434', needsKey: false },
  openai: { label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', needsKey: true },
  anthropic: { label: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', needsKey: true },
  gemini: { label: 'Google Gemini', kind: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true },
  groq: { label: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true },
  mistral: { label: 'Mistral', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1', needsKey: true },
  openrouter: { label: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
  deepseek: { label: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com/v1', needsKey: true },
  custom: { label: 'Custom (OpenAI-compatible)', kind: 'openai', baseUrl: 'http://localhost:1234/v1', needsKey: false },
}

const dataDir = () => path.join(app.getPath('userData'), 'data')
const sessionsDir = () => path.join(dataDir(), 'sessions')
const file = name => path.join(dataDir(), name)

function ensureDirs() {
  fs.mkdirSync(sessionsDir(), { recursive: true })
}

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return fallback
  }
}

// Write to a temp file first so a crash never leaves a half-written file.
function writeJson(p, value) {
  const tmp = `${p}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(tmp, p)
}

function defaultSettings() {
  const providers = {}
  for (const [id, preset] of Object.entries(PROVIDER_PRESETS)) {
    providers[id] = { enabled: id === 'ollama', baseUrl: preset.baseUrl }
  }
  return {
    theme: 'dark',
    gpuMode: 'auto', // auto | gpu | cpu
    temperature: 0.7,
    contextLength: 0, // 0 = model default
    systemPrompt: '',
    memoryEnabled: true,
    lastModel: null,
    autoModel: false, // pick the best installed local model for each message
    priceIn: 0, // API price per million input tokens, 0 = do not show cost
    priceOut: 0,
    sttProvider: '', // provider used to turn mic recordings into text, '' = off
    sttModel: 'whisper-1',
    assistants: [
      { id: 'a-coder', name: 'Coder', system: 'You are a senior software engineer. Give working code first, then a short explanation. Point out bugs and edge cases.', temperature: 0.2 },
      { id: 'a-writer', name: 'Writer', system: 'You are an editor. Write clearly and concisely in plain language. Keep the author\'s meaning and voice.', temperature: 0.8 },
      { id: 'a-tutor', name: 'Tutor', system: 'You are a patient tutor. Explain step by step with simple examples, and check understanding with one short question at the end.', temperature: 0.5 },
      { id: 'a-translator', name: 'Translator', system: 'You are a translator. Translate the user\'s text faithfully and naturally. If no target language is given, translate into English. Reply with the translation only.', temperature: 0.2 },
    ],
    prompts: [
      { cmd: 'summarize', text: 'Summarize the following in a few short bullet points:\n\n{input}' },
      { cmd: 'explain', text: 'Explain the following in simple terms, with one example:\n\n{input}' },
      { cmd: 'translate', text: 'Translate the following into English. Reply with the translation only:\n\n{input}' },
      { cmd: 'fix', text: 'Fix the grammar and spelling of the following. Reply with the corrected text only:\n\n{input}' },
      { cmd: 'improve', text: 'Rewrite the following so it is clearer and more concise, keeping the meaning:\n\n{input}' },
      { cmd: 'review', text: 'Review the following code. List bugs first, then improvements:\n\n{input}' },
    ],
    providers,
  }
}

function getSettings() {
  const saved = readJson(file('settings.json'), {})
  const base = defaultSettings()
  const merged = { ...base, ...saved, providers: { ...base.providers } }
  for (const id of Object.keys(base.providers)) {
    merged.providers[id] = { ...base.providers[id], ...(saved.providers || {})[id] }
  }
  return merged
}

function setSettings(patch) {
  const next = { ...getSettings(), ...patch }
  writeJson(file('settings.json'), next)
  return next
}

// API keys are encrypted with the OS keychain (DPAPI on Windows) when available.
function readKeys() {
  return readJson(file('keys.json'), {})
}

function setKey(provider, key) {
  const keys = readKeys()
  if (!key) {
    delete keys[provider]
  } else if (safeStorage.isEncryptionAvailable()) {
    keys[provider] = `enc:${safeStorage.encryptString(key).toString('base64')}`
  } else {
    keys[provider] = `plain:${key}`
  }
  writeJson(file('keys.json'), keys)
}

function getKey(provider) {
  const raw = readKeys()[provider]
  if (!raw) return ''
  try {
    if (raw.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(raw.slice(4), 'base64'))
    if (raw.startsWith('plain:')) return raw.slice(6)
  } catch {
    return ''
  }
  return ''
}

function keyStatus() {
  const keys = readKeys()
  const status = {}
  for (const id of Object.keys(PROVIDER_PRESETS)) status[id] = Boolean(keys[id])
  return { status, isEncrypted: safeStorage.isEncryptionAvailable() }
}

const safeId = id => String(id).replace(/[^a-zA-Z0-9_-]/g, '')

function listSessions() {
  ensureDirs()
  const list = []
  for (const name of fs.readdirSync(sessionsDir())) {
    if (!name.endsWith('.json')) continue
    const s = readJson(path.join(sessionsDir(), name), null)
    if (!s || !s.id) continue
    list.push({
      id: s.id,
      title: s.title,
      updatedAt: s.updatedAt,
      isPinned: Boolean(s.isPinned),
      folder: s.folder || '',
      preview: (s.messages || []).map(m => m.content).join(' ').slice(0, 300),
    })
  }
  return list.sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt)
}

// Full-text search over every saved chat. Returns the ids that match, each
// with a short piece of the text around the first match.
function searchSessions(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return []
  ensureDirs()
  const out = []
  for (const name of fs.readdirSync(sessionsDir())) {
    if (!name.endsWith('.json')) continue
    const s = readJson(path.join(sessionsDir(), name), null)
    if (!s || !s.id) continue
    let snippet = ''
    const isTitleHit = String(s.title || '').toLowerCase().includes(q)
    for (const m of s.messages || []) {
      const text = String(m.content || '')
      const at = text.toLowerCase().indexOf(q)
      if (at < 0) continue
      snippet = `${at > 40 ? '…' : ''}${text.slice(Math.max(0, at - 40), at + q.length + 60).replace(/\s+/g, ' ')}`
      break
    }
    if (isTitleHit || snippet) out.push({ id: s.id, snippet })
  }
  return out
}

function getSession(id) {
  return readJson(path.join(sessionsDir(), `${safeId(id)}.json`), null)
}

function saveSession(session) {
  ensureDirs()
  writeJson(path.join(sessionsDir(), `${safeId(session.id)}.json`), session)
}

function deleteSession(id) {
  try {
    fs.unlinkSync(path.join(sessionsDir(), `${safeId(id)}.json`))
  } catch {}
}

function getMemory() {
  return readJson(file('memory.json'), [])
}

function addMemory(text) {
  const list = getMemory()
  const clean = String(text).trim().slice(0, 500)
  if (clean && !list.some(m => m.text === clean)) {
    list.push({ id: `m${Date.now()}`, text: clean, createdAt: Date.now() })
    writeJson(file('memory.json'), list)
  }
  return list
}

function removeMemory(id) {
  const list = getMemory().filter(m => m.id !== id)
  writeJson(file('memory.json'), list)
  return list
}

// The latest interview practice session, so it can be continued after a restart.
const getInterview = () => readJson(file('interview.json'), null)
function saveInterview(interview) {
  ensureDirs()
  writeJson(file('interview.json'), interview)
}

module.exports = {
  getInterview, saveInterview,
  PROVIDER_PRESETS, ensureDirs, dataDir,
  getSettings, setSettings, setKey, getKey, keyStatus,
  listSessions, searchSessions, getSession, saveSession, deleteSession,
  getMemory, addMemory, removeMemory,
}
