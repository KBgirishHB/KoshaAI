const { contextBridge, ipcRenderer } = require('electron')

const CHANNELS = [
  'app:info', 'app:openDataDir',
  'settings:get', 'settings:set', 'keys:set', 'keys:status',
  'sessions:list', 'sessions:search', 'sessions:get', 'sessions:save', 'sessions:delete', 'sessions:export',
  'memory:list', 'memory:add', 'memory:remove',
  'models:list', 'ollama:ps', 'ollama:delete', 'ollama:pull',
  'hardware:info', 'web:search', 'web:read',
  'chat:complete', 'chat:start', 'chat:stop',
  'stt:transcribe', 'interview:get', 'interview:save', 'interview:export',
]
const EVENTS = ['chat:event', 'ollama:pullProgress']

contextBridge.exposeInMainWorld('kosha', {
  // Resolves with the value, or throws the error text the main process sent.
  call: async (channel, ...args) => {
    if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel: ${channel}`)
    const answer = await ipcRenderer.invoke(channel, ...args)
    if (answer && answer.error) throw new Error(answer.error)
    return answer ? answer.value : undefined
  },
  on: (event, listener) => {
    if (!EVENTS.includes(event)) throw new Error(`Unknown event: ${event}`)
    ipcRenderer.on(event, (_e, payload) => listener(payload))
  },
})
