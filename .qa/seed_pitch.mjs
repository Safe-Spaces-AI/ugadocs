import fs from "node:fs";

const BASE = "http://127.0.0.1:8787";
const results = [];

async function api(method, path, body, token, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get("content-type") || "";
  const payload = ct.includes("json")
    ? await res.json().catch(() => ({}))
    : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: payload };
}

function note(label, result, detail = "") {
  results.push({ label, status: result.status, detail });
  console.log(`${result.status >= 400 ? "WARN" : "OK  "} ${label} [${result.status}] ${detail}`);
}

async function main() {
  const login = await api("POST", "/api/auth/login", {
    email: "admin@ugadocs.ug",
    password: "ugadocs-admin",
  });
  if (login.status !== 200) throw new Error("admin login failed: " + JSON.stringify(login.body));
  const admin = login.body.token;
  console.log("Admin ready:", login.body.user.email);

  const mail = await api("PUT", "/api/admin/email/config", {
    enabled: true,
    smtp_host: "127.0.0.1",
    smtp_port: 2525,
    smtp_user: "",
    smtp_pass: "",
    smtp_tls: false,
    from_name: "Ugadocs Government Cloud",
    from_email: "notifications@ugadocs.ug",
  }, admin);
  note("SMTP configuration", mail, mail.body.status || "");
  const testMail = await api("POST", "/api/admin/emails/test", { to: "cabinet@finance.go.ug" }, admin);
  note("SMTP test delivery", testMail, testMail.body.status || "");

  const orgSpecs = [
    ["Ministry of Finance, Planning and Economic Development", "finance.go.ug", "Hon. Matia Kasaija", "minister@finance.go.ug"],
    ["Parliament of Uganda", "parliament.go.ug", "Clerk to Parliament", "clerk@parliament.go.ug"],
    ["Office of the Auditor General", "audit.go.ug", "Auditor General", "auditor@audit.go.ug"],
  ];
  const orgs = {};
  for (const [name, domain, contact, email] of orgSpecs) {
    const res = await api("POST", "/api/organizations/onboard", {
      name,
      domain,
      tier: "sovereign_enterprise",
      support_tier: "sovereign_24_7",
      contact_name: contact,
      contact_email: email,
      quotas: {
        max_documents: 10000,
        max_storage_bytes: 107374182400,
        max_ai_tokens: 20000000,
        max_members: 200,
        max_daily_exports: 500,
      },
    }, admin);
    note("Organization: " + name, res, res.body.organization?.id || res.body.error?.message || "");
    if (res.body.organization) orgs[domain] = res.body.organization.id;
  }

  const userSpecs = [
    ["minister@finance.go.ug", "Hon. Matia Kasaija — Minister of Finance", "Minister2026!"],
    ["ps@finance.go.ug", "Mr. Ramathan Ggoobi — Permanent Secretary", "PSFinance2026!"],
    ["clerk@parliament.go.ug", "Clerk to Parliament", "Clerk2026!"],
    ["auditor@audit.go.ug", "Auditor General", "Auditor2026!"],
    ["vendor@external-vendor.example", "External Vendor Contractor", "Vendor2026!"],
  ];
  for (const [email, name, password] of userSpecs) {
    const res = await api("POST", "/api/admin/users", {
      email,
      name,
      password,
      status: "active",
      is_admin: false,
      quotas: {
        max_documents: 1000,
        max_storage_bytes: 1073741824,
        max_ai_requests: 5000,
        max_ai_tokens: 10000000,
      },
    }, admin);
    note("Account: " + name, res, res.body.user?.email || res.body.error?.message || "");
  }

  const documents = [
    {
      path: "docs/UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.docx",
      title: "Uganda Digital Sovereignty Policy Paper for Legislators",
      security: true,
      invite: [
        ["minister@finance.go.ug", "editor"],
        ["ps@finance.go.ug", "editor"],
        ["clerk@parliament.go.ug", "suggester"],
        ["auditor@audit.go.ug", "viewer"],
        ["vendor@external-vendor.example", "editor"],
      ],
    },
    {
      path: "fixtures/corpus/real-producer-rich.docx",
      title: "Cabinet Memorandum — Digital Economy Bill",
      invite: [["minister@finance.go.ug", "editor"], ["ps@finance.go.ug", "editor"]],
    },
    {
      path: "fixtures/corpus/real-producer-header-footer.docx",
      title: "National Data Centre — Cabinet Note",
      invite: [["minister@finance.go.ug", "editor"], ["ps@finance.go.ug", "viewer"]],
    },
    {
      path: "fixtures/corpus/real-producer-footnotes.docx",
      title: "Budget Framework Paper — Fiscal Year 2026/27",
      invite: [["ps@finance.go.ug", "editor"], ["auditor@audit.go.ug", "viewer"]],
    },
    {
      path: "fixtures/corpus/real-producer-table-merges.docx",
      title: "Public Service Payroll — Consolidated Table",
      invite: [["ps@finance.go.ug", "editor"], ["clerk@parliament.go.ug", "viewer"]],
    },
    {
      path: "webapp/sample.docx",
      title: "National Vision 2040 — Implementation Framework",
      invite: [["clerk@parliament.go.ug", "viewer"]],
    },
    {
      path: "fixtures/pdf/writer-real-producer-rich.pdf",
      title: "Parliamentary Gazette — Digital Economy Bill",
      invite: [["clerk@parliament.go.ug", "viewer"]],
    },
  ];

  const docs = [];
  for (const spec of documents) {
    const bytes = fs.readFileSync(spec.path);
    const res = await api("POST", "/api/documents/import", {
      title: spec.title,
      file_base64: bytes.toString("base64"),
    }, admin);
    note("Document: " + spec.title, res, res.body.document?.room_id || res.body.error?.message || "");
    if (!res.body.document) continue;
    docs.push(res.body.document);
    for (const [email, role] of spec.invite) {
      const invite = await api("POST", `/api/documents/${res.body.document.id}/invites`, { email, role }, admin);
      note(`Invite ${email} → ${role}`, invite, invite.body.invite?.role || invite.body.error?.message || "");
    }
  }

  // Claim pending invites by signing each member in.
  const tokens = {};
  for (const [email, , password] of userSpecs) {
    const res = await api("POST", "/api/auth/login", { email, password });
    note("Member login: " + email, res, res.body.user?.name || res.body.error?.message || "");
    if (res.body.token) tokens[email] = res.body.token;
  }

  const policy = docs[0];
  if (policy) {
    const security = await api("PUT", `/api/documents/${policy.id}/security`, {
      allowed_domains: [],
      allowed_countries: ["UG"],
      block_proxies: true,
      watermark: "OFFICIAL — GOVERNMENT OF UGANDA",
      restrict_resharing: true,
      notify_on_download: true,
      notify_on_copy: true,
      notify_on_share: true,
    }, admin);
    note("Policy document security", security, security.body.security?.watermark || "");

    const vendorToken = tokens["vendor@external-vendor.example"];
    const us = await api("POST", `/api/rooms/${policy.room_id}/grant`, { client_id: "foreign-laptop" }, vendorToken, {
      "X-Country-Code": "US",
    });
    note("Geofence block (US)", us, us.body.error?.code || "");
    const proxy = await api("POST", `/api/rooms/${policy.room_id}/grant`, { client_id: "anonymizer" }, vendorToken, {
      "X-Is-Proxy": "1",
    });
    note("Proxy block", proxy, proxy.body.error?.code || "");
  }

  const vendor = tokens["vendor@external-vendor.example"];
  if (policy && vendor) {
    const reshare = await api("POST", `/api/documents/${policy.id}/invites`, {
      email: "outsider@example.com",
      role: "viewer",
    }, vendor);
    note("Restricted reshare block", reshare, reshare.body.error?.code || "");
    for (let i = 0; i < 5; i += 1) {
      await api("GET", `/api/documents/${policy.id}/download`, undefined, vendor);
    }
    note("Bulk export signal", { status: 200 }, "5 downloads in one minute");
  }

  const aiActions = ["summarise", "rewrite", "translate", "draft", "review", "room_chat"];
  for (const action of aiActions) {
    const res = await api("POST", "/api/ai/completions", {
      messages: [{ role: "user", content: `National Data Centre programme: ${action}` }],
      action,
    }, admin);
    note("AI action: " + action, res, `${res.body.usage?.total_tokens || 0} tokens`);
  }

  const workspace = await api("POST", "/api/workspaces", {
    name: "Cabinet Digital Transformation Taskforce",
  }, admin);
  note("Workspace: Cabinet Taskforce", workspace, workspace.body.workspace?.id || "");
  if (workspace.body.workspace) {
    for (const [email, role] of [["minister@finance.go.ug", "editor"], ["ps@finance.go.ug", "viewer"]]) {
      const add = await api("POST", `/api/workspaces/${workspace.body.workspace.id}/members`, { email, role }, admin);
      note(`Workspace member ${email}`, add, add.body.workspace ? "added" : add.body.error?.message || "");
    }
  }

  const group = await api("POST", "/api/email-groups", {
    name: "Cabinet Digital Transformation Taskforce",
    description: "Principals for the National Data Centre and digital sovereignty programme",
    emails: userSpecs.map(([email]) => email),
  }, admin);
  note("Email group", group, group.body.group?.name || group.body.error?.message || "");

  const financeOrg = orgs["finance.go.ug"];
  if (financeOrg) {
    const ticket = await api("POST", `/api/organizations/${financeOrg}/support`, {
      subject: "National Data Centre migration window",
      description: "Requesting a joint change window for the Kampala-to-Jinja DR cutover and validator briefing.",
      category: "migration",
      priority: "high",
    }, admin);
    note("Support ticket", ticket, ticket.body.ticket?.id || ticket.body.error?.message || "");
  }

  const backup = await api("POST", "/api/admin/storage/backup", {}, admin);
  note("Sovereign vault backup", backup, backup.body.filename || backup.body.error?.message || "");

  const metrics = await api("GET", "/api/admin/metrics", undefined, admin);
  console.log("\nSEED SUMMARY");
  console.log(JSON.stringify({
    users: metrics.body.users_by_status,
    documents: metrics.body.total_documents,
    versions: metrics.body.total_versions,
    storage_bytes: metrics.body.total_storage_bytes,
    ai: metrics.body.ai_breakdown,
    security: metrics.body.security_summary,
    email: metrics.body.email_summary,
    organizations: metrics.body.organizations,
    open_tickets: metrics.body.open_support_tickets,
    active_misuse: metrics.body.active_misuse_incidents,
  }, null, 2));
  fs.writeFileSync(".qa/pitch-seed.json", JSON.stringify({ results, metrics: metrics.body }, null, 2));
}

main().catch((error) => {
  console.error("SEED FAILED", error);
  process.exit(1);
});
