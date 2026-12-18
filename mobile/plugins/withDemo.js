const { withMainApplication, withAppBuildGradle, withDangerousMod } = require('expo/config-plugins')
const fs = require('node:fs/promises')
const path = require('node:path')

module.exports = function withDemo(config) {
  const { origin, demo, development } = require('../runtime.json')
  const base = config.android.package
  if (demo !== base + '.demo' || development !== base + '.dev' || origin !== 'https://localhost:5189' ||
      !config.plugins.some((item) => item[0] === 'expo-sqlite' && item[1]?.useSQLCipher === true)) {
    throw new Error('请核对 Flowline 包名、本地 HTTPS 与 SQLCipher 配置')
  }
  withMainApplication(config, (mod) => {
    const marker = 'loadReactNative(this)'
    const hook = 'com.facebook.react.modules.network.NetworkingModule.setCustomClientBuilder'
    const source = mod.modResults.contents
    if (!source.includes(marker)) throw new Error('无法定位 React Native 网络初始化位置')
    // 丢失响应时通过原操作回执恢复，禁止 OkHttp 静默重发写入。
    if (!source.includes(hook)) {
      mod.modResults.contents = source.replace(marker, `${hook} { builder ->
      builder.followRedirects(false).addInterceptor { chain ->
        val request = chain.request()
        val body = request.body
        if (body == null || request.method != "POST") {
          chain.proceed(request)
        } else {
          val singleUse = object : okhttp3.RequestBody() {
            override fun contentType() = body.contentType()
            override fun contentLength() = body.contentLength()
            override fun writeTo(sink: okio.BufferedSink) = body.writeTo(sink)
            override fun isOneShot() = true
          }
          chain.proceed(request.newBuilder().method(request.method, singleUse).build())
        }
      }
    }
    ${marker}`)
    }
    return mod
  })
  withAppBuildGradle(config, (mod) => {
    const line = 'apply from: "../../plugins/demo.gradle"'
    if (!mod.modResults.contents.includes(line)) mod.modResults.contents += '\n' + line + '\n'
    return mod
  })
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const dir = path.join(mod.modRequest.platformProjectRoot, 'app/src/demoRelease')
      await fs.mkdir(path.join(dir, 'res/xml'), { recursive: true })
      await fs.writeFile(path.join(dir, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application android:networkSecurityConfig="@xml/demo_network" android:usesCleartextTraffic="false"/>
</manifest>`)
      await fs.writeFile(path.join(dir, 'res/xml/demo_network.xml'), `<network-security-config>
  <base-config cleartextTrafficPermitted="false"/>
  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="false">localhost</domain>
    <trust-anchors><certificates src="@raw/flowline_ca"/></trust-anchors>
  </domain-config>
</network-security-config>`)
      // 仅专用调试构建使用此源集。Metro 只在回环地址使用 HTTP。
      const dev = path.join(mod.modRequest.platformProjectRoot, 'app/src/flowlineDev')
      await fs.mkdir(path.join(dev, 'res/xml'), { recursive: true })
      await fs.writeFile(path.join(dev, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW"/>
  <application android:networkSecurityConfig="@xml/dev_network"/>
</manifest>`)
      const network = await fs.readFile(path.join(dir, 'res/xml/demo_network.xml'), 'utf8')
      await fs.writeFile(path.join(dev, 'res/xml/dev_network.xml'), network.replace('</network-security-config>', `  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">127.0.0.1</domain>
  </domain-config>
</network-security-config>`))
      return mod
    },
  ])
}
