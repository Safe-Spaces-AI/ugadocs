// SPDX-License-Identifier: Apache-2.0
// Pure OpenDoc Collaboration Protocol (`ODC1` v7) codec, capability enforcement,
// and server-side ordering state machine for Cloudflare Durable Objects.
//
// Matches `crates/casual-doc-transaction/src/{codec,protocol,presence,session}.rs`,
// `crates/casual-doc-edit/src/access.rs`, and `server/src/relay.rs` byte-for-byte.

import type { EmbedRole } from "./types.ts";

export const ODC_MAGIC = new Uint8Array([0x4f, 0x44, 0x43, 0x31]); // "ODC1"
export const ODC_HEADER_BYTES = 12;
export const ODC_FRAME_VERSION = 1;
export const ODC_PAYLOAD_ENCODING_JSON = 1;
export const ODC_PROTOCOL_VERSION = 7;
export const ODC_MAX_FRAME_BYTES = 30 * 1024 * 1024;
export const ODC_MAX_PARTICIPANTS = 128;
export const ODC_MAX_PRESENCE_BYTES = 4096;
export const ODC_DEFAULT_RETAINED_REVISIONS = 400;

export interface OdcCapabilities {
  comment: boolean;
  suggest: boolean;
  review: boolean;
  edit: boolean;
  manage_protection: boolean;
  manage_access: boolean;
}

export interface OdcProfile {
  id: string;
  name: string;
  initials?: string;
  color?: string;
  avatar_url?: string;
}

export interface OdcParticipant {
  client: number;
  profile?: OdcProfile;
  attested: boolean;
}

export interface OdcMember {
  client: number;
  capabilities: OdcCapabilities;
  ceiling: OdcCapabilities;
}

export interface OdcArrival {
  revision: number;
  client: number;
  operations: unknown[];
  author?: OdcProfile;
}

export interface OdcPresenceUpdate {
  clock: number;
  payload: number[];
}

export type OdcBase = { Revision: number } | "Chained";

export interface OdcJoin {
  protocol: number;
  identity: string;
  grant?: number[] | string | null;
  profile?: OdcProfile | null;
  resume?: { key: string; revision: number } | null;
}

export interface OdcSubmission {
  client: number;
  seq: number;
  base: OdcBase;
  operations: unknown[];
}

export type OdcClientMessage =
  | { Join: OdcJoin }
  | { Submit: OdcSubmission }
  | { Presence: OdcPresenceUpdate }
  | { SetAccess: { target: number; capabilities: OdcCapabilities } }
  | "Leave";

export type OdcRefusal =
  | { ProtocolVersion: { server: number; client: number } }
  | "NotAuthorised"
  | "ReadOnlyAccess"
  | "NotSaving"
  | { TooFarBehind: { oldest: number; current: number } }
  | { StaleBase: { current: number } }
  | "CannotMerge"
  | "IdCollision"
  | "Malformed"
  | { RoomFull: { limit: number } }
  | "AccessChangeRefused";

export type OdcServerMessage =
  | {
      Welcome: {
        base_revision?: number;
        missed: OdcArrival[];
        protocol: number;
        client: number;
        revision: number;
        capabilities: OdcCapabilities;
        participants: OdcMember[];
        participants_present: OdcParticipant[];
        me?: OdcProfile;
      };
    }
  | {
      Resumed: {
        protocol: number;
        client: number;
        revision: number;
        missed: OdcArrival[];
        capabilities: OdcCapabilities;
        participants: OdcMember[];
        participants_present: OdcParticipant[];
        me?: OdcProfile;
      };
    }
  | { Ack: { through: number; revision: number } }
  | { Apply: OdcArrival }
  | { Refused: { seq: number | null; reason: OdcRefusal } }
  | { Awareness: { client: number; update: OdcPresenceUpdate } }
  | { AccessChanged: { client: number; capabilities: OdcCapabilities } }
  | { Departed: { client: number } }
  | { ParticipantJoined: OdcParticipant }
  | { ParticipantLeft: { client: number } }
  | { Stopped: { reason: OdcRefusal } };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export function isOdcFrame(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= ODC_HEADER_BYTES &&
    bytes[0] === ODC_MAGIC[0] &&
    bytes[1] === ODC_MAGIC[1] &&
    bytes[2] === ODC_MAGIC[2] &&
    bytes[3] === ODC_MAGIC[3]
  );
}

