// SPDX-License-Identifier: Apache-2.0

import { DurableObject } from "cloudflare:workers";
import { randomId } from "../security.ts";

interface SnapshotRow {
  [key: string]: SqlStorageValue;
  revision: number;
  bytes_b64: string;
  updated_at: string;
}

interface VersionRow {
  [key: string]: SqlStorageValue;
  id: string;
  revision: number;
  name: string;
  author: string;
  bytes_b64: string;
  created_at: string;
}

interface ChatRow {
  [key: string]: SqlStorageValue;
  id: string;
  author: string;
  role: string;
  body: string;
  created_at: string;
}

interface JournalRow {
  [key: string]: SqlStorageValue;
  seq: number;
  payload: string;
  created_at: string;
}

/**
 * Per-room real-time collaboration Durable Object.
 *
 * Implements:
 * - Hibernatable WebSocket fan-out for `/ws/rooms/<room_id>`
 * - Append-only OT operation journal in SQLite
 * - Monotonic snapshot checkpoints + named version history
 * - Room chat transcript compatible with `webapp/src/hub_client.mjs`
 */
export class CollaborationRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS snapshots (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          revision INTEGER NOT NULL DEFAULT 0,
          bytes_b64 TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS versions (
          id TEXT PRIMARY KEY,
          revision INTEGER NOT NULL,
          name TEXT NOT NULL,
          author TEXT NOT NULL,
          bytes_b64 TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS chat_messages (
          id TEXT PRIMARY KEY,
          author TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user',
          body TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS op_journal (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          payload TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const peerId = randomId("peer");

    this.ctx.acceptWebSocket(server, [peerId]);
    server.serializeAttachment({ peerId, joinedAt: new Date().toISOString() });

    const history = this.ctx.storage.sql
      .exec<JournalRow>("SELECT seq, payload, created_at FROM op_journal ORDER BY seq ASC LIMIT 500")
      .toArray();

    server.send(
      JSON.stringify({
        type: "welcome",
        peerId,
        peers: this.ctx.getWebSockets().length,
        journalLength: history.length,
      }),
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
    const now = new Date().toISOString();
    let outbound = raw;

    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed.type === "chunk" || parsed.type === "op" || parsed.type === "field_update") {
        const res = this.ctx.storage.sql
          .exec<{ seq: number }>(
            "INSERT INTO op_journal (payload, created_at) VALUES (?, ?) RETURNING seq",
            raw,
            now,
          )
          .one();
        outbound = JSON.stringify({ ...parsed, seq: res.seq, serverTime: now });
      }
    } catch {
      // Relay raw frames transparently
    }

    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws) {
        try {
          peer.send(outbound);
        } catch {
          // Ignore closed sockets
        }
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Already closed
    }
  }

  async getSnapshot(minRevision = 0): Promise<{ revision: number; bytesBase64: string } | null> {
    const rows = this.ctx.storage.sql
      .exec<SnapshotRow>("SELECT revision, bytes_b64, updated_at FROM snapshots WHERE id = 1")
      .toArray();
    if (rows.length === 0) return null;
    const row = rows[0];
    if (Number(row.revision) < minRevision) return null;
    if (row.bytes_b64.startsWith("r2:")) {
      const object = await this.env.UGADOCS_R2?.get(row.bytes_b64.slice(3));
      if (!object) return null;
      const bytes = new Uint8Array(await object.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return { revision: Number(row.revision), bytesBase64: btoa(binary) };
    }
    return { revision: Number(row.revision), bytesBase64: row.bytes_b64 };
  }

  async putSnapshot(revision: number, bytesBase64: string): Promise<{ revision: number }> {
    const existing = await this.getSnapshot(0);
    if (existing && existing.revision > revision) {
      return { revision: existing.revision };
    }
    const now = new Date().toISOString();
    let storedValue = bytesBase64;
    if (this.env.UGADOCS_R2) {
      const objectKey = `rooms/${this.ctx.id.toString()}/snapshots/${revision}.bin`;
      const binary = atob(bytesBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      await this.env.UGADOCS_R2.put(objectKey, bytes, {
        httpMetadata: { contentType: "application/octet-stream" },
      });
      storedValue = `r2:${objectKey}`;
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO snapshots (id, revision, bytes_b64, updated_at)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, bytes_b64 = excluded.bytes_b64, updated_at = excluded.updated_at`,
      revision,
      storedValue,
      now,
    );
    return { revision };
  }

  async listVersions(limit = 25): Promise<Array<{ id: string; revision: number; name: string; author: string; created_at: string }>> {
    const clamped = Math.max(1, Math.min(100, limit));
    const rows = this.ctx.storage.sql
      .exec<VersionRow>("SELECT id, revision, name, author, created_at FROM versions ORDER BY created_at DESC LIMIT ?", clamped)
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      revision: Number(r.revision),
      name: r.name,
      author: r.author,
      created_at: r.created_at,
    }));
  }

  async saveVersion(input: { revision: number; name: string; author: string; bytesBase64: string }): Promise<{
    id: string;
    revision: number;
    name: string;
    author: string;
    created_at: string;
    r2Key: string | null;
    sizeBytes: number;
  }> {
    const id = randomId("ver");
    const createdAt = new Date().toISOString();
    let storedValue = input.bytesBase64;
    if (this.env.UGADOCS_R2) {
      const objectKey = `rooms/${this.ctx.id.toString()}/versions/${id}.bin`;
      const binary = atob(input.bytesBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      await this.env.UGADOCS_R2.put(objectKey, bytes, {
        httpMetadata: { contentType: "application/octet-stream" },
      });
      storedValue = `r2:${objectKey}`;
    }
    this.ctx.storage.sql.exec(
      "INSERT INTO versions (id, revision, name, author, bytes_b64, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      input.revision,
      input.name || `Revision ${input.revision}`,
      input.author || "Collaborator",
      storedValue,
      createdAt,
    );
    return {
      id,
      revision: input.revision,
      name: input.name || `Revision ${input.revision}`,
      author: input.author || "Collaborator",
      created_at: createdAt,
      r2Key: storedValue.startsWith("r2:") ? storedValue.slice(3) : null,
      sizeBytes: base64ByteLength(input.bytesBase64),
    };
  }

  // -----------------------------------------------------------------------
  // Migration support (Durable Object -> D1 metadata). Read-only.
  // -----------------------------------------------------------------------

  async exportAll(): Promise<{
    snapshot: { revision: number; bytesBase64: string } | null;
    versions: Array<{ id: string; revision: number; name: string; author: string; bytesBase64: string; created_at: string }>;
    chat: Array<{ id: string; author: string; role: string; body: string; created_at: string }>;
    journalLength: number;
    counts: Record<string, number>;
  }> {
    const snapshot = await this.getSnapshot(0);
    const versions = this.ctx.storage.sql
      .exec<VersionRow>("SELECT * FROM versions ORDER BY created_at ASC LIMIT 5000")
      .toArray()
      .map((r) => ({
        id: r.id,
        revision: Number(r.revision),
        name: r.name,
        author: r.author,
        bytesBase64: r.bytes_b64,
        created_at: r.created_at,
      }));
    const chat = await this.listChat();
    const journalLength = Number(
      this.ctx.storage.sql.exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM op_journal").one().cnt,
    );
    return {
      snapshot,
      versions,
      chat,
      journalLength,
      counts: { versions: versions.length, chat: chat.length, journal: journalLength },
    };
  }

  async getVersion(versionId: string): Promise<{ revision: number; bytesBase64: string } | null> {
    const rows = this.ctx.storage.sql
      .exec<VersionRow>("SELECT revision, bytes_b64 FROM versions WHERE id = ? LIMIT 1", versionId)
      .toArray();
    if (rows.length === 0) return null;
    const storedValue = rows[0].bytes_b64;
    if (storedValue.startsWith("r2:")) {
      const object = await this.env.UGADOCS_R2?.get(storedValue.slice(3));
      if (!object) return null;
      const bytes = new Uint8Array(await object.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return { revision: Number(rows[0].revision), bytesBase64: btoa(binary) };
    }
    return { revision: Number(rows[0].revision), bytesBase64: storedValue };
  }

  async listChat(): Promise<Array<{ id: string; author: string; role: string; body: string; created_at: string }>> {
    const rows = this.ctx.storage.sql
      .exec<ChatRow>("SELECT id, author, role, body, created_at FROM chat_messages ORDER BY created_at ASC LIMIT 200")
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      author: r.author,
      role: r.role,
      body: r.body,
      created_at: r.created_at,
    }));
  }

  async postChat(author: string, body: string, role = "user"): Promise<{
    id: string;
    author: string;
    role: string;
    body: string;
    created_at: string;
  }> {
    const id = randomId("msg");
    const createdAt = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "INSERT INTO chat_messages (id, author, role, body, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      author,
      role,
      body,
      createdAt,
    );
    const msg = { id, author, role, body, created_at: createdAt };
    for (const peer of this.ctx.getWebSockets()) {
      try {
        peer.send(JSON.stringify({ type: "chat", message: msg }));
      } catch {
        // ignore
      }
    }
    return msg;
  }
}

function base64ByteLength(b64: string): number {
  if (!b64) return 0;
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}
