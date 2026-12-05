import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'esbuild';

const chrome = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const photo = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='200'%3E%3C/svg%3E";
const embed = (name) =>
  `<span class="internal-embed image-embed" src="attachments/${name}.png"><img src="${photo}"></span>`;

test('consecutive image embeds merge into flex rows, mixed text entries stay untouched', {
  skip: !existsSync(chrome) && 'Set CHROME_BIN to run browser checks',
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'jp-image-flow-'));
  try {
    const css = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
    const bundled = await build({
      entryPoints: [new URL('../src/image-flow.ts', import.meta.url).pathname],
      bundle: true,
      format: 'iife',
      globalName: 'jpImageFlow',
      write: false,
      logLevel: 'silent',
    });
    const script = bundled.outputFiles[0].text;
    const fixture = path.join(directory, 'fixture.html');
    await writeFile(fixture, `<!doctype html><meta charset="utf-8"><style>${css}</style>
      <div id="album" class="jp-timeline-bubble">
        <p>${embed('a')}</p>
        <p>${embed('b')}</p>
        <p>${embed('c')}</p>
      </div>
      <div id="mixed" class="jp-timeline-bubble">
        <p>hello ${embed('a')} world</p>
        <p>${embed('b')}</p>
      </div>
      <div id="pair" class="jp-timeline-bubble">
        <p>text before</p>
        ${embed('a')}<br>${embed('b')}
        <p>text after</p>
      </div>
      <script>${script}</script><script>
        const describe = id => {
          const root = document.getElementById(id);
          const rows = jpImageFlow.groupImageEmbeds(root);
          return {
            rows,
            rowImages: Array.from(root.querySelectorAll('.jp-image-row img')).length,
            flex: rows > 0 ? getComputedStyle(root.querySelector('.jp-image-row')).display : null,
            emptyLeftovers: Array.from(root.children).filter(el =>
              el.tagName === 'P' && !el.querySelector('img') && !el.textContent.trim()).length,
            text: root.textContent.trim(),
          };
        };
        const output = document.createElement('output'); output.id = 'measurements';
        output.textContent = JSON.stringify({ album: describe('album'), mixed: describe('mixed'), pair: describe('pair') });
        document.body.append(output);
      </script>`);
    const { stdout } = await promisify(execFile)(chrome, [
      '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${path.join(directory, 'profile')}`, '--window-size=900,900',
      '--virtual-time-budget=2000', '--dump-dom', pathToFileURL(fixture).href,
    ], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
    const match = stdout.match(/<output id="measurements">([^<]+)<\/output>/);
    assert.ok(match);
    const { album, mixed, pair } = JSON.parse(match[1]);
    // Three paragraph-wrapped images collapse into one flex row.
    assert.equal(album.rows, 1);
    assert.equal(album.rowImages, 3);
    assert.equal(album.flex, 'flex');
    assert.equal(album.emptyLeftovers, 0);
    // Text+image entries are never regrouped.
    assert.equal(mixed.rows, 0);
    assert.equal(mixed.text, 'hello  world');
    // Images straddling text nodes and <br> glue group together, text intact.
    assert.equal(pair.rows, 1);
    assert.equal(pair.rowImages, 2);
    assert.equal(pair.text, 'text beforetext after');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
