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

  const flush = () => {
    const imageNodes = run.filter(isImageEmbedNode);
    if (imageNodes.length >= 2) {
      const row = root.ownerDocument.createElement('div');
      row.className = 'jp-image-row';
      root.insertBefore(row, run[0]);
      const emptiedParents = new Set<Element>();
      for (const node of run) {
        if (isImageEmbedNode(node)) {
          if (node.parentNode && node.parentNode !== root) emptiedParents.add(node.parentNode as Element);
          row.appendChild(node);
        } else if (node.parentNode === root) {
          root.removeChild(node);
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
