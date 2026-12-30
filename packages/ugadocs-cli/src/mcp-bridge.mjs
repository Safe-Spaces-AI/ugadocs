// SPDX-License-Identifier: Apache-2.0

import readline from "node:readline";
import { normalizeOrigin } from "./credentials.mjs";

function writeJsonLine(stream, payload) {
  const line = typeof payload === "string" ? payload : JSON.stringify(payload);
  stream.write(line.replace(/\r?\n/g, " ") + "\n");
}

function makeJsonRpcError(id, code, message) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  };
}

function parseSseEvents(text) {
  const messages = [];
  const blocks = text.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      const joined = dataLines.join("\n").trim();
      if (joined) messages.push(joined);
    }
  }
  return messages;
}

export async function runMcpBridge({
  origin,
  token,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  fetchImpl = globalThis.fetch,
}) {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("Authentication required for MCP bridge. Run `ugadocs login` first.");
  }

  const base = normalizeOrigin(origin);
  const endpoint = `${base}/mcp`;
  let sessionId = null;

  const rl = readline.createInterface({
    input: stdin,
    crlfDelay: Infinity,
  });

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;

    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      writeJsonLine(stdout, makeJsonRpcError(null, -32700, "Parse error: invalid JSON-RPC payload."));
      continue;
    }

    const hasId = parsed && typeof parsed === "object" && Object.prototype.hasOwnProperty.call(parsed, "id");
    const reqHeaders = new Headers({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token.trim()}`,
    });
    if (sessionId) {
      reqHeaders.set("Mcp-Session-Id", sessionId);
    }

    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: "POST",
        headers: reqHeaders,
        body: line,
      });
    } catch (err) {
      const msg = `MCP transport error: ${err instanceof Error ? err.message : String(err)}`;
      stderr.write(msg + "\n");
      if (hasId) {
        writeJsonLine(stdout, makeJsonRpcError(parsed.id, -32000, msg));
      }
      continue;
    }

    const returnedSessionId = res.headers.get("mcp-session-id");
    if (returnedSessionId) {
      sessionId = returnedSessionId;
    }

    if (res.status === 202 || res.status === 204) {
      continue;
    }

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const text = (await res.text()).trim();
        if (text) detail = `${detail}: ${text.slice(0, 200)}`;
      } catch {
        // Ignore body read errors
      }
      if (hasId) {
        writeJsonLine(stdout, makeJsonRpcError(parsed.id, -32001, `MCP upstream rejected request (${detail})`));
      } else {
        stderr.write(`MCP upstream error (${detail})\n`);
      }
      continue;
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const bodyText = await res.text();
    if (!bodyText.trim()) continue;

    if (contentType.includes("text/event-stream")) {
      const events = parseSseEvents(bodyText);
      for (const evt of events) {
        writeJsonLine(stdout, evt);
      }
    } else {
      writeJsonLine(stdout, bodyText.trim());
    }
  }
}
