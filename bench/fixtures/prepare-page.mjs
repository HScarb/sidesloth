// Turns a saved web page into an offline fixture: drops scripts, external
// stylesheets, frames and remote image sources so loading it makes no
// requests, and prepends a comment naming the source and its license.
// Usage: node bench/fixtures/prepare-page.mjs <saved.html> <out.html> <source-url> <license>
import { readFileSync, writeFileSync } from "node:fs";

const [input, output, source, license] = process.argv.slice(2);
if (!input || !output || !source || !license) {
  throw new Error("usage: prepare-page.mjs <saved.html> <out.html> <source-url> <license>");
}

const html = readFileSync(input, "utf8")
  .replace(/<script\b[\s\S]*?<\/script>/gi, "")
  .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "")
  .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, "")
  .replace(/<link\b[^>]*>/gi, "")
  .replace(/<meta\b[^>]*http-equiv[^>]*>/gi, "")
  .replace(/\s(?:src|srcset|poster|data-src)=("[^"]*"|'[^']*')/gi, "")
  .replace(/url\((?!["']?data:)[^)]*\)/gi, "none")
  .replace(/<base\b[^>]*>/gi, "");

const date = new Date().toISOString().slice(0, 10);
const header = `<!-- source: ${source} | license: ${license} | retrieved: ${date} | scripts, external styles, frames and remote media removed by bench/fixtures/prepare-page.mjs -->\n`;
writeFileSync(output, header + html.replace(/^\s*<!doctype html>/i, "<!doctype html>"));
