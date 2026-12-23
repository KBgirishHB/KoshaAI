// Serves the renderer in an ordinary browser with a fake backend, so the UI
// can be developed and checked without launching Electron.
// Run with: npm run preview   then open http://127.0.0.1:5199
const http = require('http')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..', 'src', 'renderer')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }

// The fake `window.kosha`: same channels as src/main/preload.js, kept in memory.
const mock = `
(() => {
  const listeners = {}
  const emit = (event, payload) => (listeners[event] || []).forEach(l => l(payload))
  const sessions = new Map()
  let memory = []
  const presets = {
    ollama: { label: 'Ollama (local)', kind: 'ollama', needsKey: false },
    openai: { label: 'OpenAI', kind: 'openai', needsKey: true },
  }
  let interview = null
  let settings = {
    theme: 'dark', gpuMode: 'auto', temperature: 0.7, contextLength: 0, systemPrompt: '',
    memoryEnabled: true, lastModel: null, autoModel: false, priceIn: 0, priceOut: 0,
    assistants: [{ id: 'a-coder', name: 'Coder', system: 'You are a senior software engineer.', temperature: 0.2 }],
    prompts: [{ cmd: 'summarize', text: 'Summarize the following:\\n\\n{input}' }, { cmd: 'explain', text: 'Explain simply:\\n\\n{input}' }],
    providers: { ollama: { enabled: true, baseUrl: 'http://localhost:11434' }, openai: { enabled: false, baseUrl: 'https://api.openai.com/v1' } },
  }
  const handlers = {
    'app:info': () => ({ version: 'preview', dataDir: '(preview: nothing is saved)', presets }),
    'app:openDataDir': () => true,
    'settings:get': () => settings,
    'settings:set': patch => (settings = { ...settings, ...patch }),
    'keys:set': () => true,
    'keys:status': () => ({ status: {}, isEncrypted: true }),
    'sessions:list': () => [...sessions.values()].map(s => ({ id: s.id, title: s.title, updatedAt: s.updatedAt, isPinned: s.isPinned, folder: s.folder || '', preview: s.messages.map(m => m.content).join(' ') })).sort((a, b) => b.isPinned - a.isPinned || b.updatedAt - a.updatedAt),
    'sessions:search': q => [...sessions.values()].filter(s => (s.title + ' ' + s.messages.map(m => m.content).join(' ')).toLowerCase().includes(q.toLowerCase())).map(s => ({ id: s.id, snippet: 'match for ' + q })),
    'sessions:get': id => structuredClone(sessions.get(id) || null),
    'sessions:save': s => { sessions.set(s.id, structuredClone(s)) },
    'sessions:delete': id => { sessions.delete(id) },
    'sessions:export': () => true,
    'memory:list': () => memory,
    'memory:add': text => (memory = [...memory, { id: 'm' + Date.now(), text }]),
    'memory:remove': id => (memory = memory.filter(m => m.id !== id)),
    'models:list': () => [{ provider: 'ollama', label: 'Ollama (local)', models: [{ id: 'fake:1b', size: 1.2e9, detail: '1B · Q4', capabilities: [] }, { id: 'other:7b', size: 4.7e9, detail: '7B · Q4', capabilities: [] }, { id: 'qwen2.5-coder:7b', size: 4.7e9, detail: '7B · Q4', capabilities: ['completion'] }] }],
    'ollama:ps': () => [{ name: 'fake:1b', size: 1.2e9, gpuPercent: 100 }],
    'ollama:delete': () => true,
    'ollama:pull': async name => { emit('ollama:pullProgress', { name, status: 'downloading', percent: 50 }); return true },
    'hardware:info': () => ({ cpu: 'Preview CPU', cores: 8, ramGb: 16, gpus: [{ name: 'Preview GPU', vramMb: 8192 }] }),
    'web:search': q => [{ title: 'Example result', url: 'https://example.com/', snippet: 'About ' + q }],
    'web:read': () => 'Example page text.',
    'chat:complete': req => {
      window.__completes = [...(window.__completes || []), req]
      const ask = req.messages.at(-1).content
      if (ask.includes('JSON array')) return 'Here you go: ' + JSON.stringify([{ question: 'Tell me about a project on your resume?', topic: 'resume', type: 'resume' }, { question: 'How would you design a rate limiter?', topic: 'system design', type: 'technical' }])
      if (ask.includes('finished a practice interview')) return '### Readiness\\nNearly ready.\\n### What to study next\\n- Rate limiting'
      return 'A short summary.'
    },
    'stt:transcribe': () => 'spoken words',
    'interview:get': () => interview,
    'interview:save': iv => { interview = structuredClone(iv) },
    'interview:export': md => { window.__exported = md; return true },
    'chat:start': req => {
      const last = req.messages.at(-1).content
      window.__requests = [...(window.__requests || []), req]
      const words = last.includes('Coach the candidate') ? ['**Score: ', '7/10**\\n\\n', '### What worked\\n', 'Clear structure.\\n\\n', '### A stronger answer\\n', 'I led the project.'] : ('[' + req.model + '] You said: ' + last + '\\n\\nHere is **bold**, a list:\\n- one\\n- two\\n\\n\`\`\`js\\nconsole.log(1)\\n\`\`\`').split(/(?<= )/)
      window.__lastRequest = req
      let i = 0
      const timer = setInterval(() => {
        if (i < words.length) emit('chat:event', { requestId: req.requestId, type: 'delta', text: words[i++] })
        else { clearInterval(timer); emit('chat:event', { requestId: req.requestId, type: 'done', stats: { tokensPerSecond: 42 } }) }
      }, 15)
      return true
    },
    'chat:stop': () => true,
  }
  window.kosha = {
    call: async (channel, ...args) => {
      if (!handlers[channel]) throw new Error('Unknown channel: ' + channel)
      return handlers[channel](...args)
    },
    on: (event, listener) => (listeners[event] = [...(listeners[event] || []), listener]),
  }
})()
`

http
  .createServer((req, res) => {
    const url = req.url.split('?')[0]
    if (url === '/mock.js') {
      res.setHeader('Content-Type', 'text/javascript')
      return res.end(mock)
    }
    const name = url === '/' ? 'index.html' : path.basename(url)
    const file = path.join(root, name)
    if (!fs.existsSync(file)) {
      res.statusCode = 404
      return res.end('Not found')
    }
    res.setHeader('Content-Type', types[path.extname(file)] || 'text/plain')
    let body = fs.readFileSync(file, 'utf8')
    if (name === 'index.html') body = body.replace('<script src="markdown.js">', '<script src="mock.js"></script><script src="markdown.js">')
    res.end(body)
  })
  .listen(5199, '127.0.0.1', () => console.log('KoshaAI UI preview: http://127.0.0.1:5199'))
