import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const INSTALLED = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FOR_TESTING = 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const CACHES = ['.cache/puppeteer/chrome', 'Library/Caches/ms-playwright'];

const namesIn = dir => { try { return readdirSync(dir); } catch { return []; } };
const buildOf = name => name.match(/^(?:mac_arm|mac)-([\d.]+)$|^chromium-(\d+)$/)?.slice(1).find(Boolean) ?? null;

/** The Chrome a check drives: `CLAUDE_BOARD_CHROME_BIN`, else the newest Chrome for Testing
 * Puppeteer or Playwright keeps in `home`, else the installed one. A headless copy of the
 * installed Chrome registers as the reader's own app and takes the front from it, so theirs
 * looks frozen; Chrome for Testing is an app of its own (QUIRKS.md "A headless copy of the
 * installed Chrome takes the front from the reader's own"). */
export function chromePath({ env = process.env, home = homedir() } = {}) {
  if (env.CLAUDE_BOARD_CHROME_BIN) return env.CLAUDE_BOARD_CHROME_BIN;
  for (const cache of CACHES) {
    const builds = namesIn(path.join(home, cache)).filter(buildOf)
      .sort((a, b) => buildOf(b).localeCompare(buildOf(a), 'en', { numeric: true }));
    for (const build of builds) {
      for (const arch of namesIn(path.join(home, cache, build))) {
        const bin = path.join(home, cache, build, arch, FOR_TESTING);
        if (existsSync(bin)) return bin;
      }
    }
  }
  return INSTALLED;
}
