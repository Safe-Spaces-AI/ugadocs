// SPDX-License-Identifier: Apache-2.0
// A D1-compatible adapter over Node's built-in SQLite, used by the unit tests.
//
// It implements the subset of the D1 API this repository uses (`prepare`, `bind`,
// `first`, `all`, `run`, `batch`) and runs the REAL migration files, so the tests
// exercise the same constraints, foreign keys and triggers production will.

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "migrations");

interface D1ResultLike<T> {
  results: T[];
  success: true;
  meta: Record<string, unknown>;
}

class SqliteStatement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...values: unknown[]): SqliteStatement {
    return new SqliteStatement(this.db, this.sql, values.map(normalize));
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...(this.params as never[]));
    return (row ?? null) as T | null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>> {
    const rows = this.db.prepare(this.sql).all(...(this.params as never[]));
    return { results: rows as T[], success: true, meta: { changes: 0 } };
  }

  async run<T = Record<string, unknown>>(): Promise<D1ResultLike<T>> {
    const info = this.db.prepare(this.sql).run(...(this.params as never[]));
    return {
      results: [],
      success: true,
      meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0) },
    };
  }
}

function normalize(value: unknown): string | number | bigint | null | Uint8Array {
  if (value === undefined) return null;
  if (value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
  if (value instanceof Uint8Array) return value;
  return JSON.stringify(value);
}

export class SqliteD1 {
  readonly db: DatabaseSync;

  constructor(private readonly applyMigrations = true) {
    this.db = new DatabaseSync(":memory:");
    this.db.exec("PRAGMA foreign_keys = ON");
    if (applyMigrations) {
      for (const file of migrationFiles()) {
        this.db.exec(readFileSync(join(migrationsDir, file), "utf8"));
      }
    }
  }

  prepare(sql: string): SqliteStatement {
    return new SqliteStatement(this.db, sql);
  }

  async batch<T = Record<string, unknown>>(statements: SqliteStatement[]): Promise<Array<D1ResultLike<T>>> {
    const out: Array<D1ResultLike<T>> = [];
    this.db.exec("BEGIN");
    try {
      for (const statement of statements) out.push(await statement.run<T>());
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return out;
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }
}

export function migrationFiles(): string[] {
  return [
    "0001_metadata.sql",
    "0002_identity_and_isolation.sql",
    "0003_workspaces_teams_org_ai.sql",
    "0004_enterprise_team_controls.sql",
    "0005_cms_blog_and_changelog.sql",
    "0006_cloudflare_email_provider.sql",
    "0007_invite_reject_and_views.sql",
    "0008_cms_reads_and_comments.sql",
    "0009_orgs_security_and_rate_limits.sql",
    "0010_email_verification_and_password_reset.sql",
    "0011_first_party_metrics.sql",
    "0012_reviews_and_newsletter.sql",
    "0013_review_avatars_and_site_content.sql",
    "0014_document_access_grants.sql",
    "0015_transfer_policy.sql",
  ];
}

export function readMigration(name: string): string {
  return readFileSync(join(migrationsDir, name), "utf8");
}
