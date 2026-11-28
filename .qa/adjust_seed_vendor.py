import io
p = '.qa/seed_pitch.mjs'
t = io.open(p, encoding='utf-8', newline='').read()

old_users = '''    ["auditor@audit.go.ug", "Auditor General", "Auditor2026!"],
  ];'''
new_users = '''    ["auditor@audit.go.ug", "Auditor General", "Auditor2026!"],
    ["vendor@external-vendor.example", "External Vendor Contractor", "Vendor2026!"],
  ];'''
assert old_users in t
t = t.replace(old_users, new_users, 1)

old_invite = '''        ["auditor@audit.go.ug", "viewer"],
      ],
    },
    {
      path: "fixtures/corpus/real-producer-rich.docx",'''
new_invite = '''        ["auditor@audit.go.ug", "viewer"],
        ["vendor@external-vendor.example", "editor"],
      ],
    },
    {
      path: "fixtures/corpus/real-producer-rich.docx",'''
assert old_invite in t
t = t.replace(old_invite, new_invite, 1)

old_security = '''    const us = await api("POST", `/api/rooms/${policy.room_id}/grant`, { client_id: "foreign-laptop" }, admin, {
      "X-Country-Code": "US",
    });
    note("Geofence block (US)", us, us.body.error?.code || "");
    const proxy = await api("POST", `/api/rooms/${policy.room_id}/grant`, { client_id: "anonymizer" }, admin, {
      "X-Is-Proxy": "1",
    });
    note("Proxy block", proxy, proxy.body.error?.code || "");'''
new_security = '''    const vendorToken = tokens["vendor@external-vendor.example"];
    const us = await api("POST", `/api/rooms/${policy.room_id}/grant`, { client_id: "foreign-laptop" }, vendorToken, {
      "X-Country-Code": "US",
    });
    note("Geofence block (US)", us, us.body.error?.code || "");
    const proxy = await api("POST", `/api/rooms/${policy.room_id}/grant`, { client_id: "anonymizer" }, vendorToken, {
      "X-Is-Proxy": "1",
    });
    note("Proxy block", proxy, proxy.body.error?.code || "");'''
assert old_security in t
t = t.replace(old_security, new_security, 1)

old_minister = '''  const minister = tokens["minister@finance.go.ug"];
  if (policy && minister) {
    const reshare = await api("POST", `/api/documents/${policy.id}/invites`, {
      email: "outsider@example.com",
      role: "viewer",
    }, minister);
    note("Restricted reshare block", reshare, reshare.body.error?.code || "");
    for (let i = 0; i < 5; i += 1) {
      await api("GET", `/api/documents/${policy.id}/download`, undefined, minister);
    }
    note("Bulk export signal", { status: 200 }, "5 downloads in one minute");
  }'''
new_minister = '''  const vendor = tokens["vendor@external-vendor.example"];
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
  }'''
assert old_minister in t
t = t.replace(old_minister, new_minister, 1)

io.open(p, 'w', encoding='utf-8', newline='').write(t)
print('seed script adjusted')
