import fs from "node:fs";
import path from "node:path";

const staticDir = path.resolve(process.argv[2] || "static");
const prefix = (process.env.HORIZEN_OPENFRONT_BASE_PATH || "/p/game").replace(/^\/+|\/+$/g, "");
if (!prefix) throw new Error("HORIZEN_OPENFRONT_BASE_PATH cannot be empty");
const basePath = "/" + prefix;
const releaseDir = path.resolve("release-upload");
const read = (name) => fs.readFileSync(path.join(staticDir, name), "utf8");
const write = (name, value) => fs.writeFileSync(path.join(staticDir, name), value);

const assetManifest = JSON.parse(read("asset-manifest.json"));
const asset = (key) => {
  const value = assetManifest[key];
  if (!value) throw new Error("Required built asset is missing from asset-manifest.json: " + key);
  return basePath + value;
};

const config = {
  gitCommit: JSON.stringify(process.env.GITHUB_SHA || "local-build"),
  assetManifest: JSON.stringify(assetManifest),
  cdnBase: JSON.stringify(basePath),
  gameEnv: JSON.stringify("prod"),
  turnstileSiteKey: JSON.stringify(process.env.OPENFRONT_TURNSTILE_SITE_KEY || ""),
  jwtAudience: JSON.stringify(process.env.OPENFRONT_JWT_AUDIENCE || ""),
};
let html = read("index.html");
for (const [key, value] of Object.entries(config)) {
  const token = "<%- " + key + " %>";
  if (!html.includes(token)) throw new Error("Expected template token not found: " + token);
  html = html.replaceAll(token, value);
}

const optionalExpressions = [
  'typeof cluster !== "undefined" && cluster ? "\\n        cluster: " + cluster + "," : ""',
  'typeof instanceLetter !== "undefined" && instanceLetter ? "\\n        instanceLetter: " + instanceLetter + "," : ""',
  'typeof stripePublishableKey !== "undefined" && stripePublishableKey ? "\\n        stripePublishableKey: " + stripePublishableKey + "," : ""',
  'typeof faroCollectorUrl !== "undefined" && faroCollectorUrl ? "\\n        faroCollectorUrl: " + faroCollectorUrl + "," : ""',
  'typeof instanceId !== "undefined" && instanceId ? "\\n        instanceId: " + instanceId + "," : ""',
  'typeof serverHost !== "undefined" && serverHost ? "\\n        serverHost: " + serverHost + "," : ""',
  'typeof siteHost !== "undefined" && siteHost ? "\\n        siteHost: " + siteHost + "," : ""',
];
for (const expression of optionalExpressions) {
  html = html.replaceAll("<%- " + expression + " %>", "");
}

const replacements = {
  "<%- manifestHref %>": basePath + "/manifest.webmanifest",
  "<%- faviconHref %>": asset("images/Favicon.svg"),
  "<%- appleTouchIconHref %>": asset("icons/icon512_maskable.png"),
  "<%- backgroundImageUrl %>": asset("images/background.webp"),
  "<%- mobileLogoImageUrl %>": asset("images/OF.png"),
  "<%- desktopLogoImageUrl %>": asset("images/OpenFront.png"),
  "<%- gameplayScreenshotUrl %>": asset("images/KeyArt.jpg"),
  '<%- locals.cdnBaseRaw || "" %>': basePath,
};
for (const [from, to] of Object.entries(replacements)) {
  if (!html.includes(from)) throw new Error("Expected HTML template token not found: " + from);
  html = html.replaceAll(from, to);
}
if (/<%[=-]?/.test(html)) throw new Error("Unprocessed EJS template syntax remains in static/index.html");
if (!html.includes(basePath + "/assets/index-")) {
  throw new Error("Main JavaScript bundle is not using the configured base path");
}
write("index.html", html);

const webManifest = {
  name: "OpenFront.io",
  short_name: "OpenFront",
  start_url: basePath + "/",
  scope: basePath + "/",
  id: basePath + "/",
  display: "standalone",
  background_color: "#111827",
  theme_color: "#111827",
  icons: [
    { src: asset("icons/icon512_maskable.png"), sizes: "512x512", type: "image/png", purpose: "maskable" },
    { src: asset("icons/icon512_rounded.png"), sizes: "512x512", type: "image/png", purpose: "any" },
  ],
};
write("manifest.webmanifest", JSON.stringify(webManifest, null, 2) + "\n");

function walk(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath));
    else if (entry.isFile()) files.push(fullPath);
  }
  return files;
}

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });
const oversized = walk(staticDir).filter((file) => fs.statSync(file).size > 25 * 1024 * 1024);
if (oversized.length !== 1) {
  throw new Error("Expected exactly one asset larger than the Workers 25 MiB per-file limit; found " + oversized.length);
}
const largeFile = oversized[0];
const relative = path.relative(staticDir, largeFile).split(path.sep).join("/");
if (!/^_assets\/maps\/world10000\/map\.[a-zA-Z0-9_-]+\.bin$/.test(relative)) {
  throw new Error("Unexpected oversized asset path: " + relative);
}
const releaseTarget = path.join(releaseDir, relative);
fs.mkdirSync(path.dirname(releaseTarget), { recursive: true });
fs.renameSync(largeFile, releaseTarget);

const remaining = walk(staticDir).filter((file) => fs.statSync(file).size > 25 * 1024 * 1024);
if (remaining.length) throw new Error("Oversized files remain in the Workers static asset directory");

console.log("Prepared environment-only OpenFront client at " + staticDir + " for " + basePath + "/");
console.log("Moved the 50 MB world10000 map to " + path.relative(process.cwd(), releaseTarget) + " for upload as a GitHub Release asset.");
console.log("API/JWT audience: " + (process.env.OPENFRONT_JWT_AUDIENCE || "not configured yet"));
console.log("Turnstile site key: " + (process.env.OPENFRONT_TURNSTILE_SITE_KEY ? "configured" : "not configured yet"));
