// index.html の CSS と JavaScript を1ファイルに埋め込んだ配布版を作る。
// 実行: node serendipity-engine/tools/build-single.mjs  → serendipity-engine/dist/serendipity-engine.html
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let html = readFileSync(path.join(root, "index.html"), "utf8");

html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, href) =>
  "<style>\n" + readFileSync(path.join(root, href), "utf8") + "</style>");
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, src) =>
  "<script>\n" + readFileSync(path.join(root, src), "utf8").replace(/<\/script/gi, "<\\/script") + "</script>");

mkdirSync(path.join(root, "dist"), { recursive: true });
const out = path.join(root, "dist", "serendipity-engine.html");
writeFileSync(out, html);
console.log("wrote " + out + " (" + Buffer.byteLength(html) + " bytes)");
