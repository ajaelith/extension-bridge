// Isolated page script. Each injected instance owns one document.
const api: typeof chrome = (globalThis as any).browser ?? chrome;
const port = api.runtime.connect({ name: "document" });
const shared = location.href;
type Entry = {
  node: Element;
  label: string;
  kind: string;
  type?: string;
  value?: string;
  checked?: boolean;
  choices?: string[];
};
const refs = new Map<string, Entry>();
let live = true;
function stop() {
  live = false;
  refs.clear();
  port.disconnect();
}
port.onDisconnect.addListener(() => {
  live = false;
  refs.clear();
});
window.addEventListener("pagehide", stop, { once: true });

const CANDIDATES = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "[role=button]",
  "[role=link]",
  "[role=checkbox]",
  "[role=radio]",
  "[role=switch]",
  "[role=tab]",
  "[role=menuitem]",
  "[role=option]",
  "[role=textbox]",
  "[role=combobox]",
  "[role=slider]",
  "[role=spinbutton]",
  "[contenteditable]:not([contenteditable='false'])",
  "[onclick]",
  "[tabindex]:not([tabindex='-1'])",
].join(",");
const BLOCKS =
  "h1,h2,h3,h4,h5,h6,p,tr,li,dt,dd,pre,blockquote,figcaption,[role=status],[role=alert],[role=heading],[role=log]";

function collect(
  selector: string,
  root: Document | ShadowRoot = document,
  out: Element[] = [],
) {
  for (const n of root.querySelectorAll(selector)) out.push(n);
  for (const n of root.querySelectorAll("*")) {
    const shadow = (n as Element).shadowRoot;
    if (shadow) collect(selector, shadow, out);
  }
  return out;
}

function shown(n: Element) {
  const r = n.getBoundingClientRect();
  return (
    n.isConnected &&
    r.width > 0 &&
    r.height > 0 &&
    !n.closest("[hidden],[inert],[aria-hidden=true]") &&
    (n as any).checkVisibility?.({
      checkOpacity: true,
      checkVisibilityCSS: true,
    }) !== false
  );
}

function labelFor(n: Element) {
  const labels = (n as HTMLInputElement).labels;
  if (labels?.length) {
    const clone = labels[0].cloneNode(true) as Element;
    clone
      .querySelectorAll("select,input,textarea,button")
      .forEach((c) => c.remove());
    const t = (clone.textContent || "").trim();
    if (t) return t.slice(0, 200);
  }
  for (const attr of ["aria-label", "placeholder", "title", "alt"]) {
    const t = n.getAttribute(attr)?.trim();
    if (t) return t.slice(0, 200);
  }
  const text = ((n as HTMLElement).innerText || n.textContent || "").trim();
  if (text) return text.slice(0, 200);
  return (n.getAttribute("name") || n.id || n.localName).slice(0, 200);
}

function describe(n: Element): Entry | undefined {
  if (!shown(n) || n.matches(":disabled,[aria-disabled=true]")) return;
  const label = labelFor(n);
  if (!label) return;
  const e: Entry = { node: n, label, kind: n.localName };
  if (n instanceof HTMLInputElement) {
    e.type = n.type;
    e.value = n.value;
    if (n.type === "checkbox" || n.type === "radio") e.checked = n.checked;
  } else if (n instanceof HTMLTextAreaElement) {
    e.type = "textarea";
    e.value = n.value;
  } else if (n instanceof HTMLSelectElement) {
    e.type = "select";
    e.value = n.value;
    e.choices = Array.from(n.options)
      .filter((o) => !o.disabled)
      .map((o) => o.text.slice(0, 120));
  } else if ((n as HTMLElement).isContentEditable) {
    e.type = "contenteditable";
    e.value = (n as HTMLElement).innerText.slice(0, 2000);
  } else if (n instanceof HTMLAnchorElement) {
    e.type = "link";
  }
  return e;
}

