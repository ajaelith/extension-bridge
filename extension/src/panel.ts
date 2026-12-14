import { defaults, type Settings } from "./settings";
declare const FIREFOX: boolean;
const api: typeof chrome = FIREFOX ? (globalThis as any).browser : chrome;
const port = api.runtime.connect({ name: "panel" });
const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
let client = "";
const send = (action: string, data = {}) =>
  port.postMessage({ action, ...(client ? { client } : {}), ...data });
const session = el("session") as HTMLSelectElement;
session.onchange = () => send("select", { key: session.value });
for (const id of ["toggle", "share", "unshare", "disconnect"])
  el(id).onclick = () => send(id);
const prefs = el("preferences") as HTMLDialogElement;
const address = el("address") as HTMLSelectElement;
const number = el("number") as HTMLInputElement;
const requireToken = el("require") as HTMLInputElement;
const maxSessions = el("maxSessions") as HTMLInputElement;
let currentSettings = defaults;
function portVisibility() {
  el("portField").hidden = number.disabled = address.value === "unix";
}
function populate(s: Settings) {
  address.value = s.address;
  number.value = String(s.port);
  requireToken.checked = s.auth;
  maxSessions.value = String(s.maxSessions);
  portVisibility();
}
address.onchange = portVisibility;
el("settings").onclick = () => {
  populate(currentSettings);
  el("saveError").textContent = "";
  prefs.showModal();
};
el("reset").onclick = () => populate(defaults);
el("close").onclick = () => prefs.close();
el("options").onsubmit = (e) => {
  e.preventDefault();
  send("save", {
    settings: {
      address: address.value,
      port: number.disabled ? 0 : number.valueAsNumber,
      auth: requireToken.checked,
      maxSessions: maxSessions.valueAsNumber,
    },
  });
};
const explain: Record<string, string> = {
  CANCELLED: "The request was cancelled.",
  STALE_REF: "The control changed. Request a fresh snapshot.",
  TIMEOUT: "The request expired.",
  NO_SHARED_TAB: "Share this tab to continue.",
  NOT_READY: "The shared page is still loading.",
  INVALID_URL: "Only ordinary web addresses are supported.",
  INVALID_OPTION: "That option is not available.",
  IMAGE_LIMIT: "The image is too large. Try a smaller window.",
  RESULT_LIMIT: "The result was too large for one message.",
  EVAL_BLOCKED: "The page policy blocks script execution.",
  NO_HISTORY: "There is no page to go back or forward to.",
};
function updateSessions(m: any) {
  client = m.client || "";
  const list = m.clients ?? [];
  el("sessions").hidden = m.state !== "Ready" || m.settings.maxSessions === 1;
  el("sessionCount").textContent =
    "Sessions · " + list.length + " / " + m.settings.maxSessions;
  const options = list.map(
    (c: any) => new Option(c.transport + " · " + c.code, c.key),
  );
  if (!options.length) options.push(new Option("No clients connected", ""));
  if (
    options.length !== session.length ||
    options.some(
      (o: HTMLOptionElement, i: number) =>
        o.value !== session.options[i].value ||
        o.text !== session.options[i].text,
    )
  )
    session.replaceChildren(...options);
  session.disabled = list.length < 2;
  session.value = client;
  el("sessionHint").textContent = "";
  el("connectHint").textContent = "Connections are accepted automatically.";
}
function updateSettings(m: any) {
  updateSessions(m);
  const off = m.state === "Off";
  currentSettings = m.settings;
  el("server").dataset.state = m.state;
  const local = m.settings.address === "unix";
  const ip = m.settings.address === "::1" ? "[::1]" : m.settings.address;
  el("endpoint").textContent =
    m.connection ||
    (local
      ? "Unix socket only"
      : m.endpoint || ip + " · " + (m.settings.port || "Auto port"));
  el("auth").textContent = m.settings.auth ? "Token required" : "No token";
  el("tokenHint").hidden = !m.settings.auth;
  el("command").textContent = m.connection
    ? "bridge session '" + m.connection + "'"
    : "bridge session " + m.label;
  el("waiting").hidden = m.state !== "Ready" || m.paired;
  el("footer").hidden = off;
  button("settings").disabled = !m.loaded;
  el("locked").hidden = off;
  (el("fields") as HTMLFieldSetElement).disabled = !off || m.saving;
  button("reset").disabled = button("save").disabled = !off || m.saving;
  button("toggle").disabled = !m.loaded || m.saving || m.state === "Stopping";
  el("notice").textContent = explain[m.notice] || m.notice;
  el("notice").dataset.error = String(
    !!m.notice &&
      (off || m.notice === m.notice.toUpperCase()) &&
      m.notice !== "CANCELLED",
  );
}

port.onMessage.addListener((m) => {
  if (m.saved) {
    prefs.close();
    return;
  }
  if (m.saveFailed) {
    el("saveError").textContent = "Settings could not be saved.";
    return;
  }
  updateSettings(m);

  el("toggle").setAttribute(
    "aria-checked",
    String(["Starting", "Ready"].includes(m.state)),
  );

  el("state").textContent = m.state;
  el("off").hidden = m.state !== "Off";
  el("client").hidden = !m.paired;
  el("clientName").textContent = m.transport + " · " + m.code;
  el("shared").hidden = m.state !== "Ready";
  el("origin").textContent =
    m.share ||
    (m.canShare
      ? "No tab shared"
      : "Open Browser Bridge from the desired tab.");
  el("share").hidden = !!m.share || !m.canShare;
  el("unshare").hidden = !m.share;
  el("sharedHint").textContent = m.share
    ? m.paired
      ? "The connected client can read and operate this page without further prompts."
      : "The first connected client will take over this tab."
    : m.canShare
      ? "Share the current tab to let the client operate it."
      : "Invoke Browser Bridge from the tab you want to share.";
});
port.onDisconnect.addListener(() => {
  document.body.textContent = "Bridge disconnected. Reopen the panel.";
});
api.windows.getCurrent().then((w) => send("init", { windowId: w.id }));
export {};
