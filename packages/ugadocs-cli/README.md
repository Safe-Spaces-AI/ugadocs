# ugadocs

Official zero-dependency Node.js (>= 22) CLI for **UgaDocs**: authentication, stdio-to-Streamable-HTTP MCP bridge, Cloudflare Code Mode runner, and document operations.

## Commands

### Authentication

```bash
# Interactive email + masked password login (saves to ~/.ugadocs/credentials.json with mode 0600)
ugadocs login [--origin https://ugadocs.dev] [--email you@org.example]

# Mint a workspace-scoped agent token during login
ugadocs login --workspace <workspace-id> --mint-agent-token

# Browser-assisted token login
ugadocs login --browser

# Inspect current authenticated principal
ugadocs whoami [--json]

# Revoke session and remove local credentials
ugadocs logout
```

### MCP Stdio Bridge

Bridges newline-delimited JSON-RPC 2.0 over `stdin`/`stdout` to `<origin>/mcp` (Streamable HTTP), automatically attaching `Authorization: Bearer <token>` from `~/.ugadocs/credentials.json` and propagating `Mcp-Session-Id`.

```bash
ugadocs mcp [--origin https://ugadocs.dev]
```

Generate a ready-to-paste MCP client configuration (for Claude Code, Cursor, Antigravity, Codex) with no raw tokens embedded:

```bash
ugadocs config mcp [--origin https://ugadocs.dev]
```

### Code Mode

```bash
# Fetch TypeScript SDK definitions for UgaDocs Code Mode
ugadocs codemode --types

# Execute or dry-run a Code Mode plan JSON file
ugadocs codemode --plan ./plan.json [--dry-run] [--workspace <workspace-id>]
```

### Documents

```bash
ugadocs docs list [--workspace <workspace-id>] [--tag <tag>] [--json]
ugadocs docs export <document-id> [--out ./document.docx]
ugadocs docs share <document-id> [--emails a@b.org,c@d.org] [--role viewer|commenter|editor] [--days 7] [--enable-link] [--message "Review please"]
```

## Security Properties

- **Zero runtime dependencies**: uses only Node.js 22+ built-ins.
- **Credential isolation**: `~/.ugadocs/credentials.json` is written with mode `0600` inside a `0700` directory (on POSIX filesystems).
- **No secret leakage**: tokens and passwords are never printed to `stdout` or `stderr`, and `config mcp` never embeds raw tokens.
- **Fail closed**: missing or corrupted credentials fail immediately without falling back to unauthenticated requests.

## Testing

```bash
node --test packages/ugadocs-cli/test/*.test.mjs
```
