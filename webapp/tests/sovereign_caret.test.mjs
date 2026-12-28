import test from "node:test";
import assert from "node:assert/strict";
import {resolveEditCaret} from "../src/editor_edit_pipeline.mjs";

test("a missing layout rectangle preserves the transaction's UTF-8 caret", () => {
  const doc = {
    caretRect: node => node === "first" ? [1,2,3,4,5] : [],
    paragraphLength: node => node === "edited" ? new TextEncoder().encode("Aé文").length : 0,
    firstPosition: () => ({node:"first",offset:0}),
  };
  for (const offset of [0,1,3,6]) {
    const caret = resolveEditCaret(doc, "edited", offset);
    assert.deepEqual(caret.focus, {node:"edited",offset});
    assert.deepEqual(caret.anchor, caret.focus);
  }
  assert.equal(resolveEditCaret(doc, "deleted", 6).focus.node, "first");
});