function snapshot(offset: number) {
  refs.clear();
  const controls = [];
  for (const n of collect(CANDIDATES)) {
    const e = describe(n);
    if (!e) continue;
    const ref = crypto.getRandomValues(new Uint32Array(4)).join("-");
    refs.set(ref, e);
    controls.push({
      ref,
      label: e.label,
      kind: e.kind,
      ...(e.type ? { type: e.type } : {}),
      ...(e.value !== undefined ? { value: e.value } : {}),
      ...(e.checked !== undefined ? { checked: e.checked } : {}),
      ...(e.choices ? { choices: e.choices } : {}),
    });
    if (controls.length >= 300) break;
  }
  const lines = textBlocks();
  return {
    url: location.href,
    title: document.title,
    controls,
    lines: lines.slice(offset, offset + 100),
    next: lines.length > offset + 100 ? offset + 100 : null,
    total: lines.length,
  };
}

function textBlocks() {
  const lines: string[] = [];
  for (const n of collect(BLOCKS)) {
    if (!shown(n)) continue;
    if (n.querySelector("input,textarea,select,[contenteditable]")) continue;
    if (n.parentElement?.closest(BLOCKS)) continue;
    const s = ((n as HTMLElement).innerText || "").trim().slice(0, 500);
    if (s) lines.push(s);
  }
  return lines;
}

function resolve(ref: string) {
  const e = refs.get(ref);
  if (!e || !e.node.isConnected) throw Error("STALE_REF");
  return e;
}

function setValue(n: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    n instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(n, value);
  else n.value = value;
}

function fire(n: Element, name: string) {
  n.dispatchEvent(new Event(name, { bubbles: true, composed: true }));
}