/** Encodes a `ServerMessage` or `ClientMessage` into the 12-byte `ODC1` v1 binary envelope. */
export function encodeOdcFrame(message: OdcServerMessage | OdcClientMessage): Uint8Array {
  const payload = textEncoder.encode(JSON.stringify(message));
  const out = new Uint8Array(ODC_HEADER_BYTES + payload.byteLength);
  out.set(ODC_MAGIC, 0);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint16(4, ODC_FRAME_VERSION, true);
  view.setUint16(6, ODC_PAYLOAD_ENCODING_JSON, true);
  view.setUint32(8, payload.byteLength, true);
  out.set(payload, ODC_HEADER_BYTES);
  return out;
}

/** Decodes an `ODC1` v1 binary frame into its JSON payload object. */
export function decodeOdcFrame<T = OdcClientMessage>(
  bytes: Uint8Array,
): { ok: true; message: T } | { ok: false; error: string } {
  if (bytes.byteLength < ODC_HEADER_BYTES) {
    return { ok: false, error: "frame_truncated" };
  }
  if (!isOdcFrame(bytes)) {
    return { ok: false, error: "bad_magic" };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frameVersion = view.getUint16(4, true);
  if (frameVersion !== ODC_FRAME_VERSION) {
    return { ok: false, error: `unsupported_frame_version:${frameVersion}` };
  }
  const encoding = view.getUint16(6, true);
  if (encoding !== ODC_PAYLOAD_ENCODING_JSON) {
    return { ok: false, error: `unsupported_encoding:${encoding}` };
  }
  const payloadLength = view.getUint32(8, true);
  if (payloadLength > ODC_MAX_FRAME_BYTES) {
    return { ok: false, error: "frame_too_large" };
  }
  if (bytes.byteLength !== ODC_HEADER_BYTES + payloadLength) {
    return { ok: false, error: "payload_length_mismatch" };
  }
  try {
    const jsonText = textDecoder.decode(bytes.subarray(ODC_HEADER_BYTES));
    const parsed = JSON.parse(jsonText) as T;
    return { ok: true, message: parsed };
  } catch {
    return { ok: false, error: "invalid_json_payload" };
  }
}

export function capabilitiesForRole(role: string | null | undefined): OdcCapabilities {
  switch (String(role || "").toLowerCase()) {
    case "owner":
      return {
        comment: true,
        suggest: true,
        review: true,
        edit: true,
        manage_protection: true,
        manage_access: true,
      };
    case "editor":
      return {
        comment: true,
        suggest: true,
        review: true,
        edit: true,
        manage_protection: false,
        manage_access: true,
      };
    case "suggester":
      return {
        comment: true,
        suggest: true,
        review: false,
        edit: false,
        manage_protection: false,
        manage_access: false,
      };
    case "commenter":
      return {
        comment: true,
        suggest: false,
        review: false,
        edit: false,
        manage_protection: false,
        manage_access: false,
      };
    case "viewer":
    default:
      return {
        comment: false,
        suggest: false,
        review: false,
        edit: false,
        manage_protection: false,
        manage_access: false,
      };
  }
}

export function normalizeCapabilities(raw: unknown): OdcCapabilities | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  return {
    comment: obj.comment === true,
    suggest: obj.suggest === true,
    review: obj.review === true,
    edit: obj.edit === true,
    manage_protection: obj.manage_protection === true,
    manage_access: obj.manage_access === true,
  };
}

function capabilitiesEqual(a: OdcCapabilities, b: OdcCapabilities): boolean {
  return (
    a.comment === b.comment &&
    a.suggest === b.suggest &&
    a.review === b.review &&
    a.edit === b.edit &&
    a.manage_protection === b.manage_protection &&
    a.manage_access === b.manage_access
  );
}

function capabilitiesNarrowedTo(a: OdcCapabilities, b: OdcCapabilities): OdcCapabilities {
  return {
    comment: a.comment && b.comment,
    suggest: a.suggest && b.suggest,
    review: a.review && b.review,
    edit: a.edit && b.edit,
    manage_protection: a.manage_protection && b.manage_protection,
    manage_access: a.manage_access && b.manage_access,
  };
}

