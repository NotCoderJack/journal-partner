import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const chrome = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// A portrait SVG with a real 800x1000 intrinsic size (tiny in bytes).
const photo = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='800' height='1000'%3E%3C/svg%3E";

test('mobile timeline caps embedded image height while desktop keeps natural height', {
  skip: !existsSync(chrome) && 'Set CHROME_BIN to run browser visibility checks',
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'jp-timeline-image-'));
  try {
    const css = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
    const fixture = path.join(directory, 'fixture.html');
    await writeFile(fixture, `<!doctype html><meta charset="utf-8"><style>${css}</style>
      <div id="mobile" class="is-mobile">
        <div class="jp-timeline-bubble">
          <div class="internal-embed image-embed" src="attachments/photo.jpg">
            <img id="mobile-img" src="${photo}" width="800" height="1000">
          </div>
        </div>
      </div>
      <div id="desktop">
        <div class="jp-timeline-bubble">
          <div class="internal-embed image-embed" src="attachments/photo.jpg">
            <img id="desktop-img" src="${photo}" width="800" height="1000">
          </div>
        </div>
      </div><script>
        const size = id => {
          const style = getComputedStyle(document.getElementById(id));
          return { maxHeight: style.maxHeight, width: style.width, height: style.height };
        };
        Promise.all([
          document.getElementById('mobile-img').decode().catch(() => {}),
          document.getElementById('desktop-img').decode().catch(() => {}),
        ]).then(() => {
          const output = document.createElement('output'); output.id = 'measurements';
          output.textContent = JSON.stringify({ mobile: size('mobile-img'), desktop: size('desktop-img') });
          document.body.append(output);
        });
      </script>`);
    const { stdout } = await promisify(execFile)(chrome, [
      '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${path.join(directory, 'profile')}`, '--window-size=1400,1000',
      '--virtual-time-budget=2000', '--dump-dom', pathToFileURL(fixture).href,
    ], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
    const match = stdout.match(/<output id="measurements">([^<]+)<\/output>/);
    assert.ok(match);
    const result = JSON.parse(match[1]);
    // Mobile scope: height is capped at 200px and the image keeps its
    // 800:1000 aspect ratio (width scales down to 160px).
    assert.equal(result.mobile.maxHeight, '200px');
    assert.equal(result.mobile.height, '200px');
    assert.equal(result.mobile.width, '160px');
    // Desktop scope: no cap, intrinsic size preserved.
    assert.equal(result.desktop.maxHeight, 'none');
    assert.equal(result.desktop.height, '1000px');
  } finally {
    assert.ok(directory.startsWith(path.join(tmpdir(), 'jp-timeline-image-')));
    await rm(directory, { recursive: true, force: true });
  }
});
