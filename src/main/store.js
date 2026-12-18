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
      preview: (s.messages || []).map(m => m.content).join(' ').slice(0, 4000),
    })
  }
  return list.sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt)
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

module.exports = {
  PROVIDER_PRESETS, ensureDirs, dataDir,
  getSettings, setSettings, setKey, getKey, keyStatus,
  listSessions, getSession, saveSession, deleteSession,
  getMemory, addMemory, removeMemory,
}
