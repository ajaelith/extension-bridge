import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
for (const target of ["firefox", "chromium"]) {
  const file = "browser-bridge-" + target + ".zip";
  rmSync("dist/" + file, { force: true });
  execFileSync(
    "zip",
    [
      "-X",
      "-q",
      "../" + file,
      "manifest.json",
      ...[16, 32, 48, 128].map((n) => "icons/" + n + ".png"),
      "background.js",
      "page.js",
      "panel.js",
      "panel.html",
      "panel.css",
    ],
    { cwd: "dist/" + target },
  );
}
execFileSync("tar", [
  "--exclude=__pycache__",
  "-czf",
  "dist/browser-bridge-linux.tar.gz",
  "dist/browser-bridge-firefox.zip",
  "dist/browser-bridge-chromium.zip",
  "scripts/config.mjs",
  "scripts/register.mjs",
  "extension/public-key.txt",
  "target/release/bridge-native-host",
  "target/release/bridge",
  "target/release/bridge-mcp",
  "README.md",
  "docs",
  "protocol",
  "test",
  "crates",
  "extension/src",
  "extension/icons",
  "extension/panel.html",
  "extension/panel.css",
  "Cargo.toml",
  "Cargo.lock",
  "tsconfig.json",
  "package.json",
  "package-lock.json",
  "scripts/build.mjs",
  "scripts/package.mjs",
  "skills/browser-bridge",
]);
