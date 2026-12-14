import { methods } from "./contract";
declare const FIREFOX: boolean;
const api: typeof chrome = FIREFOX ? (globalThis as any).browser : chrome;
type Port = chrome.runtime.Port;
type Selection = {
  id: number;
  windowId: number;
  url: string;
  port?: Port;
  injecting?: boolean;
};
type Pending = { q: any; ack?: (seq: number) => void };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const webUrl = (s: string) => /^https?:/.test(s);
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("TIMEOUT")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export function createSession(
  host: Port,
  client: string,
  code: string,
  transport: string,
  update: () => void,
  occupied: (id: number) => boolean,
  clearInvocation: (id: number) => void,
) {
  let paired = false,
    notice = "",
    closed = false;
  const owned = new Set<number>();
  const pending = new Map<string, Pending>();
  let queue = Promise.resolve();
  let selection: Selection | undefined;

  function post(message: unknown) {
    try {
      host.postMessage(message);
    } catch {
      /* The host port is already closed. */
    }
  }
  const alive = (p: Pending) => pending.get(p.q.id) === p;
  function finish(p: Pending, result?: unknown, error?: string) {
    if (!alive(p)) return;
    let body = {
      jsonrpc: "2.0",
      id: p.q.id,
      ...(error
        ? { error: { code: -32000, message: error, data: { reason: error } } }
        : { result }),
    };
    if (new TextEncoder().encode(JSON.stringify(body)).length > 250000) {
      body = {
        jsonrpc: "2.0",
        id: p.q.id,
        error: {
          code: -32000,
          message: "RESULT_LIMIT",
          data: { reason: "RESULT_LIMIT" },
        },
      };
    }
    pending.delete(p.q.id);
    post({ type: "reply", key: client, body });
    notice = error || "Request completed";
    update();
  }
  function cancelAll(reason = "CANCELLED") {
    for (const p of [...pending.values()]) finish(p, undefined, reason);
  }
  function unshare() {
    const old = selection;
    selection = undefined;
    old?.port?.disconnect();
    cancelAll();
    update();
  }
  async function ensurePort(s: Selection) {
    if (selection !== s || s.port || s.injecting) return;
    s.injecting = true;
    try {
      await api.scripting.executeScript({
        target: { tabId: s.id },
        files: ["page.js"],
      });
    } catch {
      if (selection === s) notice = "Cannot access this tab.";
    } finally {
      s.injecting = false;
    }
  }
  async function share(t?: chrome.tabs.Tab) {
    if (
      closed ||
      !t?.id ||
      !t.url ||
      !webUrl(t.url) ||
      t.incognito ||
      selection
    )
      return;
    if (occupied(t.id)) {
      notice = "This tab is shared with another session.";
      update();
      return;
    }
    const s: Selection = { id: t.id, windowId: t.windowId, url: t.url };
    selection = s;
    update();
    await ensurePort(s);
    await sleep(450);
    if (selection === s && !s.port && !closed) {
      notice = "Cannot share. Invoke the toolbar on an ordinary web page.";
      unshare();
    }
  }
  async function current(
    s: Selection | undefined,
  ): Promise<chrome.tabs.Tab & { id: number; url: string }> {
    if (!s || selection !== s) throw Error("NO_SHARED_TAB");
    let t: chrome.tabs.Tab;
    try {
      t = await api.tabs.get(s.id);
    } catch {
      throw Error("STALE_REF");
    }
    if (selection !== s) throw Error("NO_SHARED_TAB");
    if (t.incognito || !t.url || !webUrl(t.url)) throw Error("STALE_REF");
    s.url = t.url;
    return t as chrome.tabs.Tab & { id: number; url: string };
  }
  // Wait for a loaded document and a live content-script connection.
  async function settle(
    s: Selection,
    ready: (t: chrome.tabs.Tab) => boolean,
    ms = 12000,
  ) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const t = await current(s);
      if (ready(t)) {
        if (!s.port) await ensurePort(s);
        if (s.port) return t;
      }
      await sleep(100);
    }
    throw Error("TIMEOUT");
  }
  function page(p: Pending, method: string, params: any) {
    return new Promise<any>((resolve, reject) => {
      const doc = selection?.port;
      if (!doc || !alive(p)) return reject(Error("NO_SHARED_TAB"));
      const id = crypto.randomUUID();
      let timer = 0;
      function receive(r: any) {
        if (r.id !== id) return;
        clearTimeout(timer);
        doc!.onMessage.removeListener(receive);
        if (r.error) reject(Error(r.error));
        else resolve(r.result);
      }
      timer = setTimeout(() => {
        doc.onMessage.removeListener(receive);
        reject(Error("TIMEOUT"));
      }, 15000) as unknown as number;
      doc.onMessage.addListener(receive);
      doc.postMessage({ id, method, params });
    });
  }
  function checkedUrl(raw: string) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw Error("INVALID_URL");
    }
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error("INVALID_URL");
    return url.href;
  }
  async function sendImage(p: Pending, image: string) {
    if (
      !image?.startsWith("data:image/jpeg;base64,") ||
      image.length > 8 * 1024 * 1024
    )
      throw Error("IMAGE_LIMIT");
    const data = image.split(",")[1];
    let seq = 0;
    for (let pos = 0; pos < data.length; pos += 128 * 1024) {
      if (!alive(p)) throw Error("CANCELLED");
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("TIMEOUT")), 3000);
        p.ack = (n) => {
          if (n === seq) {
            clearTimeout(timer);
            p.ack = undefined;
            resolve();
          }
        };
        post({
          type: "chunk",
          key: client,
          id: p.q.id,
          seq,
          data: data.slice(pos, pos + 128 * 1024),
        });
      });
      seq++;
    }
    return { chunks: seq };
  }

  async function execute(p: Pending) {
    if (!alive(p)) return;
    notice = "";
    const { method, params } = p.q;
    try {
      if (!Object.hasOwn(methods, method)) throw Error("UNSUPPORTED");
      if (method === "browser.status") {
        return finish(p, {
          state: "Ready",
          shared: !!selection?.port,
          ...(selection ? { url: selection.url } : {}),
        });
      }
      if (method === "browser.capabilities") {
        return finish(p, {
          methods: Object.keys(methods),
          maxBytes: 262144,
          imageLimit: 8 * 1024 * 1024,
          features: {
            eval: true,
            upload: true,
            keyboard: true,
            shadowDom: true,
            sameDocumentFramesViaEval: true,
            trustedInput: false,
            screenshot: "visible viewport",
          },
        });
      }
      if (method === "tabs.create") {
        const url = checkedUrl(params.url);
        const t = await api.tabs.create({ url, active: false });
        if (t.id && !closed) owned.add(t.id);
        return finish(p, { created: true, id: t.id ?? null });
      }
      const s = selection;
      if (!s) throw Error("NO_SHARED_TAB");
      if (method === "tabs.close") {
        await current(s);
        selection = undefined;
        s.port?.disconnect();
        clearInvocation(s.id);
        await api.tabs.remove(s.id);
        return finish(p, { dispatched: true });
      }
      const cur = await current(s);
      if (!alive(p)) return;
      if (method === "tabs.list") {
        const t = await api.tabs.get(cur.id);
        return finish(p, {
          origin: new URL(cur.url).origin,
          url: cur.url,
          title: t.title ?? "",
        });
      }
      if (method === "page.navigate") {
        const url = checkedUrl(params.url);
        const target = new URL(url).href;
        s.port = undefined;
        await api.tabs.update(cur.id, { url });
        const t = await settle(s, (tab) => {
          if (!tab.url) return false;
          try {
            return (
              new URL(tab.url).href === target && tab.status === "complete"
            );
          } catch {
            return false;
          }
        });
        return finish(p, { dispatched: true, url: t.url });
      }
      if (method === "page.back" || method === "page.forward") {
        const fn =
          method === "page.back"
            ? (api.tabs as any).goBack
            : (api.tabs as any).goForward;
        if (typeof fn !== "function") throw Error("UNSUPPORTED");
        const before = cur.url;
        s.port = undefined;
        try {
          await fn.call(api.tabs, cur.id);
        } catch {
          throw Error("NO_HISTORY");
        }
        const t = await settle(
          s,
          (tab) => tab.status === "complete" && !!tab.url && tab.url !== before,
        );
        return finish(p, { dispatched: true, url: t.url });
      }
      if (method === "page.reload") {
        s.port = undefined;
        await api.tabs.reload(cur.id);
        await sleep(250);
        const t = await settle(s, (tab) => tab.status === "complete");
        return finish(p, { dispatched: true, url: t.url });
      }
      if (method === "page.screenshot") {
        let tab = await api.tabs.get(cur.id);
        if (!tab.active) {
          await api.tabs.update(cur.id, { active: true });
          await sleep(120);
        }
        const image = await api.tabs.captureVisibleTab(cur.windowId, {
          format: "jpeg",
          quality: 85,
        });
        await current(s);
        if (!alive(p)) return;
        return finish(p, await sendImage(p, image));
      }
      if (!s.port) await settle(s, (tab) => tab.status === "complete");
      if (method === "page.wait") {
        const timeout = params.timeout ?? 5000;
        const until = Date.now() + timeout;
        for (;;) {
          const info = await page(p, "page.wait", { text: params.text });
          if (info?.found || Date.now() >= until || !alive(p))
            return finish(p, info ?? { found: false });
          await sleep(150);
        }
      }
      if (method === "page.eval") {
        const results = await withTimeout(
          api.scripting.executeScript({
            target: { tabId: s.id },
            world: "MAIN",
            args: [params.code],
            func: async (code: string): Promise<unknown> => {
              const AsyncFunction: any = Object.getPrototypeOf(
                async function () {},
              ).constructor;
              const value = await new AsyncFunction(code)();
              if (value === undefined) return null;
              try {
                return JSON.parse(JSON.stringify(value));
              } catch {
                return String(value);
              }
            },
          }),
          30000,
        );
        return finish(p, results?.[0]?.result ?? null);
      }
      const result = await page(p, method, params);
      finish(p, result);
    } catch (e) {
      let msg = String((e as Error)?.message ?? e);
      if (/unsafe-eval|Content Security Policy/i.test(msg))
        msg = "EVAL_BLOCKED";
      finish(p, undefined, msg);
    }
  }

  function connect() {
    if (closed || paired) return;
    paired = true;
    update();
  }
  function dispose() {
    closed = true;
    pending.clear();
    owned.clear();
    selection?.port?.disconnect();
    selection = undefined;
  }
  function attach(port: Port) {
    const t = port.sender?.tab,
      s = selection;
    if (!s || t?.id !== s.id || port.sender?.frameId !== 0) return false;
    s.port = port;
    if (port.sender?.url && webUrl(port.sender.url)) s.url = port.sender.url;
    notice = "";
    update();
    port.onDisconnect.addListener(() => {
      if (s.port === port) {
        s.port = undefined;
        if (selection === s && !closed) update();
      }
    });
    return true;
  }
  function adopt(draft: { tab: chrome.tabs.Tab; port?: Port }) {
    const tab = draft.tab;
    if (closed || selection || !tab.id || !tab.url || !webUrl(tab.url))
      return false;
    const s: Selection = { id: tab.id, windowId: tab.windowId, url: tab.url };
    selection = s;
    if (draft.port) attach(draft.port);
    else void ensurePort(s);
    update();
    return true;
  }
  function tabUpdated(
    id: number,
    info: { status?: string; url?: string },
    tab: chrome.tabs.Tab,
  ) {
    const s = selection;
    if (!s || s.id !== id) return;
    if (info.url && !webUrl(info.url)) {
      notice = "This tab is no longer an ordinary web page.";
      unshare();
      return;
    }
    if (info.status === "loading") s.port = undefined;
    if (info.status === "complete" && tab.url && webUrl(tab.url)) {
      s.url = tab.url;
      void ensurePort(s);
    }
    update();
  }
  function handle(m: any, tab?: chrome.tabs.Tab) {
    if (closed) return;
    switch (m.action) {
      case "share":
        void share(tab);
        break;
      case "unshare":
        unshare();
        break;
    }
  }
  function receive(m: any) {
    if (!paired || closed) return;
    if (m.type === "ack") {
      pending.get(String(m.id))?.ack?.(m.seq);
      return;
    }
    if (m.type !== "request") return;
    const id = m.body?.id;
    if (typeof id !== "string" || pending.has(id)) {
      post({
        type: "reply",
        key: client,
        body: {
          jsonrpc: "2.0",
          id: id ?? null,
          error: { code: -32000, message: "BUSY", data: { reason: "BUSY" } },
        },
      });
      return;
    }
    const p: Pending = { q: m.body };
    pending.set(id, p);
    queue = queue.then(() => execute(p)).catch(() => {});
  }
  function panel(windowId: number) {
    const visible = !selection || selection.windowId === windowId;
    const share = visible && selection ? new URL(selection.url).origin : "";
    return {
      transport,
      code,
      paired,
      notice,
      share,
      url: visible && selection ? selection.url : "",
      ready: visible && !!selection?.port,
    };
  }
  return {
    connect,
    dispose,
    attach,
    adopt,
    handle,
    receive,
    panel,
    unshare,
    tabUpdated,
    summary: () => ({
      key: client,
      code,
      transport,
      paired,
    }),
    removed(id: number) {
      owned.delete(id);
      if (selection?.id === id) unshare();
    },
    get tab() {
      return selection;
    },
  };
}
