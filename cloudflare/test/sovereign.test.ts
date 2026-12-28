import { describe, expect, it } from "vitest";
import { sealBody, openBody } from "../src/documents/envelope.ts";
import { sendMail } from "../src/mail.ts";

function key() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
}

describe("document envelopes", () => {
  it("binds bytes to a tenant and object and supports staged key rotation", async () => {
    const keys = {a:key(), b:key()};
    const initial = JSON.stringify({active:"a",keys});
    const rotated = JSON.stringify({active:"b",keys});
    const body = new TextEncoder().encode("private content");
    const first = await sealBody(initial, "tenant", "doc/r1", body);
    const second = await sealBody(rotated, "tenant", "doc/r2", body);
    expect(second.objectKey.startsWith("sealed/v1/b/")).toBe(true);
    expect(new TextDecoder().decode(first.bytes)).not.toContain("private content");
    expect(await openBody(rotated, "tenant", first.objectKey, first.bytes)).toEqual(body);
    await expect(openBody(rotated, "other", first.objectKey, first.bytes)).rejects.toThrow();
    await expect(openBody(rotated, "tenant", first.objectKey+"x", first.bytes)).rejects.toThrow();
    await expect(openBody(undefined, "tenant", first.objectKey, first.bytes)).rejects.toThrow();
    await expect(sealBody(undefined, "tenant", "doc", body)).rejects.toThrow();
    first.bytes[53] ^= 1;
    await expect(openBody(rotated, "tenant", first.objectKey, first.bytes)).rejects.toThrow();
  });
});

describe("mail submission", () => {
  const msg = {to:["team@example.org"], bcc:["private@example.org"], subject:"Hello", text:"Notice"};
  it("keeps BCC separate across throttled submissions", async () => {
    let calls = 0;
    const result = await sendMail({provider:"resend",fromEmail:"mail@example.org"}, msg, async (_, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject(msg);
      expect(init?.redirect).toBe("error");
      calls++;
      if (calls === 1) return new Response(null,{status:429,headers:{"Retry-After":"0"}});
      return Response.json({id:"accepted"});
    });
    expect(result.delivered).toBe(true);
    expect(calls).toBe(2);
  });
  it("rejects visible duplicates and provider error responses", async () => {
    const config = {provider:"postmark" as const, fromEmail:"mail@example.org"};
    const duplicate = await sendMail(config, {...msg,cc:msg.bcc}, async () => { throw new Error("unexpected send"); });
    expect(duplicate.delivered).toBe(false);
    const failed = await sendMail(config,msg,async () => Response.json({ErrorCode: 300}));
    expect(failed.delivered).toBe(false);
  });
});
