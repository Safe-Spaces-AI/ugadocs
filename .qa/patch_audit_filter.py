import io
p='server/src/hub/ui.rs'
t=io.open(p,encoding='utf-8',newline='').read()
old='''            <div style="flex:1;min-width:160px;">
              <label for="audit-filter-search" style="margin-bottom:2px;font-size:0.78rem;">Search Text</label>'''.replace('\n','\r\n')
new='''            <div style="flex:1;min-width:150px;">
              <label for="audit-filter-actor" style="margin-bottom:2px;font-size:0.78rem;">Actor</label>
              <input id="audit-filter-actor" type="text" placeholder="email or user id" style="margin-bottom:0;padding:6px 10px;" />
            </div>
            <div style="flex:1;min-width:160px;">
              <label for="audit-filter-search" style="margin-bottom:2px;font-size:0.78rem;">Search Text</label>'''.replace('\n','\r\n')
assert old in t
t=t.replace(old,new,1)
old_js='''        const country = document.getElementById("audit-filter-country")?.value.trim() || "";
        const search = document.getElementById("audit-filter-search")?.value.trim() || "";'''.replace('\n','\r\n')
new_js='''        const country = document.getElementById("audit-filter-country")?.value.trim() || "";
        const actor = document.getElementById("audit-filter-actor")?.value.trim() || "";
        const search = document.getElementById("audit-filter-search")?.value.trim() || "";'''.replace('\n','\r\n')
assert old_js in t
t=t.replace(old_js,new_js,1)
old_qs='''        if (country) qs += "&country=" + encodeURIComponent(country);
        if (search) qs += "&search=" + encodeURIComponent(search);'''.replace('\n','\r\n')
new_qs='''        if (country) qs += "&country=" + encodeURIComponent(country);
        if (actor) qs += "&actor=" + encodeURIComponent(actor);
        if (search) qs += "&search=" + encodeURIComponent(search);'''.replace('\n','\r\n')
assert old_qs in t
t=t.replace(old_qs,new_qs,1)
old_clear='''      if (document.getElementById("audit-filter-action")) document.getElementById("audit-filter-action").value = "";'''.replace('\n','\r\n')
new_clear='''      if (document.getElementById("audit-filter-action")) document.getElementById("audit-filter-action").value = "";
      if (document.getElementById("audit-filter-actor")) document.getElementById("audit-filter-actor").value = "";'''.replace('\n','\r\n')
assert old_clear in t
t=t.replace(old_clear,new_clear,1)
io.open(p,'w',encoding='utf-8',newline='').write(t)
print('audit filter patched')
