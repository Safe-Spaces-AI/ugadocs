#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0

import { runCli } from "../src/cli.mjs";

const exitCode = await runCli(process.argv.slice(2));
if (typeof exitCode === "number" && exitCode !== 0) {
  process.exitCode = exitCode;
}
