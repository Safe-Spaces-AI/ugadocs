// SPDX-License-Identifier: Apache-2.0

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import readline from "node:readline";
import {
  clearCredentials,
  DEFAULT_ORIGIN,
  getCredentialsPath,
  loadCredentials,
  normalizeOrigin,
  saveCredentials,
} from "./credentials.mjs";
import { apiRequest } from "./http.mjs";
import { runMcpBridge } from "./mcp-bridge.mjs";

const CLI_VERSION = "0.1.0";

const DEFAULT_AGENT_SCOPES = [
  "documents:read",
  "documents:write",
  "fields:fill",
  "mcp:call",
  "codemode:exec",
];

const BOOLEAN_FLAGS = new Set([
  "browser",
  "dry-run",
  "enable-link",
  "help",
  "json",
  "mint-agent-token",
  "no-agent-token",
  "types",
  "version",
]);

export function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === "-v") {
      flags.version = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = arg.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
          flags[key] = argv[i + 1];
          i += 1;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    positionals.push(arg);
  }

  return { positionals, flags };
}

function defaultPromptLine(question, stdin, stderr) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: stdin, output: stderr });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function defaultPromptSecret(question, stdin, stderr) {
  if (!stdin.isTTY) {
    return defaultPromptLine(question, stdin, stderr);
  }
  return new Promise((resolve) => {
    stderr.write(question);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let value = "";
    const onData = (chunk) => {
      const str = chunk.toString("utf8");
      for (const ch of str) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.off("data", onData);
          stderr.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.off("data", onData);
          stderr.write("\n");
          resolve("");
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stderr.write("\b \b");
          }
          continue;
        }
        value += ch;
        stderr.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

function tryOpenBrowser(url) {
  const platform = process.platform;
  const cmd = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export function buildMcpClientConfig(origin) {
  const normalized = normalizeOrigin(origin);
  return {
    mcpServers: {
      ugadocs: {
        command: "ugadocs",
        args: ["mcp", "--origin", normalized],
      },
    },
  };
}

function printHelp(stdout) {
  stdout.write(`UgaDocs CLI v${CLI_VERSION}

Usage:
  ugadocs login [--origin <url>] [--email <email>] [--browser] [--workspace <id>] [--mint-agent-token]
  ugadocs logout
  ugadocs whoami
  ugadocs mcp [--origin <url>]
  ugadocs codemode --types
  ugadocs codemode --plan <file.json> [--dry-run] [--workspace <id>]
  ugadocs docs list [--workspace <id>] [--tag <tag>] [--json]
  ugadocs docs export <id> [--out <path>]
  ugadocs docs share <id> [--emails <a@b,c@d>] [--role viewer|commenter|editor] [--days <1-90>] [--enable-link] [--message <text>]
  ugadocs config mcp [--origin <url>]
`);
}

async function requireCredentials(credPath, originOverride) {
  const creds = await loadCredentials(credPath);
  if (!creds) {
    throw new Error("Not authenticated. Run `ugadocs login` first.");
  }
  return {
    ...creds,
    origin: originOverride ? normalizeOrigin(originOverride) : creds.origin,
  };
}

export async function runCli(argv, io = {}) {
  const stdin = io.stdin || process.stdin;
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const env = io.env || process.env;
  const fetchImpl = io.fetchImpl || globalThis.fetch;
  const promptLine = io.promptLine || ((q) => defaultPromptLine(q, stdin, stderr));
  const promptSecret = io.promptSecret || ((q) => defaultPromptSecret(q, stdin, stderr));
  const openBrowser = io.openBrowser || tryOpenBrowser;
  const credPath = io.credentialsPath || getCredentialsPath(env);

  const { positionals, flags } = parseArgs(argv);

  if (flags.version) {
    stdout.write(`${CLI_VERSION}\n`);
    return 0;
  }
  if (flags.help || positionals.length === 0) {
    printHelp(stdout);
    return 0;
  }

  const [command, subcommand, ...rest] = positionals;

  try {
    if (command === "login") {
      const origin = normalizeOrigin(flags.origin || env.UGADOCS_ORIGIN || DEFAULT_ORIGIN);

      if (flags.browser) {
        const loginUrl = `${origin}/login`;
        openBrowser(loginUrl);
        stderr.write(`Open ${loginUrl} in your browser and paste your API or agent token below.\n`);
        const pasted = (await promptSecret("Token: ")).trim();
        if (!pasted) {
          throw new Error("Login aborted: empty token.");
        }
        const meRes = await apiRequest({ origin, path: "/api/auth/me", token: pasted, fetchImpl });
        const email = meRes.data?.user?.email || null;
        const userId = meRes.data?.user?.id || meRes.data?.principal?.id || null;
        await saveCredentials(
          {
            origin,
            token: pasted,
            tokenType: meRes.data?.principal?.kind === "agent" ? "agent" : "session",
            email,
            userId,
            workspaceId: typeof flags.workspace === "string" ? flags.workspace : null,
          },
          credPath,
        );
        stdout.write(`Logged in to ${origin}${email ? ` as ${email}` : ""}. Credentials saved to ${credPath}.\n`);
        return 0;
      }

      const email = typeof flags.email === "string" && flags.email.trim()
        ? flags.email.trim()
        : (await promptLine("Email: ")).trim();
      if (!email) {
        throw new Error("Email is required.");
      }

      const password = await promptSecret("Password: ");
      if (!password) {
        throw new Error("Password is required.");
      }

      const loginRes = await apiRequest({
        origin,
        path: "/api/auth/login",
        method: "POST",
        body: { email, password },
        fetchImpl,
      });

      const sessionToken = loginRes.data?.token;
      if (typeof sessionToken !== "string" || !sessionToken.trim()) {
        throw new Error("Login succeeded but server did not return a session token.");
      }

      let finalToken = sessionToken;
      let tokenType = "session";
      const workspaceId = typeof flags.workspace === "string" ? flags.workspace.trim() : null;

      const shouldMintAgent = Boolean(flags["mint-agent-token"] || (workspaceId && !flags["no-agent-token"]));
      if (shouldMintAgent) {
        const tokenRes = await apiRequest({
          origin,
          path: "/api/v1/agent-tokens",
          method: "POST",
          token: sessionToken,
          body: {
            name: "ugadocs-cli",
            scopes: DEFAULT_AGENT_SCOPES,
            workspaceId,
            expiresInDays: 30,
          },
          fetchImpl,
        });
        if (typeof tokenRes.data?.token === "string" && tokenRes.data.token.trim()) {
          finalToken = tokenRes.data.token.trim();
          tokenType = "agent";
        }
      }

      await saveCredentials(
        {
          origin,
          token: finalToken,
          tokenType,
          email: loginRes.data?.user?.email || email,
          userId: loginRes.data?.user?.id || null,
          workspaceId,
        },
        credPath,
      );

      stdout.write(
        `Logged in to ${origin} as ${loginRes.data?.user?.email || email} (${tokenType} token stored in ${credPath}).\n`,
      );
      return 0;
    }

    if (command === "logout") {
      const existing = await loadCredentials(credPath).catch(() => null);
      if (existing) {
        await apiRequest({
          origin: existing.origin,
          path: "/api/auth/logout",
          method: "POST",
          token: existing.token,
          fetchImpl,
        }).catch(() => undefined);
      }
      await clearCredentials(credPath);
      stdout.write("Logged out and removed local credentials.\n");
      return 0;
    }

    if (command === "whoami") {
      const creds = await requireCredentials(credPath, flags.origin);
      const res = await apiRequest({
        origin: creds.origin,
        path: "/api/auth/me",
        token: creds.token,
        fetchImpl,
      });
      if (flags.json) {
        stdout.write(JSON.stringify(res.data, null, 2) + "\n");
        return 0;
      }
      const principal = res.data?.principal || {};
      const user = res.data?.user || null;
      stdout.write(`Origin: ${creds.origin}\n`);
      stdout.write(`Principal: ${principal.name || user?.name || "unknown"} (${principal.kind || "unknown"})\n`);
      if (user?.email) stdout.write(`Email: ${user.email}\n`);
      if (Array.isArray(principal.scopes) && principal.scopes.length > 0) {
        stdout.write(`Scopes: ${principal.scopes.join(", ")}\n`);
      }
      return 0;
    }

    if (command === "mcp") {
      const creds = await requireCredentials(credPath, flags.origin);
      await runMcpBridge({
        origin: creds.origin,
        token: creds.token,
        stdin,
        stdout,
        stderr,
        fetchImpl,
      });
      return 0;
    }

    if (command === "codemode") {
      if (flags.types) {
        const existing = await loadCredentials(credPath).catch(() => null);
        const origin = normalizeOrigin(flags.origin || existing?.origin || env.UGADOCS_ORIGIN || DEFAULT_ORIGIN);
        const res = await apiRequest({
          origin,
          path: "/api/v1/codemode/types",
          token: existing?.token || null,
          responseType: "text",
          fetchImpl,
        });
        stdout.write(res.text);
        if (!res.text.endsWith("\n")) stdout.write("\n");
        return 0;
      }

      if (typeof flags.plan === "string" && flags.plan.trim()) {
        const creds = await requireCredentials(credPath, flags.origin);
        const rawPlan = await readFile(flags.plan.trim(), "utf8");
        let parsedPlan;
        try {
          parsedPlan = JSON.parse(rawPlan);
        } catch {
          throw new Error(`Invalid JSON in plan file: ${flags.plan}`);
        }
        const steps = Array.isArray(parsedPlan) ? parsedPlan : parsedPlan?.steps;
        if (!Array.isArray(steps)) {
          throw new Error('Plan JSON must be an array of steps or an object with a "steps" array.');
        }
        const workspaceId =
          typeof flags.workspace === "string"
            ? flags.workspace
            : typeof parsedPlan?.workspaceId === "string"
              ? parsedPlan.workspaceId
              : creds.workspaceId || undefined;
        const dryRun = Boolean(flags["dry-run"] || parsedPlan?.dryRun);

        const res = await apiRequest({
          origin: creds.origin,
          path: "/api/v1/codemode/execute",
          method: "POST",
          token: creds.token,
          body: { steps, workspaceId, dryRun },
          fetchImpl,
        });
        stdout.write(JSON.stringify(res.data, null, 2) + "\n");
        return res.data?.ok === false ? 1 : 0;
      }

      throw new Error("Usage: ugadocs codemode --types | --plan <file.json> [--dry-run]");
    }

    if (command === "docs") {
      const creds = await requireCredentials(credPath, flags.origin);

      if (subcommand === "list") {
        const params = new URLSearchParams();
        if (typeof flags.workspace === "string") params.set("workspace", flags.workspace);
        if (typeof flags.tag === "string") params.set("tag", flags.tag);
        const qs = params.toString();
        const res = await apiRequest({
          origin: creds.origin,
          path: `/api/v1/documents${qs ? `?${qs}` : ""}`,
          token: creds.token,
          fetchImpl,
        });
        if (flags.json) {
          stdout.write(JSON.stringify(res.data, null, 2) + "\n");
          return 0;
        }
        const docs = Array.isArray(res.data?.documents) ? res.data.documents : [];
        if (docs.length === 0) {
          stdout.write("No documents found.\n");
          return 0;
        }
        for (const doc of docs) {
          stdout.write(`${doc.id}\t${doc.format || "unknown"}\t${doc.title || "Untitled"}\n`);
        }
        return 0;
      }

      if (subcommand === "export") {
        const docId = rest[0];
        if (!docId) {
          throw new Error("Usage: ugadocs docs export <id> [--out <path>]");
        }
        const res = await apiRequest({
          origin: creds.origin,
          path: `/api/v1/documents/${encodeURIComponent(docId)}/raw`,
          token: creds.token,
          responseType: "raw",
          fetchImpl,
        });
        if (typeof flags.out === "string" && flags.out.trim()) {
          await writeFile(flags.out.trim(), res.bytes);
          stdout.write(`Exported ${docId} (${res.bytes.byteLength} bytes) to ${flags.out.trim()}\n`);
        } else {
          stdout.write(Buffer.from(res.bytes));
        }
        return 0;
      }

      if (subcommand === "share") {
        const docId = rest[0];
        if (!docId) {
          throw new Error("Usage: ugadocs docs share <id> [--emails <a@b,c@d>] [--role viewer|commenter|editor] [--days <1-90>] [--enable-link]");
        }
        const body = {};
        if (typeof flags.emails === "string" && flags.emails.trim()) {
          body.emails = flags.emails.split(",").map((e) => e.trim()).filter(Boolean);
        }
        if (typeof flags.role === "string") body.role = flags.role.trim();
        if (typeof flags.days === "string") body.days = Number.parseInt(flags.days, 10);
        if (flags["enable-link"]) body.enableLink = true;
        if (typeof flags.message === "string") body.message = flags.message;

        const res = await apiRequest({
          origin: creds.origin,
          path: `/api/v1/documents/${encodeURIComponent(docId)}/share`,
          method: "POST",
          token: creds.token,
          body,
          fetchImpl,
        });
        stdout.write(JSON.stringify(res.data, null, 2) + "\n");
        return 0;
      }

      throw new Error("Usage: ugadocs docs list | export <id> | share <id>");
    }

    if (command === "config" && subcommand === "mcp") {
      const existing = await loadCredentials(credPath).catch(() => null);
      const origin = normalizeOrigin(flags.origin || existing?.origin || env.UGADOCS_ORIGIN || DEFAULT_ORIGIN);
      const cfg = buildMcpClientConfig(origin);
      stdout.write(JSON.stringify(cfg, null, 2) + "\n");
      return 0;
    }

    throw new Error(`Unknown command "${command}". Run \`ugadocs --help\` for usage.`);
  } catch (err) {
    stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
