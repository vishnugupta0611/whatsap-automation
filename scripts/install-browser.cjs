// Render may restore node_modules without Puppeteer's default browser cache.
// Install the browser into the deploy's application directory on every build.
if (process.env.RENDER) {
  const path = require('path');
  const fs = require('fs');
  process.env.PUPPETEER_CACHE_DIR ||= path.join(__dirname, '..', '.cache', 'puppeteer');
  console.log(`Ensuring Chrome is installed in ${process.env.PUPPETEER_CACHE_DIR}`);
  const puppeteerEntry = require.resolve('puppeteer', { paths: [path.dirname(require.resolve('whatsapp-web.js'))] });
  const executable = require(puppeteerEntry).executablePath();
  const browserRoot = path.resolve(process.env.PUPPETEER_CACHE_DIR, 'chrome');
  const installDir = path.resolve(path.dirname(path.dirname(executable)));
  if (path.dirname(installDir) === browserRoot && fs.existsSync(installDir) && !fs.existsSync(executable)) {
    console.log(`Removing incomplete Chrome installation: ${installDir}`);
    fs.rmSync(installDir, { recursive: true, force: true });
  }
  async function ensureBrowser() {
    if (!fs.existsSync(executable)) {
      const browsersPath = require.resolve('@puppeteer/browsers', { paths: [path.dirname(puppeteerEntry)] });
      const browsers = require(browsersPath);
      const platform = browsers.detectBrowserPlatform();
      const buildId = path.basename(installDir).slice(`${platform}-`.length);
      if (!platform || !buildId || !path.basename(installDir).startsWith(`${platform}-`)) throw new Error(`Cannot determine Chrome version from ${installDir}`);
      console.log(`Downloading Chrome ${buildId} for ${platform}...`);
      await browsers.install({ browser: browsers.Browser.CHROME, buildId, platform, cacheDir: process.env.PUPPETEER_CACHE_DIR });
    }
    if (!fs.existsSync(executable)) throw new Error(`Chrome executable is missing after installation: ${executable}`);
    console.log(`Chrome ready: ${executable}`);
  }
  ensureBrowser().catch(error => { console.error(error); process.exitCode = 1; });
}
