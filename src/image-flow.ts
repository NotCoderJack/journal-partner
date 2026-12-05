/**
 * Timeline image flow: group consecutive image-only embeds into flex rows so
 * narrow photos share a line (2–3 per row) instead of stacking vertically.
 * No Obsidian imports — this file is also bundled into headless-Chrome tests.
 */

/** An element whose content is just image embed(s) (no meaningful text). */
export function isImageEmbedNode(node: Node): node is Element {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  const embed = el.matches('.internal-embed') ? el : el.querySelector('.internal-embed');
  if (!embed || !embed.querySelector('img')) return false;
  const remainder = el.cloneNode(true) as Element;
  remainder.querySelectorAll('.internal-embed').forEach((e) => e.remove());
  return (remainder.textContent ?? '').trim().length === 0;
}

/** Whitespace text or an empty element — glue between adjacent images. */
function isJoinerNode(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.ELEMENT_NODE) {
    return (node.textContent ?? '').trim().length === 0;
  }
  return false;
}

/**
 * Walk the top level of `root` and wrap every run of ≥2 adjacent image nodes
 * into a `jp-image-row` flex container. Mixed text+image content is left
 * untouched (those images already flow inline via CSS). Returns the number of
 * rows created.
 */
export function groupImageEmbeds(root: HTMLElement): number {
  let rows = 0;
  let run: Node[] = [];

  /** Every image embed inside `node`, in document order (`node` itself counts). */
  const imageEmbedsOf = (node: Node): Element[] => {
    if (node.nodeType !== Node.ELEMENT_NODE) return [];
    const el = node as Element;
    if (el.matches('.internal-embed') && el.querySelector('img')) return [el];
    return Array.from(el.querySelectorAll('.internal-embed')).filter((e) => e.querySelector('img'));
  };

  const flush = () => {
    // Flatten every embed in the run into one row, ignoring the paragraph
    // boundaries between pure-image nodes — `![[a]] ![[b]]` in one line and
    // one image per line must produce the same album.
    const embeds = run.flatMap(imageEmbedsOf);
    if (embeds.length >= 2) {
      const row = root.ownerDocument.createElement('div');
      row.className = 'jp-image-row';
      root.insertBefore(row, run[0]);
      const emptiedParents = new Set<Element>();
      for (const node of run) {
        for (const embed of imageEmbedsOf(node)) {
          const parent = embed.parentNode;
          if (parent && parent !== row && parent !== root) emptiedParents.add(parent as Element);
          row.appendChild(embed);
        }
        // Joiners (whitespace text, <br>) and now-empty pure-image
        // containers disappear along with the run they glued together.
        if (node.nodeType === Node.TEXT_NODE) {
          if (node.parentNode === root) root.removeChild(node);
        } else if (node.parentNode === root) {
          const el = node as Element;
          if (!el.querySelector('img, audio, video') && (el.textContent ?? '').trim().length === 0) {
            root.removeChild(el);
          }
        }
      }
      // Drop paragraphs/divs that gave up their only content to the row.
      for (const parent of emptiedParents) {
        if (
          parent.isConnected &&
          !parent.querySelector('img, audio, video') &&
          (parent.textContent ?? '').trim().length === 0
        ) {
          parent.remove();
        }
      }
      rows += 1;
    }
    run = [];
  };

  for (const node of Array.from(root.childNodes)) {
    if (isImageEmbedNode(node) || isJoinerNode(node)) {
      run.push(node);
    } else {
      flush();
    }
  }
  flush();
  return rows;
}

/** Images at or above this count collapse the album into a preview grid. */
export const ALBUM_COLLAPSE_THRESHOLD = 5;
/** Thumbnails visible in the collapsed preview (WeChat-style 2×2). */
export const ALBUM_PREVIEW_COUNT = 4;

export interface AlbumCollapseOptions {
  /** Current expanded state; flipped in place when the user toggles. */
  expanded: boolean;
  /** Ready-made i18n label for the "show all" toggle (collapsed state). */
  expandLabel: string;
  /** Ready-made i18n label for the "collapse" toggle (expanded state). */
  collapseLabel: string;
  /** Called after the user expands or collapses, for state persistence. */
  onToggle: (expanded: boolean) => void;
}

/**
 * WeChat-style album collapse for an entry whose images grouped into a single
 * row: at ALBUM_COLLAPSE_THRESHOLD images the row becomes a 2×2 square-thumb
 * preview with a "+N" badge; tapping any thumbnail expands the full album,
 * and a collapse chip appears while expanded. Returns false when the bubble
 * does not qualify (fewer images, or images spread over multiple rows).
 */
export function applyAlbumCollapse(root: HTMLElement, opts: AlbumCollapseOptions): boolean {
  const rows = Array.from(root.querySelectorAll('.jp-image-row'));
  if (rows.length !== 1) return false;
  const images = Array.from(rows[0].querySelectorAll('img'));
  if (images.length < ALBUM_COLLAPSE_THRESHOLD) return false;

  root.classList.add('jp-album');
  for (let i = ALBUM_PREVIEW_COUNT; i < images.length; i++) {
    // Hide the whole embed, not just the img — an empty embed would still
    // occupy a grid cell in the collapsed preview.
    const hidden = images[i].closest('.internal-embed') ?? images[i];
    hidden.classList.add('jp-album-extra');
  }
  // "+N" badge on the tail of the collapsed preview.
  const tail = images[ALBUM_PREVIEW_COUNT - 1].closest('.internal-embed') ?? images[ALBUM_PREVIEW_COUNT - 1];
  tail.classList.add('jp-album-preview-tail');
  const more = root.ownerDocument.createElement('span');
  more.className = 'jp-album-more';
  more.textContent = `+${images.length - ALBUM_PREVIEW_COUNT}`;
  tail.appendChild(more);

  const toggle = root.ownerDocument.createElement('button');
  toggle.type = 'button';
  toggle.className = 'jp-album-toggle';
  rows[rows.length - 1].after(toggle);

  const render = () => {
    root.classList.toggle('jp-album--expanded', opts.expanded);
    toggle.textContent = opts.expanded
      ? opts.collapseLabel
      : opts.expandLabel.replace('{count}', String(images.length));
  };
  const setExpanded = (expanded: boolean) => {
    opts.expanded = expanded;
    render();
    opts.onToggle(expanded);
  };

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    setExpanded(!opts.expanded);
  });
  // While collapsed, tapping a thumbnail expands the album instead of
  // opening the lightbox; capture phase beats the per-embed click handlers.
  root.addEventListener('click', (e) => {
    if (opts.expanded) return;
    const target = e.target as Element | null;
    if (target && target.closest('.jp-image-row')) {
      e.stopPropagation();
      e.preventDefault();
      setExpanded(true);
    }
  }, true);

  render();
  return true;
}