async function act(method: string, p: any): Promise<any> {
  if (!live) throw Error("STALE_REF");
  if (method === "page.snapshot") return snapshot(p.offset ?? 0);
  if (method === "page.text") {
    const text =
      document.body?.innerText ?? document.documentElement.innerText ?? "";
    return {
      url: location.href,
      title: document.title,
      text: text.slice(0, 60000),
      truncated: text.length > 60000,
    };
  }
  if (method === "page.html") {
    const html = document.documentElement.outerHTML;
    return {
      url: location.href,
      html: html.slice(0, 60000),
      truncated: html.length > 60000,
    };
  }
  if (method === "page.wait") {
    const text = document.body?.innerText ?? "";
    return { found: text.includes(p.text) };
  }
  if (method === "page.scroll") {
    window.scrollBy(0, p.dy);
    return { dy: p.dy, y: window.scrollY };
  }
  if (method === "page.key") {
    const parts = String(p.key).split("+");
    const key = parts.pop() || "";
    const mods = {
      ctrlKey: parts.some((x) => /^(ctrl|control)$/i.test(x)),
      shiftKey: parts.some((x) => /^shift$/i.test(x)),
      altKey: parts.some((x) => /^alt$/i.test(x)),
      metaKey: parts.some((x) => /^(meta|cmd|command)$/i.test(x)),
    };
    const target =
      (document.activeElement as Element | null) ||
      document.body ||
      document.documentElement;
    const init = {
      key,
      code: key.length === 1 ? "Key" + key.toUpperCase() : key,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...mods,
    };
    const down = new KeyboardEvent("keydown", init);
    const allowed = target.dispatchEvent(down);
    if (key.length === 1)
      target.dispatchEvent(new KeyboardEvent("keypress", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
    if (
      allowed &&
      key.length === 1 &&
      !mods.ctrlKey &&
      !mods.metaKey &&
      !mods.altKey
    ) {
      if (
        (target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement) &&
        !(
          target instanceof HTMLInputElement &&
          ["checkbox", "radio", "file", "button", "submit", "reset"].includes(
            target.type,
          )
        )
      ) {
        const start = target.selectionStart ?? target.value.length;
        const end = target.selectionEnd ?? start;
        setValue(
          target,
          target.value.slice(0, start) + key + target.value.slice(end),
        );
        target.selectionStart = target.selectionEnd = start + 1;
        fire(target, "input");
      } else if ((target as HTMLElement).isContentEditable) {
        (target as HTMLElement).textContent =
          ((target as HTMLElement).textContent || "") + key;
        fire(target, "input");
      }
    }
    return { key: p.key };
  }
  const e = resolve(p.ref);
  const n = e.node;
  if (method === "page.click") {
    n.scrollIntoView({ block: "center", inline: "center" });
    const r = n.getBoundingClientRect();
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
      button: 0,
    };
    if (n instanceof HTMLElement || n instanceof SVGElement)
      (n as HTMLElement).focus?.({ preventScroll: true });
    const Pointer = (window as any).PointerEvent ?? MouseEvent;
    n.dispatchEvent(
      new Pointer("pointerdown", {
        ...base,
        buttons: 1,
        pointerId: 1,
        pointerType: "mouse",
      }),
    );
    n.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1 }));
    n.dispatchEvent(
      new Pointer("pointerup", {
        ...base,
        buttons: 0,
        pointerId: 1,
        pointerType: "mouse",
      }),
    );
    n.dispatchEvent(new MouseEvent("mouseup", { ...base, buttons: 0 }));
    if (typeof (n as HTMLElement).click === "function")
      (n as HTMLElement).click();
    else n.dispatchEvent(new MouseEvent("click", { ...base, buttons: 0 }));
    return { label: e.label, kind: e.kind };
  }
  if (method === "page.hover") {
    n.scrollIntoView({ block: "center", inline: "center" });
    const r = n.getBoundingClientRect();
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
    };
    const Pointer = (window as any).PointerEvent ?? MouseEvent;
    n.dispatchEvent(
      new Pointer("pointerover", {
        ...base,
        pointerId: 1,
        pointerType: "mouse",
      }),
    );
    n.dispatchEvent(new MouseEvent("mouseover", base));
    n.dispatchEvent(
      new Pointer("pointermove", {
        ...base,
        pointerId: 1,
        pointerType: "mouse",
      }),
    );
    n.dispatchEvent(new MouseEvent("mousemove", base));
    n.dispatchEvent(new MouseEvent("mouseenter", { ...base, bubbles: false }));
    return { label: e.label, kind: e.kind };
  }
  if (method === "page.fill") {
    if (n instanceof HTMLInputElement) {
      if (n.type === "file") throw Error("Use page.upload for file inputs");
      if (n.type === "checkbox" || n.type === "radio") {
        const want = ["true", "1", "checked", "on", "yes"].includes(
          String(p.value).toLowerCase(),
        );
        if (n.checked !== want) n.click();
        fire(n, "input");
        fire(n, "change");
        return { label: e.label, kind: e.kind, checked: n.checked };
      }
      n.focus();
      setValue(n, p.value);
    } else if (n instanceof HTMLTextAreaElement) {
      n.focus();
      setValue(n, p.value);
    } else if (
      (n as HTMLElement).isContentEditable ||
      n.hasAttribute("contenteditable")
    ) {
      (n as HTMLElement).focus();
      (n as HTMLElement).textContent = p.value;
    } else throw Error("UNSUPPORTED");
    fire(n, "input");
    fire(n, "change");
    return { label: e.label, kind: e.kind, value: p.value };
  }
  if (method === "page.select") {
    if (!(n instanceof HTMLSelectElement)) throw Error("UNSUPPORTED");
    const matching = Array.from(n.options).filter(
      (o) => !o.disabled && (o.text === p.value || o.value === p.value),
    );
    if (matching.length !== 1) throw Error("INVALID_OPTION");
    n.focus();
    n.selectedIndex = matching[0].index;
    fire(n, "input");
    fire(n, "change");
    return { label: e.label, kind: e.kind, value: matching[0].text };
  }
  if (method === "page.upload") {
    if (!(n instanceof HTMLInputElement) || n.type !== "file")
      throw Error("UNSUPPORTED");
    const binary = atob(p.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const file = new File([bytes], p.name, { type: p.type });
    const dt = new DataTransfer();
    dt.items.add(file);
    n.files = dt.files;
    fire(n, "input");
    fire(n, "change");
    return {
      label: e.label,
      kind: e.kind,
      files: [{ name: file.name, size: file.size, type: file.type }],
    };
  }
  throw Error("UNSUPPORTED");
}

port.onMessage.addListener(({ id, method, params }) => {
  act(method, params)
    .then((result) => port.postMessage({ id, result }))
    .catch((e) => port.postMessage({ id, error: (e as Error).message }));
});
port.postMessage({ url: shared });
export {};
