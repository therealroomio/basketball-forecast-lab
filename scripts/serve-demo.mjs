import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
]);
const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be an integer from 1 to 65535.");

createServer(async (req, res) => {
  const path = req.url?.split("?", 1)[0];
  const asset = path ? assets.get(path) : undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  if (!asset) {
    res.writeHead(404).end();
    return;
  }
  try {
    const content = await readFile(new URL(`../dist/${asset[0]}`, import.meta.url));
    res.writeHead(200, {
      "Content-Type": asset[1],
      "Content-Length": content.length,
      "Content-Security-Policy": "default-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(req.method === "HEAD" ? undefined : content);
  } catch {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" }).end("Run npm run build first.");
  }
}).listen(port, "127.0.0.1", () => console.log(`Basketball Forecast Lab is running at http://127.0.0.1:${port}`));
