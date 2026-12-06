import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const outfile = path.join(tmpdir(), `jp-share-card-${process.pid}.mjs`);
await build({ entryPoints: [new URL('../src/share-card-renderer.ts', import.meta.url).pathname], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const { arrayBufferToDataUrl, extractShareImages, normalizeShareImageLink, renderShareCard, resourceUrlAbsolutePath, wrapShareText } = await import(pathToFileURL(outfile).href);

// A deterministic measuring/drawing context checks layout invariants without
// depending on platform fonts. Pixel appearance still needs an Obsidian check.
function drawingCanvas() {
  const calls = [];
  const context = {
    font: '10px serif',
    measureText(value) {
      const size = Number(this.font.match(/([\d.]+)px/)?.[1] || 10);
      return { width: Array.from(value).reduce((sum, char) => sum + (/[^\x00-\xff]/.test(char) ? size : size * 0.55), 0) };
    },
    fillText(text, x, y) { calls.push({ type: 'text', text, x, y, font: this.font }); },
    drawImage(image, x, y, width, height) { calls.push({ type: 'image', x, y, width, height }); },
    fillRect(x, y, width, height) { calls.push({ type: 'rect', color: this.fillStyle, x, y, width, height }); },
    setTransform() {}, save() {}, restore() {}, translate() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
  };
  const canvas = { width: 0, height: 0, getContext: () => context };
  return { canvas, context, calls };
}
const content = {
  blocks: [{ type: 'text', text: '银杏黄了。\n\nLittle moments are worth remembering.' }],
  date: '2026-11-19', timestamp: '08:42', weekday: '周四', month: '2026 年 11 月',
  tags: ['#生活碎片'], title: '分享此刻', subtitle: '记录生活，留住此刻',
};
const options = { template: 'paper', showDate: true, showTags: true, showAuthor: true, author: 'Hank' };

test('wrap keeps CJK, paragraph breaks and English word boundaries', () => {
  const { context } = drawingCanvas();
  context.font = '10px serif';
  assert.deepEqual(wrapShareText(context, '春夏秋冬\n\nhello world', 22), ['春夏', '秋冬', '', 'hell', 'o', 'worl', 'd']);
  assert.deepEqual(wrapShareText(context, 'hello world', 30), ['hello', 'world']);
});

test('giant words make progress, preserve Unicode code points, and obey width', () => {
  const { context } = drawingCanvas();
  const input = 'a'.repeat(5000) + '𠮷'.repeat(100);
  const lines = wrapShareText(context, input, 31);
  assert.equal(lines.join(''), input);
  assert.ok(lines.every(line => context.measureText(line).width <= 31));
  assert.throws(() => wrapShareText(context, input, 0), /positive/);
});

for (const template of ['paper', 'calendar', 'night']) {
  test(`${template}: 2x output includes text, signature and date`, () => {
    const { canvas, calls } = drawingCanvas();
    renderShareCard(canvas, content, { ...options, template });
    assert.equal(canvas.width, 780);
    assert.ok(canvas.height >= 960);
    const text = calls.filter(call => call.type === 'text').map(call => call.text).join('\n');
    assert.match(text, /银杏黄了/);
    assert.match(text, /Hank/);
    assert.match(text, /2026\.11\.19/);
    assert.match(text, /#生活碎片/);
    assert.equal(canvas.style, undefined, 'renderer leaves responsive sizing to CSS');
  });
  test(`${template}: hidden metadata is absent from exported pixels`, () => {
    const { canvas, calls } = drawingCanvas();
    renderShareCard(canvas, content, { ...options, template, showDate: false, showTags: false, showAuthor: false });
    const text = calls.filter(call => call.type === 'text').map(call => call.text).join('\n');
    assert.doesNotMatch(text, /2026|08:42|#生活碎片|Hank|周四/);
    assert.match(text, /银杏黄了/);
  });
}

test('images fit within the card, retain aspect ratio and follow the text', () => {
  const { canvas, calls } = drawingCanvas();
  renderShareCard(canvas, { ...content, blocks: [content.blocks[0], { type: 'image', image: { naturalWidth: 2400, naturalHeight: 1200 } }] }, options);
  const image = calls.find(call => call.type === 'image');
  assert.ok(image.width <= 326);
  assert.equal(image.width / image.height, 2);
  assert.ok(image.y > calls.find(call => call.text === '银杏黄了。').y);
  assert.ok((image.y + image.height) * 2 < canvas.height);
});

test('long content grows the image and excessive height fails before allocation', () => {
  const { canvas } = drawingCanvas();
  renderShareCard(canvas, content, options);
  const shortHeight = canvas.height;
  renderShareCard(canvas, { ...content, blocks: [{ type: 'text', text: '一段完整的长记录。\n'.repeat(50) }] }, options);
  assert.ok(canvas.height > shortHeight);
  const previousHeight = canvas.height;
  assert.throws(() => renderShareCard(canvas, { ...content, blocks: [{ type: 'text', text: '记录\n'.repeat(500) }] }, options), /too long/);
  assert.equal(canvas.height, previousHeight, 'unsafe pixel allocation never occurs');
});

test('completed task gets a localized label and blank signatures do not create a byline', () => {
  const { canvas, calls } = drawingCanvas();
  renderShareCard(canvas, { ...content, task: true, completed: true, taskLabel: '已完成任务' }, { ...options, author: '   ' });
  const text = calls.filter(call => call.type === 'text').map(call => call.text).join('\n');
  assert.match(text, /已完成任务/);
  assert.doesNotMatch(text, /记录生活，留住此刻/);
});

test('image link normalization strips alias, heading fragments and percent-encoding', () => {
  assert.equal(normalizeShareImageLink('Pasted%20image%2020260101.png'), 'Pasted image 20260101.png');
  assert.equal(normalizeShareImageLink('photo.png|300'), 'photo.png');
  assert.equal(normalizeShareImageLink('gallery#cover'), 'gallery');
  assert.equal(normalizeShareImageLink('attachments/a b.webp'), 'attachments/a b.webp');
  // Malformed percent-encoding falls back to the raw target instead of throwing.
  assert.equal(normalizeShareImageLink('100%iton.png'), '100%iton.png');
});

test('resource URL absolute path extraction decodes the filesystem path', () => {
  // Desktop resource URLs embed the ABSOLUTE filesystem path (no leading
  // separator, single slash after the instance id) — not vault-relative.
  assert.equal(
    resourceUrlAbsolutePath('app://0a1b2c/Users/me/MyVault/attachments/a.png?1735689600000'),
    'Users/me/MyVault/attachments/a.png',
  );
  assert.equal(
    resourceUrlAbsolutePath('app://0a1b2c/C:%5CUsers%5Cme%5CMyVault%5CPasted%20image%2020260101.png'),
    'C:\\Users\\me\\MyVault\\Pasted image 20260101.png',
  );
  assert.equal(
    resourceUrlAbsolutePath('app://0a1b2c/MyVault/deep/nested/b.gif'),
    'MyVault/deep/nested/b.gif',
  );
  assert.equal(resourceUrlAbsolutePath('https://example.com/a.png'), null);
  assert.equal(resourceUrlAbsolutePath('attachments/a.png'), null);
});

test('extractShareImages pulls targets straight from the markdown source', () => {
  // The exact production shape: standard markdown images with a folder path.
  const a = extractShareImages(
    '- 07:55 ![](Medias/2026-12-05_075506.jpg) 杭州的秋天在十二月份开始逐渐热烈',
    'tok',
  );
  assert.deepEqual(a.targets, ['Medias/2026-12-05_075506.jpg']);
  assert.match(a.marked, /tok0end/);
  assert.doesNotMatch(a.marked, /!\[\]/);

  // Multiple images keep document order.
  const b = extractShareImages('![](Medias/1.jpg) ![](Medias/2.png) 文字', 'tok');
  assert.deepEqual(b.targets, ['Medias/1.jpg', 'Medias/2.png']);
  assert.ok(b.marked.indexOf('tok0end') < b.marked.indexOf('tok1end'));
  assert.ok(b.marked.includes('文字'));

  // Wiki embeds: alias and resize suffix stripped.
  const c = extractShareImages('![[a.png|300]] ![[b.jpeg]]', 'tok');
  assert.deepEqual(c.targets, ['a.png', 'b.jpeg']);

  // Audio/video/unknown embeds stay untouched for the attachment marker.
  const d = extractShareImages('![[rec.m4a]] ![[note.pdf]] ![](movie.mp4)', 'tok');
  assert.deepEqual(d.targets, []);
  assert.ok(d.marked.includes('![[rec.m4a]]'));
  assert.ok(d.marked.includes('![](movie.mp4)'));

  // Remote images are extracted too (fetched by the loader, not guessed from DOM).
  const e = extractShareImages('![](https://example.com/a.png)', 'tok');
  assert.deepEqual(e.targets, ['https://example.com/a.png']);

  // Text without images is untouched.
  const f = extractShareImages('纯文字记录。', 'tok');
  assert.deepEqual(f.targets, []);
  assert.equal(f.marked, '纯文字记录。');
});

test('arrayBufferToDataUrl encodes bytes without any DOM involvement', () => {
  const bytes = new TextEncoder().encode('hello');
  assert.equal(arrayBufferToDataUrl(bytes.buffer, 'image/png'), 'data:image/png;base64,aGVsbG8=');
  // Larger than one btoa chunk (0x8000) still round-trips cleanly.
  const big = new Uint8Array(40000).fill(65);
  const url = arrayBufferToDataUrl(big.buffer, 'image/jpeg');
  assert.ok(url.startsWith('data:image/jpeg;base64,'));
  assert.ok(url.length > 50000);
});
