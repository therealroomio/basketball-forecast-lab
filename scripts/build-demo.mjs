import { mkdir, copyFile } from "node:fs/promises";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const output = new URL("dist/", root);
await mkdir(output, { recursive: true });
await build({
  entryPoints: [fileURLToPath(new URL("demo/main.ts", root))],
  outfile: fileURLToPath(new URL("app.js", output)),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2023",
});
await Promise.all(["index.html", "styles.css"].map((name) => copyFile(new URL(`demo/${name}`, root), new URL(name, output))));
console.log("Built the offline demo in dist/.");
