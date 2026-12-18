// Renders assets/logo.svg to assets/icon.png (512 px) using Electron itself,
// so no extra image tools are needed. Run with: npm run icons
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')

const assets = path.join(__dirname, '..', 'assets')

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(assets, 'logo.svg'), 'utf8')
  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: { offscreen: true },
  })
  const html = `<html><body style="margin:0;background:transparent;overflow:hidden">
    <img style="width:512px;height:512px;display:block" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">
  </body></html>`
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`)
  await new Promise(resolve => setTimeout(resolve, 500))
  const image = (await win.webContents.capturePage()).resize({ width: 512, height: 512 })
  fs.writeFileSync(path.join(assets, 'icon.png'), image.toPNG())
  console.log('Wrote assets/icon.png')
  app.quit()
})
