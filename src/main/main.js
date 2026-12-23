const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron')
const fs = require('fs')
const path = require('path')
const store = require('./store')
const providers = require('./providers')
const web = require('./web')
const hardware = require('./hardware')

let win = null
const running = new Map() // requestId -> AbortController

const isHttp = url => /^https?:\/\//i.test(url)

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: '#0e0c22',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
  // Links open in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttp(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault()
    if (isHttp(url)) shell.openExternal(url)
  })
}

const send = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

// Wraps a handler so errors reach the UI as { error } instead of a rejection.
const handle = (channel, fn) =>
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { value: await fn(...args) }
    } catch (err) {
      return { error: err?.message || String(err) }
    }
  })

const looksLikeGpuFailure = message =>
  /out of memory|cuda|vram|gpu|llama runner process|resource/i.test(message)

function registerIpc() {
  handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: store.dataDir(),
    presets: store.PROVIDER_PRESETS,
  }))
  handle('app:openDataDir', () => shell.openPath(store.dataDir()))

  handle('settings:get', () => store.getSettings())
  handle('settings:set', patch => store.setSettings(patch))
  handle('keys:set', (provider, key) => store.setKey(provider, key))
  handle('keys:status', () => store.keyStatus())

  handle('sessions:list', () => store.listSessions())
  handle('sessions:search', query => store.searchSessions(query))
  handle('sessions:get', id => store.getSession(id))
  handle('sessions:save', session => store.saveSession(session))
  handle('sessions:delete', id => store.deleteSession(id))
  handle('sessions:export', async id => {
    const s = store.getSession(id)
    if (!s) throw new Error('Chat not found.')
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: `${s.title.replace(/[^\w -]/g, '').trim() || 'chat'}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (canceled || !filePath) return false
    const body = s.messages
      .map(m => `### ${m.role === 'user' ? 'You' : m.model || 'Assistant'}\n\n${m.content}`)
      .join('\n\n---\n\n')
    fs.writeFileSync(filePath, `# ${s.title}\n\n${body}\n`, 'utf8')
    return true
  })

  handle('memory:list', () => store.getMemory())
  handle('memory:add', text => store.addMemory(text))
  handle('memory:remove', id => store.removeMemory(id))

  handle('models:list', async () => {
    const settings = store.getSettings()
    const out = []
    for (const [id, p] of Object.entries(settings.providers)) {
      if (!p.enabled) continue
      try {
        out.push({ provider: id, label: store.PROVIDER_PRESETS[id].label, models: await providers.listModels(id) })
      } catch (err) {
        out.push({ provider: id, label: store.PROVIDER_PRESETS[id].label, models: [], error: err.message })
      }
    }
    return out
  })

  handle('ollama:ps', () => providers.ollamaPs())
  handle('ollama:delete', name => providers.ollamaDelete(name))
  handle('ollama:pull', async name => {
    const controller = new AbortController()
    running.set(`pull:${name}`, controller)
    try {
      await providers.ollamaPull(name, p => send('ollama:pullProgress', { name, ...p }), controller.signal)
      return true
    } finally {
      running.delete(`pull:${name}`)
    }
  })

  handle('hardware:info', () => hardware.info())
  handle('web:search', query => web.search(query))
  handle('web:read', url => web.readPage(url))

  handle('chat:complete', request => providers.complete({ ...request, signal: AbortSignal.timeout(300000) }))

  handle('stt:transcribe', ({ bytes, mime }) => {
    const { sttProvider, sttModel } = store.getSettings()
    if (!sttProvider) throw new Error('Choose a speech-to-text provider in Settings first.')
    return providers.transcribe({ providerId: sttProvider, model: sttModel, bytes, mime })
  })
  handle('interview:get', () => store.getInterview())
  handle('interview:save', interview => store.saveInterview(interview))
  handle('interview:export', async markdown => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: 'interview-practice.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (canceled || !filePath) return false
    fs.writeFileSync(filePath, String(markdown), 'utf8')
    return true
  })

  // Streaming chat: resolves at once; the reply arrives as chat:event messages.
  handle('chat:start', request => {
    const { requestId } = request
    const controller = new AbortController()
    running.set(requestId, controller)
    const emit = (type, extra = {}) => send('chat:event', { requestId, type, ...extra })

    const attempt = async options => {
      let hasOutput = false
      const stats = await providers.chatStream({
        ...request,
        options,
        signal: controller.signal,
        onDelta: text => {
          hasOutput = true
          emit('delta', { text })
        },
      }).catch(err => {
        err.hasOutput = hasOutput
        throw err
      })
      return stats
    }

    ;(async () => {
      try {
        let stats
        try {
          stats = await attempt(request.options || {})
        } catch (err) {
          const canFallBack =
            request.providerId === 'ollama' &&
            (request.options?.gpuMode || 'auto') === 'auto' &&
            !err.hasOutput &&
            !controller.signal.aborted &&
            looksLikeGpuFailure(err.message || '')
          if (!canFallBack) throw err
          emit('notice', { text: 'The model could not load on the GPU, so KoshaAI is retrying on the CPU.' })
          stats = await attempt({ ...request.options, gpuMode: 'cpu' })
        }
        emit('done', { stats })
      } catch (err) {
        if (controller.signal.aborted) emit('done', { stats: {}, isStopped: true })
        else emit('error', { text: err?.message || String(err) })
      } finally {
        running.delete(requestId)
      }
    })()
    return true
  })
  handle('chat:stop', requestId => {
    running.get(requestId)?.abort()
    return true
  })
}

app.whenReady().then(() => {
  store.ensureDirs()
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  for (const controller of running.values()) controller.abort()
  if (process.platform !== 'darwin') app.quit()
})
