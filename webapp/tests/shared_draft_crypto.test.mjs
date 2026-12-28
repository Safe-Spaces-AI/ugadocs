import test from "node:test";
import assert from "node:assert/strict";
import {protectDraft, recoverDraft, lockSharedDrafts} from "../src/shared_draft_crypto.mjs";

test("offline shared writes use a tab key, recovery reauthorizes and rejects altered records", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; lockSharedDrafts(); });
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  let online = true;
  let authorized = true;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/v1/documents/doc_a/draft-key");
    if (!online) throw new Error("Offline");
    if (!authorized) return new Response(null, {status:403});
    assert.equal(options.cache, "no-store");
    return Response.json({key,path:"sealed/v1/a/test/draft-key",wrapped:"wrapped"});
  };
  const bytes = new TextEncoder().encode("unsent edits");
  const a = await protectDraft("doc_a","slot",bytes);
  online = false;
  const b = await protectDraft("doc_a","slot",bytes);
  assert.notDeepEqual(a.ciphertext,b.ciphertext);
  assert.equal(Object.hasOwn(a,"key"),false);
  lockSharedDrafts();
  await assert.rejects(recoverDraft("slot",b));
  online = true;
  assert.deepEqual(await recoverDraft("slot",b),bytes);
  await assert.rejects(recoverDraft("other",b));
  authorized = false;
  await assert.rejects(recoverDraft("slot",b));
});
