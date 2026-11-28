import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const siteRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(siteRoot, "..");

const tauriConf = JSON.parse(readFileSync(resolve(repoRoot, "src-tauri/tauri.conf.json"), "utf8")) as {
  version: string;
};
const APP_VERSION = tauriConf.version;
const REPO = "https://github.com/openllm-studio/openllm-studio";

const PAGES = ["index", "pricing", "download", "security", "enterprise"];
const CLEAN_ROUTES = /^\/(pricing|download|security|enterprise)\/?$/;

/** The desktop app polls https://openllm.studio/version.json (src/lib/release.ts); keep it in step with tauri.conf.json. */
const releaseManifest = () =>
  JSON.stringify(
    {
      latestVersion: APP_VERSION,
      downloadUrl: `${REPO}/releases/latest`,
      notes: `OpenLLM Studio ${APP_VERSION}`,
    },
    null,
    2,
  );

/** Serve /pricing as /pricing.html in dev and preview (Cloudflare Pages does this natively) and emit version.json. */
function siteRouting(): Plugin {
  const attach = (server: ViteDevServer | PreviewServer) => {
    server.middlewares.use((req, res, next) => {
      const [path, query] = (req.url ?? "").split("?");
      if (path === "/version.json") {
        res.setHeader("Content-Type", "application/json");
        res.end(releaseManifest());
        return;
      }
      const match = CLEAN_ROUTES.exec(path);
      if (match) req.url = `/${match[1]}.html${query ? `?${query}` : ""}`;
      next();
    });
  };
  return {
    name: "site-routing",
    configureServer: attach,
    configurePreviewServer: attach,
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: releaseManifest() });
    },
  };
}

export default defineConfig({
  root: siteRoot,
  publicDir: resolve(siteRoot, "public"),
  plugins: [react(), siteRouting()],
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __REPO_URL__: JSON.stringify(REPO),
  },
  build: {
    outDir: resolve(siteRoot, "dist"),
    emptyOutDir: true,
    target: "es2020",
    rollupOptions: {
      input: Object.fromEntries(PAGES.map((name) => [name, resolve(siteRoot, `${name}.html`)])),
    },
  },
  server: {
    port: 1430,
    host: true,
    fs: { allow: [repoRoot] },
  },
  preview: { port: 1431, host: true },
});

