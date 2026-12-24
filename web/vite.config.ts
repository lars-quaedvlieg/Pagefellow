import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build, type Plugin, type Rolldown } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vitest/config";
import { NAME, SHORT_NAME } from "./src/brand.ts";

/** The service worker's scripts of our own (`importScripts` below): for what's shared from a phone, and notifications. */
const WORKER_SCRIPTS = ["share-target.js", "notifications.js"];

/** The names of `src/brand.ts` where the app's code can't ask for them: the tab's title until the app sets it, and
 * the service worker's scripts of our own (`src/offline/share-target.js`, `src/offline/notifications.js`). */
function names(): Plugin {
  const named = (text: string) => text.replaceAll("%NAME%", NAME).replaceAll("%SHORT_NAME%", SHORT_NAME);
  const scripts = WORKER_SCRIPTS.map((name) => ({ name, file: fileURLToPath(new URL(`src/offline/${name}`, import.meta.url)) }));
  return {
    name: "names",
    transformIndexHtml: named,
    buildStart() {
      for (const { file } of scripts) this.addWatchFile(file);
    },
    generateBundle() {
      for (const { name, file } of scripts) this.emitFile({ type: "asset", fileName: name, source: named(readFileSync(file, "utf8")) });
    },
  };
}

/** The emoji picker's data (Emojibase), served by Pagefellow itself rather than fetched from a CDN, at
 * `/assets/emojibase/en/…` (`components/IconPicker.tsx` says so): in the build, and by `npm run dev`. */
const EMOJIBASE = "assets/emojibase/en";
function emojibase(): Plugin {
  const require = createRequire(import.meta.url);
  const files = ["data.json", "messages.json"];
  const read = (file: string) => readFileSync(require.resolve(`emojibase-data/en/${file}`));
  return {
    name: "emojibase",
    generateBundle() {
      for (const file of files) this.emitFile({ type: "asset", fileName: `${EMOJIBASE}/${file}`, source: read(file) });
    },
    configureServer(server) {
      server.middlewares.use(`/${EMOJIBASE}`, (request, response, next) => {
        const file = request.url?.slice(1);
        if (!file || !files.includes(file)) return next();
        response.setHeader("Content-Type", "application/json");
        response.end(read(file));
      });
    },
  };
}

/**
 * The kit explainers load (`kit/`; how to use it: `src/pagefellow/files/explainers.md`), served by Pagefellow at
 * `/assets/kit/…`: Pagefellow's colours (`src/tokens.css`), look and runtime, and the libraries
 * explainers may use, each in a folder named for its version line (`d3@7`), so an explainer made
 * today keeps working until that line is dropped. In the build, and by `npm run dev`.
 *
 * Plain scripts and styles only. A sandboxed explainer has an origin of its own, so what a module
 * imports and the fonts CSS fetches go without the person's sign-in, and a sign-in in front of Pagefellow stops them: three.js
 * is bundled into one script (`kit/three.js`), and fonts are in the CSS (data: URLs).
 */
const KIT = "assets/kit";
function kit(): Plugin {
  const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const read = (path: string) => readFileSync(here(path));
  const text = (path: string) => readFileSync(here(path), "utf8");
  const line = (pkg: string) => {
    const [major, minor] = JSON.parse(text(`node_modules/${pkg}/package.json`)).version.split(".");
    return `${pkg}@${major === "0" ? `0.${minor}` : major}`; // 0.x: each minor may break
  };
  const woff2 = (path: string) => `url(data:font/woff2;base64,${read(path).toString("base64")}) format("woff2")`;
  /** A module in `kit/` and what it imports, as one plain script that sets `name`. */
  const script = async (path: string, name: string) => {
    const built = await build({
      configFile: false,
      logLevel: "warn",
      build: {
        write: false,
        lib: { entry: here(path), name, formats: ["iife"], fileName: name },
        rolldownOptions: { output: { comments: { legal: true } } }, // its licence stays in
      },
    });
    const [{ output }] = [built].flat() as Rolldown.RolldownOutput[];
    return output[0].code;
  };
  const [d3, three, katex] = [line("d3"), line("three"), line("katex")];
  const files: Record<string, () => Buffer | string | Promise<string>> = {
    "pagefellow.js": () => read("kit/pagefellow.js"),
    "pagefellow.css": () =>
      text("src/tokens.css") +
      text("kit/base.css").replace(
        /url\("geist\.woff2"\) format\("woff2-variations"\)/,
        woff2("node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2"),
      ),
    [`${d3}/d3.min.js`]: () => read("node_modules/d3/dist/d3.min.js"),
    [`${three}/three.min.js`]: () => script("kit/three.js", "THREE"),
    [`${katex}/katex.min.js`]: () => read("node_modules/katex/dist/katex.min.js"),
    [`${katex}/katex.min.css`]: () =>
      text("node_modules/katex/dist/katex.min.css").replace(
        /src:url\(fonts\/([\w-]+)\.woff2\)[^;}]*/g,
        (_, font: string) => `src:${woff2(`node_modules/katex/dist/fonts/${font}.woff2`)}`,
      ),
    [`${katex}/contrib/auto-render.min.js`]: () => read("node_modules/katex/dist/contrib/auto-render.min.js"),
  };
  const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css" };
  return {
    name: "kit",
    buildStart() {
      for (const source of ["kit/pagefellow.js", "kit/base.css", "kit/three.js", "src/tokens.css"]) this.addWatchFile(here(source));
    },
    async generateBundle() {
      for (const [name, source] of Object.entries(files))
        this.emitFile({ type: "asset", fileName: `${KIT}/${name}`, source: await source() });
    },
    configureServer(server) {
      server.middlewares.use(`/${KIT}`, (request, response, next) => {
        const name = decodeURIComponent(request.url?.split("?")[0].slice(1) ?? "");
        if (!(name in files)) return next();
        response.setHeader("Content-Type", TYPES[name.split(".").pop()!] ?? "application/octet-stream");
        Promise.resolve(files[name]()).then((source) => response.end(source), next);
      });
    },
  };
}

