// Render may restore node_modules without Puppeteer's default browser cache.
// Install the browser into the deploy's application directory on every build.
if (process.env.RENDER) {
  const path = require('path');
  const fs = require('fs');
  const { spawnSync } = require('child_process');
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
  if (!fs.existsSync(executable)) {
    const cli = path.join(path.dirname(puppeteerEntry), 'node', 'cli.js');
    const result = spawnSync(process.execPath, [cli, 'browsers', 'install', 'chrome'], { stdio: 'inherit', env: process.env });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
  }
  if (!fs.existsSync(executable)) throw new Error(`Chrome installation completed but executable is missing: ${executable}`);
  console.log(`Chrome ready: ${executable}`);
}