function capabilitiesIntersect(a: OdcCapabilities, b: OdcCapabilities): boolean {
  return (
    (a.comment && b.comment) ||
    (a.suggest && b.suggest) ||
    (a.review && b.review) ||
    (a.edit && b.edit) ||
    (a.manage_protection && b.manage_protection) ||
    (a.manage_access && b.manage_access)
  );
}

/**
 * Matches `casual_doc_edit::access::admitted_by(op)` + `refuse_if_not_permitted(None, ops, caps)`.
 * Judges the submission on its strictest operation without holding the document.
 */
export function admittedByOperationVariant(variant: string): OdcCapabilities {
  const none: OdcCapabilities = {
    comment: false,
    suggest: false,
    review: false,
    edit: false,
    manage_protection: false,
    manage_access: false,
  };
  switch (variant) {
    case "SetDocumentProtection":
      return { ...none, manage_protection: true };
    case "UpdateReviewState":
      return { ...none, comment: true, suggest: true, review: true, edit: true };
    case "SetParagraphProperties":
    case "SplitParagraph":
    case "SetAbstractNumbering":
    case "SetNumberingInstance":
    case "InsertTable":
    case "InsertBlocks":
      return { ...none, suggest: true, edit: true };
    case "ReplaceTable":
      return { ...none, suggest: true, review: true, edit: true };
    case "DeleteTable":
      return { ...none, review: true, edit: true };
    default:
      return { ...none, edit: true };
  }
}

function wireOperationVariant(wireOp: unknown): string {
  if (!wireOp || typeof wireOp !== "object") return "";
  const op = (wireOp as Record<string, unknown>).operation;
  if (typeof op === "string") return op;
  if (op && typeof op === "object") {
    const keys = Object.keys(op as Record<string, unknown>);
    if (keys.length === 1) return keys[0];
  }
  return "";
}

export function isSubmissionPermitted(operations: unknown[], capabilities: OdcCapabilities): boolean {
  if (!Array.isArray(operations) || operations.length === 0) return false;
  for (const wireOp of operations) {
    const variant = wireOperationVariant(wireOp);
    if (!variant) return false;
    if (!capabilitiesIntersect(capabilities, admittedByOperationVariant(variant))) {
      return false;
    }
  }
  return true;
}

/** Matches `casual_doc_edit::access::refuse_access_change`. */
export function canChangeAccess(
  actor: OdcCapabilities,
  actorIsTarget: boolean,
  targetCeiling: OdcCapabilities,
  requested: OdcCapabilities,
): boolean {
  if (!actor.manage_access) return false;
  if (actorIsTarget) return false;
  if (!capabilitiesEqual(capabilitiesNarrowedTo(requested, targetCeiling), requested)) return false;
  if (!capabilitiesEqual(capabilitiesNarrowedTo(requested, actor), requested)) return false;
  return true;
}

/** Decodes `GrantToken(Vec<u8>)` (byte integer array in serde JSON) or raw string. */
export function decodeGrantToken(raw: unknown): string | null {
  if (typeof raw === "string") return raw.trim() || null;
  if (Array.isArray(raw) && raw.length > 0 && raw.length <= 8192) {
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const n = raw[i];
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 255) return null;
      bytes[i] = n;
    }
    try {
      return textDecoder.decode(bytes).trim() || null;
    } catch {
      return null;
    }
  }
  return null;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Builds a bounded `OdcProfile` guaranteed to satisfy WASM `Profile::check()`. */
export function profileFromGrantClaims(claims: {
  id: string;
  name?: string;
  initials?: string;
  color?: string;
}): OdcProfile | null {
  const id = String(claims.id || "").trim().slice(0, 128);
  const name = String(claims.name || "").trim().slice(0, 128);
  if (!id || !name) return null;
  const profile: OdcProfile = { id, name };
  const initials = String(claims.initials || "").trim().slice(0, 4);
  if (initials) profile.initials = initials;
  const color = String(claims.color || "").trim();
  if (HEX_COLOR_RE.test(color)) profile.color = color;
  return profile;
}

