# ugadocs

Official zero-dependency Node.js (`>= 22`) CLI for **[UgaDocs](https://ugadocs.dev)** — authenticate once in your terminal or browser, then connect any AI agent, IDE, or script to UgaDocs via **Remote MCP**, **Cloudflare Code Mode**, and the **Document REST API**.

- **Website**: [https://ugadocs.dev](https://ugadocs.dev)
- **Web Editor**: [https://ugadocs.dev/editor.html](https://ugadocs.dev/editor.html)
- **Documentation**: [https://ugadocs.dev/docs](https://ugadocs.dev/docs)
- **AI Agent Guide (`llms.txt`)**: [https://ugadocs.dev/llms.txt](https://ugadocs.dev/llms.txt)
- **Remote MCP Endpoint**: `https://ugadocs.dev/mcp` (Streamable HTTP)
- **GitHub Repository**: [https://github.com/Safe-Spaces-AI/ugadocs](https://github.com/Safe-Spaces-AI/ugadocs)
- **Issues & Support**: [https://github.com/Safe-Spaces-AI/ugadocs/issues](https://github.com/Safe-Spaces-AI/ugadocs/issues)

---

## Install

```bash
npm install -g ugadocs
```

## Quick Start

```bash
# 1. Sign in (prompts for email and masked password, stores token with mode 0600)
ugadocs login

# 2. Verify your authenticated session
ugadocs whoami

# 3. Print ready-to-paste MCP config for Claude Code, Cursor, Antigravity, or Codex
ugadocs config mcp
```

---

## Commands

### Authentication

```bash
# Interactive email + masked password login (saves to ~/.ugadocs/credentials.json)
ugadocs login [--origin https://ugadocs.dev] [--email you@org.example]

# Mint a workspace-scoped agent token during login
ugadocs login --workspace <workspace-id> --mint-agent-token

# Browser-assisted login
ugadocs login --browser

# Inspect current authenticated principal
ugadocs whoami [--json]

# Revoke session and remove local credentials
ugadocs logout
```

### MCP Stdio Bridge (IDEs & Terminal Agents)

Bridges newline-delimited JSON-RPC 2.0 over `stdin`/`stdout` to `https://ugadocs.dev/mcp` (Streamable HTTP), automatically attaching `Authorization: Bearer <token>` from `~/.ugadocs/credentials.json` and propagating `Mcp-Session-Id`.

```bash
ugadocs mcp [--origin https://ugadocs.dev]
```

Example MCP client config (no raw tokens in config files):

```json
{
  "mcpServers": {
    "ugadocs": {
      "command": "ugadocs",
      "args": ["mcp"]
    }
  }
}
```

### Cloudflare Code Mode

```bash
# Fetch TypeScript SDK definitions for UgaDocs Code Mode
ugadocs codemode --types

# Dry-run or execute a multi-step Code Mode plan JSON file
ugadocs codemode --plan ./plan.json --dry-run
ugadocs codemode --plan ./plan.json [--workspace <workspace-id>]
```

### Documents

```bash
ugadocs docs list [--workspace <workspace-id>] [--tag <tag>] [--json]
ugadocs docs export <document-id> [--out ./document.docx]
ugadocs docs share <document-id> [--emails a@b.org,c@d.org] [--role viewer|commenter|editor] [--days 7] [--enable-link] [--message "Review please"]
```

---

## Security Properties

- **Zero runtime dependencies**: uses only Node.js 22+ built-ins.
- **Credential isolation**: `~/.ugadocs/credentials.json` is written with mode `0600` inside a `0700` directory.
- **No secret leakage**: tokens and passwords are never printed to `stdout` or `stderr`, and `config mcp` never embeds raw tokens.
- **Fail closed**: missing or corrupted credentials fail immediately without falling back to unauthenticated requests.

## License

Apache-2.0 — see [LICENSE](https://github.com/Safe-Spaces-AI/ugadocs/blob/main/LICENSE).
