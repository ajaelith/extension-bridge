import { defaults, type Settings } from "./settings";
declare const FIREFOX: boolean;
const api: typeof chrome = FIREFOX ? (globalThis as any).browser : chrome;
const port = api.runtime.connect({ name: "panel" });
const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const send = (action: string, data = {}) =>
  port.postMessage({ action, ...data });
let token = "",
  phrase = "";
for (const id of ["toggle", "share", "unshare", "disconnect", "deny"])
  el(id).onclick = () => send(id, { token });
el("reject").onclick = () => send("disconnect");
el("confirm").onclick = () => send("pair", { phrase });
let image = "";
function crop(src: string) {
  const owner = token;
  const img = new Image(),
    canvas = document.createElement("canvas"),
    help = document.createElement("span"),
    size = document.createElement("output");
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Screenshot crop area");
  help.id = "cropHelp";
  help.textContent =
    "Drag to crop or press + and − to resize. Arrow keys move the crop. Esc resets.";
  canvas.setAttribute("aria-describedby", help.id);
  el("preview").append(help, canvas, size);
  const ctx = canvas.getContext("2d")!;
  img.onload = () => {
    if (token !== owner || !canvas.isConnected) return;
    const width = (canvas.width = img.width),
      height = (canvas.height = img.height);
    let x = 0,
      y = 0,
      w = width,
      h = height;
    function draw() {
      if (token !== owner || !canvas.isConnected) return;
      x = Math.max(0, Math.min(width - w, Math.round(x)));
      y = Math.max(0, Math.min(height - h, Math.round(y)));
      ctx.drawImage(img, 0, 0);
      image = src;
      size.textContent = w + " × " + h + " px";
      if (w === width && h === height) return;
      ctx.fillStyle = "#102022ab";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, x, y, w, h, x, y, w, h);
      const out = document.createElement("canvas");
      out.width = w;
      out.height = h;
      out.getContext("2d")!.drawImage(img, x, y, w, h, 0, 0, w, h);
      image = out.toDataURL("image/jpeg", 0.85);
    }
    function reset() {
      w = width;
      h = height;
      draw();
    }
    reset();
    button("allow").disabled = false;
    // The rendered image can push the review buttons below a short sidebar.
    el("review").scrollIntoView({ block: "nearest" });
    const position = (e: PointerEvent) => [
      Math.round(
        Math.min(1, Math.max(0, e.offsetX / canvas.clientWidth)) * width,
      ),
      Math.round(
        Math.min(1, Math.max(0, e.offsetY / canvas.clientHeight)) * height,
      ),
    ];
    let start: number[] = [];
    canvas.onpointerdown = (e) => {
      start = position(e);
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointercancel = () => {
      start = [];
    };
    canvas.onpointerup = (e) => {
      if (!start.length) return;
      const [a, b] = start,
        [u, v] = position(e);
      start = [];
      w = Math.abs(a - u);
      h = Math.abs(b - v);
      if (w < 3 || h < 3) return reset();
      x = Math.min(a, u);
      y = Math.min(b, v);
      draw();
    };
    canvas.onkeydown = (e) => {
      const step = e.shiftKey ? 1 : Math.max(1, Math.round(width / 50));
      switch (e.key) {
        case "ArrowLeft":
          x -= step;
          break;
        case "ArrowRight":
          x += step;
          break;
        case "ArrowUp":
          y -= step;
          break;
        case "ArrowDown":
          y += step;
          break;
        case "Escape":
          return reset();
        case "+":
        case "=":
        case "-": {
          const scale = e.key === "-" ? 1.15 : 0.85;
          const nw = Math.min(width, Math.max(1, Math.round(w * scale)));
          const nh = Math.min(height, Math.max(1, Math.round(h * scale)));
          x += (w - nw) / 2;
          y += (h - nh) / 2;
          w = nw;
          h = nh;
          break;
        }
        default:
          return;
      }
      e.preventDefault();
      draw();
    };
  };
  img.src = src;
}
function selected(name: string) {
  return [
    ...document.querySelectorAll<HTMLInputElement>(
      "input." + name + ":checked",
    ),
  ].map((n) => Number(n.value));
}
el("allow").onclick = () =>
  send("allow", {
    token,
    image,
    controls: selected("controls"),
    lines: selected("lines"),
  });
const prefs = el("preferences") as HTMLDialogElement;
const secret = el("secret") as HTMLDialogElement;
const address = el("address") as HTMLSelectElement;
const number = el("number") as HTMLInputElement;
const requireToken = el("require") as HTMLInputElement;
const value = el("value") as HTMLTextAreaElement;
let currentSettings = defaults,
  sessionToken = "";