/** Drops `avatar_url` for journalled author stamps (`Profile::stamp()`). */
export function stampProfile(profile: OdcProfile | null | undefined): OdcProfile | undefined {
  if (!profile) return undefined;
  const out: OdcProfile = { id: profile.id, name: profile.name };
  if (profile.initials) out.initials = profile.initials;
  if (profile.color) out.color = profile.color;
  return out;
}

export interface OdcMetaState {
  revision: number;
  oldest: number;
  nextClient: number;
}

export interface OdcClientRecord {
  clientId: number;
  identity: string;
  granted: OdcCapabilities;
  ceiling: OdcCapabilities;
  author: OdcProfile | null;
  lastSeq: number | null;
  lastRevision: number | null;
}

export interface OdcOrderedEntry {
  revision: number;
  client: number;
  operations: unknown[];
  author?: OdcProfile;
}

export interface OdcConnectedPeer {
  clientId: number;
  profile?: OdcProfile;
  attested: boolean;
}

/**
 * Synchronous durable storage adapter for `OdcRelayEngine`.
 * Implemented over DO SQLite in `CollaborationRoom` and in-memory maps in tests.
 */
export interface OdcStateStore {
  getMeta(): OdcMetaState;
  setMeta(meta: OdcMetaState): void;
  getClient(clientId: number): OdcClientRecord | null;
  upsertClient(record: OdcClientRecord): void;
  updateClientGranted(clientId: number, granted: OdcCapabilities): void;
  updateClientAccepted(clientId: number, seq: number, revision: number): void;
  getResume(key: string): { clientId: number; identity: string } | null;
  setResume(key: string, clientId: number, identity: string): void;
  appendOrdered(entry: OdcOrderedEntry, retainLimit: number): number;
  listHistorySince(sinceRevision: number): OdcOrderedEntry[];
}

export interface OdcAdmittedPeer {
  identity: string;
  role: EmbedRole;
  capabilities: OdcCapabilities;
  profile: OdcProfile | null;
  attested: boolean;
}

export interface OdcHandleResult {
  answer?: OdcServerMessage;
  broadcasts: Array<{ excludeClient: number; message: OdcServerMessage }>;
  joinedClient?: number;
  leaving?: boolean;
  closeAfterAnswer?: boolean;
}

/**
 * Pure server-side ODC1 v7 ordering & access state machine.
 * Holds no document and performs no OT transforms (ADR-047); clients rebase locally on `StaleBase`.
 */
export class OdcRelayEngine {
  constructor(
    private readonly store: OdcStateStore,
    private readonly retainLimit = ODC_DEFAULT_RETAINED_REVISIONS,
  ) {}

  handleJoin(
    join: OdcJoin,
    admitted: OdcAdmittedPeer,
    connectedPeers: OdcConnectedPeer[],
  ): OdcHandleResult {
    if (join.protocol !== ODC_PROTOCOL_VERSION) {
      return {
        answer: {
          Stopped: {
            reason: {
              ProtocolVersion: {
                server: ODC_PROTOCOL_VERSION,
                client: Number(join.protocol) || 0,
              },
            },
          },
        },
        broadcasts: [],
        closeAfterAnswer: true,
      };
    }

    if (typeof join.identity !== "string" || join.identity.length === 0) {
      return {
        answer: { Stopped: { reason: "Malformed" } },
        broadcasts: [],
        closeAfterAnswer: true,
      };
    }

    if (connectedPeers.length >= ODC_MAX_PARTICIPANTS) {
      return {
        answer: { Stopped: { reason: { RoomFull: { limit: ODC_MAX_PARTICIPANTS } } } },
        broadcasts: [],
        closeAfterAnswer: true,
      };
    }

    const meta = this.store.getMeta();
    const author = stampProfile(admitted.profile) ?? null;
    const granted = admitted.capabilities;
    const resume = join.resume && typeof join.resume === "object" ? join.resume : null;

    if (resume && typeof resume.key === "string" && resume.key.length > 0) {
      const resumeRev = Number(resume.revision);
      if (!Number.isSafeInteger(resumeRev) || resumeRev < 0) {
        return {
          answer: { Stopped: { reason: "Malformed" } },
          broadcasts: [],
          closeAfterAnswer: true,
        };
      }
      const recognised = this.store.getResume(resume.key);
      if (recognised && recognised.identity === join.identity) {
        if (resumeRev < meta.oldest || resumeRev > meta.revision) {
          return {
            answer: {
              Refused: {
                seq: null,
                reason: { TooFarBehind: { oldest: meta.oldest, current: meta.revision } },
              },
            },
            broadcasts: [],
          };
        }
        const missed = this.historyArrivalsSince(resumeRev);
        const existing = this.store.getClient(recognised.clientId);
        this.store.upsertClient({
          clientId: recognised.clientId,
          identity: join.identity,
          granted,
          ceiling: granted,
          author,
          lastSeq: existing?.lastSeq ?? null,
          lastRevision: existing?.lastRevision ?? null,
        });
        this.store.setResume(resume.key, recognised.clientId, join.identity);
        return this.finishAdmit({
          isResume: true,
          clientId: recognised.clientId,
          baseRevision: resumeRev,
          revision: meta.revision,
          missed,
          granted,
          admitted,
          author,
          connectedPeers,
        });
      }
    }

    const baseRevision =
      resume && typeof resume.revision === "number" ? Number(resume.revision) : meta.revision;
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) {
      return {
        answer: { Stopped: { reason: "Malformed" } },
        broadcasts: [],
        closeAfterAnswer: true,
      };
    }
    if (baseRevision < meta.oldest || baseRevision > meta.revision) {
      return {
        answer: {
          Refused: {
            seq: null,
            reason: { TooFarBehind: { oldest: meta.oldest, current: meta.revision } },
          },
        },
        broadcasts: [],
      };
    }

