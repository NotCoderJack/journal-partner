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

// Fully percent-encoded SVG data URIs — raw quotes inside data URIs make
// Image() probes fail to decode, which would silently skip shape refinement.
const portraitPhoto = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22300%22%20height%3D%22400%22%3E%3C%2Fsvg%3E";
const tallScreenshot = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22150%22%20height%3D%22900%22%3E%3C%2Fsvg%3E";
const squarePhoto = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22300%22%20height%3D%22300%22%3E%3C%2Fsvg%3E";
const embed = (src) => `<span class="internal-embed image-embed" src="attachments/x.png"><img src="${src}"></span>`;
const longText = '这是一段足够长的文字用来触发长文模板。'.repeat(30);

test('card layout engine applies editorial templates with crop and plate branches', {
  skip: !existsSync(chrome) && 'Set CHROME_BIN to run browser checks',
}, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'jp-card-layout-'));
  try {
    const css = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
    const bundled = await build({
      entryPoints: [new URL('../src/card-layout.ts', import.meta.url).pathname],
      bundle: true,
      format: 'iife',
      globalName: 'jpCardLayout',
      write: false,
      logLevel: 'silent',
    });
    const script = bundled.outputFiles[0].text;
    const fixture = path.join(directory, 'fixture.html');
    await writeFile(fixture, `<!doctype html><meta charset="utf-8"><style>${css}</style>
      <div id="album" class="jp-timeline-bubble"><div class="jp-image-row">${Array.from({ length: 6 }, () => embed(portraitPhoto)).join(' ')}</div></div>
      <div id="figurePhoto" class="jp-timeline-bubble"><p>记录杭州的实际体感，现在夜里十五度。</p><p>${embed(portraitPhoto)}</p></div>
      <div id="figureShot" class="jp-timeline-bubble"><p>记录杭州的实际体感。</p><p>${embed(tallScreenshot)}</p></div>
      <div id="gallery" class="jp-timeline-bubble"><div class="jp-image-row">${embed(squarePhoto)} ${embed(squarePhoto)}</div></div>
      <div id="mosaic" class="jp-timeline-bubble"><div class="jp-image-row">${embed(portraitPhoto)} ${embed(squarePhoto)} ${embed(squarePhoto)}</div></div>
      <div id="brief" class="jp-timeline-bubble"><p>27年1月，6250份。</p></div>
      <div id="essay" class="jp-timeline-bubble"><p>${longText}</p></div>
      <div id="audio" class="jp-timeline-bubble"><p>一段语音。</p><span class="internal-embed audio-embed"><audio controls src="app://x.m4a"></audio></span></div>
      <script>window.onerror = (m, s, l, c, e) => {
        const p = document.createElement('pre'); p.id = 'page-error';
        p.textContent = m + ' @' + l + ':' + c + '\\n' + ((e && e.stack) || '');
        document.body.append(p); return false;
      };</script>
      <script>${script}</script><script>
        const ids = ['album', 'figurePhoto', 'figureShot', 'gallery', 'mosaic', 'brief', 'essay', 'audio'];
        const templates = {};
        for (const id of ids) templates[id] = jpCardLayout.applyCardLayout(document.getElementById(id));
        ids.forEach(id => jpCardLayout.refineImageShapes(document.getElementById(id)));
        setTimeout(() => {
          const cs = (id, sel, prop) => {
            const rootEl = document.getElementById(id);
            const el = sel ? rootEl.querySelector(sel) : rootEl;
            return el ? getComputedStyle(el)[prop] : null;
          };
          const bubble = id => document.getElementById(id);
          const shape = id => bubble(id).getAttribute('data-img-shape');
          const output = document.createElement('output'); output.id = 'measurements';
          output.textContent = JSON.stringify({
            templates,
            albumClass: bubble('album').className,
            figureShape: shape('figurePhoto'),
            figureCropRatio: cs('figurePhoto', '.internal-embed img', 'aspectRatio'),
            figureCropFit: cs('figurePhoto', '.internal-embed img', 'objectFit'),
            shotShape: shape('figureShot'),
            shotPlateBorder: cs('figureShot', '.internal-embed', 'borderTopWidth'),
            shotPlateBg: cs('figureShot', '.internal-embed', 'backgroundColor'),
            shotFit: cs('figureShot', '.internal-embed img', 'objectFit'),
            galleryGrid: cs('gallery', '.jp-image-row', 'display'),
            galleryRatio: cs('gallery', '.jp-image-row img', 'aspectRatio'),
            mosaicRatio: cs('mosaic', '.jp-image-row img:first-child', 'aspectRatio'),
            briefRule: cs('brief', null, 'borderLeftWidth'),
            briefFont: cs('brief', null, 'fontFamily'),
            essayAlign: cs('essay', null, 'textAlign'),
            audioClass: bubble('audio').className,
            audioWidth: cs('audio', 'audio', 'width'),
          });
          document.body.append(output);
        }, 600);
      </script>`);
    const { stdout } = await promisify(execFile)(chrome, [
      '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      `--user-data-dir=${path.join(directory, 'profile')}`, '--window-size=900,900',
      '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(fixture).href,
    ], { timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
    const err = stdout.match(/<pre id="page-error">([\s\S]*?)<\/pre>/);
    const match = stdout.match(/<output id="measurements">([^<]+)<\/output>/);
    assert.ok(match, 'fixture script crashed: ' + (err?.[1] ?? 'no page error captured'));
    const r = JSON.parse(match[1]);
    // Template decisions
    assert.equal(r.templates.album, 'album');
    assert.equal(r.templates.figurePhoto, 'figure');
    assert.equal(r.templates.gallery, 'gallery');
    assert.equal(r.templates.mosaic, 'mosaic');
    assert.equal(r.templates.brief, 'brief');
    assert.equal(r.templates.essay, 'essay');
    assert.ok(r.albumClass.includes('jp-card') && !r.albumClass.includes('jp-card--'));
    // Figure photo branch: portrait crop
    assert.equal(r.figureShape, 'portrait');
    assert.equal(r.figureCropRatio, '4 / 5');
    assert.equal(r.figureCropFit, 'cover');
    // Figure screenshot branch: figure plate, contained
    assert.equal(r.shotShape, 'tall');
    assert.equal(r.shotPlateBorder, '1px');
    assert.notEqual(r.shotPlateBg, 'rgba(0, 0, 0, 0)');
    assert.equal(r.shotFit, 'contain');
    // Gallery / mosaic grids
    assert.equal(r.galleryGrid, 'grid');
    assert.equal(r.galleryRatio, '1 / 1');
    assert.equal(r.mosaicRatio, '4 / 3');
    // Brief standfirst + essay justification
    assert.equal(r.briefRule, '3px');
    assert.ok(r.briefFont.includes('Songti SC'));
    assert.equal(r.essayAlign, 'justify');
    // Audio modifier
    assert.ok(r.audioClass.includes('jp-card--audio'));
    // width:100% resolves to used px — anything but the 300px default.
    assert.notEqual(r.audioWidth, '300px');
    assert.ok(r.audioWidth.endsWith('px'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
