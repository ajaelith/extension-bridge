// This isolated script has no external message listener. A fresh instance owns one document.
const api: typeof chrome = (globalThis as any).browser ?? chrome;
const port = api.runtime.connect({ name: "document" });
const shared = location.href;
type Entry = {
  node: HTMLElement;
  label: string;
  kind: string;
  choices?: string[];
};
const refs = new Map<string, Entry>();
let live = true,
  highlight: Animation | undefined;
function stop() {
  live = false;
  highlight?.cancel();
  refs.clear();
  port.disconnect();
}
port.onDisconnect.addListener(() => {
  live = false;
  highlight?.cancel();
  refs.clear();
});
window.addEventListener("pagehide", stop, { once: true });
const blocked =
  /pass(word|code)?\b|sign.?in|log.?in|token|secret|verification|credit|card|payment|delete|remove|purchase|submit|checkout|security|one.time|account|\botp\b/i;
function visible(n: HTMLElement) {
  const r = n.getBoundingClientRect();
  return (
    n.isConnected &&
    r.width > 0 &&
    r.height > 0 &&
    r.bottom > 0 &&
    r.right > 0 &&
    r.top < innerHeight &&
    r.left < innerWidth &&
    !n.closest(
      "[hidden],[inert],[aria-hidden=true],[contenteditable], [aria-disabled=true]",
    ) &&
    n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  );
}
function describe(n: HTMLElement): Entry | undefined {
  if (
    !visible(n) ||
    n.matches(":disabled") ||
    n.closest("form")?.querySelector("input[type=password]")
  )
    return;
  if (
    n instanceof HTMLInputElement &&
    (!["search", "text"].includes(n.type) ||
      !["", "off"].includes(n.autocomplete))
  )
    return;
  if (n instanceof HTMLButtonElement && n.form && n.type !== "button") return;
  const associated = (n as HTMLInputElement).labels?.[0]?.cloneNode(true) as
    HTMLElement | undefined;
  associated
    ?.querySelectorAll("select,input,textarea,button")
    .forEach((child) => child.remove());
  const label = (
    n.getAttribute("aria-label") ||
    associated?.textContent ||
    (n as HTMLInputElement).placeholder ||
    n.innerText ||
    ""
  )
    .trim()
    .slice(0, 100);
  if (
    !label ||
    blocked.test(
      [
        label,
        n.id,
        n.getAttribute("name"),
        n.getAttribute("autocomplete"),
      ].join(" "),
    )
  )
    return;
  const choices =
    n instanceof HTMLSelectElement
      ? Array.from(n.options)
          .slice(0, 30)
          .filter((o) => !o.disabled)
          .map((o) => o.text.slice(0, 80))
      : undefined;
  return { node: n, label, kind: n.localName, choices };
}
function snapshot(offset: number) {
  refs.clear();
  const controls = [];
  for (const n of document.querySelectorAll<HTMLElement>(
    "button,select,input",
  )) {
    const e = describe(n);
    if (!e) continue;
    const ref = crypto.getRandomValues(new Uint32Array(4)).join("-");
    refs.set(ref, e);
    controls.push({ ref, label: e.label, kind: e.kind, choices: e.choices });
    if (controls.length === 20) break;
  }
  return { controls, ...textPage(offset) };
}
function textPage(offset: number) {
  const lines: string[] = [];
  for (const n of document.querySelectorAll<HTMLElement>(
    "h1,h2,h3,p,tr,li,[role=status]",
  )) {
    if (
      !visible(n) ||
      n.querySelector("input,textarea,select,[contenteditable]")
    )
      continue;
    const s = n.innerText.trim().slice(0, 200);
    if (s && !blocked.test(s)) lines.push(s);
    if (lines.length > offset + 20) break;
  }
  return {
    lines: lines.slice(offset, offset + 20),
    next: lines.length > offset + 20 ? offset + 20 : null,
  };
}
function act(method: string, p: any, preview: boolean) {
  if (
    !live ||
    shared !== location.href ||
    document.visibilityState !== "visible"
  )
    throw Error("STALE_REF");
  if (method === "page.snapshot") return snapshot(p.offset ?? 0);
  if (method === "page.wait")
    return { found: textPage(0).lines.some((l) => l.includes(p.text)) };
  if (method === "page.scroll") {
    if (!preview) window.scrollBy(0, p.dy);
    return { dy: p.dy };
  }
  const e = refs.get(p.ref);
  if (!e) throw Error("STALE_REF");
  const n = e.node;
  const now = describe(n);
  if (
    !now ||
    now.label !== e.label ||
    JSON.stringify(now.choices) !== JSON.stringify(e.choices)
  )
    throw Error("STALE_REF");
  const count = [...document.querySelectorAll<HTMLElement>(e.kind)].filter(
    (a) => describe(a)?.label === e.label,
  ).length;
  if (count !== 1) throw Error("AMBIGUOUS");
  if (method === "page.select" && n instanceof HTMLSelectElement) {
    const matching = [...n.options].filter(
      (o) => o.text === p.value && !o.disabled,
    );
    if (matching.length !== 1 || !e.choices?.includes(p.value))
      throw Error("INVALID_OPTION");
    if (!preview) n.selectedIndex = matching[0].index;
  } else if (method === "page.fill" && n instanceof HTMLInputElement) {
    if (!preview) n.value = p.value;
  } else if (method === "page.click" && n instanceof HTMLButtonElement) {
    if (!preview) n.click();
  } else throw Error("UNSUPPORTED");
  if (preview) {
    highlight?.cancel();
    highlight = n.animate(
      [
        { outline: "3px solid #006757", outlineOffset: "3px" },
        { outline: "3px solid #12aa92", outlineOffset: "3px" },
      ],
      { duration: 1000, direction: "alternate", iterations: 60 },
    );
  }
  if (!preview && method !== "page.click") {
    n.dispatchEvent(new Event("input", { bubbles: true }));
    n.dispatchEvent(new Event("change", { bubbles: true }));
    if (
      n instanceof HTMLInputElement
        ? n.value !== p.value
        : n instanceof HTMLSelectElement &&
          n.selectedOptions[0]?.text !== p.value
    )
      throw Error("OUTCOME_UNKNOWN");
  }
  return { label: e.label, kind: e.kind };
}
port.onMessage.addListener(({ id, method, params, preview }) => {
  if (method === "clearHighlight") {
    highlight?.cancel();
    return;
  }
  try {
    port.postMessage({ id, result: act(method, params, preview) });
  } catch (e) {
    port.postMessage({ id, error: (e as Error).message });
  }
});
port.postMessage({ url: shared });
export {};