    const missed = this.historyArrivalsSince(baseRevision);
    const clientId = meta.nextClient;
    this.store.setMeta({
      revision: meta.revision,
      oldest: meta.oldest,
      nextClient: clientId + 1,
    });
    this.store.upsertClient({
      clientId,
      identity: join.identity,
      granted,
      ceiling: granted,
      author,
      lastSeq: null,
      lastRevision: null,
    });
    if (resume && typeof resume.key === "string" && resume.key.length > 0) {
      this.store.setResume(resume.key, clientId, join.identity);
    }

    return this.finishAdmit({
      isResume: false,
      clientId,
      baseRevision,
      revision: meta.revision,
      missed,
      granted,
      admitted,
      author,
      connectedPeers,
    });
  }

  private finishAdmit(input: {
    isResume: boolean;
    clientId: number;
    baseRevision: number;
    revision: number;
    missed: OdcArrival[];
    granted: OdcCapabilities;
    admitted: OdcAdmittedPeer;
    author: OdcProfile | null;
    connectedPeers: OdcConnectedPeer[];
  }): OdcHandleResult {
    const arrived: OdcParticipant = {
      client: input.clientId,
      ...(input.admitted.profile ? { profile: input.admitted.profile } : {}),
      attested: Boolean(input.admitted.attested && input.admitted.profile),
    };

    const presentById = new Map<number, OdcParticipant>();
    for (const peer of input.connectedPeers) {
      presentById.set(peer.clientId, {
        client: peer.clientId,
        ...(peer.profile ? { profile: peer.profile } : {}),
        attested: peer.attested,
      });
    }
    presentById.set(input.clientId, arrived);
    const participantsPresent = [...presentById.values()].sort((a, b) => a.client - b.client);

    const members: OdcMember[] = [];
    if (input.granted.manage_access) {
      for (const peer of input.connectedPeers) {
        if (peer.clientId === input.clientId) continue;
        const rec = this.store.getClient(peer.clientId);
        if (!rec) continue;
        members.push({
          client: peer.clientId,
          capabilities: rec.granted,
          ceiling: rec.ceiling,
        });
      }
      members.sort((a, b) => a.client - b.client);
    }

    const answer: OdcServerMessage = input.isResume
      ? {
          Resumed: {
            protocol: ODC_PROTOCOL_VERSION,
            client: input.clientId,
            revision: input.revision,
            missed: input.missed,
            capabilities: input.granted,
            participants: members,
            participants_present: participantsPresent,
            ...(input.author ? { me: input.author } : {}),
          },
        }
      : {
          Welcome: {
            base_revision: input.baseRevision,
            missed: input.missed,
            protocol: ODC_PROTOCOL_VERSION,
            client: input.clientId,
            revision: input.revision,
            capabilities: input.granted,
            participants: members,
            participants_present: participantsPresent,
            ...(input.author ? { me: input.author } : {}),
          },
        };

    return {
      answer,
      broadcasts: [
        {
          excludeClient: input.clientId,
          message: { ParticipantJoined: arrived },
        },
      ],
      joinedClient: input.clientId,
    };
  }

  handleSubmit(connectionClientId: number | null, submission: OdcSubmission): OdcHandleResult {
    const seq = Number(submission.seq);
    if (connectionClientId === null || connectionClientId !== submission.client) {
      return {
        answer: { Refused: { seq: Number.isSafeInteger(seq) ? seq : null, reason: "NotAuthorised" } },
        broadcasts: [],
      };
    }

    const client = this.store.getClient(submission.client);
    if (!client) {
      return {
        answer: { Refused: { seq, reason: "NotAuthorised" } },
        broadcasts: [],
      };
    }

    if (!Array.isArray(submission.operations) || submission.operations.length === 0) {
      return {
        answer: { Refused: { seq, reason: "Malformed" } },
        broadcasts: [],
      };
    }

    if (!isSubmissionPermitted(submission.operations, client.granted)) {
      return {
        answer: { Refused: { seq, reason: "ReadOnlyAccess" } },
        broadcasts: [],
      };
    }

    // Dedupe on (client, seq)
    if (client.lastSeq !== null && client.lastRevision !== null && seq <= client.lastSeq) {
      return {
        answer: { Ack: { through: seq, revision: client.lastRevision } },
        broadcasts: [],
      };
    }

    let baseRevision: number;
    if (submission.base === "Chained") {
      if (client.lastRevision === null) {
        return {
          answer: { Refused: { seq, reason: "Malformed" } },
          broadcasts: [],
        };
      }
      baseRevision = client.lastRevision;
    } else if (
      submission.base &&
      typeof submission.base === "object" &&
      typeof (submission.base as { Revision?: unknown }).Revision === "number"
    ) {
      baseRevision = Number((submission.base as { Revision: number }).Revision);
    } else {
      return {
        answer: { Refused: { seq, reason: "Malformed" } },
        broadcasts: [],
      };
    }

    const meta = this.store.getMeta();
    if (baseRevision !== meta.revision) {
      return {
        answer: { Refused: { seq, reason: { StaleBase: { current: meta.revision } } } },
        broadcasts: [],
      };
    }

    const nextRevision = meta.revision + 1;
    const author = client.author ?? undefined;
    const entry: OdcOrderedEntry = {
      revision: nextRevision,
      client: submission.client,
      operations: submission.operations,
      ...(author ? { author } : {}),
    };
    const newOldest = this.store.appendOrdered(entry, this.retainLimit);
    this.store.updateClientAccepted(submission.client, seq, nextRevision);
    this.store.setMeta({
      revision: nextRevision,
      oldest: Math.max(meta.oldest, newOldest),
      nextClient: meta.nextClient,
    });

    const arrival: OdcArrival = {
      revision: nextRevision,
      client: submission.client,
      operations: submission.operations,
      ...(author ? { author } : {}),
    };

    return {
      answer: { Ack: { through: seq, revision: nextRevision } },
      broadcasts: [
        {
          excludeClient: submission.client,
          message: { Apply: arrival },
        },
      ],
    };
  }

  handlePresence(
    connectionClientId: number | null,
    lastClock: number | null,
    update: OdcPresenceUpdate,
  ): { accepted: boolean; nextClock: number; broadcasts: Array<{ excludeClient: number; message: OdcServerMessage }> } {
    if (connectionClientId === null) {
      return { accepted: false, nextClock: lastClock ?? 0, broadcasts: [] };
    }
    const clock = Number(update?.clock);
    const payload = update?.payload;
    if (
      !Number.isSafeInteger(clock) ||
      clock < 0 ||
      !Array.isArray(payload) ||
      payload.length > ODC_MAX_PRESENCE_BYTES
    ) {
      return { accepted: false, nextClock: lastClock ?? 0, broadcasts: [] };
    }
    if (lastClock !== null && clock <= lastClock) {
      return { accepted: false, nextClock: lastClock, broadcasts: [] };
    }
    return {
      accepted: true,
      nextClock: clock,
      broadcasts: [
        {
          excludeClient: connectionClientId,
          message: {
            Awareness: {
              client: connectionClientId,
              update: { clock, payload },
            },
          },
        },
      ],
    };
  }

  handleSetAccess(
    actorClientId: number | null,
    targetClientId: number,
    rawCapabilities: unknown,
  ): OdcHandleResult {
    const requested = normalizeCapabilities(rawCapabilities);
    if (actorClientId === null || !requested || !Number.isSafeInteger(targetClientId) || targetClientId < 0) {
      return {
        answer: { Refused: { seq: null, reason: "AccessChangeRefused" } },
        broadcasts: [],
      };
    }
    const actor = this.store.getClient(actorClientId);
    if (!actor || !actor.granted.manage_access || actorClientId === targetClientId) {
      return {
        answer: { Refused: { seq: null, reason: "AccessChangeRefused" } },
        broadcasts: [],
      };
    }
    const target = this.store.getClient(targetClientId);
    if (!target) {
      return {
        answer: { Refused: { seq: null, reason: "AccessChangeRefused" } },
        broadcasts: [],
      };
    }
    if (!canChangeAccess(actor.granted, false, target.ceiling, requested)) {
      return {
        answer: { Refused: { seq: null, reason: "AccessChangeRefused" } },
        broadcasts: [],
      };
    }
    this.store.updateClientGranted(targetClientId, requested);
    const announcement: OdcServerMessage = {
      AccessChanged: {
        client: targetClientId,
        capabilities: requested,
      },
    };
    return {
      answer: announcement,
      broadcasts: [{ excludeClient: actorClientId, message: announcement }],
    };
  }

  private historyArrivalsSince(sinceRevision: number): OdcArrival[] {
    return this.store.listHistorySince(sinceRevision).map((entry) => ({
      revision: entry.revision,
      client: entry.client,
      operations: entry.operations,
      ...(entry.author ? { author: entry.author } : {}),
    }));
  }
}