/**
 * What pdf.js fetches as it draws a PDF (`src/files/PdfFile.tsx`), served by Pagefellow at
 * `/assets/pdfjs/…`: the standard fonts a PDF may use without embedding them, character maps for
 * Chinese, Japanese and Korean text, colour profiles, and the WebAssembly image decoders. In the
 * build, and by `npm run dev`.
 */
const PDFJS = "assets/pdfjs";
function pdfjs(): Plugin {
  const root = fileURLToPath(new URL("node_modules/pdfjs-dist/", import.meta.url));
  const folders = ["standard_fonts", "cmaps", "iccs", "wasm"];
  const files = folders.flatMap((folder) => readdirSync(root + folder).map((file) => `${folder}/${file}`));
  const TYPES: Record<string, string> = { wasm: "application/wasm", js: "text/javascript" };
  return {
    name: "pdfjs",
    generateBundle() {
      for (const file of files) this.emitFile({ type: "asset", fileName: `${PDFJS}/${file}`, source: readFileSync(root + file) });
    },
    configureServer(server) {
      server.middlewares.use(`/${PDFJS}`, (request, response, next) => {
        const file = decodeURIComponent(request.url?.split("?")[0].slice(1) ?? "");
        if (!files.includes(file)) return next();
        response.setHeader("Content-Type", TYPES[file.split(".").pop()!] ?? "application/octet-stream");
        response.end(readFileSync(root + file));
      });
    },
  };
}

/**
 * The licences of the third-party code the app ships, in one file (`THIRD_PARTY_LICENSES.txt` in the
 * build): every package the bundle has code of, and those the build copies or compiles in without the
 * app importing them (the kit's libraries, the emoji data, the font, CSS). Vite's own `build.license`
 * sees only the first kind.
 */
const SHIPPED_UNIMPORTED = [
  "@fontsource-variable/geist",
  "tw-animate-css",
  "shadcn",
  "tailwindcss",
  "emojibase-data",
  "d3",
  "three",
  "katex",
];
function licences(): Plugin {
  const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  return {
    name: "licences",
    apply: "build",
    generateBundle(_, bundle) {
      const folders = new Set(SHIPPED_UNIMPORTED.map((name) => here(`node_modules/${name}`)));
      for (const chunk of Object.values(bundle))
        for (const id of chunk.type === "chunk" ? chunk.moduleIds : []) {
          const folder = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1]; // the innermost package
          if (folder) folders.add(folder);
        }
      const notices = new Map<string, string>();
      for (const folder of folders) {
        const { name, version, license } = JSON.parse(readFileSync(`${folder}/package.json`, "utf8"));
        const file = readdirSync(folder).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
        const text = file ? readFileSync(`${folder}/${file}`, "utf8").trim() : "(no licence file in the package)";
        notices.set(`${name}@${version}`, `${name} ${version} (${license ?? "licence not stated"})\n\n${text}`);
      }
      const source = [...notices].sort(([a], [b]) => a.localeCompare(b)).map(([, notice]) => notice);
      this.emitFile({ type: "asset", fileName: "THIRD_PARTY_LICENSES.txt", source: source.join(`\n\n${"-".repeat(72)}\n\n`) + "\n" });
    },
  };
}

/** The sounds other recorders make, for `share_target`: by type and by ending, since the same sound has many names. */
const SOUND_TYPES = ["*", "mp4", "m4a", "x-m4a", "mpeg", "ogg", "opus", "aac", "wav", "x-wav", "flac", "webm", "amr", "3gpp"];
const SOUND_ENDINGS = [".m4a", ".mp3", ".ogg", ".opus", ".aac", ".wav", ".flac", ".webm", ".amr", ".3gp"];
const SOUNDS = [...SOUND_TYPES.map((type) => `audio/${type}`), ...SOUND_ENDINGS];

