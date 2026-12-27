// Declarative display engine for the G2 (576×288, 4-bit green).
// Pages are described as container specs; the engine decides between a full
// rebuild (layout changed) and cheap in-place text upgrades / image pushes,
// and mirrors everything into a DOM preview on the phone.
import {
  type EvenAppBridge, CreateStartUpPageContainer, RebuildPageContainer, TextContainerProperty,
  TextContainerUpgrade, ListContainerProperty, ListItemContainerProperty, ImageContainerProperty,
  ImageRawDataUpdate, ImageRawDataUpdateResult, StartUpPageCreateResult,
} from '@evenrealities/even_hub_sdk';

export const W = 576, H = 288;

interface Box { id: number; name: string; x: number; y: number; w: number; h: number }
export interface TextSpec extends Box { kind: 'text'; content: string; color?: number; border?: number; /** inner padding (default 6 with border, 0 without) */ pad?: number; capture?: boolean }
export interface ListSpec extends Box { kind: 'list'; items: string[]; capture?: boolean }
export interface ImageSpec extends Box {
  kind: 'image';
  /** Changes in `key` trigger a re-fetch + push. */
  key: string;
  load: () => Promise<Uint8Array>;
}
export type Spec = TextSpec | ListSpec | ImageSpec;
export interface PageSpec { key: string; items: Spec[] }

const layoutSig = (p: PageSpec) =>
  p.key + '|' + p.items.map((c) => `${c.kind}:${c.id}:${c.name}:${c.x},${c.y},${c.w},${c.h}:${c.kind === 'list' ? c.items.join('\u0001') : ''}${c.kind === 'text' ? `:${c.border ?? 0}:${c.pad ?? ''}` : ''}`).join(';');

export class Display {
  private created = false;
  private sig = '';
  private texts = new Map<string, { content: string; color?: number }>();
  private imgKeys = new Map<string, string>();
  private imgQueue: Promise<unknown> = Promise.resolve();
  /** Timestamp of the last rebuild; input arriving right after is ignored (ghost events). */
  lastRebuild = 0;

  constructor(private bridge: EvenAppBridge | null, private mirror: Mirror) {}

  async render(page: PageSpec) {
    const sig = layoutSig(page);
    if (sig !== this.sig) await this.rebuild(page, sig);
    else await this.patch(page);
    this.pushImages(page);
  }

  private async rebuild(page: PageSpec, sig: string) {
    this.sig = sig;
    this.texts.clear();
    this.imgKeys.clear();
    this.lastRebuild = Date.now();
    this.mirror.layout(page);
    for (const c of page.items) if (c.kind === 'text') this.texts.set(c.name, { content: c.content, color: c.color });
    if (!this.bridge) return;

    const textObject = page.items.filter((c): c is TextSpec => c.kind === 'text').map((c) => new TextContainerProperty({
      containerID: c.id, containerName: c.name, xPosition: c.x, yPosition: c.y, width: c.w, height: c.h,
      content: c.content.slice(0, 1000), isEventCapture: c.capture ? 1 : 0, textColor: c.color ?? 4,
      borderWidth: c.border ? 1 : 0, borderColor: c.border ?? 0, borderRadius: c.border ? 6 : 0, paddingLength: c.pad ?? (c.border ? 6 : 0),
    }));
    const listObject = page.items.filter((c): c is ListSpec => c.kind === 'list').map((c) => new ListContainerProperty({
      containerID: c.id, containerName: c.name, xPosition: c.x, yPosition: c.y, width: c.w, height: c.h,
      isEventCapture: c.capture ? 1 : 0, borderWidth: 0, paddingLength: 4,
      itemContainer: new ListItemContainerProperty({
        itemCount: c.items.length, itemWidth: c.w - 8, isItemSelectBorderEn: 1, itemName: c.items.map((s) => s.slice(0, 64)),
      }),
    }));
    const imageObject = page.items.filter((c): c is ImageSpec => c.kind === 'image').map((c) => new ImageContainerProperty({
      containerID: c.id, containerName: c.name, xPosition: c.x, yPosition: c.y, width: c.w, height: c.h,
    }));
    const body = { containerTotalNum: textObject.length + listObject.length + imageObject.length, textObject, listObject, imageObject };

    if (!this.created) {
      const r = await this.bridge.createStartUpPageContainer(new CreateStartUpPageContainer(body));
      // A WebView reload keeps the glasses page alive → create fails, rebuild works.
      if (r !== StartUpPageCreateResult.success) await this.bridge.rebuildPageContainer(new RebuildPageContainer(body));
      this.created = true;
    } else {
      await this.bridge.rebuildPageContainer(new RebuildPageContainer(body));
    }
  }

