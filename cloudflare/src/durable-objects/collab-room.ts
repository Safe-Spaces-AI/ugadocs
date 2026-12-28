// SPDX-License-Identifier: Apache-2.0

import { DurableObject } from "cloudflare:workers";
import {
  ODC_DEFAULT_RETAINED_REVISIONS,
  OdcRelayEngine,
  capabilitiesForRole,
  decodeGrantToken,
  decodeOdcFrame,
  encodeOdcFrame,
  isOdcFrame,
  profileFromGrantClaims,
  type OdcCapabilities,
  type OdcClientRecord,
  type OdcConnectedPeer,
  type OdcMetaState,
  type OdcOrderedEntry,
  type OdcProfile,
  type OdcServerMessage,
  type OdcStateStore,
} from "../collab-protocol.ts";
import { ROLE_RANK, randomId, verifyJwtGrant } from "../security.ts";
import type { EmbedRole } from "../types.ts";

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

interface OdcMetaRow {
  [key: string]: SqlStorageValue;
  revision: number;
  oldest: number;
  next_client: number;
}

interface OdcClientRow {
  [key: string]: SqlStorageValue;
  client_id: number;
  identity: string;
  granted_json: string;
  ceiling_json: string;
  author_json: string | null;
  last_seq: number | null;
  last_revision: number | null;
}

interface OdcResumeRow {
  [key: string]: SqlStorageValue;
  resume_key: string;
  client_id: number;
  identity: string;
}

interface OdcOpRow {
  [key: string]: SqlStorageValue;
  revision: number;
  client_id: number;
  operations_json: string;
  author_json: string | null;
}

import { openBody, sealBody, documentKeyring } from "../documents/envelope.ts";
import { accountLease } from "../documents/room-access.ts";
import { D1Store as RoomStore } from "../db/d1.ts";

interface PeerAttachment {
  deadline: number | null;
  peerId: string;
  joinedAt: string;
  protocol: "unknown" | "odc1" | "json";
  roomId: string;
  authMode: "query-grant" | "join-grant";
  verifiedSub: string;
  maxRole: EmbedRole;
  verifiedProfile: OdcProfile | null;
  clientId: number | null;
  profile: OdcProfile | null;
  attested: boolean;
  presenceClock: number | null;
  hasCaret: boolean;
}

const VALID_ROLES: ReadonlySet<string> = new Set(["viewer", "commenter", "suggester", "editor", "owner"]);

function parseEmbedRole(raw: unknown, fallback: EmbedRole = "viewer"): EmbedRole {
  const s = String(raw || "").toLowerCase();
  return VALID_ROLES.has(s) ? (s as EmbedRole) : fallback;
}

function clampEmbedRole(requested: EmbedRole, ceiling: EmbedRole): EmbedRole {
  return (ROLE_RANK[requested] ?? 1) <= (ROLE_RANK[ceiling] ?? 1) ? requested : ceiling;
}

function encodeBytesBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64ByteLength(b64: string): number {
  if (!b64) return 0;
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

class SqliteOdcStore implements OdcStateStore {
  constructor(private readonly sql: SqlStorage) {}

  getMeta(): OdcMetaState {
    const rows = this.sql
      .exec<OdcMetaRow>("SELECT revision, oldest, next_client FROM odc_meta WHERE id = 1")
      .toArray();
    if (rows.length === 0) {
      return { revision: 0, oldest: 0, nextClient: 0 };
    }
    return {
      revision: Number(rows[0].revision) || 0,
      oldest: Number(rows[0].oldest) || 0,
      nextClient: Number(rows[0].next_client) || 0,
    };
  }

  setMeta(meta: OdcMetaState): void {
    this.sql.exec(
      `INSERT INTO odc_meta (id, revision, oldest, next_client)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         revision = excluded.revision,
         oldest = excluded.oldest,
         next_client = excluded.next_client`,
      meta.revision,
      meta.oldest,
      meta.nextClient,
    );
  }

  getClient(clientId: number): OdcClientRecord | null {
    const rows = this.sql
      .exec<OdcClientRow>(
        "SELECT client_id, identity, granted_json, ceiling_json, author_json, last_seq, last_revision FROM odc_clients WHERE client_id = ? LIMIT 1",
        clientId,
      )
      .toArray();
    if (rows.length === 0) return null;
    const row = rows[0];
    return {
      clientId: Number(row.client_id),
      identity: String(row.identity),
      granted: JSON.parse(String(row.granted_json)) as OdcCapabilities,
      ceiling: JSON.parse(String(row.ceiling_json)) as OdcCapabilities,
      author: row.author_json ? (JSON.parse(String(row.author_json)) as OdcProfile) : null,
      lastSeq: row.last_seq === null || row.last_seq === undefined ? null : Number(row.last_seq),
      lastRevision:
        row.last_revision === null || row.last_revision === undefined ? null : Number(row.last_revision),
    };
  }

  upsertClient(record: OdcClientRecord): void {
    this.sql.exec(
      `INSERT INTO odc_clients (client_id, identity, granted_json, ceiling_json, author_json, last_seq, last_revision)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(client_id) DO UPDATE SET
         identity = excluded.identity,
         granted_json = excluded.granted_json,
         ceiling_json = excluded.ceiling_json,
         author_json = excluded.author_json,
         last_seq = excluded.last_seq,
         last_revision = excluded.last_revision`,
      record.clientId,
      record.identity,
      JSON.stringify(record.granted),
      JSON.stringify(record.ceiling),
      record.author ? JSON.stringify(record.author) : null,
      record.lastSeq,
      record.lastRevision,
    );
  }

  updateClientGranted(clientId: number, granted: OdcCapabilities): void {
    this.sql.exec(
      "UPDATE odc_clients SET granted_json = ? WHERE client_id = ?",
      JSON.stringify(granted),
      clientId,
    );
  }

  updateClientAccepted(clientId: number, seq: number, revision: number): void {
    this.sql.exec(
      "UPDATE odc_clients SET last_seq = ?, last_revision = ? WHERE client_id = ?",
      seq,
      revision,
      clientId,
    );
  }

  getResume(key: string): { clientId: number; identity: string } | null {
    const rows = this.sql
      .exec<OdcResumeRow>(
        "SELECT resume_key, client_id, identity FROM odc_resumes WHERE resume_key = ? LIMIT 1",
        key,
      )
      .toArray();
    if (rows.length === 0) return null;
    return {
      clientId: Number(rows[0].client_id),
      identity: String(rows[0].identity),
    };
  }

  setResume(key: string, clientId: number, identity: string): void {
    this.sql.exec(
      `INSERT INTO odc_resumes (resume_key, client_id, identity)
       VALUES (?, ?, ?)
       ON CONFLICT(resume_key) DO UPDATE SET
         client_id = excluded.client_id,
         identity = excluded.identity`,
      key,
      clientId,
      identity,
    );
  }

  appendOrdered(entry: OdcOrderedEntry, retainLimit: number): number {
    this.sql.exec(
      `INSERT INTO odc_ops (revision, client_id, operations_json, author_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      entry.revision,
      entry.client,
      JSON.stringify(entry.operations),
      entry.author ? JSON.stringify(entry.author) : null,
      new Date().toISOString(),
    );
    const cutoff = entry.revision - retainLimit;
    if (cutoff > 0) {
      this.sql.exec("DELETE FROM odc_ops WHERE revision <= ?", cutoff);
      return cutoff;
    }
    return 0;
  }

  listHistorySince(sinceRevision: number): OdcOrderedEntry[] {
    const rows = this.sql
      .exec<OdcOpRow>(
        "SELECT revision, client_id, operations_json, author_json FROM odc_ops WHERE revision > ? ORDER BY revision ASC",
        sinceRevision,
      )
      .toArray();
    return rows.map((row) => ({
      revision: Number(row.revision),
      client: Number(row.client_id),
      operations: JSON.parse(String(row.operations_json)) as unknown[],
      ...(row.author_json ? { author: JSON.parse(String(row.author_json)) as OdcProfile } : {}),
    }));
  }
}

/**
 * Per-room real-time collaboration Durable Object.
 *
 * Implements:
 * - Full OpenDoc Collaboration Protocol (`ODC1` v7) binary WebSocket relay with hibernation
 * - SQLite-backed durable ordering journal, dedupe table, capabilities, and resume tracking
 * - Monotonic snapshot checkpoints + named version history (backed by R2 + SQLite)
 * - Room chat transcript and backward-compatible legacy JSON peer relay
 */
export class CollaborationRoom extends DurableObject<Env> {
  private readonly odcStore: SqliteOdcStore;
  private readonly odcEngine: OdcRelayEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.odcStore = new SqliteOdcStore(this.ctx.storage.sql);
    this.odcEngine = new OdcRelayEngine(this.odcStore, ODC_DEFAULT_RETAINED_REVISIONS);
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
        CREATE TABLE IF NOT EXISTS odc_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          revision INTEGER NOT NULL DEFAULT 0,
          oldest INTEGER NOT NULL DEFAULT 0,
          next_client INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS odc_clients (
          client_id INTEGER PRIMARY KEY,
          identity TEXT NOT NULL,
          granted_json TEXT NOT NULL,
          ceiling_json TEXT NOT NULL,
          author_json TEXT,
          last_seq INTEGER,
          last_revision INTEGER
        );
        CREATE TABLE IF NOT EXISTS odc_resumes (
          resume_key TEXT PRIMARY KEY,
          client_id INTEGER NOT NULL,
          identity TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS odc_ops (
          revision INTEGER PRIMARY KEY,
          client_id INTEGER NOT NULL,
          operations_json TEXT NOT NULL,
          author_json TEXT,
          created_at TEXT NOT NULL
        );
      `);
    });
  }

  private readAttachment(ws: WebSocket): PeerAttachment {
    const raw = ws.deserializeAttachment() as Partial<PeerAttachment> | null;
    return {
      deadline: raw?.deadline ?? null,
      peerId: typeof raw?.peerId === "string" ? raw.peerId : randomId("peer"),
      joinedAt: typeof raw?.joinedAt === "string" ? raw.joinedAt : new Date().toISOString(),
      protocol: raw?.protocol === "odc1" || raw?.protocol === "json" ? raw.protocol : "unknown",
      roomId: typeof raw?.roomId === "string" ? raw.roomId : "",
      authMode: raw?.authMode === "query-grant" ? "query-grant" : "join-grant",
      verifiedSub: typeof raw?.verifiedSub === "string" ? raw.verifiedSub : "",
      maxRole: parseEmbedRole(raw?.maxRole, "viewer"),
      verifiedProfile: raw?.verifiedProfile ?? null,
      clientId: typeof raw?.clientId === "number" ? raw.clientId : null,
      profile: raw?.profile ?? null,
      attested: raw?.attested === true,
      presenceClock: typeof raw?.presenceClock === "number" ? raw.presenceClock : null,
      hasCaret: raw?.hasCaret === true,
    };
  }

  private permissionEpoch = 0;

  async disconnectSubject(subject: string): Promise<{ disconnected: number }> {
    if (!subject) throw new Error("Missing room subject");
    this.permissionEpoch++;
    let disconnected = 0;
    for (const peer of this.ctx.getWebSockets()) {
      const att = this.readAttachment(peer);
      if (att.verifiedSub !== subject) continue;
      try {
        peer.serializeAttachment({ ...att, deadline: 0 });
        this.disconnectOdcPeer(peer);
        this.isLive(peer);
        disconnected++;
      } catch {
        // Continue disconnecting any remaining sockets for this subject.
      }
    }
    return { disconnected };
  }

  private isLive(ws: WebSocket): boolean {
    const { deadline } = this.readAttachment(ws);
    if (deadline === null || deadline > Date.now()) return ws.readyState === 1;
    if (ws.readyState === 0 || ws.readyState === 1) {
      try {
        ws.close(4003, "Document access changed");
      } catch {
        // Socket may already be closing or closed.
      }
    }
    return false;
  }

  private sendOdc(ws: WebSocket, message: OdcServerMessage): boolean {
    if (!this.isLive(ws)) return false;
    try {
      ws.send(encodeOdcFrame(message));
      return true;
    } catch {
      return false;
    }
  }

  private broadcastOdc(excludeClient: number, message: OdcServerMessage, excludeSocket?: WebSocket): void {
    const frame = encodeOdcFrame(message);
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === excludeSocket || !this.isLive(peer)) continue;
      const att = this.readAttachment(peer);
      if (att.protocol !== "odc1" || att.clientId === null || att.clientId === excludeClient) continue;
      try {
        peer.send(frame);
      } catch {
        // Closed peer will be cleaned up by webSocketClose/webSocketError.
      }
    }
  }

  private connectedOdcPeers(excludeSocket: WebSocket): OdcConnectedPeer[] {
    const peers: OdcConnectedPeer[] = [];
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === excludeSocket || !this.isLive(peer)) continue;
      const att = this.readAttachment(peer);
      if (att.protocol !== "odc1" || att.clientId === null) continue;
      peers.push({
        clientId: att.clientId,
        ...(att.profile ? { profile: att.profile } : {}),
        attested: att.attested,
      });
    }
    return peers;
  }

  private disconnectOdcPeer(ws: WebSocket): void {
    const att = this.readAttachment(ws);
    if (att.protocol !== "odc1" || att.clientId === null) return;
    const departedClient = att.clientId;
    const hadCaret = att.hasCaret;
    att.clientId = null;
    att.hasCaret = false;
    ws.serializeAttachment(att);

    // If a resumed replacement socket already holds this clientId, do not announce departure.
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === ws) continue;
      const peerAtt = this.readAttachment(peer);
      if (peerAtt.protocol === "odc1" && peerAtt.clientId === departedClient) return;
    }

    this.broadcastOdc(departedClient, { ParticipantLeft: { client: departedClient } }, ws);
    if (hadCaret) {
      this.broadcastOdc(departedClient, { Departed: { client: departedClient } }, ws);
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const peerId = randomId("peer");

    const roomId = request.headers.get("X-Ugadocs-Internal-Room-Id") || "";
    const authMode =
      request.headers.get("X-Ugadocs-Internal-Auth-Mode") === "query-grant"
        ? "query-grant"
        : "join-grant";
    const verifiedSub = request.headers.get("X-Ugadocs-Internal-Sub") || "";
    const maxRole = parseEmbedRole(request.headers.get("X-Ugadocs-Internal-Role"), "viewer");
    let verifiedProfile: OdcProfile | null = null;
    const rawProfile = request.headers.get("X-Ugadocs-Internal-Profile");
    if (rawProfile) {
      try {
        const parsed = JSON.parse(rawProfile) as {
          id?: string;
          name?: string;
          initials?: string;
          color?: string;
        };
        if (parsed?.id) {
          verifiedProfile = profileFromGrantClaims({
            id: parsed.id,
            name: parsed.name,
            initials: parsed.initials,
            color: parsed.color,
          });
        }
      } catch {
        verifiedProfile = null;
      }
    }

    if (!roomId || !verifiedSub) return new Response("Missing identity", {status:403});
    const epoch = this.permissionEpoch;
    let lease: { deadline: number | null } | false = false;
    try {
      lease = request.headers.get("X-Ugadocs-Internal-Account") === "yes"
        ? await accountLease(new RoomStore(this.env.UGADOCS_DB), roomId, verifiedSub, maxRole)
        : { deadline: null };
    } catch {
      return new Response("Access check unavailable", { status: 503 });
    }
    if (!lease || epoch !== this.permissionEpoch) return new Response("Access changed", {status:403});
    const attachment: PeerAttachment = {
      deadline: lease.deadline,
      peerId,
      joinedAt: new Date().toISOString(),
      protocol: "unknown",
      roomId,
      authMode,
      verifiedSub,
      maxRole,
      verifiedProfile,
      clientId: null,
      profile: null,
      attested: false,
      presenceClock: null,
      hasCaret: false,
    };

    this.ctx.acceptWebSocket(server, [peerId]);
    server.serializeAttachment(attachment);

    // Do NOT send an unsolicited JSON text frame on upgrade: ODC1 clients speak
    // binary frames exclusively and send `ClientMessage::Join` immediately on open.
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (!this.isLive(ws)) return;
    const att = this.readAttachment(ws);

    if (typeof message !== "string") {
      const bytes = new Uint8Array(message);
      if (att.protocol === "odc1" || isOdcFrame(bytes)) {
        await this.handleOdcBinaryMessage(ws, att, bytes);
        return;
      }
    }

    if (att.protocol === "odc1") {
      // Never mix text frames onto an ODC1 binary session.
      this.sendOdc(ws, { Refused: { seq: null, reason: "Malformed" } });
      return;
    }

    // Legacy JSON relay path (isolated strictly to non-ODC1 peers).
    if (att.protocol === "unknown") {
      att.protocol = "json";
      ws.serializeAttachment(att);
    }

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
      // Relay raw JSON text transparently among legacy peers.
    }

    for (const peer of this.ctx.getWebSockets()) {
      if (peer === ws) continue;
      const peerAtt = this.readAttachment(peer);
      if (peerAtt.protocol !== "json" || !this.isLive(peer)) continue;
      try {
        peer.send(outbound);
      } catch {
        // Ignore closed sockets.
      }
    }
  }

  private async handleOdcBinaryMessage(
    ws: WebSocket,
    att: PeerAttachment,
    bytes: Uint8Array,
  ): Promise<void> {
    if (att.protocol !== "odc1") {
      att.protocol = "odc1";
      ws.serializeAttachment(att);
    }

    const decoded = decodeOdcFrame(bytes);
    if (!decoded.ok) {
      if (att.clientId === null) {
        this.sendOdc(ws, { Stopped: { reason: "Malformed" } });
        try {
          ws.close(1008, "Malformed ODC1 frame");
        } catch {
          // ignore
        }
      } else {
        this.sendOdc(ws, { Refused: { seq: null, reason: "Malformed" } });
      }
      return;
    }

    const msg = decoded.message;

    if (msg === "Leave") {
      this.disconnectOdcPeer(ws);
      try {
        ws.close(1000, "Left room");
      } catch {
        // ignore
      }
      return;
    }

    if (!msg || typeof msg !== "object") {
      this.sendOdc(ws, { Refused: { seq: null, reason: "Malformed" } });
      return;
    }

    if ("Join" in msg) {
      const join = msg.Join;
      const verified = await this.verifyJoinAuthorization(att, join.identity, join.grant);
      if (!this.isLive(ws)) return;
      if (!verified.ok) {
        this.sendOdc(ws, { Stopped: { reason: "NotAuthorised" } });
        try {
          ws.close(1008, "Not authorised");
        } catch {
          // ignore
        }
        return;
      }

      const connectedPeers = this.connectedOdcPeers(ws);
      const result = this.odcEngine.handleJoin(
        join,
        {
          identity: verified.sub,
          role: verified.role,
          capabilities: capabilitiesForRole(verified.role),
          profile: verified.profile,
          attested: verified.attested,
        },
        connectedPeers,
      );

      if (result.joinedClient !== undefined) {
        // Evict any superseded socket still attached to the same resumed clientId.
        for (const peer of this.ctx.getWebSockets()) {
          if (peer === ws) continue;
          const peerAtt = this.readAttachment(peer);
          if (peerAtt.protocol === "odc1" && peerAtt.clientId === result.joinedClient) {
            peerAtt.clientId = null;
            peerAtt.hasCaret = false;
            peer.serializeAttachment(peerAtt);
            try {
              peer.close(1000, "Superseded by resumed connection");
            } catch {
              // ignore
            }
          }
        }
        att.clientId = result.joinedClient;
        att.profile = verified.profile;
        att.attested = Boolean(verified.attested && verified.profile);
        att.presenceClock = null;
        att.hasCaret = false;
        ws.serializeAttachment(att);
      }

      if (result.answer) this.sendOdc(ws, result.answer);
      for (const b of result.broadcasts) {
        this.broadcastOdc(b.excludeClient, b.message, ws);
      }
      if (result.closeAfterAnswer) {
        try {
          ws.close(1008, "Join refused");
        } catch {
          // ignore
        }
      }
      return;
    }

    if ("Submit" in msg) {
      const result = this.odcEngine.handleSubmit(att.clientId, msg.Submit);
      if (result.answer) this.sendOdc(ws, result.answer);
      for (const b of result.broadcasts) {
        this.broadcastOdc(b.excludeClient, b.message, ws);
      }
      return;
    }

    if ("Presence" in msg) {
      const result = this.odcEngine.handlePresence(att.clientId, att.presenceClock, msg.Presence);
      if (result.accepted) {
        att.presenceClock = result.nextClock;
        att.hasCaret = true;
        ws.serializeAttachment(att);
        for (const b of result.broadcasts) {
          this.broadcastOdc(b.excludeClient, b.message, ws);
        }
      }
      return;
    }

    if ("SetAccess" in msg) {
      const result = this.odcEngine.handleSetAccess(
        att.clientId,
        msg.SetAccess.target,
        msg.SetAccess.capabilities,
      );
      if (result.answer) this.sendOdc(ws, result.answer);
      for (const b of result.broadcasts) {
        this.broadcastOdc(b.excludeClient, b.message, ws);
      }
      return;
    }

    this.sendOdc(ws, { Refused: { seq: null, reason: "Malformed" } });
  }

  private async verifyJoinAuthorization(
    att: PeerAttachment,
    joinIdentity: string,
    rawGrant: unknown,
  ): Promise<
    | { ok: true; sub: string; role: EmbedRole; profile: OdcProfile | null; attested: boolean }
    | { ok: false }
  > {
    const grantToken = decodeGrantToken(rawGrant);
    if (grantToken) {
      const secret = this.env.GRANT_SIGNING_SECRET;
      if (!secret || secret.length < 32) return { ok: false };
      const verified = await verifyJwtGrant(grantToken, secret, att.roomId || undefined);
      if (!verified.valid) return { ok: false };
      const claims = verified.claims;
      const sub = String(claims.sub || "");
      if (!sub || sub.startsWith("anon:") || sub !== joinIdentity) return { ok: false };
      if (att.verifiedSub && att.verifiedSub !== sub) return { ok: false };
      const grantRole = parseEmbedRole(claims.role, "viewer");
      const effectiveRole = clampEmbedRole(grantRole, att.maxRole);
      const profile =
        profileFromGrantClaims({
          id: sub,
          name: typeof claims.name === "string" ? claims.name : att.verifiedProfile?.name,
          initials:
            typeof claims.initials === "string" ? claims.initials : att.verifiedProfile?.initials,
          color: typeof claims.color === "string" ? claims.color : att.verifiedProfile?.color,
        }) ?? att.verifiedProfile;
      return { ok: true, sub, role: effectiveRole, profile, attested: Boolean(profile) };
    }

    // Query-string `?grant=<jwt>` was verified at upgrade time by the Worker entrypoint.
    if (att.authMode === "query-grant" && att.verifiedSub && joinIdentity === att.verifiedSub) {
      return {
        ok: true,
        sub: att.verifiedSub,
        role: att.maxRole,
        profile: att.verifiedProfile,
        attested: Boolean(att.verifiedProfile),
      };
    }

    return { ok: false };
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.disconnectOdcPeer(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.disconnectOdcPeer(ws);
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Already closed
    }
  }

  private async roomSecurity(roomId: string) {
    const store = new RoomStore(this.env.UGADOCS_DB);
    const doc = await store.getDocumentByRoom(roomId);
    if (!doc || this.env.COLLAB_ROOM.idFromName(roomId).toString() !== this.ctx.id.toString()) {
      throw new Error("Unbound room");
    }
    const policy = await store.getWorkspacePolicy(doc.workspace_id);
    return { workspace: doc.workspace_id, required: Boolean(policy?.require_encryption) };
  }

  private async persistRoomBody(roomId: string, suffix: string, body: string): Promise<string> {
    const {workspace, required} = await this.roomSecurity(roomId);
    const config = documentKeyring(this.env);
    if (!this.env.UGADOCS_R2) {
      if (required || config !== undefined) throw new Error("Encrypted room storage unavailable");
      return body;
    }
    const path = `rooms/${this.ctx.id.toString()}/${suffix}`;
    const raw = decodeBase64ToBytes(body);
    const stored = required || config !== undefined
      ? await sealBody(config, workspace, path, raw) : {objectKey:path, bytes:raw};
    await this.env.UGADOCS_R2.put(stored.objectKey, stored.bytes, {
      httpMetadata: {contentType:"application/octet-stream"},
    });
    return "r2:" + stored.objectKey;
  }

  private async readRoomBody(roomId: string, reference: string): Promise<string> {
    const {workspace, required} = await this.roomSecurity(roomId);
    if (required && !reference.startsWith("r2:sealed/")) throw new Error("Room migration required");
    if (!reference.startsWith("r2:")) return reference;
    const path = reference.slice(3);
    const object = await this.env.UGADOCS_R2?.get(path);
    if (!object) throw new Error("Missing room body");
    const raw = new Uint8Array(await object.arrayBuffer());
    return encodeBytesBase64(path.startsWith("sealed/")
      ? await openBody(documentKeyring(this.env), workspace, path, raw) : raw);
  }

  async getSnapshot(roomId: string, minRevision = 0): Promise<{ revision: number; bytesBase64: string } | null> {
    const rows = this.ctx.storage.sql
      .exec<SnapshotRow>("SELECT revision, bytes_b64, updated_at FROM snapshots WHERE id = 1")
      .toArray();
    if (rows.length === 0) return null;
    const row = rows[0];
    if (Number(row.revision) < minRevision) return null;
    return {revision:Number(row.revision), bytesBase64:await this.readRoomBody(roomId, row.bytes_b64)};
  }

  async putSnapshot(roomId: string, revision: number, bytesBase64: string): Promise<{ revision: number }> {
    const rows = this.ctx.storage.sql
      .exec<{ revision: number }>("SELECT revision FROM snapshots WHERE id = 1")
      .toArray();
    if (rows.length > 0 && Number(rows[0].revision) > revision) {
      return { revision: Number(rows[0].revision) };
    }
    const now = new Date().toISOString();
    const storedValue = await this.persistRoomBody(roomId, `snapshots/${revision}.bin`, bytesBase64);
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

  /**
   * Invalidates a stale room snapshot when an external REST/MCP/CodeMode write updates
   * the document while no active ODC1 clients are connected. Never disrupts live sessions.
   */
  async resetForExternalWrite(): Promise<{ reset: boolean; activeConnections: number }> {
    let activeConnections = 0;
    for (const peer of this.ctx.getWebSockets()) {
      const att = this.readAttachment(peer);
      if (att.protocol === "odc1" && att.clientId !== null) activeConnections += 1;
    }
    if (activeConnections > 0) {
      return { reset: false, activeConnections };
    }
    this.ctx.storage.sql.exec(`
      DELETE FROM snapshots;
      DELETE FROM odc_ops;
      DELETE FROM odc_resumes;
      DELETE FROM odc_clients;
      DELETE FROM odc_meta;
    `);
    return { reset: true, activeConnections: 0 };
  }

  async listVersions(
    limit = 25,
  ): Promise<
    Array<{
      id: string;
      revision: number;
      name: string;
      author: string;
      created_at: string;
      createdAt: string;
    }>
  > {
    const clamped = Math.max(1, Math.min(100, limit));
    const rows = this.ctx.storage.sql
      .exec<VersionRow>(
        "SELECT id, revision, name, author, created_at FROM versions ORDER BY created_at DESC LIMIT ?",
        clamped,
      )
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      revision: Number(r.revision),
      name: r.name,
      author: r.author,
      created_at: r.created_at,
      createdAt: r.created_at,
    }));
  }

  async saveVersion(roomId: string, input: { revision: number; name: string; author: string; bytesBase64: string }): Promise<{
    id: string;
    revision: number;
    name: string;
    author: string;
    created_at: string;
    createdAt: string;
    r2Key: string | null;
    sizeBytes: number;
  }> {
    const id = randomId("ver");
    const createdAt = new Date().toISOString();
    const storedValue = await this.persistRoomBody(roomId, `versions/${id}.bin`, input.bytesBase64);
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
      createdAt,
      r2Key: storedValue.startsWith("r2:") ? storedValue.slice(3) : null,
      sizeBytes: base64ByteLength(input.bytesBase64),
    };
  }

  // -----------------------------------------------------------------------
  // Migration support (Durable Object -> D1 metadata). Read-only.
  // -----------------------------------------------------------------------

  async exportAll(roomId: string): Promise<{
    snapshot: { revision: number; bytesBase64: string } | null;
    versions: Array<{ id: string; revision: number; name: string; author: string; bytesBase64: string; created_at: string }>;
    chat: Array<{ id: string; author: string; role: string; body: string; created_at: string }>;
    journalLength: number;
    counts: Record<string, number>;
  }> {
    const snapshot = await this.getSnapshot(roomId, 0);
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

  async getVersion(roomId: string, versionId: string): Promise<{ revision: number; bytesBase64: string } | null> {
    const rows = this.ctx.storage.sql
      .exec<VersionRow>("SELECT revision, bytes_b64 FROM versions WHERE id = ? LIMIT 1", versionId)
      .toArray();
    if (rows.length === 0) return null;
    const storedValue = rows[0].bytes_b64;
    return {revision:Number(rows[0].revision), bytesBase64:await this.readRoomBody(roomId, storedValue)};
  }

  async listChat(): Promise<
    Array<{
      id: string;
      author: string;
      role: string;
      body: string;
      text: string;
      created_at: string;
      createdAt: string;
    }>
  > {
    const rows = this.ctx.storage.sql
      .exec<ChatRow>("SELECT id, author, role, body, created_at FROM chat_messages ORDER BY created_at ASC LIMIT 200")
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      author: r.author,
      role: r.role,
      body: r.body,
      text: r.body,
      created_at: r.created_at,
      createdAt: r.created_at,
    }));
  }

  async postChat(author: string, body: string, role = "user"): Promise<{
    id: string;
    author: string;
    role: string;
    body: string;
    text: string;
    created_at: string;
    createdAt: string;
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
    const msg = { id, author, role, body, text: body, created_at: createdAt, createdAt };
    // Only push JSON chat frames to legacy JSON peers; never send text frames to ODC1 binary peers.
    for (const peer of this.ctx.getWebSockets()) {
      const att = this.readAttachment(peer);
      if (att.protocol !== "json" || !this.isLive(peer)) continue;
      try {
        peer.send(JSON.stringify({ type: "chat", message: msg }));
      } catch {
        // ignore
      }
    }
    return msg;
  }
}
