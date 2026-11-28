import io
p='server/src/hub/ui.rs'
t=io.open(p,encoding='utf-8',newline='').read()
t=t.replace('<h4 class="chart-title">Storage &amp; quota top consumers</h4>\r\n          <p class="chart-sub">Top 5 accounts by bytes stored.</p>','<h4 class="chart-title">Storage &amp; quota top consumers</h4>\r\n          <p class="chart-sub">Top accounts and organizations by bytes stored; document counts in labels.</p>',1)
t=t.replace('<div id="chart-ai"></div>\r\n          <div id="ai-provider-legend" class="chart-legend"></div>','<div id="chart-ai"></div>\r\n          <div id="ai-provider-legend" class="chart-legend"></div>\r\n          <p class="chart-sub" style="margin-top:12px;">Tokens by purpose</p>\r\n          <div id="chart-ai-purpose"></div>\r\n          <div id="ai-purpose-legend" class="chart-legend"></div>',1)
io.open(p,'w',encoding='utf-8',newline='').write(t)
print('html patched')
