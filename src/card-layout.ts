/**
 * Card layout engine — content-aware editorial templates for timeline
 * bubbles (magazine/newspaper typography).
 *
 * Framework-free on purpose: this file is also bundled into headless-Chrome
 * tests that run without Obsidian, so it must not import 'obsidian' nor rely
 * on Obsidian's DOM prototypes (addClass / createDiv …) — use classList and
 * document.createElement only.
 */

export interface CardMetrics {
  /** Non-whitespace characters across the bubble. */
  textLength: number;
  /** Top-level block elements (p / ul / ol / blockquote / headings / pre). */
  paragraphs: number;
  /** Images inside the bubble (grouped rows and inline embeds). */
  imageCount: number;
  /** Audio embeds / players. */
  audioCount: number;
  /** Markdown task checkbox present. */
  hasTask: boolean;
}

export type CardTemplate =
  | 'standard'
  | 'brief'
  | 'essay'
  | 'figure'
  | 'gallery'
  | 'mosaic'
  | 'album';

/** Pure-text entries at or below this length render as serif standfirst notes. */
export const BRIEF_MAX_CHARS = 48;
/** Pure-text entries at or above either threshold render as essays. */
export const ESSAY_MIN_CHARS = 320;
export const ESSAY_MIN_PARAGRAPHS = 4;
/** Figure entries above this length qualify for the wide two-column split. */
export const FIGURE_SPLIT_MIN_CHARS = 120;

const BLOCK_TAGS = new Set(['P', 'UL', 'OL', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE']);

export function measureCardMetrics(root: HTMLElement): CardMetrics {
  let paragraphs = 0;
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((node as Element).tagName)) {
      paragraphs += 1;
    }
  }
  return {
    textLength: (root.textContent ?? '').replace(/\s/g, '').length,
    paragraphs,
    imageCount: root.querySelectorAll('img').length,
    audioCount: root.querySelectorAll('audio').length,
    hasTask: root.querySelector('input[type="checkbox"], .task-list-item') !== null,
  };
}

/**
 * Pick the editorial template for a bubble. Media shapes win over text
 * shapes; albums (≥5 images) keep their dedicated collapse treatment.
 */
export function decideCardTemplate(m: CardMetrics): CardTemplate {
  if (m.imageCount >= 5) return 'album';
  if (m.imageCount >= 3) return 'mosaic';
  if (m.imageCount === 2) return 'gallery';
  if (m.imageCount === 1) return 'figure';
  if (m.audioCount > 0 || m.hasTask) return 'standard';
  if (m.textLength <= BRIEF_MAX_CHARS) return 'brief';
  if (m.textLength >= ESSAY_MIN_CHARS || m.paragraphs >= ESSAY_MIN_PARAGRAPHS) return 'essay';
  return 'standard';
}

/** Natural-width/height ratio → editorial shape class. */
export type ImageShape = 'tall' | 'portrait' | 'square' | 'landscape' | 'wide';

export function shapeOf(ratio: number): ImageShape {
  if (ratio < 0.45) return 'tall';
  if (ratio < 0.9) return 'portrait';
  if (ratio <= 1.1) return 'square';
  if (ratio <= 1.9) return 'landscape';
  return 'wide';
}

/**
 * Remove every trace of the engine from a bubble (classes, data attributes,
 * figure body wrapper) — used when the engine is switched off in place.
 */
export function resetCardLayout(root: HTMLElement): void {
  root.classList.remove(...Array.from(root.classList).filter((c) => c.startsWith('jp-card')));
  root.removeAttribute('data-img-shape');
  root.removeAttribute('data-img-count');
  root.removeAttribute('data-has-text');
  root.querySelectorAll('.jp-card-body').forEach((body) => {
    const parent = body.parentNode;
    if (!parent) return;
    while (body.firstChild) parent.insertBefore(body.firstChild, body);
    body.remove();
  });
}

/**
 * Measure, decide and stamp the template onto the bubble. Returns the chosen
 * template ('album' adds no class — the album collapse owns that look).
 */
export function applyCardLayout(root: HTMLElement): CardTemplate {
  const metrics = measureCardMetrics(root);
  const template = decideCardTemplate(metrics);
  resetCardLayout(root);
  root.classList.add('jp-card');
  if (template !== 'album' && template !== 'standard') {
    root.classList.add(`jp-card--${template}`);
  }
  if (metrics.audioCount > 0) root.classList.add('jp-card--audio');
  root.setAttribute('data-img-count', String(metrics.imageCount));
  if (template === 'figure') wrapFigureBody(root, metrics);
  return template;
}

/**
 * Figure split prep: move everything except the image into a `.jp-card-body`
 * wrapper so the wide layout can place text and image side by side.
 */
function wrapFigureBody(root: HTMLElement, metrics: CardMetrics): void {
  const figureNodes: Element[] = [];
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    const isImageHolder =
      el.classList.contains('jp-image-row') ||
      (el.matches('.internal-embed') && el.querySelector('img') !== null) ||
      (el.querySelector('.internal-embed img') !== null && (el.textContent ?? '').trim().length === 0);
    if (isImageHolder) figureNodes.push(el);
  }
  const textLength = (root.textContent ?? '').replace(/\s/g, '').length;
  root.setAttribute(
    'data-has-text',
    textLength >= FIGURE_SPLIT_MIN_CHARS && figureNodes.length > 0 ? 'true' : 'false',
  );
  if (figureNodes.length === 0 || metrics.textLength === 0) return;
  const body = root.ownerDocument.createElement('div');
  body.className = 'jp-card-body';
  root.insertBefore(body, root.firstChild);
  for (const node of Array.from(root.childNodes)) {
    if (node === body || figureNodes.includes(node as Element)) continue;
    body.appendChild(node);
  }
}

/**
 * Two-phase refinement: probe the natural ratios of the bubble's images and
 * stamp `data-img-shape` on the bubble ('mixed' when they disagree). Before
 * this runs, CSS renders a neutral stand-in; the attribute flip then applies
 * the crop (photos) or figure plate (screenshots) branch.
 */
export function refineImageShapes(root: HTMLElement): void {
  const imgs = Array.from(root.querySelectorAll('img'));
  if (imgs.length === 0) return;
  let pending = imgs.length;
  const ratios: number[] = [];
  const finish = () => {
    if (ratios.length === 0) return;
    const shapes = ratios.map(shapeOf);
    const uniform = shapes.every((s) => s === shapes[0]);
    root.setAttribute('data-img-shape', uniform ? shapes[0] : 'mixed');
  };
  for (const img of imgs) {
    const cached = parseFloat(img.getAttribute('data-jp-ratio') ?? '');
    if (Number.isFinite(cached) && cached > 0) {
      ratios.push(cached);
      pending -= 1;
      continue;
    }
    const probe = new Image();
    probe.onload = () => {
      const ratio = probe.naturalWidth / Math.max(1, probe.naturalHeight);
      img.setAttribute('data-jp-ratio', String(ratio));
      ratios.push(ratio);
      pending -= 1;
      if (pending === 0) finish();
    };
    probe.onerror = () => {
      pending -= 1;
      if (pending === 0) finish();
    };
    probe.src = img.currentSrc || img.src;
  }
  if (pending === 0) finish();
}
