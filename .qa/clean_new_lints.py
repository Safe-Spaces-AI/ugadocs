import io

p = 'server/src/hub/store.rs'
t = io.open(p, encoding='utf-8', newline='').read()

start_marker = '    /// Recent activity audit entries matching the dashboard filters (newest first).'
end_marker = '    /// Lists all user accounts with their status and usage for administrator management.'
start = t.index(start_marker)
end = t.index(end_marker, start)

new = '''    /// Recent activity audit entries matching the dashboard filters (newest first).
    ///
    /// This mirrors `export_audit_csv`'s semantics and adds an actor filter, so the filter bar
    /// and the exported file cannot disagree about what "matching" means.
    #[must_use]
    pub fn list_audit_filtered(
        &self,
        limit: usize,
        action_filter: Option<&str>,
        country_filter: Option<&str>,
        actor_filter: Option<&str>,
        search_filter: Option<&str>,
    ) -> Vec<AccountAuditEntry> {
        let n = limit.clamp(1, 500);
        let action = action_filter.map(|a| a.trim().to_ascii_lowercase());
        let country = country_filter.map(|c| c.trim().to_ascii_lowercase());
        let actor = actor_filter.map(|a| a.trim().to_ascii_lowercase());
        let search = search_filter.map(|s| s.trim().to_ascii_lowercase());

        self.audit_log
            .iter()
            .rev()
            .filter(|entry| {
                if let Some(ref wanted) = action
                    && !wanted.is_empty()
                    && wanted != "all"
                    && !entry.action.to_ascii_lowercase().contains(wanted)
                {
                    return false;
                }
                if let Some(ref wanted) = actor
                    && !wanted.is_empty()
                    && !entry.actor_email.to_ascii_lowercase().contains(wanted)
                    && !entry.actor_id.to_ascii_lowercase().contains(wanted)
                {
                    return false;
                }
                if let Some(ref wanted) = search
                    && !wanted.is_empty()
                {
                    let matches = entry.actor_email.to_ascii_lowercase().contains(wanted)
                        || entry.action.to_ascii_lowercase().contains(wanted)
                        || entry.details.to_ascii_lowercase().contains(wanted)
                        || entry.target_id.to_ascii_lowercase().contains(wanted)
                        || entry
                            .ip_address
                            .as_deref()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .contains(wanted);
                    if !matches {
                        return false;
                    }
                }
                if let Some(ref wanted) = country
                    && !wanted.is_empty()
                    && wanted != "all"
                {
                    let ip = entry.ip_address.as_deref().unwrap_or("");
                    let origin = crate::hub::geo::lookup_country_by_ip(if ip.is_empty() {
                        "127.0.0.1"
                    } else {
                        ip
                    });
                    if !origin.eq_ignore_ascii_case(wanted) {
                        return false;
                    }
                }
                true
            })
            .take(n)
            .cloned()
            .collect()
    }

    /// All AI audit records for administrators, filterable by user, provider and outcome.
    #[must_use]
    pub fn list_ai_audit_all(
        &self,
        limit: usize,
        user_filter: Option<&str>,
        provider_filter: Option<&str>,
        status_filter: Option<&str>,
    ) -> Vec<AiAuditRecord> {
        let n = limit.clamp(1, 500);
        let user = user_filter.map(str::trim).filter(|value| !value.is_empty());
        let provider = provider_filter
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty() && value != "all");
        let status = status_filter
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty() && value != "all");
        self.ai_audit
            .iter()
            .rev()
            .filter(|entry| {
                user.is_none_or(|wanted| entry.user_id == wanted)
                    && provider
                        .as_ref()
                        .is_none_or(|wanted| entry.provider.eq_ignore_ascii_case(wanted))
                    && status
                        .as_ref()
                        .is_none_or(|wanted| entry.status.to_ascii_lowercase().contains(wanted))
            })
            .take(n)
            .cloned()
            .collect()
    }

'''.replace('\n', '\r\n')
t = t[:start] + new + t[end:]

old_update = '''        if let Some(next_status) = status {
            if !matches!(next_status, "active" | "suspended" | "quarantined") {
                return Err(StoreError::BadRequest(format!(
                    "Invalid account status `{next_status}`. Use active, suspended, or quarantined."
                )));
            }
        }'''.replace('\n', '\r\n')
new_update = '''        if let Some(next_status) = status
            && !matches!(next_status, "active" | "suspended" | "quarantined")
        {
            return Err(StoreError::BadRequest(format!(
                "Invalid account status `{next_status}`. Use active, suspended, or quarantined."
            )));
        }'''.replace('\n', '\r\n')
assert old_update in t
t = t.replace(old_update, new_update, 1)

old_name = '''        if let Some(n) = name {
            if !n.trim().is_empty() {
                user.name = n.trim().to_string();
                user.initials = derive_initials(&user.name);
            }
        }'''.replace('\n', '\r\n')
new_name = '''        if let Some(n) = name
            && !n.trim().is_empty()
        {
            user.name = n.trim().to_string();
            user.initials = derive_initials(&user.name);
        }'''.replace('\n', '\r\n')
assert old_name in t
t = t.replace(old_name, new_name, 1)

io.open(p, 'w', encoding='utf-8', newline='').write(t)

p2 = 'server/src/hub/tests.rs'
t2 = io.open(p2, encoding='utf-8', newline='').read()
t2 = t2.replace('    let (admin, _admin_session) = store\n', '    let (_admin, _admin_session) = store\n', 1)
io.open(p2, 'w', encoding='utf-8', newline='').write(t2)
print('store functions and test binding cleaned')
