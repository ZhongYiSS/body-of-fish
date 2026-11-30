process.noAsar = true
const path = require('node:path')
const os = require('node:os')
const { build, Platform, Arch } = require('electron-builder')
const electronDist = process.env.DSH_PET_ELECTRON_DIST || path.join(os.homedir(), '.dsh', 'electron')
build({ targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), publish: 'never', config: { electronDist } })
  .then(() => console.log('OK'))
  .catch((e) => { console.error('FAILED:', e && e.stack ? e.stack : e); process.exit(1) })
