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
const album = (n, id) => `<div id="${id}" class="jp-timeline-bubble"><p>${Array.from(
  { length: n }, (_, i) => embed(String(i + 1).padStart(2, '0')),
).join(' ')}</p></div>`;

test('albums of ≥5 images collapse to a 2x2 preview, expand on tap, collapse via chip', {
  skip: !existsSync(chrome) && 'Set CHROME_BIN to run browser checks',
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'jp-album-collapse-'));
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
      ${album(6, 'six')} ${album(3, 'three')} ${album(6, 'preset')}
      <script>window.onerror = (m, s, l, c, e) => {
        const p = document.createElement('pre'); p.id = 'page-error';
        p.textContent = m + ' @' + l + ':' + c + '\\n' + ((e && e.stack) || '');
        document.body.append(p); return false;
      };</script>
      <script>${script}</script><script>
        const clicks = [];
        // Mirror the real pipeline: group first, then collapse.
        const apply = (id, expanded) => {
          const root = document.getElementById(id);
          jpImageFlow.groupImageEmbeds(root);
          return jpImageFlow.applyAlbumCollapse(root, {
            expanded,
            expandLabel: 'Show all ({count})',
            collapseLabel: 'Collapse',
            onToggle: (v) => clicks.push(v),
          });
        };
        const six = apply('six', false);
        const three = apply('three', false);
        const preset = apply('preset', true);
        const root = document.getElementById('six');
        const state = () => ({
          rootClass: root.className,
          toggleText: root.querySelector('.jp-album-toggle').textContent,
          badgeText: root.querySelector('.jp-album-more').textContent,
          badgeShown: getComputedStyle(root.querySelector('.jp-album-more')).display !== 'none',
          rowDisplay: getComputedStyle(root.querySelector('.jp-image-row')).display,
          thumbFit: getComputedStyle(root.querySelector('.jp-image-row img')).objectFit,
          extraShown: getComputedStyle(root.querySelectorAll('.jp-album-extra')[0]).display !== 'none',
          previewShown: getComputedStyle(root.querySelectorAll('.jp-image-row .internal-embed')[3]).display !== 'none',
          visibleThumbs: Array.from(root.querySelectorAll('.jp-image-row .internal-embed'))
            .filter(el => getComputedStyle(el).display !== 'none').length,
        });
        const collapsed = state();
        // Tap the first thumbnail → album expands (capture handler intercepts).
        root.querySelector('.jp-image-row img').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        const expanded = state();
        // Tap the chip → collapses again.
        root.querySelector('.jp-album-toggle').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        const folded = state();
        const presetRoot = document.getElementById('preset');
        const output = document.createElement('output'); output.id = 'measurements';
        output.textContent = JSON.stringify({
          six, three, preset, collapsed, expanded, folded, clicks,
          presetToggle: presetRoot.querySelector('.jp-album-toggle').textContent,
        });
        document.body.append(output);
      </script>`);
    const { stdout } = await promisify(execFile)(chrome, [
      '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${path.join(directory, 'profile')}`, '--window-size=900,900',
      '--virtual-time-budget=2000', '--dump-dom', pathToFileURL(fixture).href,
    ], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
    const match = stdout.match(/<output id="measurements">([^<]+)<\/output>/);
    assert.ok(match, 'fixture script crashed: ' +
      (stdout.match(/<pre id="page-error">([\s\S]*?)<\/pre>/)?.[1] ?? 'no page error captured') +
      ' | stdout head: ' + stdout.slice(0, 300));
    const r = JSON.parse(match[1]);
    // Qualification: 6 images collapse, 3 don't, expanded preset accepted.
    assert.equal(r.six, true);
    assert.equal(r.three, false);
    assert.equal(r.preset, true);
    assert.equal(r.presetToggle, 'Collapse');
    // Collapsed state: grid preview of 4 square thumbs + "+2" badge.
    assert.equal(r.collapsed.rowDisplay, 'grid');
    assert.equal(r.collapsed.thumbFit, 'cover');
    assert.equal(r.collapsed.visibleThumbs, 4);
    assert.equal(r.collapsed.previewShown, true);
    assert.equal(r.collapsed.extraShown, false);
    assert.equal(r.collapsed.badgeText, '+2');
    assert.equal(r.collapsed.badgeShown, true);
    assert.equal(r.collapsed.toggleText, 'Show all (6)');
    assert.ok(r.collapsed.rootClass.includes('jp-album'));
    assert.ok(!r.collapsed.rootClass.includes('jp-album--expanded'));
    // Tapping a thumbnail expands: extras visible, badge gone, callback fired.
    assert.equal(r.expanded.rootClass.includes('jp-album--expanded'), true);
    assert.equal(r.expanded.visibleThumbs, 6);
    assert.equal(r.expanded.extraShown, true);
    assert.equal(r.expanded.badgeShown, false);
    assert.equal(r.expanded.toggleText, 'Collapse');
    // Chip folds it back.
    assert.equal(r.folded.visibleThumbs, 4);
    assert.equal(r.folded.toggleText, 'Show all (6)');
    assert.deepEqual(r.clicks, [true, false]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
