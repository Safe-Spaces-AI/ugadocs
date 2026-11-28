import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(new URL("../workspace.html", import.meta.url), "utf8");
const redirects = readFileSync(new URL("../_redirects", import.meta.url), "utf8");

test("the UgaDocs entry page gives people three direct next steps", () => {
  assert.match(page, /Create a document/);
  assert.match(page, /Open a file/);
  assert.match(page, /Work with your team/);
  assert.match(page, /href="\/editor\.html\?blank=1"/);
  assert.match(page, /href="\/hub"/);
});

test("the page reports real Hub availability and does not fake connected state", () => {
  assert.match(page, /fetch\("\/healthz"/);
  assert.match(page, /fetch\("\/api\/auth\/me"/);
  assert.match(page, /Team workspace is not connected/);
  assert.doesNotMatch(page, /id="serviceStatus"[^>]*data-state="online"/);
});

test("Cloudflare Pages serves the workspace entry page at the root", () => {
  assert.match(redirects, /^\/ \/workspace\.html 200$/m);
});

test("the front door is not a marketing screenshot or a fabricated dashboard", () => {
  assert.doesNotMatch(page, /homeEmbed|site-editor\.webp|home-embed-run/);
  assert.doesNotMatch(page, /sample documents|active users|online collaborators/i);
});

import { readFileSync as readRootFile } from "node:fs";

const dockerfile = readRootFile(new URL("../../Dockerfile.hub", import.meta.url), "utf8");
const compose = readRootFile(new URL("../../docker-compose.hub.yml", import.meta.url), "utf8");
const hubRoutes = readRootFile(new URL("../../server/src/hub/http.rs", import.meta.url), "utf8");

test("the Hub image builds and packages the actual WebAssembly editor", () => {
  assert.match(dockerfile, /rustup target add wasm32-unknown-unknown/);
  assert.match(dockerfile, /wasm-pack/);
  assert.match(dockerfile, /RUN \.\/webapp\/build\.sh/);
  assert.match(dockerfile, /COPY --from=build.*\/stage\/ \/opt\/opendoc\/webapp\//);
});

test("the Hub compose service does not hide generated editor assets with a source bind mount", () => {
  assert.match(compose, /hub-data:\/var\/lib\/opendoc-hub/);
  assert.doesNotMatch(compose, /\.\/webapp:\/opt\/opendoc\/webapp/);
});

test("the Rust Hub serves the human-facing workspace at / and preserves /hub", () => {
  assert.match(hubRoutes, /\("GET", "\/"\) if self\.webapp_dir\.is_some\(\) => self\.serve_static\("\/workspace\.html"\)/);
  assert.match(hubRoutes, /\("GET", "\/" \| "\/hub" \| "\/hub\/"\)/);
});
