// Reads CPU, RAM and GPU details so the app can show what a model can run on.
const os = require('os')
const { execFile } = require('child_process')

const run = (cmd, args) =>
  new Promise(resolve => {
    execFile(cmd, args, { timeout: 6000, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout)))
  })

async function gpus() {
  const nvidia = await run('nvidia-smi', [
    '--query-gpu=name,memory.total,memory.used',
    '--format=csv,noheader,nounits',
  ])
  if (nvidia.trim()) {
    return nvidia
      .trim()
      .split('\n')
      .map(line => {
        const [name, total, used] = line.split(',').map(s => s.trim())
        return { name, vramMb: Number(total), usedMb: Number(used) }
      })
  }
  if (process.platform === 'win32') {
    const out = await run('powershell', [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }',
    ])
    return out
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean)
      .map(name => ({ name }))
  }
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    // Apple Silicon shares system memory with the GPU; about two thirds is usable for a model.
    return [{ name: 'Apple Silicon GPU (shared memory)', vramMb: Math.round((os.totalmem() / 1024 ** 2) * 0.66) }]
  }
  return []
}

async function info() {
  return {
    cpu: os.cpus()[0]?.model || 'Unknown CPU',
    cores: os.cpus().length,
    ramGb: Math.round(os.totalmem() / 1024 ** 3),
    freeRamGb: Math.round(os.freemem() / 1024 ** 3),
    gpus: await gpus(),
  }
}

module.exports = { info }
