// Launch Chromium for shoot.mjs.
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

// A cloud session can have a Chromium build other than the one this Playwright
// version expects; any installed Chromium renders the page the same way.
const installedChromium = () => {
  const home = process.env.HOME ?? ''
  const caches = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(home, '.cache', 'ms-playwright'),
    path.join(home, 'Library', 'Caches', 'ms-playwright'),
  ].filter((d) => d && existsSync(d))
  const bins = [
    'chrome-linux/chrome',
    'chrome-linux64/chrome',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  ]
  const found = caches.flatMap((cache) =>
    readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .flatMap((d) => bins.map((b) => path.join(cache, d, b))),
  )
  return [...found, '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(
    (b) => existsSync(b),
  )
}

export const launch = async (chromium, who = 'shoot.mjs') => {
  try {
    return await chromium.launch({ channel: 'chromium' })
  } catch (e) {
    const fallback = installedChromium()[0]
    if (!fallback) throw e
    console.error(`${who}: using the installed Chromium at ${fallback}`)
    return chromium.launch({ executablePath: fallback })
  }
}
