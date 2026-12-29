// SPDX-License-Identifier: Apache-2.0
// Real-time collaboration protocol (`ODC1` v7) codec, ordering, access control,
// presence, resume, and bounded-history tests for Cloudflare CollaborationRoom.

import { describe, expect, it } from "vitest";
import {
  MemoryOdcStateStore,
  ODC_HEADER_BYTES,
  ODC_MAX_PARTICIPANTS,
  ODC_PROTOCOL_VERSION,
  OdcRelayEngine,
  capabilitiesForRole,
  decodeGrantToken,
  decodeOdcFrame,
  encodeOdcFrame,
  isOdcFrame,
  isSubmissionPermitted,
  profileFromGrantClaims,
  type OdcClientMessage,
  type OdcConnectedPeer,
  type OdcServerMessage,
} from "../src/collab-protocol.ts";

function insertTextOp(text: string) {
  return {
    operation: { InsertText: { at: { node: "0:1", offset: 0 }, text } },
    mint: { namespace: 1, next: 1 },
    intent: 0,
    introduces: [],
  };
}

function reviewOp() {
  return {
    operation: { UpdateReviewState: { kind: "comment" } },
    mint: { namespace: 1, next: 2 },
    intent: 0,
    introduces: [],
  };
}

function protectionOp() {
  return {
    operation: { SetDocumentProtection: { enforcement: "readOnly" } },
    mint: { namespace: 1, next: 3 },
    intent: 0,
    introduces: [],
  };
}

describe("ODC1 v7 binary frame codec", () => {
  it("encodes and decodes exact 12-byte ODC1 v1 JSON frames", () => {
    const msg: OdcClientMessage = {
      Join: {
        protocol: ODC_PROTOCOL_VERSION,
        identity: "usr_ada",
        grant: Array.from(new TextEncoder().encode("eyJ.payload.sig")),
        resume: { key: "tab-1", revision: 0 },
      },
    };
    const frame = encodeOdcFrame(msg);
    expect(isOdcFrame(frame)).toBe(true);
    expect(new TextDecoder().decode(frame.subarray(0, 4))).toBe("ODC1");
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    expect(view.getUint16(4, true)).toBe(1);
    expect(view.getUint16(6, true)).toBe(1);
    expect(view.getUint32(8, true)).toBe(frame.byteLength - ODC_HEADER_BYTES);

    const decoded = decodeOdcFrame<OdcClientMessage>(frame);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.message).toEqual(msg);
    }
    expect(decodeGrantToken((msg.Join as { grant: number[] }).grant)).toBe("eyJ.payload.sig");
  });

  it("rejects truncated, wrong-magic, and length-mismatched frames", () => {
    expect(decodeOdcFrame(new Uint8Array([0x4f, 0x44, 0x43])).ok).toBe(false);
    expect(decodeOdcFrame(new TextEncoder().encode('{"type":"welcome"}')).ok).toBe(false);
    const valid = encodeOdcFrame("Leave");
    const truncated = valid.subarray(0, valid.byteLength - 1);
    expect(decodeOdcFrame(truncated).ok).toBe(false);
  });
});

