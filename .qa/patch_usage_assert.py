import io
p = 'webapp/tests/e2e_ugadocs_suite.mjs'
t = io.open(p, encoding='utf-8', newline='').read()
anchor = '  console.log("15. Live telemetry verified:'
block = '''  const usageTelemetry = await get("/api/admin/usage/telemetry", adminToken);
  assert.ok(usageTelemetry.system?.users_by_status);
  assert.ok(Number.isInteger(usageTelemetry.live_collaboration?.active_ws_rooms));
  console.log("15b. System usage telemetry verified.");

'''
assert anchor in t
t = t.replace(anchor, block + anchor, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(t)
print('patched')