// Any other file. Not `*/*`: Chrome reads it in a manifest, but it isn't documented whether Android's Share menu then offers
// the app, and with a type it won't take the app isn't there for anything, sounds neither.
const FILES = ["image/*", "video/*", "text/*", "application/*"];

/**
 * Pagefellow as an app that works offline (the person's: `src/main.tsx` registers it only for them).
 * A service worker keeps the whole frontend — every chunk, so any code block, diagram, figure or
 * PDF draws offline, ~35 MB once; a deploy fetches only what changed — and serves the files pages
 * show from the cache `src/offline/sync.ts` fills (`FILES_CACHE`). The data (pages, comments) is
 * the app's own, in IndexedDB (`src/offline/`), never cached here: /api always goes to Pagefellow.
 * A new version waits until the person reloads ("A new version…" notice).
 */
const OFFLINE = VitePWA({
  registerType: "prompt",
  injectRegister: false,
  useCredentials: true, // the manifest is behind Pagefellow's sign-in: fetched with its cookie
  includeAssets: ["favicon.ico", "icon.png"],
  manifest: {
    name: NAME,
    short_name: NAME,
    description: "Pages in Markdown with math, live blocks and agents.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#fbfbfa",
    theme_color: "#fbfbfa",
    icons: [
      { src: "/icon.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // In a phone's Share menu, for anything: the service worker takes it (src/offline/share-target.js). A sound goes
    // to Recordings: a file goes under the first name that takes its type.
    share_target: {
      action: "/.share",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [
          { name: "sound", accept: SOUNDS },
          { name: "file", accept: FILES },
        ],
      },
    },
    // A long press on the app's icon; on a phone, also an icon of its own on the home screen, which a gesture can open.
    // It opens the app recording (src/recordings/shortcut.ts); a hub that doesn't record says so.
    shortcuts: [
      {
        name: "Record",
        description: "Start recording: talk, and it's written down",
        url: "/.record",
        icons: [{ src: "/shortcut-record.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  },
  workbox: {
    // KaTeX's .woff/.ttf are for browsers without woff2; pdf.js's standard fonts are .pfb and .ttf.
    globPatterns: ["**/*.{js,mjs,css,html,woff2,wasm,json,png,ico,bcmap,pfb,icc}", "assets/pdfjs/standard_fonts/*.ttf"],
    maximumFileSizeToCacheInBytes: 8 * 1024 * 1024, // plotly.js is ~4.5 MB
    navigateFallback: "index.html", // every page's address is the app
    // The API, files (explainers open in frames), the kit; and Cloudflare's own addresses, for a hub behind
    // Cloudflare Access: signing in ends at /cdn-cgi/access/authorized, which sets the sign-in cookie (served
    // the app instead, it never did). Nothing else is ever there.
    navigateFallbackDenylist: [/^\/api\//, /^\/\.(files|recordings)\//, /^\/assets\//, /^\/cdn-cgi\//],
    cleanupOutdatedCaches: true,
    importScripts: WORKER_SCRIPTS,
    runtimeCaching: [
      {
        // Names come from their bytes: a file at an address never changes.
        urlPattern: ({ url }) => url.pathname.startsWith("/.files/"),
        handler: "CacheFirst",
        options: { cacheName: `${SHORT_NAME}-files`, rangeRequests: true, cacheableResponse: { statuses: [200] } },
      },
    ],
  },
});

const BACKEND = `http://127.0.0.1:${process.env.PAGEFELLOW_PORT || "8791"}`; // for `npm run dev`, below

export default defineConfig({
  plugins: [names(), react(), tailwindcss(), emojibase(), kit(), pdfjs(), licences(), OFFLINE],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // `npm run dev` serves the frontend with live reload and forwards the API to a backend on this
  // machine: on `PAGEFELLOW_PORT`, as `PAGEFELLOW_PORT=8791 uv run pagefellow` reads it too. Unset, 8791, not the backend's
  // own default (8790): a hub in use there is never changed by accident.
  // ws: the live blocks' WebSocket, and recordings'; /.files and /.recordings: images and sound in pages.
  server: {
    proxy: {
      "/api": { target: BACKEND, ws: true },
      "/.files": BACKEND,
      "/.recordings": BACKEND,
    },
  },
  // Above this, a chunk is worth a look. Plotly (~4.6 MB) and Mermaid's ELK layout (~1.5 MB) pass it, loaded with
  // the first figure or diagram that needs them; so does the app's entry (~1.5 MB, KaTeX and CodeMirror in it).
  build: { chunkSizeWarningLimit: 800 },
  // Unit tests live next to the code; e2e/ belongs to Playwright.
  test: { include: ["src/**/*.test.ts"] },
});