describe("ODC1 v7 OdcRelayEngine state machine", () => {
  it("runs a full two-client join, ordered submit, chained submit, dedupe, stale-base, and late-joiner catch-up", () => {
    const store = new MemoryOdcStateStore();
    const engine = new OdcRelayEngine(store, 400);

    const aliceProfile = profileFromGrantClaims({
      id: "usr_alice",
      name: "Alice",
      initials: "AL",
      color: "#1a73e8",
    });
    const bobProfile = profileFromGrantClaims({
      id: "usr_bob",
      name: "Bob",
      initials: "BO",
      color: "#188038",
    });

    // 1. Alice joins empty room as owner
    const joinA = engine.handleJoin(
      {
        protocol: ODC_PROTOCOL_VERSION,
        identity: "usr_alice",
        resume: { key: "key-alice", revision: 0 },
      },
      {
        identity: "usr_alice",
        role: "owner",
        capabilities: capabilitiesForRole("owner"),
        profile: aliceProfile,
        attested: true,
      },
      [],
    );
    expect(joinA.joinedClient).toBe(0);
    expect(joinA.answer).toBeDefined();
    expect("Welcome" in (joinA.answer as Record<string, unknown>)).toBe(true);
    const welcomeA = (joinA.answer as Extract<OdcServerMessage, { Welcome: unknown }>).Welcome;
    expect(welcomeA.protocol).toBe(7);
    expect(welcomeA.client).toBe(0);
    expect(welcomeA.revision).toBe(0);
    expect(welcomeA.me).toEqual(aliceProfile);
    expect(welcomeA.participants_present).toHaveLength(1);
    expect(welcomeA.participants_present[0].attested).toBe(true);

    const connectedAfterA: OdcConnectedPeer[] = [
      { clientId: 0, profile: aliceProfile ?? undefined, attested: true },
    ];

    // 2. Bob joins as editor -> Alice gets ParticipantJoined, Bob gets Alice in members + participants_present
    const joinB = engine.handleJoin(
      {
        protocol: ODC_PROTOCOL_VERSION,
        identity: "usr_bob",
        resume: { key: "key-bob", revision: 0 },
      },
      {
        identity: "usr_bob",
        role: "editor",
        capabilities: capabilitiesForRole("editor"),
        profile: bobProfile,
        attested: true,
      },
      connectedAfterA,
    );
    expect(joinB.joinedClient).toBe(1);
    expect(joinB.broadcasts).toHaveLength(1);
    expect("ParticipantJoined" in (joinB.broadcasts[0].message as Record<string, unknown>)).toBe(true);
    const welcomeB = (joinB.answer as Extract<OdcServerMessage, { Welcome: unknown }>).Welcome;
    expect(welcomeB.participants_present).toHaveLength(2);
    expect(welcomeB.participants).toHaveLength(1);
    expect(welcomeB.participants[0].client).toBe(0);

    // 3. Alice submits seq 1 at Revision(0) -> ordered at rev 1, Apply fanned out with attested author
    const sub1 = engine.handleSubmit(0, {
      client: 0,
      seq: 1,
      base: { Revision: 0 },
      operations: [insertTextOp("Hello ")],
    });
    expect(sub1.answer).toEqual({ Ack: { through: 1, revision: 1 } });
    expect(sub1.broadcasts).toHaveLength(1);
    const apply1 = (sub1.broadcasts[0].message as Extract<OdcServerMessage, { Apply: unknown }>).Apply;
    expect(apply1.revision).toBe(1);
    expect(apply1.client).toBe(0);
    expect(apply1.author).toEqual(aliceProfile);

    // 4. Alice submits seq 2 with Base::Chained -> ordered at rev 2
    const sub2 = engine.handleSubmit(0, {
      client: 0,
      seq: 2,
      base: "Chained",
      operations: [insertTextOp("World")],
    });
    expect(sub2.answer).toEqual({ Ack: { through: 2, revision: 2 } });

    // 5. Duplicate resend of seq 1 -> Ack with rev 2 (lastRevision) and ZERO broadcast
    const dup = engine.handleSubmit(0, {
      client: 0,
      seq: 1,
      base: { Revision: 0 },
      operations: [insertTextOp("Hello ")],
    });
    expect(dup.answer).toEqual({ Ack: { through: 1, revision: 2 } });
    expect(dup.broadcasts).toHaveLength(0);

    // 6. Bob concurrently submits against stale Revision(0) -> Refused StaleBase { current: 2 }
    const stale = engine.handleSubmit(1, {
      client: 1,
      seq: 1,
      base: { Revision: 0 },
      operations: [insertTextOp("Concurrent")],
    });
    expect(stale.answer).toEqual({ Refused: { seq: 1, reason: { StaleBase: { current: 2 } } } });
    expect(stale.broadcasts).toHaveLength(0);

    // 7. Carol joins late at base_revision 0 as viewer -> gets missed ops [1, 2], NO members list
    const joinC = engine.handleJoin(
      {
        protocol: ODC_PROTOCOL_VERSION,
        identity: "usr_carol",
        resume: { key: "key-carol", revision: 0 },
      },
      {
        identity: "usr_carol",
        role: "viewer",
        capabilities: capabilitiesForRole("viewer"),
        profile: null,
        attested: false,
      },
      [...connectedAfterA, { clientId: 1, profile: bobProfile ?? undefined, attested: true }],
    );
    const welcomeC = (joinC.answer as Extract<OdcServerMessage, { Welcome: unknown }>).Welcome;
    expect(welcomeC.base_revision).toBe(0);
    expect(welcomeC.revision).toBe(2);
    expect(welcomeC.missed).toHaveLength(2);
    expect(welcomeC.participants).toHaveLength(0);

    // 8. Viewer submission is refused ReadOnlyAccess
    const viewerSubmit = engine.handleSubmit(2, {
      client: 2,
      seq: 1,
      base: { Revision: 2 },
      operations: [insertTextOp("Blocked")],
    });
    expect(viewerSubmit.answer).toEqual({ Refused: { seq: 1, reason: "ReadOnlyAccess" } });

    // 9. Forged client ID on submission is refused NotAuthorised
    const forged = engine.handleSubmit(1, {
      client: 0,
      seq: 3,
      base: { Revision: 2 },
      operations: [insertTextOp("Spoofed")],
    });
    expect(forged.answer).toEqual({ Refused: { seq: 3, reason: "NotAuthorised" } });
  });

  it("enforces protocol version, role capabilities, presence monotonicity, SetAccess ceilings, resume revocation, TooFarBehind, and RoomFull", () => {
    const store = new MemoryOdcStateStore();
    const engine = new OdcRelayEngine(store, 2);

    // Protocol mismatch -> Stopped ProtocolVersion
    const badProto = engine.handleJoin(
      { protocol: 6, identity: "usr_old" },
      { identity: "usr_old", role: "editor", capabilities: capabilitiesForRole("editor"), profile: null, attested: false },
      [],
    );
    expect(badProto.answer).toEqual({
      Stopped: { reason: { ProtocolVersion: { server: 7, client: 6 } } },
    });
    expect(badProto.closeAfterAnswer).toBe(true);

    // Fine-grained operation capability matrix matches casual_doc_edit::access::admitted_by
    expect(isSubmissionPermitted([reviewOp()], capabilitiesForRole("commenter"))).toBe(true);
    expect(isSubmissionPermitted([insertTextOp("x")], capabilitiesForRole("commenter"))).toBe(false);
    expect(isSubmissionPermitted([protectionOp()], capabilitiesForRole("editor"))).toBe(false);
    expect(isSubmissionPermitted([protectionOp()], capabilitiesForRole("owner"))).toBe(true);

    // Owner (0) + Editor (1) join
    engine.handleJoin(
      { protocol: 7, identity: "usr_owner", resume: { key: "k0", revision: 0 } },
      { identity: "usr_owner", role: "owner", capabilities: capabilitiesForRole("owner"), profile: null, attested: false },
      [],
    );
    engine.handleJoin(
      { protocol: 7, identity: "usr_ed", resume: { key: "k1", revision: 0 } },
      { identity: "usr_ed", role: "editor", capabilities: capabilitiesForRole("editor"), profile: null, attested: false },
      [{ clientId: 0, attested: false }],
    );

    // Presence monotonic clock
    const p1 = engine.handlePresence(0, null, { clock: 5, payload: [1, 2, 3] });
    expect(p1.accepted).toBe(true);
    expect(p1.broadcasts[0].message).toEqual({
      Awareness: { client: 0, update: { clock: 5, payload: [1, 2, 3] } },
    });
    const pStale = engine.handlePresence(0, 5, { clock: 5, payload: [9] });
    expect(pStale.accepted).toBe(false);

    // SetAccess: owner narrows editor to viewer -> succeeds; editor cannot raise above ceiling or self-change
    const narrow = engine.handleSetAccess(0, 1, capabilitiesForRole("viewer"));
    expect(narrow.answer).toEqual({
      AccessChanged: { client: 1, capabilities: capabilitiesForRole("viewer") },
    });
    const selfChange = engine.handleSetAccess(0, 0, capabilitiesForRole("viewer"));
    expect(selfChange.answer).toEqual({ Refused: { seq: null, reason: "AccessChangeRefused" } });
    const aboveCeiling = engine.handleSetAccess(0, 1, capabilitiesForRole("owner"));
    expect(aboveCeiling.answer).toEqual({ Refused: { seq: null, reason: "AccessChangeRefused" } });

    // Resume adopts newly verified (narrowed) capabilities and keeps same clientId
    const resumed = engine.handleJoin(
      { protocol: 7, identity: "usr_ed", resume: { key: "k1", revision: 0 } },
      { identity: "usr_ed", role: "commenter", capabilities: capabilitiesForRole("commenter"), profile: null, attested: false },
      [{ clientId: 0, attested: false }],
    );
    expect("Resumed" in (resumed.answer as Record<string, unknown>)).toBe(true);
    const resMsg = (resumed.answer as Extract<OdcServerMessage, { Resumed: unknown }>).Resumed;
    expect(resMsg.client).toBe(1);
    expect(resMsg.capabilities).toEqual(capabilitiesForRole("commenter"));

    // Exceed retainLimit (2) -> revision 0 falls out of history -> TooFarBehind
    engine.handleSubmit(0, { client: 0, seq: 1, base: { Revision: 0 }, operations: [insertTextOp("a")] });
    engine.handleSubmit(0, { client: 0, seq: 2, base: "Chained", operations: [insertTextOp("b")] });
    engine.handleSubmit(0, { client: 0, seq: 3, base: "Chained", operations: [insertTextOp("c")] });
    const tooFar = engine.handleJoin(
      { protocol: 7, identity: "usr_ed", resume: { key: "k1", revision: 0 } },
      { identity: "usr_ed", role: "editor", capabilities: capabilitiesForRole("editor"), profile: null, attested: false },
      [{ clientId: 0, attested: false }],
    );
    expect(tooFar.answer).toEqual({
      Refused: { seq: null, reason: { TooFarBehind: { oldest: 1, current: 3 } } },
    });

    // RoomFull ceiling at ODC_MAX_PARTICIPANTS
    const fullPeers: OdcConnectedPeer[] = Array.from({ length: ODC_MAX_PARTICIPANTS }, (_, i) => ({
      clientId: i,
      attested: false,
    }));
    const full = engine.handleJoin(
      { protocol: 7, identity: "usr_extra" },
      { identity: "usr_extra", role: "viewer", capabilities: capabilitiesForRole("viewer"), profile: null, attested: false },
      fullPeers,
    );
    expect(full.answer).toEqual({
      Stopped: { reason: { RoomFull: { limit: ODC_MAX_PARTICIPANTS } } },
    });
  });
});
