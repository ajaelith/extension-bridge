import { defaults, loadSettings, validSettings } from "./settings";
import { valid } from "./contract";
import { createSession } from "./session";
declare const FIREFOX: boolean;
const api: typeof chrome = FIREFOX ? (globalThis as any).browser : chrome;
type Port = chrome.runtime.Port;

type View = { port: Port; windowId: number; client: string };
type Draft = { id: number; windowId: number; url: string; port?: Port };
const views = new Set<View>();
const sessions = new Map<string, ReturnType<typeof createSession>>();
let invoked: chrome.tabs.Tab | undefined;
let draft: Draft | undefined;
let host: Port | undefined,
  label = "",
  state = "Off",
  notice = "";
let settings = defaults,
  loaded = false,
  saving = false,
  endpoint = "",
  sessionToken = "";
api.storage.local
  .get("listener")
  .then(({ listener }) => {
    settings = loadSettings(listener);
    loaded = true;
    update();
  })
  .catch(() => {
    notice = "Cannot read listener preferences. Reload the extension.";
    update();
  });

function origin(url: string) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}
function draftPanel(windowId: number) {
  const visible = !draft || draft.windowId === windowId;
  return {
    transport: "",
    code: "",
    paired: false,
    share: visible && draft ? origin(draft.url) : "",
    url: visible && draft ? draft.url : "",
    ready: visible && !!draft?.port,
  };
}
function connectionInfo() {
  if (state !== "Ready" || !label) return "";
  const token = settings.auth && sessionToken ? sessionToken + "@" : "";
  return token + (endpoint || "unix") + "/" + label;
}
function update() {
  const clients = [...sessions.values()].map((s) => s.summary());
  const waiting = clients.some((c) => !c.paired);
  void api.action.setBadgeText({
    text: state === "Off" ? "" : waiting ? "?" : state === "Ready" ? "ON" : "…",
  });
  for (const v of views) {
    if (!sessions.has(v.client)) v.client = clients[0]?.key ?? "";
    const info =
      sessions.get(v.client)?.panel(v.windowId) ?? draftPanel(v.windowId);
    v.port.postMessage({
      state,
      settings,
      loaded,
      saving,
      endpoint,
      label,
      clients,
      client: v.client,
      connection: connectionInfo(),
      canShare: invoked?.windowId === v.windowId,
      notice,
      ...info,
    });
  }
}
function remove(client: string) {
  const session = sessions.get(client);
  sessions.delete(client);
  session?.dispose();
  update();
}
function clearDraft() {
  const old = draft;
  draft = undefined;
  old?.port?.disconnect();
}
function forget() {
  const all = [...sessions.values()];
  sessions.clear();
  for (const session of all) session.dispose();
  clearDraft();
  update();
}
function clearInvocation(id: number) {
  if (invoked?.id === id) invoked = undefined;
}
function occupied(id: number) {
  return (
    draft?.id === id || [...sessions.values()].some((s) => s.tab?.id === id)
  );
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
function draftShare(tab?: chrome.tabs.Tab) {
  if (
    state !== "Ready" ||
    !tab?.id ||
    !tab.url ||
    !/^https?:/.test(tab.url) ||
    tab.incognito ||
    occupied(tab.id)
  )
    return;
  clearDraft();
  const d: Draft = { id: tab.id, windowId: tab.windowId, url: tab.url };
  draft = d;
  notice = "";
  update();
  void api.scripting
    .executeScript({ target: { tabId: tab.id }, files: ["page.js"] })
    .catch(() => {
      if (draft === d) {
        draft = undefined;
        notice = "Cannot share this tab.";
        update();
      }
    });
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
        if (
          !Object.hasOwn(m, "address") ||
          m.maxSessions !== settings.maxSessions
        ) {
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
        if (sessions.size >= settings.maxSessions || sessions.has(m.key)) {
          port.postMessage({ type: "disconnect", key: m.key });
          return;
        }
        const session = createSession(
          port,
          m.key,
          m.phrase,
          m.transport,
          update,
          occupied,
          clearInvocation,
        );
        sessions.set(m.key, session);
        if (draft) {
          const d = draft;
          draft = undefined;
          session.adopt({
            tab: {
              id: d.id,
              windowId: d.windowId,
              url: d.url,
            } as chrome.tabs.Tab,
            port: d.port,
          });
        }
        notice = "";
        session.connect();
        return;
      }
      if (m.type === "gone") {
        remove(m.key);
        return;
      }
      if (m.type === "request" && !valid(m.body))
        return off("Invalid host request");
      sessions.get(m.key)?.receive(m);
    });
    sessionToken = settings.auth
      ? Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
          x.toString(16).padStart(2, "0"),
        ).join("")
      : "";
    port.postMessage({
      type: "hello",
      version: 1,
      maxSessions: settings.maxSessions,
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

api.runtime.onConnect.addListener((port) => {
  if (port.name === "document") {
    for (const session of sessions.values()) if (session.attach(port)) return;
    const t = port.sender?.tab;
    if (draft && t?.id === draft.id && port.sender?.frameId === 0) {
      draft.port = port;
      if (port.sender?.url && /^https?:/.test(port.sender.url))
        draft.url = port.sender.url;
      port.onDisconnect.addListener(() => {
        if (draft?.port === port) {
          draft.port = undefined;
          update();
        }
      });
      update();
      return;
    }
    port.disconnect();
    return;
  }
  if (
    port.name !== "panel" ||
    port.sender?.url !== api.runtime.getURL("panel.html")
  ) {
    port.disconnect();
    return;
  }
  const view = { port, windowId: -1, client: "" };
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
        const { address, port: listenPort, auth, maxSessions } = m.settings;
        const next = { address, port: listenPort, auth, maxSessions };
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

      case "select":
        if (sessions.has(m.key)) {
          view.client = m.key;
          update();
        }
        break;
      default: {
        const session = m.client ? sessions.get(m.client) : undefined;
        const tab = invoked?.windowId === view.windowId ? invoked : undefined;
        if (session) {
          if (m.client !== view.client) return;
          if (m.action === "disconnect") {
            host?.postMessage({ type: "disconnect", key: m.client });
            remove(m.client);
            return;
          }
          session.handle(m, tab);
          return;
        }
        if (m.action === "share") {
          draftShare(tab);
          return;
        }
        if (m.action === "unshare") {
          if (draft) {
            clearDraft();
            update();
          }
        }
      }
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
  update();
});
function forgetTab(id: number) {
  clearInvocation(id);
  if (draft?.id === id) clearDraft();
  for (const s of sessions.values()) if (s.tab?.id === id) s.unshare();
  update();
}
api.tabs.onUpdated.addListener((id, info, tab) => {
  if (info.url || info.status === "loading") clearInvocation(id);
  if (draft?.id === id && (info.url || info.status === "loading")) clearDraft();
  for (const s of sessions.values()) s.tabUpdated(id, info, tab);
  update();
});
api.tabs.onDetached.addListener((id) => forgetTab(id));
api.tabs.onRemoved.addListener((id) => {
  for (const s of sessions.values()) s.removed(id);
  forgetTab(id);
});
