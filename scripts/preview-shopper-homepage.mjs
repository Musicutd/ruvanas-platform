import { createServer } from "node:http";
import { publicMarketingResponse } from "../lib/private-preview-public-site-response.mjs";

// Read-only loopback preview of the exact reviewed public documents and CSP.
// No application server, database, credentials, Rewards services or encoders.
const args = process.argv.slice(2);
if (args.length > 1 || (args[0] && !/^\d{4,5}$/.test(args[0]))) throw new Error("Use an optional loopback port");
const port = Number(args[0] || 8791);
if (port < 1024 || port > 65535) throw new Error("Invalid preview port");
const policy = { enabled: true, valid: true, publicSite: true };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname === "/login" && ["GET", "HEAD"].includes(req.method)) {
      const body = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local preview | Ruvanas</title><body style="font:18px system-ui;max-width:600px;margin:12vh auto;padding:24px;color:#10213d"><h1>Business sign-in preview</h1><p>This local design preview has no account connection. Your existing live business login is unchanged.</p><p>Rewards and public registration remain closed.</p><a href="/#sign-in">Back to the homepage</a></body></html>';
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'" });
      res.end(req.method === "HEAD" ? undefined : body); return;
    }
    const response = await publicMarketingResponse(new Request(url, { method: req.method }), { policy });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(req.method === "HEAD" ? undefined : Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end("Local preview unavailable.");
  }
});
server.listen(port, "127.0.0.1", () => console.log(`Local shopper homepage: http://127.0.0.1:${port}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
