import io
p = 'server/src/hub/ui.rs'
t = io.open(p, encoding='utf-8', newline='').read().replace('\r\n', '\n')

repls = [
    (
        '      document.getElementById("user-edit-modal").classList.remove("hidden");',
        '      const editModal = document.getElementById("user-edit-modal");\n      editModal.classList.remove("hidden");\n      editModal.style.display = "flex";',
    ),
    (
        '      document.getElementById("user-edit-modal").classList.add("hidden");',
        '      const editModal = document.getElementById("user-edit-modal");\n      editModal.style.display = "none";\n      editModal.classList.add("hidden");',
    ),
    (
        '      document.getElementById("user-provision-modal").classList.remove("hidden");',
        '      const provisionModal = document.getElementById("user-provision-modal");\n      provisionModal.classList.remove("hidden");\n      provisionModal.style.display = "flex";',
    ),
    (
        '      document.getElementById("user-provision-modal").classList.add("hidden");',
        '      const provisionModal = document.getElementById("user-provision-modal");\n      provisionModal.style.display = "none";\n      provisionModal.classList.add("hidden");',
    ),
]
for old, new in repls:
    assert old in t, old
    t = t.replace(old, new, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(t.replace('\n', '\r\n'))
print('modal visibility patched')