  private async patch(page: PageSpec) {
    for (const c of page.items) {
      if (c.kind !== 'text') continue;
      const prev = this.texts.get(c.name);
      if (prev && prev.content === c.content && prev.color === c.color) continue;
      this.texts.set(c.name, { content: c.content, color: c.color });
      this.mirror.text(c);
      await this.bridge?.textContainerUpgrade(new TextContainerUpgrade({
        containerID: c.id, containerName: c.name, content: c.content.slice(0, 2000), textColor: c.color ?? 4,
      }));
    }
  }

  /** Images go through a serial queue: the host rejects concurrent image transfers. */
  private pushImages(page: PageSpec) {
    for (const c of page.items) {
      if (c.kind !== 'image' || this.imgKeys.get(c.name) === c.key) continue;
      this.imgKeys.set(c.name, c.key);
      const sig = this.sig;
      this.imgQueue = this.imgQueue.then(async () => {
        if (sig !== this.sig) return; // page changed while waiting
        try {
          const png = await c.load();
          if (sig !== this.sig) return;
          this.mirror.image(c, png);
          if (this.bridge) {
            const r = await this.bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: c.id, containerName: c.name, imageData: Array.from(png) }));
            if (r !== ImageRawDataUpdateResult.success) { console.warn('image', c.name, r); this.imgKeys.delete(c.name); }
          }
        } catch (e) {
          console.warn('image load failed', c.name, e);
          this.imgKeys.delete(c.name);
        }
      });
    }
  }

  /** Resolves once every queued image transfer has finished. */
  imagesIdle() { return this.imgQueue; }

  /** Force images to reload on next render (e.g. camera refresh). */
  invalidateImage(name: string) { this.imgKeys.delete(name); }
}

/** DOM replica of the glasses display, shown in the phone WebView and in desktop dev. */
export class Mirror {
  private nodes = new Map<string, HTMLElement>();
  constructor(private root: HTMLElement) {}

  layout(page: PageSpec) {
    this.root.replaceChildren();
    this.nodes.clear();
    for (const c of page.items) {
      const el = document.createElement(c.kind === 'image' ? 'img' : 'div');
      el.className = `g2-${c.kind}${c.kind === 'text' && c.border ? ' g2-border' : ''}`;
      Object.assign(el.style, { left: `${c.x}px`, top: `${c.y}px`, width: `${c.w}px`, height: `${c.h}px` });
      if (c.kind === 'text' && c.pad != null) el.style.padding = `${c.pad}px`;
      this.root.appendChild(el);
      this.nodes.set(c.name, el);
      if (c.kind === 'text') this.text(c);
      if (c.kind === 'list') {
        el.replaceChildren(...c.items.map((s, i) => {
          const li = document.createElement('div');
          li.className = 'g2-li'; li.textContent = s; li.dataset.i = String(i);
          return li;
        }));
      }
    }
  }

  text(c: TextSpec) {
    const el = this.nodes.get(c.name);
    if (!el) return;
    el.textContent = c.content;
    el.style.opacity = String(0.35 + 0.65 * ((c.color ?? 4) / 4));
  }

  image(c: ImageSpec, png: Uint8Array) {
    const el = this.nodes.get(c.name) as HTMLImageElement | undefined;
    if (!el) return;
    if (el.src) URL.revokeObjectURL(el.src);
    el.src = URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }));
  }

  selectListItem(i: number) {
    this.root.querySelectorAll('.g2-li').forEach((n) => n.classList.toggle('sel', (n as HTMLElement).dataset.i === String(i)));
  }
}
