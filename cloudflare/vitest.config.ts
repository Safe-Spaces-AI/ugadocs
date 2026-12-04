// SPDX-License-Identifier: Apache-2.0
// Vitest configuration for the UgaDocs Cloudflare Worker tests.
//
// Timeout rationale: the AuthService tests run real PBKDF2-SHA256 with 100,000
// iterations to stay compatible with the Durable Object credential scheme.  On a
// developer machine this takes roughly 150–200 ms per hash call; a single test can
// chain several hash calls (register → login → resolveToken → createAgentToken).
// 60 s gives every test comfortable headroom without hiding genuinely hung tests.

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Real PBKDF2-SHA256/100k can take several seconds per call in Node.js.
    testTimeout: 60_000,
    // A hook (beforeAll/afterAll) that runs the full migration suite also needs
    // extra time, though none exist yet.
    hookTimeout: 30_000,
    // Keep output readable; vitest's default pool is fine for this codebase.
    reporter: "verbose",
  },
});
