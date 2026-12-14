import { defaults, validSettings } from "./settings";
import { valid, methods } from "./contract";
declare const FIREFOX: boolean;
const api: typeof chrome = FIREFOX ? (globalThis as any).browser : chrome;
type Port = chrome.runtime.Port;
type View = { port: Port; windowId: number };
type Selection = { id: number; windowId: number; url: string; port?: Port };
type Pending = {
  token: string;
  q: any;
  info?: any;
  image?: string;
  loading: boolean;
  timer: number;
};
const views = new Set<View>();
const owned = new Set<number>();
let host: Port | undefined,
  client = "",
  phrase = "",
  paired = false,
  label = "",
  state = "Off",
  notice = "";
let pending: Pending | undefined,
  selection: Selection | undefined,
  invoked: chrome.tabs.Tab | undefined;
let settings = defaults,
  loaded = false,
  saving = false,
  endpoint = "",
  transport = "",
  sessionToken = "";
api.storage.local
  .get("listener")
  .then(({ listener }) => {
    if (listener !== undefined && !validSettings(listener))
      throw Error("Invalid settings");
    settings = listener ?? defaults;
    loaded = true;
    update();
  })
  .catch(() => {
    notice = "Cannot read listener preferences. Reload the extension.";
    update();
  });
let ack: ((seq: number) => void) | undefined;
function update() {
  const badge =
    state === "Off"
      ? ""
      : phrase || pending
        ? "?"
        : state === "Ready"
          ? "ON"
          : "…";
  void api.action.setBadgeText({ text: badge });
  for (const v of views) {
    const active = invoked?.windowId === v.windowId;
    const share = selection?.port ? new URL(selection.url).origin : "";
    const request = pending && {
      token: pending.token,
      method: pending.q.method,
      params: pending.q.params,
      info: pending.info,
      image: pending.image,
      loading: pending.loading,
    };
    v.port.postMessage({
      state,
      notice,
      settings,
      loaded,
      saving,
      endpoint,
      transport,
      sessionToken: state === "Ready" ? sessionToken : "",
      label,
      paired,
      phrase,
      share,
      request:
        selection && selection.windowId !== v.windowId ? undefined : request,
      canShare: active && !!invoked,
    });
  }
}
function clearPending() {
  if (pending) {
    clearTimeout(pending.timer);
    try {
      selection?.port?.postMessage({ method: "clearHighlight" });
    } catch {
      /* The document has already unloaded. */
    }
  }
  pending = undefined;
  ack = undefined;
}
function finish(p: Pending, result?: unknown, error?: string) {
  if (pending !== p) return;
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
  host?.postMessage({ type: "reply", key: client, body });
  clearPending();
  notice = error || "Request completed";
  update();
}
function unshare() {
  const old = selection;
  selection = undefined;
  old?.port?.disconnect();
  if (pending) finish(pending, undefined, "CANCELLED");
  update();
}
function forget() {
  transport = "";
  client = "";
  phrase = "";
  paired = false;
  owned.clear();
  clearPending();
  unshare();
}
function off(reason = "") {
  const old = host;
  host = undefined;
  state = "Off";
  notice = reason;
  label = "";
  endpoint = "";
  sessionToken = "";
  forget();
  old?.disconnect();
}
function start() {
  if (state !== "Off" || !loaded || saving) return;
  state = "Starting";
  notice = "";
  update();
  try {
    const port = api.runtime.connectNative("local.browser_bridge");
    host = port;
    port.onDisconnect.addListener(() => {
      void api.runtime.lastError;
      if (host === port)
        off(
          state === "Starting"
            ? "Check native host installation. Run the registration check, then retry."
            : "Host disconnected. Re-enable to reconnect.",
        );
    });
    port.onMessage.addListener((m) => {
      if (host !== port) return;
      if (state === "Stopping") {
        if (m.type === "stopped") off();
        return;
      }
      if (m.type === "error") {
        off(
          m.reason === "BIND"
            ? "Address unavailable. Choose a different port in settings."
            : m.reason === "RUNTIME"
              ? "Check the permissions on your runtime directory."
              : "Check the native host version and settings.",
        );
        return;
      }
      if (state === "Starting" && m.type === "ready") {
        if (m.version !== 1) {
          off("Version mismatch");
          return;
        }
        if (!Object.hasOwn(m, "address")) {
          off("Update the native host to enable these settings.");
          return;
        }
        endpoint = m.address || "";
        label = m.label;
        state = "Ready";
        update();
        return;
      }
      if (state !== "Ready") return;
      if (m.type === "pair") {
        forget();
        transport = m.transport;
        client = m.key;
        phrase = m.phrase;
        notice = "";
        update();
      }
      if (!client || client !== m.key) return;
      if (m.type === "gone") {
        notice = "Client left";
        forget();
      }
      if (m.type === "ack" && m.id === pending?.q.id) ack?.(m.seq);
      if (m.type === "request" && paired && !pending) {
        if (!valid(m.body)) off("Invalid host request");
        else void propose(m.body);
      }
    });
    sessionToken = settings.auth
      ? Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
          x.toString(16).padStart(2, "0"),
        ).join("")
      : "";
    port.postMessage({
      type: "hello",
      version: 1,
      address: settings.address,
      port: settings.port,
      token: sessionToken || null,
    });
    setTimeout(() => {
      if (host === port && state === "Starting") off("Startup timed out");
    }, 5000);
  } catch {
    off("Native messaging unavailable");
  }
}
function stop() {
  if (!host || state === "Stopping") return;
  const port = host;
  state = "Stopping";
  notice = "";
  forget();
  port.postMessage({ type: "stop" });
  setTimeout(() => {
    if (host === port) off("Host cleanup unconfirmed");
  }, 1300);
}
async function share() {
  const t = invoked;
  if (
    !paired ||
    !t?.id ||
    !t.url ||
    !/^https?:/.test(t.url) ||
    t.incognito ||
    selection
  )
    return;
  const s: Selection = { id: t.id, windowId: t.windowId, url: t.url };
  selection = s;
  try {
    await current(s);
    await api.scripting.executeScript({
      target: { tabId: t.id },
      files: ["page.js"],
    });
    await new Promise((r) => setTimeout(r, 500));
    if (selection === s && !s.port) throw Error();
  } catch {
    if (selection === s) {
      notice = "Cannot share. Invoke the toolbar on an ordinary web page.";
      unshare();
    }
  }
}
async function current(s: Selection | undefined) {
  if (!s || selection !== s) throw Error("NO_SHARED_TAB");
  const t = await api.tabs.get(s.id);
  if (
    selection !== s ||
    t.url !== s.url ||
    !t.active ||
    t.windowId !== s.windowId ||
    t.incognito
  )
    throw Error("STALE_REF");
  return s;
}
function page(p: Pending, preview: boolean) {
  return new Promise<any>((resolve, reject) => {
    const doc = selection?.port;
    if (!doc || p !== pending) return reject(Error("STALE_REF"));
    const id = crypto.randomUUID();
    function receive(r: any) {
      if (r.id !== id) return;
      clearTimeout(timer);
      doc!.onMessage.removeListener(receive);
      if (r.error) reject(Error(r.error));
      else resolve(r.result);
    }
    const timer = setTimeout(() => {
      doc.onMessage.removeListener(receive);
      reject(Error(preview ? "TIMEOUT" : "OUTCOME_UNKNOWN"));
    }, 2500);
    doc.onMessage.addListener(receive);
    doc.postMessage({ id, method: p.q.method, params: p.q.params, preview });
  });
}
async function propose(q: any) {
  const p: Pending = {
    q,
    token: crypto.randomUUID(),
    loading: true,
    timer: setTimeout(() => finish(p, undefined, "TIMEOUT"), 60000),
  };
  pending = p;
  notice = "";
  const method = q.method;
  try {
    if (!Object.hasOwn(methods, method)) throw Error("UNSUPPORTED");
    if (method === "browser.status")
      return finish(p, { state, shared: !!selection?.port });
    if (method === "browser.capabilities")
      return finish(p, {
        methods: Object.keys(methods),
        maxBytes: 262144,
        review: true,
        unavailable: {
          keyboard: "trusted input required",
          frames: "main document only",
        },
      });
    if (method === "tabs.create" || method === "page.navigate") {
      const url = new URL(q.params.url);
      if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        throw Error("INVALID_URL");
      q.params.url = url.href;
    }
    if (method !== "tabs.create") {
      const s = await current(selection);
      if (p !== pending) return;
      if (method === "tabs.close" && !owned.has(s.id)) throw Error("DENIED");
      if (method === "tabs.list") p.info = { origin: new URL(s.url).origin };
      else if (method === "page.screenshot") {
        p.image = await api.tabs.captureVisibleTab(s.windowId, {
          format: "jpeg",
          quality: 85,
        });
        await current(s);
        if (!p.image || p.image.length > 8 * 1024 * 1024)
          throw Error("IMAGE_LIMIT");
      } else if (method.startsWith("page.") && method !== "page.navigate") {
        p.info = await page(p, true);
        if (method === "page.wait") {
          const until = Date.now() + 5000;
          while (!p.info.found && Date.now() < until && pending === p) {
            await new Promise((r) => setTimeout(r, 250));
            p.info = await page(p, true);
          }
        }
      }
    }
    if (p !== pending) return;
    p.loading = false;
    update();
  } catch (e) {
    finish(p, undefined, (e as Error).message);
  }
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
    if (p !== pending) throw Error("CANCELLED");
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("TIMEOUT")), 2000);
      ack = (n) => {
        if (n === seq) {
          clearTimeout(timer);
          resolve();
        }
      };
      host!.postMessage({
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
async function approve(p: Pending, m: any) {
  if (p.loading) return;
  p.loading = true;
  update();
  const { method, params } = p.q;
  try {
    const s = selection;
    if (method !== "tabs.create") await current(s);
    if (p !== pending) return;
    if (method === "page.snapshot") {
      const chosen = (list: any[], indexes: number[]) =>
        list.filter((_, i) => indexes.includes(i));
      finish(p, {
        controls: chosen(p.info.controls, m.controls),
        lines: chosen(p.info.lines, m.lines),
        next: p.info.next,
      });
    } else if (method === "page.screenshot")
      finish(p, await sendImage(p, m.image));
    else if (method === "tabs.list" || method === "page.wait")
      finish(p, p.info);
    else if (method === "tabs.create") {
      const key = client;
      const t = await api.tabs.create({ url: params.url, active: false });
      if (t.id && client === key) owned.add(t.id);
      finish(p, { created: true });
    } else if (method === "tabs.close" || method === "page.navigate") {
      selection = undefined;
      s!.port?.disconnect();
      invoked = undefined;
      if (method === "tabs.close") await api.tabs.remove(s!.id);
      else await api.tabs.update(s!.id, { url: params.url });
      finish(p, { dispatched: true });
    } else finish(p, await page(p, false));
  } catch (e) {
    const msg = (e as Error).message;
    finish(
      p,
      undefined,
      ["STALE_REF", "AMBIGUOUS", "IMAGE_LIMIT", "INVALID_OPTION"].includes(msg)
        ? msg
        : "OUTCOME_UNKNOWN",
    );
  }
}
api.runtime.onConnect.addListener((port) => {
  const t = port.sender?.tab,
    s = selection;
  if (
    port.name === "document" &&
    s &&
    !s.port &&
    t?.id === s.id &&
    port.sender?.frameId === 0 &&
    port.sender.url === s.url
  ) {
    s.port = port;
    notice = "";
    update();
    port.onDisconnect.addListener(() => {
      if (s === selection) unshare();
    });
    return;
  }
  if (
    port.name !== "panel" ||
    port.sender?.url !== api.runtime.getURL("panel.html")
  ) {
    port.disconnect();
    return;
  }
  const view = { port, windowId: -1 };
  views.add(view);
  port.onDisconnect.addListener(() => views.delete(view));
  port.onMessage.addListener((m) => {
    switch (m.action) {
      case "init":
        view.windowId = m.windowId;
        update();
        break;
      case "save": {
        if (!loaded || saving || state !== "Off" || !validSettings(m.settings))
          return;
        const { address, port: listenPort, auth } = m.settings;
        const next = { address, port: listenPort, auth };
        saving = true;
        update();
        api.storage.local
          .set({ listener: next })
          .then(() => {
            settings = next;
            notice = "";
            if (views.has(view)) port.postMessage({ saved: true });
          })
          .catch(() => {
            if (views.has(view)) port.postMessage({ saveFailed: true });
          })
          .finally(() => {
            saving = false;
            update();
          });
        break;
      }
      case "toggle":
        if (state === "Off") start();
        else stop();
        break;
      case "pair":
        if (phrase && phrase === m.phrase) {
          phrase = "";
          paired = true;
          host?.postMessage({ type: "paired", key: client });
          update();
        }
        break;
      case "disconnect":
        host?.postMessage({ type: "disconnect", key: client });
        forget();
        break;
      case "share":
        if (invoked?.windowId === view.windowId) void share();
        break;
      case "unshare":
        unshare();
        break;
      case "allow":
        if (pending && pending.token === m.token) void approve(pending, m);
        break;
      case "deny":
        if (pending && pending.token === m.token && !pending.loading)
          finish(pending, undefined, "DENIED");
        break;
    }
  });
});
api.action.onClicked.addListener((t) => {
  invoked = t;
  if (FIREFOX) void (api as any).sidebarAction.open();
  else void api.sidePanel.open({ windowId: t.windowId });
  update();
});
api.tabs.onActivated.addListener(({ tabId, windowId }) => {
  if (invoked?.windowId === windowId && invoked?.id !== tabId)
    invoked = undefined;
  if (selection?.windowId === windowId && selection.id !== tabId) unshare();
  update();
});
api.tabs.onUpdated.addListener((id, info) => {
  if (info.status === "loading" || info.url) {
    if (invoked?.id === id) invoked = undefined;
    if (selection?.id === id) unshare();
  }
});
api.tabs.onDetached.addListener((id) => {
  if (selection?.id === id) unshare();
});
api.tabs.onRemoved.addListener((id) => {
  owned.delete(id);
  if (selection?.id === id) unshare();
});
api.windows.onFocusChanged.addListener((id) => {
  if (pending?.q.method === "page.screenshot" && selection?.windowId !== id)
    unshare();
});
