const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins')
const fs = require('node:fs/promises')
const path = require('node:path')

module.exports = function withPrivateStorage(config) {
  withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application[0].$
    app['android:fullBackupContent'] = '@xml/flowline_backup'
    app['android:dataExtractionRules'] = '@xml/flowline_transfer'
    return mod
  })
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const dir = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml')
      await fs.mkdir(dir, { recursive: true })
      const rules = ['file', 'database', 'sharedpref']
        .map((domain) => `<exclude domain="${domain}" path="."/>`)
        .join('')
      await fs.writeFile(path.join(dir, 'flowline_backup.xml'), `<full-backup-content>${rules}</full-backup-content>`)
      await fs.writeFile(
        path.join(dir, 'flowline_transfer.xml'),
        `<data-extraction-rules><cloud-backup>${rules}</cloud-backup><device-transfer>${rules}</device-transfer></data-extraction-rules>`,
      )
      return mod
    },
  ])
}
