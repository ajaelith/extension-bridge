import { build } from "esbuild";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { key, id, firefoxId } from "./config.mjs";
for (const firefox of [false, true]) {
  const outdir = "dist/" + (firefox ? "firefox" : "chromium");
  await mkdir(outdir, { recursive: true });
  const icons = {};
  await mkdir(outdir + "/icons", { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    icons[size] = "icons/" + size + ".png";
    await copyFile("extension/" + icons[size], outdir + "/" + icons[size]);
  }
  const manifest = {
    manifest_version: 3,
    version: "0.1.1",
    name: "Browser Bridge",
    description: "Control a shared browser tab from local agents.",
    icons,
    action: { default_title: "Browser Bridge", default_icon: icons },
    commands: {
      _execute_action: { suggested_key: { default: "Ctrl+Shift+7" } },
    },
    permissions: [
      "nativeMessaging",
      "storage",
      "activeTab",
      "scripting",
      ...(firefox ? [] : ["sidePanel"]),
    ],
    host_permissions: ["<all_urls>"],
    incognito: "not_allowed",
    ...(firefox
      ? {
          background: { scripts: ["background.js"] },
          browser_specific_settings: {
            gecko: {
              id: firefoxId,
              strict_min_version: "142.0",
              data_collection_permissions: { required: ["none"] },
            },
          },
          sidebar_action: {
            default_panel: "panel.html",
            default_title: "Browser Bridge",
            open_at_install: false,
          },
        }
      : {
          key,
          minimum_chrome_version: "116",
          background: { service_worker: "background.js" },
          side_panel: { default_path: "panel.html" },
        }),
  };
  await writeFile(outdir + "/manifest.json", JSON.stringify(manifest, null, 2));
  for (const file of ["panel.html", "panel.css"])
    await copyFile("extension/" + file, outdir + "/" + file);
  await build({
    outdir,
    entryPoints: [
      "extension/src/background.ts",
      "extension/src/panel.ts",
      "extension/src/page.ts",
    ],
    bundle: true,
    define: { FIREFOX: String(firefox) },
    target: "es2022",
  });
  console.log(outdir, firefox ? firefoxId : id);
}
