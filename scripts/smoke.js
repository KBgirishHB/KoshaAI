// Smoke test: starts the real app against a fake Ollama server, sends one
// message, checks the reply shows up, and saves a screenshot.
// Run with: npx electron scripts/smoke.js [screenshot.png]
const { app } = require('electron')
const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')

const PORT = 11999
const shot = process.argv[2] || path.join(os.tmpdir(), 'koshaai-smoke.png')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'koshaai-smoke-'))
app.setPath('userData', userData)
fs.mkdirSync(path.join(userData, 'data'), { recursive: true })
fs.writeFileSync(
  path.join(userData, 'data', 'settings.json'),
  JSON.stringify({ providers: { ollama: { enabled: true, baseUrl: `http://127.0.0.1:${PORT}` } } }),
)

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/api/tags') {
    return res.end(JSON.stringify({ models: [{ name: 'fake:1b', size: 1.2e9, details: { parameter_size: '1B', quantization_level: 'Q4' } }] }))
  }
  if (req.url === '/api/ps') {
    return res.end(JSON.stringify({ models: [{ name: 'fake:1b', size: 1.2e9, size_vram: 1.2e9 }] }))
  }
  if (req.url === '/api/chat') {
    const words = ['Hello ', 'from ', 'the ', '**fake** ', 'model.\n\n', '```js\nconsole.log(1)\n```']
    for (const w of words) res.write(`${JSON.stringify({ message: { content: w }, done: false })}\n`)
    return res.end(`${JSON.stringify({ done: true, eval_count: 20, eval_duration: 1e9 })}\n`)
  }
  res.statusCode = 404
  res.end('{}')
})

const errors = []
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (_ev, level, message) => {
    if (level >= 2) errors.push(message)
  })
  win.webContents.once('did-finish-load', async () => {
    const js = code => win.webContents.executeJavaScript(code)
    const wait = ms => new Promise(r => setTimeout(r, ms))
    let result = {}
    try {
      await wait(1500)
      await js(`document.getElementById('input').value = 'Say hello'; document.getElementById('composer').requestSubmit()`)
      await wait(2500)
      result = await js(`({
        model: document.getElementById('model').value,
        reply: document.querySelector('.msg.assistant .body')?.innerText || '',
        hasCode: Boolean(document.querySelector('.msg.assistant pre code')),
        sessions: document.querySelectorAll('#sessions li').length,
        status: document.getElementById('statusRight').textContent,
        notice: document.getElementById('notice').hidden ? '' : document.getElementById('notice').textContent,
      })`)
      fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG())
    } catch (err) {
      errors.push(String(err))
    }
    const isOk =
      result.model === 'ollama::fake:1b' && /Hello from the fake model/.test(result.reply) &&
      result.hasCode && result.sessions === 1 && errors.length === 0
    console.log(JSON.stringify({ isOk, result, errors, shot }, null, 2))
    server.close()
    app.exit(isOk ? 0 : 1)
  })
})

server.listen(PORT, '127.0.0.1', () => require('../src/main/main.js'))