/** Pure in-memory `OdcStateStore` implementation for deterministic Vitest testing. */
export class MemoryOdcStateStore implements OdcStateStore {
  private meta: OdcMetaState = { revision: 0, oldest: 0, nextClient: 0 };
  private clients = new Map<number, OdcClientRecord>();
  private resumes = new Map<string, { clientId: number; identity: string }>();
  private history: OdcOrderedEntry[] = [];

  getMeta(): OdcMetaState {
    return { ...this.meta };
  }

  setMeta(meta: OdcMetaState): void {
    this.meta = { ...meta };
  }

  getClient(clientId: number): OdcClientRecord | null {
    const rec = this.clients.get(clientId);
    return rec ? { ...rec, granted: { ...rec.granted }, ceiling: { ...rec.ceiling } } : null;
  }

  upsertClient(record: OdcClientRecord): void {
    this.clients.set(record.clientId, {
      ...record,
      granted: { ...record.granted },
      ceiling: { ...record.ceiling },
      author: record.author ? { ...record.author } : null,
    });
  }

  updateClientGranted(clientId: number, granted: OdcCapabilities): void {
    const rec = this.clients.get(clientId);
    if (rec) rec.granted = { ...granted };
  }

  updateClientAccepted(clientId: number, seq: number, revision: number): void {
    const rec = this.clients.get(clientId);
    if (rec) {
      rec.lastSeq = seq;
      rec.lastRevision = revision;
    }
  }

  getResume(key: string): { clientId: number; identity: string } | null {
    return this.resumes.get(key) ?? null;
  }

  setResume(key: string, clientId: number, identity: string): void {
    this.resumes.set(key, { clientId, identity });
  }

  appendOrdered(entry: OdcOrderedEntry, retainLimit: number): number {
    this.history.push(entry);
    let droppedRevision = 0;
    while (this.history.length > retainLimit) {
      const dropped = this.history.shift();
      if (dropped) droppedRevision = dropped.revision;
    }
    return droppedRevision;
  }

  listHistorySince(sinceRevision: number): OdcOrderedEntry[] {
    return this.history.filter((e) => e.revision > sinceRevision);
  }
}
