import type { App } from 'obsidian';

/**
 * Fullscreen in-place image viewer for timeline bubbles: the image is shown
 * fit-to-screen on a dark overlay; tapping anywhere (or × / Esc) dismisses it
 * without leaving the capture panel. Deliberately gesture-free — the overlay
 * is appended to <body> so no Obsidian modal sizing can shrink it.
 * Returns false when the link target cannot be resolved to a vault file, so
 * the caller can fall back to opening the attachment in a tab.
 */
export function openImageLightbox(app: App, sourcePath: string, target: string): boolean {
  const linkpath = target.split('#')[0];
  const file = app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
  if (!file) return false;

  const overlay = document.body.createDiv('jp-lightbox');
  overlay.createEl('img', {
    attr: { src: app.vault.getResourcePath(file), alt: '', draggable: 'false' },
  });
  const closeButton = overlay.createDiv('jp-lightbox-close');
  closeButton.setText('×');
  closeButton.setAttribute('aria-label', 'Close');

  const close = () => {
    overlay.remove();
    window.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  closeButton.addEventListener('click', (e) => {
    e.stopPropagation();
    close();
  });
  overlay.addEventListener('click', close);
  overlay.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', onKey);
  return true;
}
