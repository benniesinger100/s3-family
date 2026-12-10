// A small stand-in for Scriptable's widget API, so widgets/gum-widget.js can run in Chromium
// and be rendered to HTML. It covers what the Gum widget uses, approximating iOS layout with
// flexbox; it is a preview aid, not a full emulation. Loaded by render.mjs into a page.
//
// Inputs (set on window before this file runs):
//   __appearance  'light' | 'dark'   resolves Color.dynamic for widget elements
//   __keychain    { key: value }      initial Keychain contents
//   __files       { path: text }      initial FileManager contents (e.g. a cached response)
//   __fetch(url, method, headers, body) → { status, text } or { error }  (exposed by Node)
(() => {
  const warnings = (window.__warnings = []);
  const warn = (m) => warnings.includes(m) || warnings.push(m);

  // ------------------------------------------------------------------ values
  class Color {
    constructor(hex, alpha = 1) {
      let h = String(hex).replace('#', '');
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      if (h.length === 8) {
        alpha = parseInt(h.slice(6), 16) / 255;
        h = h.slice(0, 6);
      }
      this.hex = h;
      this.alpha = alpha;
    }
    static dynamic(light, dark) {
      const c = Object.create(Color.prototype);
      c.light = light;
      c.dark = dark;
      c.isDynamic = true;
      return c;
    }
    static white() { return new Color('#ffffff'); }
    static black() { return new Color('#000000'); }
    static clear() { return new Color('#000000', 0); }
    static gray() { return new Color('#808080'); }
    static red() { return new Color('#ff3b30'); }
    static blue() { return new Color('#007aff'); }
    css(mode = window.__appearance) {
      if (this.isDynamic) return (mode === 'dark' ? this.dark : this.light).css(mode);
      const n = parseInt(this.hex, 16);
      return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${this.alpha})`;
    }
  }

  const WEIGHTS = { ultraLight: 200, thin: 250, light: 300, regular: 400, medium: 500, semibold: 600, bold: 700, heavy: 800, black: 900 };
  class Font {
    constructor(name, size) {
      this.family = name;
      this.size = size;
      this.weight = 400;
      this.design = 'default';
    }
    static _make(weight, design, size) {
      const f = new Font('system', size);
      f.weight = weight;
      f.design = design;
      return f;
    }
    css() {
      const fam = this.design === 'rounded' ? '"Rounded", "Text", sans-serif' : this.design === 'mono' ? 'ui-monospace, monospace' : '"Text", sans-serif';
      return { fontFamily: fam, fontWeight: String(this.weight), fontSize: `${this.size}px` };
    }
  }
  for (const [w, v] of Object.entries(WEIGHTS)) {
    Font[`${w}SystemFont`] = (s) => Font._make(v, 'default', s);
    Font[`${w}RoundedSystemFont`] = (s) => Font._make(v, 'rounded', s);
    Font[`${w}MonospacedSystemFont`] = (s) => Font._make(v, 'mono', s);
  }
  Font.systemFont = (s) => Font._make(400, 'default', s);
  Font.italicSystemFont = (s) => Font._make(400, 'default', s);

  class Size { constructor(w, h) { this.width = w; this.height = h; } }
  class Point { constructor(x, y) { this.x = x; this.y = y; } }
  class Rect {
    constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; }
    get minX() { return this.x; } get minY() { return this.y; }
    get maxX() { return this.x + this.width; } get maxY() { return this.y + this.height; }
    get origin() { return new Point(this.x, this.y); } get size() { return new Size(this.width, this.height); }
  }

  // ------------------------------------------------------------------ widget tree
  class Element { constructor(type) { this.type = type; } }

  class Container extends Element {
    constructor(type) {
      super(type);
      this.children = [];
      this.padding = null;
      this.spacing = 0;
      this.backgroundColor = null;
      this.url = null;
    }
    addText(t) { const e = new WidgetText(String(t)); this.children.push(e); return e; }
    addDate(d) { const e = new WidgetDate(d); this.children.push(e); return e; }
    addImage(img) { const e = new WidgetImage(img); this.children.push(e); return e; }
    addSpacer(len) { const e = new Element('spacer'); e.length = len ?? null; this.children.push(e); return e; }
    addStack() { const e = new WidgetStack(); this.children.push(e); return e; }
    setPadding(t, l, b, r) { this.padding = [t, l, b, r]; }
    useDefaultPadding() { this.padding = null; }
  }

  class ListWidget extends Container {
    constructor() {
      super('widget');
      this.refreshAfterDate = null;
      this.addAccessoryWidgetBackground = false;
    }
    async presentSmall() {} async presentMedium() {} async presentLarge() {} async presentExtraLarge() {}
  }

  class WidgetStack extends Container {
    constructor() {
      super('stack');
      this.layout = 'horizontal';
      this.align = 'top';
      this.size = new Size(0, 0);
      this.cornerRadius = 0;
      this.borderWidth = 0;
      this.borderColor = null;
    }
    layoutHorizontally() { this.layout = 'horizontal'; }
    layoutVertically() { this.layout = 'vertical'; }
    topAlignContent() { this.align = 'top'; }
    centerAlignContent() { this.align = 'center'; }
    bottomAlignContent() { this.align = 'bottom'; }
  }

  class WidgetText extends Element {
    constructor(text) {
      super('text');
      this.text = text;
      this.font = Font.systemFont(17);
      this.textColor = null;
      this.textOpacity = 1;
      this.lineLimit = 0;
      this.minimumScaleFactor = 1;
      this.alignment = 'left';
    }
    leftAlignText() { this.alignment = 'left'; }
    centerAlignText() { this.alignment = 'center'; }
    rightAlignText() { this.alignment = 'right'; }
  }

  class WidgetDate extends WidgetText {
    constructor(date) {
      super('');
      this.type = 'date';
      this.date = date;
      this.style = 'date';
    }
    applyTimerStyle() { this.style = 'timer'; }
    applyRelativeStyle() { this.style = 'relative'; }
    applyOffsetStyle() { this.style = 'offset'; }
    applyDateStyle() { this.style = 'date'; }
    applyTimeStyle() { this.style = 'time'; }
    get text() { return formatDate(this.date, this.style); }
    set text(_) {}
  }

  class WidgetImage extends Element {
    constructor(image) {
      super('image');
      this.image = image;
      this.imageSize = null;
      this.cornerRadius = 0;
      this.imageOpacity = 1;
      this.resizable = true;
    }
    applyFittingContentMode() {} applyFillingContentMode() {}
    leftAlignImage() {} centerAlignImage() {} rightAlignImage() {}
  }

  /** Like SwiftUI's Text(date, style: .timer/.relative), evaluated once at render time. */
  function formatDate(date, style) {
    const now = Date.now();
    const s = Math.max(0, Math.floor(Math.abs(now - date.getTime()) / 1000));
    if (style === 'timer') {
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const sec = String(s % 60).padStart(2, '0');
      return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
    }
    if (style === 'relative' || style === 'offset') {
      const units = [['wk', 604800], ['day', 86400], ['hr', 3600], ['min', 60], ['sec', 1]];
      const parts = [];
      let rest = s;
      for (const [name, size] of units) {
        const n = Math.floor(rest / size);
        if (n && parts.length < 2) {
          parts.push(`${n} ${name}${name === 'day' || name === 'wk' ? (n === 1 ? '' : 's') : ''}`);
          rest -= n * size;
        } else if (parts.length) break;
      }
      const t = parts.join(', ') || '0 sec';
      return style === 'offset' ? `+${t}` : t;
    }
    return new Intl.DateTimeFormat('en-US', style === 'time' ? { timeStyle: 'short' } : { dateStyle: 'medium' }).format(date);
  }

  // ------------------------------------------------------------------ drawing
  class Path {
    constructor() { this.ops = []; }
    move(p) { this.ops.push((c) => c.moveTo(p.x, p.y)); }
    addLine(p) { this.ops.push((c) => c.lineTo(p.x, p.y)); }
    addLines(ps) { ps.forEach((p, i) => (i ? this.addLine(p) : this.move(p))); }
    addRect(r) { this.ops.push((c) => c.rect(r.x, r.y, r.width, r.height)); }
    addRects(rs) { rs.forEach((r) => this.addRect(r)); }
    addEllipse(r) { this.ops.push((c) => c.ellipse(r.x + r.width / 2, r.y + r.height / 2, r.width / 2, r.height / 2, 0, 0, Math.PI * 2)); }
    addRoundedRect(r, cw, ch) { this.ops.push((c) => c.roundRect(r.x, r.y, r.width, r.height, Math.min(cw, ch))); }
    addCurve(p, c1, c2) { this.ops.push((c) => c.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p.x, p.y)); }
    addQuadCurve(p, cp) { this.ops.push((c) => c.quadraticCurveTo(cp.x, cp.y, p.x, p.y)); }
    closeSubpath() { this.ops.push((c) => c.closePath()); }
  }

  const SCALE = 3;
  function drawColor(color) {
    if (color && color.isDynamic) {
      warn('Color.dynamic used in a DrawContext: images cannot follow light/dark mode (previewed as light).');
      return color.css('light');
    }
    return color ? color.css() : 'black';
  }
  class DrawContext {
    constructor() {
      this.size = new Size(200, 200);
      this.opaque = true;
      this.respectScreenScale = false;
      this._ops = [];
      this._font = Font.systemFont(17);
      this._align = 'left';
    }
    _op(f) { this._ops.push(f); }
    setFillColor(c) { const v = drawColor(c); this._op((x) => (x.fillStyle = v)); }
    setStrokeColor(c) { const v = drawColor(c); this._op((x) => (x.strokeStyle = v)); }
    setLineWidth(w) { this._op((x) => (x.lineWidth = w)); }
    setFont(f) { this._font = f; }
    setTextColor(c) { const v = drawColor(c); this._op((x) => (x.fillStyle = v)); }
    setTextAlignedLeft() { this._align = 'left'; }
    setTextAlignedCenter() { this._align = 'center'; }
    setTextAlignedRight() { this._align = 'right'; }
    fillRect(r) { this._op((x) => x.fillRect(r.x, r.y, r.width, r.height)); }
    fill(r) { this.fillRect(r); }
    strokeRect(r) { this._op((x) => x.strokeRect(r.x, r.y, r.width, r.height)); }
    stroke(r) { this.strokeRect(r); }
    fillEllipse(r) { const p = new Path(); p.addEllipse(r); this.addPath(p); this.fillPath(); }
    strokeEllipse(r) { const p = new Path(); p.addEllipse(r); this.addPath(p); this.strokePath(); }
    addPath(p) { const ops = p.ops.slice(); this._op((x) => { x.beginPath(); ops.forEach((o) => o(x)); }); }
    fillPath() { this._op((x) => x.fill()); }
    strokePath() { this._op((x) => x.stroke()); }
    drawText(t, p) { this.drawTextInRect(t, new Rect(p.x, p.y, 10000, this._font.size * 1.3)); }
    drawTextInRect(t, r) {
      const f = this._font.css();
      const align = this._align;
      this._op((x) => {
        x.font = `${f.fontWeight} ${f.fontSize} ${f.fontFamily}`;
        x.textBaseline = 'top';
        x.textAlign = align;
        const tx = align === 'center' ? r.x + r.width / 2 : align === 'right' ? r.x + r.width : r.x;
        x.fillText(String(t), tx, r.y);
      });
    }
    drawImageInRect(img, r) { this._op((x) => x.drawImage(img._el, r.x, r.y, r.width, r.height)); }
    getImage() {
      const c = document.createElement('canvas');
      c.width = Math.round(this.size.width * SCALE);
      c.height = Math.round(this.size.height * SCALE);
      const x = c.getContext('2d');
      x.scale(SCALE, SCALE);
      if (this.opaque) {
        x.fillStyle = 'white';
        x.fillRect(0, 0, this.size.width, this.size.height);
      }
      x.fillStyle = 'black';
      this._ops.forEach((o) => o(x));
      const img = new Image();
      img.size = new Size(this.size.width, this.size.height);
      img._src = c.toDataURL('image/png');
      img._el = c;
      return img;
    }
  }
  class Image { static fromData() { return new Image(); } static fromFile() { return null; } }

  // ------------------------------------------------------------------ services
  const keychain = { ...(window.__keychain || {}) };
  const Keychain = {
    contains: (k) => Object.prototype.hasOwnProperty.call(keychain, k),
    get: (k) => { if (!(k in keychain)) throw new Error(`Keychain has no ${k}`); return keychain[k]; },
    set: (k, v) => { keychain[k] = String(v); },
    remove: (k) => { delete keychain[k]; },
  };

  const files = (window.__files = { ...(window.__files || {}) });
  const fm = {
    documentsDirectory: () => '/Documents',
    libraryDirectory: () => '/Library',
    temporaryDirectory: () => '/tmp',
    joinPath: (a, b) => `${a.replace(/\/+$/, '')}/${b}`,
    fileExists: (p) => p in files,
    readString: (p) => { if (!(p in files)) throw new Error(`No file ${p}`); return files[p]; },
    writeString: (p, s) => { files[p] = String(s); },
    remove: (p) => { delete files[p]; },
  };
  const FileManager = { local: () => fm, iCloud: () => fm };

  class Request {
    constructor(url) {
      this.url = url;
      this.method = 'GET';
      this.headers = {};
      this.body = null;
      this.timeoutInterval = 60;
      this.response = null;
    }
    async loadString() {
      const r = await window.__fetch(this.url, this.method, this.headers, this.body);
      if (r.error) throw new Error(r.error);
      this.response = { statusCode: r.status, headers: r.headers || {} };
      return r.text;
    }
    async loadJSON() { return JSON.parse(await this.loadString()); }
  }

  class DateFormatter {
    constructor() { this.opts = {}; this.dateFormat = null; }
    useNoDateStyle() { delete this.opts.dateStyle; }
    useShortDateStyle() { this.opts.dateStyle = 'short'; }
    useMediumDateStyle() { this.opts.dateStyle = 'medium'; }
    useNoTimeStyle() { delete this.opts.timeStyle; }
    useShortTimeStyle() { this.opts.timeStyle = 'short'; }
    useMediumTimeStyle() { this.opts.timeStyle = 'medium'; }
    string(d) { return new Intl.DateTimeFormat('en-US', this.opts).format(d); }
  }

  class Alert {
    constructor() { throw new Error('Alert is not available while running in a widget'); }
  }

  Object.assign(window, {
    Color, Font, Size, Point, Rect, Path, DrawContext, Image, ListWidget, WidgetStack, WidgetText, WidgetDate, WidgetImage,
    Keychain, FileManager, Request, DateFormatter, Alert,
    URLScheme: { forRunningScript: () => 'scriptable:///run/Gum' },
    Device: {
      isUsingDarkAppearance: () => { warn('Device.isUsingDarkAppearance() is unreliable inside widgets.'); return window.__appearance === 'dark'; },
      screenSize: () => new Size(393, 852),
      screenScale: () => 3,
    },
    Notification: class { schedule() {} },
    args: { widgetParameter: null, queryParameters: {} },
  });

  // ------------------------------------------------------------------ rendering
  function css(color) { return color ? color.css() : null; }

  function renderText(e) {
    const el = document.createElement('div');
    el.className = 'w-text';
    el.style.minWidth = '0';
    el.style.flexShrink = '1';
    el.style.overflow = 'hidden';
    el.style.lineHeight = '1.2';
    el.textContent = e.text;
    Object.assign(el.style, e.font.css());
    el.style.color = css(e.textColor) || (window.__appearance === 'dark' ? '#fff' : '#000');
    el.style.opacity = e.textOpacity;
    el.style.textAlign = e.alignment;
    if (e.lineLimit === 1) el.style.whiteSpace = 'nowrap';
    else if (e.lineLimit > 1) {
      el.style.display = '-webkit-box';
      el.style.webkitBoxOrient = 'vertical';
      el.style.webkitLineClamp = String(e.lineLimit);
    }
    el.dataset.minScale = e.minimumScaleFactor;
    el.dataset.size = e.font.size;
    return el;
  }

  /**
   * SwiftUI-style flexibility: a stack with a flexible spacer grows along its axis, and a stack
   * holding a child that grows grows too (unless it has a fixed size in that direction).
   */
  function grows(e, axis) {
    if (e.type === 'spacer') return e.length === null;
    if (!e.children) return false;
    if (e.size && (axis === 'h' ? e.size.width : e.size.height)) return false;
    return e.children.some((c) => (c.type === 'spacer' ? c.length === null && (axis === 'h') === (e.layout === 'horizontal' && e.type !== 'widget') : grows(c, axis)));
  }

  function renderNode(e, parentLayout) {
    if (e.type === 'text' || e.type === 'date') return renderText(e);
    if (e.type === 'spacer') {
      const el = document.createElement('div');
      el.className = 'w-spacer';
      if (e.length === null) el.style.flex = '1 1 0';
      else el.style[parentLayout === 'horizontal' ? 'width' : 'height'] = `${e.length}px`;
      el.style.flexShrink = e.length === null ? '1' : '0';
      return el;
    }
    if (e.type === 'image') {
      const el = document.createElement('img');
      el.src = e.image._src;
      const s = e.imageSize || e.image.size;
      el.style.width = `${s.width}px`;
      el.style.height = `${s.height}px`;
      el.style.flexShrink = '0';
      el.style.borderRadius = `${e.cornerRadius}px`;
      el.style.opacity = e.imageOpacity;
      return el;
    }
    return renderContainer(e);
  }

  function renderContainer(e) {
    const el = document.createElement('div');
    const vertical = e.type === 'widget' || e.layout === 'vertical';
    el.className = e.type === 'widget' ? 'w-widget' : 'w-stack';
    el.style.display = 'flex';
    el.style.flexDirection = vertical ? 'column' : 'row';
    el.style.gap = `${e.spacing || 0}px`;
    const a = { top: 'flex-start', center: 'center', bottom: 'flex-end' }[e.align || 'top'];
    el.style.alignItems = e.type === 'widget' ? 'flex-start' : a;
    if (e.type === 'widget') el.style.justifyContent = 'center';
    if (e.padding) el.style.padding = e.padding.map((p) => `${p}px`).join(' ');
    else if (e.type === 'widget') el.style.padding = '16px';
    if (e.backgroundColor) el.style.background = css(e.backgroundColor);
    if (e.type === 'stack') {
      el.style.flexShrink = '1';
      el.style.minWidth = '0'; // rows may squeeze text (it truncates), but never height
      if (e.size && e.size.width) { el.style.width = `${e.size.width}px`; el.style.flexShrink = '0'; }
      if (e.size && e.size.height) el.style.height = `${e.size.height}px`;
      if (e.cornerRadius) { el.style.borderRadius = `${e.cornerRadius}px`; el.style.overflow = 'hidden'; }
      if (e.borderWidth) el.style.border = `${e.borderWidth}px solid ${css(e.borderColor)}`;
    }
    for (const c of e.children) {
      const child = renderNode(c, vertical ? 'vertical' : 'horizontal');
      if (c.type === 'stack') {
        const main = vertical ? 'v' : 'h';
        const cross = vertical ? 'h' : 'v';
        if (grows(c, main)) child.style.flexGrow = '1';
        if (grows(c, cross)) child.style.alignSelf = 'stretch';
      }
      el.appendChild(child);
    }
    return el;
  }

  /** Shrink text that overflows, down to its minimumScaleFactor (like iOS does). */
  function fitTexts(root) {
    for (const el of root.querySelectorAll('.w-text')) {
      const min = Number(el.dataset.minScale) || 1;
      const base = Number(el.dataset.size);
      let scale = 1;
      while (scale > min && el.scrollWidth > el.clientWidth + 0.5) {
        scale = Math.max(min, scale - 0.03);
        el.style.fontSize = `${base * scale}px`;
      }
      if (el.scrollWidth > el.clientWidth + 0.5) el.style.textOverflow = 'ellipsis';
    }
  }

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

  /** Run the widget script for one family and render what it passes to Script.setWidget. */
  window.__runWidget = async function (source, family, target) {
    let widget = null;
    window.config = { runsInWidget: true, runsInApp: false, widgetFamily: family };
    window.Script = { name: () => 'Gum', setWidget: (w) => (widget = w), complete: () => {} };
    await new AsyncFunction(source)();
    if (!widget) throw new Error('The script did not call Script.setWidget');
    const el = renderContainer(widget);
    el.style.background = css(widget.backgroundColor) || 'transparent';
    target.appendChild(el);
    fitTexts(el);
    return { url: widget.url, refreshAfter: widget.refreshAfterDate && widget.refreshAfterDate.toISOString() };
  };
})();
