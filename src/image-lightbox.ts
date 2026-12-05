import { App, Modal } from 'obsidian';
import {
  clampTranslate,
  DOUBLE_TAP_SCALE,
  isTap,
  MIN_SCALE,
  Transform,
  zoomAroundPoint,
} from './lightbox-gesture';

/**
 * Fullscreen in-place image viewer for timeline bubbles: pinch / wheel zoom,
 * double-tap (or double-click) zoom, drag to pan when zoomed. Tapping the
 * backdrop or pressing Esc dismisses it without leaving the capture panel.
 * Returns false when the link target cannot be resolved to a vault file, so
 * the caller can fall back to opening the attachment in a tab.
 */
export function openImageLightbox(app: App, sourcePath: string, target: string): boolean {
  const linkpath = target.split('#')[0];
  const file = app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
  if (!file) return false;
  new ImageLightboxModal(app, app.vault.getResourcePath(file)).open();
  return true;
}

class ImageLightboxModal extends Modal {
  private t: Transform = { x: 0, y: 0, scale: 1 };

  constructor(app: App, private readonly src: string) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('jp-lightbox-modal');
    const overlay = this.contentEl.createDiv('jp-lightbox');
    const img = overlay.createEl('img', {
      attr: { src: this.src, alt: '', draggable: 'false' },
    });
    overlay.createDiv('jp-lightbox-close', (el) => {
      el.setText('×');
      el.setAttribute('aria-label', 'Close');
      el.addEventListener('click', () => this.close());
    });

    const apply = () => {
      img.style.transform = `translate(${this.t.x}px, ${this.t.y}px) scale(${this.t.scale})`;
      overlay.toggleClass('jp-lightbox--zoomed', this.t.scale > 1.01);
    };

    // Snap back to a clean state: reset offset at 1x, clamp panning otherwise.
    const settle = () => {
      if (this.t.scale <= MIN_SCALE + 0.01) {
        this.t = { x: 0, y: 0, scale: MIN_SCALE };
      } else {
        this.t = clampTranslate(this.t, overlay.clientWidth, overlay.clientHeight, img.clientWidth, img.clientHeight);
      }
      apply();
    };

    // ── Pointer gestures (touch + mouse) ────────────────────────────────
    const pointers = new Map<number, { x: number; y: number }>();
    let gestureStart: { at: number; x: number; y: number; multi: boolean } | null = null;
    let pinchStart: { dist: number; t0: Transform } | null = null;
    let lastTapAt = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let lastTouchAt = 0;
    let tapCloseTimer: number | null = null;

    const cancelTapClose = () => {
      if (tapCloseTimer !== null) {
        window.clearTimeout(tapCloseTimer);
        tapCloseTimer = null;
      }
    };

    overlay.addEventListener('pointerdown', (e) => {
      overlay.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      cancelTapClose();
      if (pointers.size === 1) {
        gestureStart = { at: performance.now(), x: e.clientX, y: e.clientY, multi: false };
      } else if (pointers.size === 2 && gestureStart) {
        gestureStart.multi = true;
        const [a, b] = Array.from(pointers.values());
        pinchStart = { dist: Math.hypot(a.x - b.x, a.y - b.y), t0: { ...this.t } };
      }
    });

    overlay.addEventListener('pointermove', (e) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      overlay.addClass('jp-lightbox--interacting');
      if (pinchStart && pointers.size >= 2) {
        const [a, b] = Array.from(pointers.values());
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        if (dist > 0) {
          this.t = zoomAroundPoint(pinchStart.t0, dist / pinchStart.dist, midX, midY);
        }
      } else if (this.t.scale > 1.01) {
        this.t = { ...this.t, x: this.t.x + (e.clientX - prev.x), y: this.t.y + (e.clientY - prev.y) };
      } else {
        return;
      }
      apply();
    });

    const endPointer = (e: PointerEvent, cancelled: boolean) => {
      pointers.delete(e.pointerId);
      if (pointers.size > 0) {
        if (pointers.size < 2) pinchStart = null;
        return;
      }
      overlay.removeClass('jp-lightbox--interacting');
      pinchStart = null;
      const gesture = gestureStart;
      gestureStart = null;
      settle();
      if (cancelled || !gesture || gesture.multi) return;
      if (e.pointerType === 'touch') lastTouchAt = performance.now();
      if (!isTap(gesture.at, performance.now(), e.clientX - gesture.x, e.clientY - gesture.y)) return;

      const now = performance.now();
      if (now - lastTapAt <= 300 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) <= 40) {
        // Double tap → toggle between fit and a zoomed-in view.
        cancelTapClose();
        lastTapAt = 0;
        if (this.t.scale > 1.01) {
          this.t = { x: 0, y: 0, scale: MIN_SCALE };
        } else {
          this.t = clampTranslate(
            zoomAroundPoint(this.t, DOUBLE_TAP_SCALE / this.t.scale, e.clientX, e.clientY),
            overlay.clientWidth, overlay.clientHeight, img.clientWidth, img.clientHeight,
          );
        }
        apply();
        return;
      }

      lastTapAt = now;
      lastTapX = e.clientX;
      lastTapY = e.clientY;
      if (e.pointerType === 'touch') {
        // Single tap on mobile dismisses; the delay leaves room for a
        // double-tap to cancel it and zoom instead.
        cancelTapClose();
        tapCloseTimer = window.setTimeout(() => {
          tapCloseTimer = null;
          this.close();
        }, 300);
      }
    };
    overlay.addEventListener('pointerup', (e) => endPointer(e, false));
    overlay.addEventListener('pointercancel', (e) => endPointer(e, true));

    // ── Mouse-specific interactions ─────────────────────────────────────
    overlay.addEventListener('dblclick', (e) => {
      // Touch devices already handle double-tap via pointer gestures.
      if (performance.now() - lastTouchAt < 500) return;
      cancelTapClose();
      if (this.t.scale > 1.01) {
        this.t = { x: 0, y: 0, scale: MIN_SCALE };
      } else {
        this.t = clampTranslate(
          zoomAroundPoint(this.t, DOUBLE_TAP_SCALE / this.t.scale, e.clientX, e.clientY),
          overlay.clientWidth, overlay.clientHeight, img.clientWidth, img.clientHeight,
        );
      }
      apply();
    });
    overlay.addEventListener('click', (e) => {
      // Touch devices dismiss via the tap timer; touch-generated click
      // events would double-fire right after it.
      if (performance.now() - lastTouchAt < 500) return;
      if (e.target === overlay) this.close(); // click on the backdrop only
    });
    overlay.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      this.t = clampTranslate(
        zoomAroundPoint(this.t, factor, e.clientX, e.clientY),
        overlay.clientWidth, overlay.clientHeight, img.clientWidth, img.clientHeight,
      );
      settle();
    }, { passive: false });

    overlay.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