function portVisibility() {
  el("portField").hidden = number.disabled = address.value === "unix";
}
function populate(s: Settings) {
  address.value = s.address;
  number.value = String(s.port);
  requireToken.checked = s.auth;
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
    },
  });
};
el("reveal").onclick = () => {
  value.value = sessionToken;
  secret.showModal();
};
el("hide").onclick = () => secret.close();
el("selectToken").onclick = () => value.select();
secret.onclose = () => {
  value.value = "";
};
const explain: Record<string, string> = {
  DENIED: "Request declined.",
  CANCELLED: "The request was cancelled.",
  AMBIGUOUS: "More than one control matched. No action was taken.",
  STALE_REF: "The control changed. Ask the client for a new snapshot.",
  TIMEOUT: "The request expired.",
  NO_SHARED_TAB: "Share this tab to continue.",
  OUTCOME_UNKNOWN: "Check the page before attempting the action again.",
  INVALID_URL: "Only ordinary web addresses are supported.",
  IMAGE_LIMIT: "The image is too large. Try a smaller window.",
};
function updateSettings(m: any) {
  const off = m.state === "Off";
  currentSettings = m.settings;
  sessionToken = m.sessionToken;
  el("server").dataset.state = m.state;
  const local = m.settings.address === "unix";
  const ip = m.settings.address === "::1" ? "[::1]" : m.settings.address;
  el("endpoint").textContent = local
    ? "Unix socket only"
    : m.endpoint || ip + " · " + (m.settings.port || "Auto port");
  el("auth").textContent = m.settings.auth ? "Token required" : "No token";
  el("instance").hidden = !m.label;
  el("reveal").hidden = !sessionToken;
  if (!sessionToken) {
    value.value = "";
    secret.close();
  }
  el("tokenHint").hidden = !m.settings.auth;
  el("command").textContent = "bridge session " + m.label;
  el("waiting").hidden = m.state !== "Ready" || m.paired || !!m.phrase;
  el("footer").hidden = off || !!m.request;
  el("connection").textContent = m.transport + " connection";
  el("clientName").textContent = m.transport + " client";
  button("settings").disabled = !m.loaded;
  el("locked").hidden = off;
  (el("fields") as HTMLFieldSetElement).disabled = !off || m.saving;
  button("reset").disabled = button("save").disabled = !off || m.saving;
  button("toggle").disabled = !m.loaded || m.saving || m.state === "Stopping";
  el("notice").textContent = explain[m.notice] || m.notice;
  el("notice").dataset.error = String(
    !!m.notice &&
      (off || m.notice === m.notice.toUpperCase()) &&
      m.notice !== "DENIED",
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

  const r = m.request;
  phrase = m.phrase;
  el("toggle").setAttribute(
    "aria-checked",
    String(["Starting", "Ready"].includes(m.state)),
  );

  el("state").textContent = m.state;
  el("label").textContent = m.label;

  el("off").hidden = m.state !== "Off";
  el("pair").hidden = !phrase;
  el("phrase").textContent = phrase;
  el("client").hidden = !m.paired;
  el("origin").textContent =
    m.share ||
    (m.canShare
      ? "No tab shared"
      : "Open Browser Bridge from the desired tab.");
  el("share").hidden = !!m.share || !m.canShare;
  el("unshare").hidden = !m.share;
  el("review").hidden = !r || r.loading;
  if (!r || r.loading) {
    token = "";
    image = "";
    el("preview").replaceChildren();
    el("details").textContent = "";
    return;
  }
  if (token === r.token) return;
  token = r.token;
  image = "";
  const { method, params, info } = r;
  const quote = (value: string) => JSON.stringify(value);
  const actions: Record<string, [string, string]> = {
    "page.select": [
      "Change selection",
      `Select ${quote(params.value)} in ${quote(info?.label)}.`,
    ],
    "page.click": [
      "Click a button",
      `Click ${quote(info?.label)} on the shared page.`,
    ],
    "page.fill": [
      "Enter text",
      `Fill ${quote(info?.label)} with ${quote(params.value)}.`,
    ],
    "page.scroll": [
      "Scroll the page",
      `Move ${Math.abs(params.dy)} pixels ${params.dy < 0 ? "up" : "down"}.`,
    ],
    "page.snapshot": [
      "Share page details",
      "Choose the controls and text to share.",
    ],
    "page.screenshot": [
      "Share an image",
      "Check the preview for private information.",
    ],
    "page.wait": [
      "Share a text match",
      `${quote(params.text)} was ${info?.found ? "found" : "absent"} in the visible text.`,
    ],
    "page.navigate": ["Navigate this tab", params.url],
    "tabs.create": ["Open a background tab", params.url],
    "tabs.close": ["Close this tab", "Unsaved changes may be lost."],
    "tabs.list": ["Share the site address", info?.origin],
  };
  const [title, details] = actions[method];
  el("method").textContent = title;
  el("details").textContent = details;
  el("preview").replaceChildren();
  button("allow").disabled = !!r.image;
  if (r.image) crop(r.image);
  if (r.info?.controls) {
    const all = document.createElement("button");

    all.textContent = "Select all shown";
    all.onclick = () => {
      for (const b of document.querySelectorAll<HTMLInputElement>(
        "#preview input",
      ))
        b.checked = true;
    };
    el("preview").append(all);
    for (const name of ["controls", "lines"]) {
      r.info[name].forEach((v: any, i: number) => {
        const l = document.createElement("label"),
          box = document.createElement("input");
        box.type = "checkbox";
        box.className = name;
        box.value = String(i);
        l.append(
          box,
          typeof v === "string"
            ? v
            : [v.kind, v.label, ...(v.choices || [])].join(" · "),
        );
        el("preview").append(l);
      });
    }
  }
});
port.onDisconnect.addListener(() => {
  document.body.textContent = "Bridge disconnected. Reopen the panel.";
});
api.windows.getCurrent().then((w) => send("init", { windowId: w.id }));
export {};
