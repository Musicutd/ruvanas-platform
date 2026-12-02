import { createServer } from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(repo, ".next", "shopper-checkout-preview");
let port = 8792, buildOnly = false;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--build-only") buildOnly = true;
  else if (args[i] === "--port" && /^\d+$/.test(args[i + 1] || "")) port = Number(args[++i]);
  else throw new Error("Use --build-only or --port with a loopback port.");
}
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid loopback port.");
const require = createRequire(path.join(repo, "package.json"));
const compiler = require("next/dist/compiled/webpack/webpack"); compiler.init();
const { webpack, NormalModule } = compiler;
const trace = { traceChild() { return this; }, traceFn(fn) { return fn(); }, traceAsyncFn(fn) { return fn(); } };
const plugins = [{ apply(compiler) { compiler.hooks.compilation.tap("CheckoutPreviewTrace", compilation => {
  NormalModule.getCompilationHooks(compilation).loader.tap("CheckoutPreviewTrace", loader => { loader.currentTraceSpan = trace; });
}); } }];
await fs.mkdir(output, { recursive: true });
await new Promise((resolve, reject) => {
  const build = webpack({ mode: "development", devtool: false, context: repo,
    entry: path.join(repo, "tests/fixtures/shopper-checkout-preview.jsx"), output: { path: output, filename: "preview.js", publicPath: "/" },
    cache: false, plugins, resolve: { extensions: [".js", ".jsx", ".mjs", ".json"], modules: [path.join(repo, "node_modules"), "node_modules"],
      alias: { "@": repo, "@babel/runtime": path.join(repo, "node_modules/next/dist/compiled/@babel/runtime") } },
    module: { rules: [
      { test: /\.[cm]?jsx?$/, type: "javascript/auto", exclude: /node_modules/, use: [{ loader: path.join(repo, "scripts/preview-shopper-mobile-babel.cjs") }] },
      { test: /\.module\.css$/, use: [{ loader: require.resolve("next/dist/build/webpack/loaders/next-style-loader") },
        { loader: require.resolve("next/dist/build/webpack/loaders/css-loader/src"), options: { esModule: true,
          modules: { mode: "local", localIdentName: "[name]__[local]__[hash:base64:5]", getLocalIdent: require("next/dist/build/webpack/config/blocks/css/loaders/getCssModuleLocalIdent").getCssModuleLocalIdent },
          postcss: async () => ({ postcss: require("postcss") }), import: false, url: false } }] }
    ] }, performance: { hints: false }
  }, (error, stats) => { build.close(() => {}); if (error) return reject(error); if (stats.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true }))); resolve(); });
});
await fs.writeFile(path.join(output, "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Ruvanas Rewards · Local Checkout Preview</title><style>*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif}button,input,select{font:inherit}</style></head><body><div id="root"></div><script src="/preview.js"></script></body></html>`);
console.log(JSON.stringify({ built: true, component: "ShopperSubscriptionClient", syntheticData: true, liveNetwork: false, database: false, stripeRequests: false }));
if (!buildOnly) {
  const server = createServer(async (req, res) => {
    const host = String(req.headers.host || ""), pathname = new URL(req.url, "http://127.0.0.1").pathname;
    const name = ["/", "/rewards", "/rewards/subscription"].includes(pathname) ? "index.html" : pathname === "/preview.js" ? "preview.js" : null;
    if (!/^127\.0\.0\.1(?::\d+)?$/.test(host) || req.method !== "GET" || !name) { res.writeHead(404); res.end("Local static preview only."); return; }
    res.setHeader("Content-Type", name.endsWith("html") ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; img-src 'self' data:; media-src 'none'; font-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    try { res.end(await fs.readFile(path.join(output, name))); } catch { res.writeHead(500); res.end("Preview unavailable."); }
  });
  server.listen(port, "127.0.0.1", () => console.log(`CHECKOUT_LOCAL_PREVIEW=http://127.0.0.1:${server.address().port}/`));
  process.on("SIGTERM", () => server.close()); process.on("SIGINT", () => server.close());
}
