# Institutional key operations

## Scope and release hold

The Worker reads DOCUMENT_KEYRING from a protected deployment secret. Configure a JSON object with an active property naming the current version and a keys property mapping version names to Base64 encodings of independent random 32-byte keys. Keep version names immutable. Restrict secret administration to the institution's key custodians. Never commit the value, store it in D1, pass it on a command line, log it or reuse a signing secret. Protect backup copies separately from document archives.

New R2 document bodies, named room versions and checkpoints use fresh AES-256-GCM data keys when the secret is present. A workspace requiring encryption rejects missing keys. The sealed/v1 path includes the wrapping key version, a random identifier and the original logical path. Authenticated data binds that path and workspace. The binary representation stores 40 bytes of AES-KW wrapped key, a 12-byte nonce and ciphertext with a 16-byte authentication tag.

Metadata, titles, derived previews, fields, comments, chat, the operation journal, generic file uploads and prior objects require separate handling. Do not admit protected tenants until all required data classes have equivalent coverage. This is application-level encryption. The Worker can access plaintext. It does not provide end-to-end confidentiality.

## Staging and rotation

1. Inventory object references and old keys. Verify independent backups of the database, buckets, room state and key versions. Reject rollout if restore cannot reproduce document and version hashes.
2. Stage readers with both key versions before switching the active version. Use a disposable workspace to test older objects, new writes, wrong keys, missing keys and tampering. Existing plaintext in a workspace requiring encryption will be refused. Migrate into verified new objects before enabling that policy.
3. Change active only after all readers recognize both versions. Old objects retain their original wrapping key. Key retirement needs a separate inventory and re-encryption pass including backups and outstanding recovery records. No in-place bulk migration or automatic retirement is implemented.
4. Roll back by selecting the previous active version while retaining every read key and compatible readers. Do not roll back to a plaintext-only reader after sealed writes. Pause writes if compatibility is uncertain.

## Shared recovery

Apply migration 0014 and then 0015 before starting the Worker. Use transfer_policy through the institution's controlled database administration process. An empty document_id applies to the workspace. A specific document can further restrict it. Set ai_mode to disabled, org or byok. Set storage_allowed to 0 to block external jobs. Without a row, the configured organisational endpoint and an enabled storage integration retain their existing authorization. Personal BYOK requires an explicit allow. Protected workspaces block both paths. Recheck provider configuration before enabling outbound transfers. The legacy agent refuses source-text AI extraction because it lacks the authenticated workspace context.

Shared drafts require explicit tab consent, editor permission, a session and the institutional key service. The browser keeps a non-extractable working key in memory and stores a wrapped key with each encrypted IndexedDB copy. The write key is reused for at most 24 hours. After restart the same account needs renewed editor access online to recover a copy for comparison. This is a recovery cache, not a general offline login. The 24-hour interval does not revoke plaintext already open on a device. Local-only drafts, prior browser data and version checkpoints are outside this protection.
