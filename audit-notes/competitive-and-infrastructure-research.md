# Competitive & Infrastructure Research — Data-Sovereign Document Platform for Uganda

**Prepared:** 16 November 2026
**Scope:** (1) competitor state of the art, (2) what self-hosted document stacks actually require, (3) Uganda infrastructure reality + cost model, (4) self-hosted AI options incl. Ugandan-language coverage, (5) adoption dynamics in East Africa.
**Method:** desk research against vendor primary sources, government/regulator pages, and model cards. No product was installed or benchmarked for this note; performance figures marked *est.* are first-principles estimates, not measurements.
**Confidence legend:** ✅ verified against a primary source read during this run · ◐ verified against a secondary source · ○ estimate or inference · ⚠ unverified / could not confirm.

**Read this first — the two things most likely to be wrong in a plan built on this market:**
1. **"1 TB for 10,000 users" is 100 MB per user** — roughly 200–1,000 documents. A real institutional deployment is 1–5 GB/user (10–50 TB). Any cost model built on 1 TB understates storage by 10–50×, but *overstates* the relative importance of storage: bandwidth, egress and staff dominate.
2. **The single biggest commercial opening is dated, not technical:** Microsoft retires the free Office 365 A1 education tier on **1 January 2028** and removes the 100 TB base storage allocation at the same renewal. That is the first time in a decade the free-tier anchor for African universities is being pulled. ([Microsoft Learn, 5 Nov 2026](https://learn.microsoft.com/en-us/training/educator-center/instructor-materials/microsoft-365-education-portfolio))

---

## 1. Competitors

### 1.1 Comparison matrix (state as of Nov 2026)

| Product | Real-time model | DOCX fidelity reputation | Offline | Self-host & licence | E2EE | AI + privacy stance | Admin / institutional | Price (published) | Known weaknesses |
|---|---|---|---|---|---|---|---|---|---|
| **Google Docs** | Proprietary OT/CRDT sync; canvas rendering since 2021 | Moderate. Imports/exports DOCX; complex layout, fields, section breaks drift | Yes (offline Chrome/PWA, limited) | **No** | No (provider-side encryption only) | Gemini embedded in Docs/Drive; Google states customer data not used to train models on paid/edu tiers | Strong (Admin console, Vault, DLP, data regions) | Education Fundamentals **$0**, 100 TB pooled; paid Business tiers; page is currency-localised (observed SGD 9.40/18.80/29.40 per user-month) | Cloud-only; US/EU jurisdiction; DOCX round-trip loss; no on-prem |
| **Microsoft Word online / M365** | WOPI + Office Online co-authoring (server-side) | **Best-in-class** — same layout engine family as desktop Word, though online ≠ desktop pixel-identical | Desktop yes; web limited | Web app: **no** (Office Online Server discontinued for new deployments; WOPI partner programme for storage vendors) | No | Copilot; enterprise data-protection commitments | Strongest (Purview, Intune, Entra, eDiscovery) | Education A1 free **retiring 1 Jan 2028**; A3/A5 faculty ≈ $5.80 / $10.80 per user-month (◐ partner source) | Licence cost/complexity; cloud dependency; A1 withdrawal 2028 |
| **LibreOffice (desktop)** | None (no built-in co-editing) | Good but not Word-identical; best free filter set | Yes, fully | Yes, MPL-2.0 | Only via OS disk encryption | None built in | Weak (no central admin) | Free | No collaboration; layout drift vs Word |
| **ONLYOFFICE Docs** | Own co-editing service (OT-style), per-document session | Good; consistently rated closest OSS approximation to MS layout | Desktop editors yes; web needs server | **Yes, AGPLv3** — with a Section 7 additional term **forbidding removal of the ONLYOFFICE logo**; commercial licence to white-label | No | AI plugin ecosystem; cloud AI optional | Admin panel, multi-tenancy, clustering (paid tiers) | **Community Edition: 20 concurrent connections**; Home $149/server/yr (10 users); Enterprise **from $33/connection/yr, min. 50 connections** | AGPL + branding clause blocks OEM embedding; 20-connection CE cap; per-connection pricing scales badly |
| **Collabora Online (CODE)** | LibreOffice core in a server process per document, WOPI | Very good; inherits ~40 years of LibreOffice filters; vendor claims the browser view *is* the desktop engine | No — **requires uninterrupted connection** (vendor FAQ) | **Yes**; free **CODE** rolling dev edition (explicitly *not* for production); paid LTS subscription | No | None native; AI via partners | Controller for Kubernetes, SSO via host app | **€20.80 / $23.18 / £18.30 per user per year** (≤99 users); 100+ custom; education/NGO special pricing | Per-document process memory; no offline; fidelity ≠ Word |
| **Nextcloud Office** | Wrapper: bundles Collabora Online (richdocuments) or ONLYOFFICE connector | Inherits the engine chosen | Files sync offline; editing needs server | Yes (AGPL, PHP) | Nextcloud has E2EE, **but server-side rendering engines cannot operate on E2EE files** — E2EE and online Office editing are mutually exclusive in practice ○ | None native | Strong (files, sharing, SSO, quotas, audit) | Free; you still pay Collabora/ONLYOFFICE for editing at scale | Two-vendor stack; E2EE/editing conflict; heavy ops |
| **CryptPad** | **ChainPad** CRDT, all crypto and rendering client-side | **Weak for DOCX**: native editors are its own formats; OOXML import/export delegates to an **optional OnlyOffice server** (defeats E2EE for that path) | Partial (browser cache) | Yes, AGPL; managed/on-prem enterprise plans | **Yes — zero-knowledge, server sees ciphertext** | No cloud AI (would break the model) | Admin panel, SSO, quotas | Enterprise tiers by user count (50→1,000 users, 100 GB→1 TB); **50% education/nonprofit discount**; list prices not published | Fidelity ceiling; conversion path breaks the privacy promise |
| **Zoho Writer** | Proprietary; Writer + WorkDrive | Good for business docs; weaker on complex Word layout | Mobile/desktop apps, limited | **No self-host** (SaaS; "Office Integrator" is an API) | No | Zia AI bundled; data resident in Zoho cloud | Good SMB admin | SaaS per-user, low cost | No sovereign option at all; India/US data residency |
| **Etherpad** | OT (server-authoritative), plain text only | N/A (no DOCX) | No | Yes, Apache-2.0 | No | None | Minimal | Free | Not a word processor; no formatting fidelity |

### 1.2 Google Docs
Google migrated Docs from HTML/DOM rendering to **canvas-based rendering** starting May 2021 "to improve performance and improve consistency in how content appears across different platforms." ([Google Workspace Updates, 11 May 2021](https://workspaceupdates.googleblog.com/2021/05/Google-Docs-Canvas-Based-Rendering-Update.html)) This matters competitively: Google accepted that DOM-based text layout could not deliver consistent pagination — the same conclusion any serious DOCX engine reaches. It also means Docs is *not* a DOCX layout engine; it is its own layout model with an import/export filter.

Education is the wedge: **Google Workspace for Education Fundamentals is "no cost for qualifying institutions"** and includes Docs, Drive, Classroom, Meet, 100 TB pooled storage, and Gemini in Classroom. ([edu.google.com edition comparison](https://edu.google.com/intl/ALL_us/workspace-for-education/editions/compare-editions/)) The same page lists data-region controls ("Limit data to the United States or Europe") in the admin feature table, though the fetched page did not make clear which edition includes them. ⚠

### 1.3 Microsoft 365 / Word online
Microsoft's own Education portfolio page (5 Nov 2026) is the most consequential document in this whole brief:
- **Office 365 A1 reaches end of sale 1 May 2027 and is retired 1 January 2028.**
- The **Student Use Benefit** programme retires 1 January 2028.
- From the first renewal on/after **1 January 2028**, "the current **100 TB base allocation will be removed**"; storage becomes a per-licence contribution pool (MA2: 4 GB/student, 50 GB/faculty; MA3: 8/75; MA5 & MA7: 12/150).
- A new **MA0** no-cost student tier appears, but it requires "full paid faculty coverage on MA2 or higher" and **excludes Exchange Online, SharePoint and Teams**.
([Microsoft Learn](https://learn.microsoft.com/en-us/training/educator-center/instructor-materials/microsoft-365-education-portfolio))

Read that carefully: the free tier that anchors Microsoft in African universities is being replaced by a conditional, storage-thinner, email-less tier. Institutions that have 50–100 TB of accumulated staff/student storage will face a real bill or a migration between now and 2028. That is the commercial window.

Faculty pricing (◐ secondary): A3 $5.80, A5 $10.80 per user-month annual term. ([o365hq, Oct 2026](https://o365hq.com/blog/microsoft-365-education-licensing-a1-a3-a5-faculty-vs-student-and-the-student-use-benefit)) Microsoft does not publish A3/A5 list prices on an open page; treat as indicative.

### 1.4 ONLYOFFICE Docs — the licence trap
ONLYOFFICE is the most common "self-hosted Word" answer, and its licensing is the reason it cannot be the substrate of a sovereign product without a commercial deal:
- Docs Community is **AGPLv3**. Their FAQ states that any application/website incorporating the code "must also be released under the GNU AGPL v.3" and, citing **AGPL Section 7**, that **you may not remove the ONLYOFFICE logo** or replace it with your own. ([onlyoffice.com/license-faq](https://www.onlyoffice.com/license-faq))
- **Community Edition is capped at 20 simultaneous connections.** Enterprise "can support any number of concurrent connections (only 20 for Community Edition)". ([ONLYOFFICE Help Center, Enterprise FAQ](https://helpcenter.onlyoffice.com/docs/installation/enterprise/faq))
- Pricing: Home **$149/server/year** (10 users); Enterprise **from $33 per connection per year, minimum 50 connections**; Developer from 250 connections. White-label is *not* available on Enterprise — only Developer, as a paid add-on. ([onlyoffice.com/pricing](https://www.onlyoffice.com/pricing.aspx))
- Baseline server: single core 2 GHz, 2 GB RAM minimum (4 GB+ recommended), 40 GB disk. ([Help Center, Linux sys-reqs](https://helpcenter.onlyoffice.com/docs/installation/community/linux/sys-reqs))

Implication: at 10,000 users you are either paying ONLYOFFICE ≈ **$330k/year at list** (10k × $33) or shipping an AGPL derivative with their logo on it. Neither is a sovereign-product story.

### 1.5 Collabora Online — the cheapest credible engine, with the same ceiling
- **€20.80 / $23.18 / £18.30 per user per year** for ≤99 users; 100+ = custom volume; "special pricing" for education and NGOs; multi-year discounts on request. ([collaboraonline.com/subscriptions](https://www.collaboraonline.com/subscriptions))
- **CODE is free but explicitly a rolling development release**: "we don't recommend CODE for business or production environments… like Fedora rather than RHEL." ([collaboraonline.com/faqs](https://www.collaboraonline.com/faqs))
- Sizing rule from the same FAQ: **10 users per CPU thread, 50 MB RAM per user, +1 GB for the system, ~100 kbit/s per user**. → 10,000 users ≈ **1,000 CPU threads and ~500 GB RAM** before headroom. That is roughly 8–16 large servers, and it is the number that kills "cheap self-hosting" narratives.
- Same FAQ: **"Our design requires an uninterrupted network connection"** — no offline mode by architecture.
- Licence: the engine is developed on Collabora's Gerrit; the GitHub repo is now issue-tracking/release-artifacts only. ([github.com/CollaboraOnline/online](https://github.com/CollaboraOnline/online)) The source licence is MPL-2.0 ⚠ *(not re-read in this run — check `LICENSE` before relying on it)*; the commercial product is a per-user subscription, and the mobile/desktop apps are separate commercial products.

### 1.6 Nextcloud Office & CryptPad — the E2EE boundary
Nextcloud's own E2EE and server-side Office editing are architecturally incompatible: a server process must see plaintext to lay out a page. Nextcloud Office therefore works only on unencrypted (server-side-encrypted) storage. ○ *Inference from architecture, not a quoted vendor statement.*

CryptPad is the only product here that takes E2EE seriously, and it pays for it: native editors are its own (ChainPad CRDT, all crypto in the browser), and **OOXML import/export requires an optional OnlyOffice server**, which by definition sees plaintext for that path. Its admin guide lists "OnlyOffice (optional)" as an install dependency and its FAQ has a dedicated entry "What is the relationship between CryptPad and OnlyOffice?" ([docs.cryptpad.org](https://docs.cryptpad.org/en/user_guide/index.html)) Pricing is banded by user count — Mini 50 users/100 GB up to Large 1,000 users/1 TB — with **50% off for education and nonprofits**. ([cryptpad.org/pricing](https://cryptpad.org/pricing/))

**Design lesson for opendoc:** E2EE and DOCX fidelity pull in opposite directions. Pick the trust model explicitly: (a) server-side tenant isolation + at-rest encryption + jurisdictional hosting ("sovereign, not zero-knowledge"), or (b) zero-knowledge with a reduced-fidelity editor. Marketing both is how competitors get caught.

### 1.7 Zoho Writer, Etherpad, LibreOffice
- **Zoho**: no self-host path at all; the "Office Integrator" is an embedding API, not a deployment. For a sovereignty pitch this is disqualifying, and it is worth naming in sales material.
- **Etherpad**: Apache-2.0, plain-text OT — useful as a *pattern reference* for server-authoritative OT, not as a document engine.
- **LibreOffice desktop**: MPL-2.0, fully offline, the best free DOCX filter set, zero collaboration. It is the fallback every ministry actually uses when the network dies — which is the offline requirement opendoc must beat, not match.

### 1.8 What the matrix says
1. **Nobody sells "DOCX fidelity + self-host + no per-seat tax".** ONLYOFFICE and Collabora are the only credible engines, and both charge per user/connection with licences that obstruct white-labelling (ONLYOFFICE explicitly; Collabora commercially).
2. **Fidelity is a Word-engine problem, not a web-editor problem.** Google re-architected to canvas rather than solve it; Collabora ships LibreOffice; Microsoft ships Office.
3. **Free tiers, not features, decide African institutional adoption** — and Microsoft's is being withdrawn on a published timetable.
4. **E2EE is a niche, not a wedge**, in document editing, because conversion/rendering needs plaintext.

---

## 2. What a self-hosted document stack actually requires

### 2.1 The irreducible components
Every credible deployment in this market is the same five pieces:

1. **Storage/host app** (Nextcloud, SharePoint, own app) — owns files, ACLs, identity.
2. **WOPI endpoint on the host** — `CheckFileInfo`, `GetFile`, `PutFile`, `Lock`/`Unlock`/`UnlockAndRelock`, `PutRelativeFile`, `RenameFile`, plus **WOPI discovery** XML and access-token/lock semantics. This is Microsoft's protocol and it is the de-facto integration contract for *both* Collabora and ONLYOFFICE. ([Microsoft Learn — WOPI](https://learn.microsoft.com/en-us/microsoft-365/cloud-storage-partner-program/online/))
3. **Editor/conversion service** — the thing that actually parses OOXML and lays out pages. This is where LibreOffice (Collabora) or ONLYOFFICE's own core sits.
4. **Persistence of sessions** — document locks, presence, per-document process or worker, crash recovery.
5. **Reverse proxy + TLS + JWT/token minting** between host and editor.

Note what WOPI *is not*: it is a file-access protocol, not a collaboration protocol. Real-time sync is entirely inside the editor service. Any claim that "WOPI gives you collaboration" is wrong.

### 2.2 What this costs in operations
- **Collabora at 10k users** (vendor's own sizing): 1,000 CPU threads, ~500 GB RAM, ~1 Gbit/s aggregate, plus a Kubernetes controller for multi-node. This is a serious platform team's workload.
- **ONLYOFFICE**: lighter baseline (2 cores/2 GB per node) but a 20-connection cap on the free edition and per-connection pricing above it.
- **Both** need: SSO integration, font packages (a frequent silent cause of "the document looks different" tickets), LibreOffice/ONLYOFFICE font-metric quirks, and per-document process supervision.
- **Neither** gives you deterministic output across native, web and headless. Collabora gets close because the browser is a thin client over the real engine; ONLYOFFICE has separate native and web rendering paths; Word online and Word desktop visibly differ.

### 2.3 Where a from-scratch Rust engine can plausibly win
These are structural, not incremental:

| Dimension | Incumbent reality | Rust-engine opportunity | Confidence |
|---|---|---|---|
| Per-document memory | Collabora: 50 MB/user + 1 GB system ([FAQ](https://www.collaboraonline.com/faqs)); LibreOffice process per doc | In-process layout with arena allocation: 5–20 MB/document ○ | ○ |
| Cold start | LibreOffice first-load seconds; ONLYOFFICE converter round-trip per open | Parse→layout in tens of ms for typical 5–50 page docs ○ | ○ |
| Dependency surface | LibreOffice/UNO, Node/Java layers, font config, glibc quirks | Single static binary, no JVM/UNO/Node; deployable on ARM64 | ✅ for opendoc's own shape (`crates/` is Rust-only per workspace); ○ for competitors' internals |
| Determinism | Three rendering paths → different pagination | One layout+render path used by native, WASM and headless → identical PDF | ○ (architecturally possible; not yet demonstrated in repo audit) |
| Offline | Collabora: impossible by design; Google: degraded | Native/WASM engine can be the *same* engine offline | ○ |
| Cost floor | Per-user/connection licence forever | Zero marginal licence cost; support/subscription instead | ✅ structurally |

The strongest single argument is **not** "faster" — it is **"one engine, one pagination, offline-capable, no per-seat tax"**. Speed is a nice second.

### 2.4 Where it will lose, and for how long
- **DOCX bug-for-bug compatibility.** Word's layout is defined by a 30-year accretion of undocumented behaviour: field update semantics, content controls, tracked-change accept/reject merge rules, table autofit, East Asian typography, embedded OLE, SmartArt/chart fallbacks, font-metric tables and justification. LibreOffice has ~40 years of filter work and still produces visible drift (Collabora's own FAQ leans on that heritage as its moat). A new engine will be *better* on documents it targets and *visibly wrong* on the long tail — and government document workflows live in the long tail (templates, forms, letterheads).
- **Fonts.** Without the exact metric-compatible fonts installed, pagination diverges. This is an operational problem (licensing of Calibri/Cambria), not just an engineering one.
- **Collaboration semantics at scale.** OT/CRDT + presence + undo + offline reconciliation + comment anchoring is years of tuning; "we have a CRDT" is 20% of it.
- **Ecosystem gravity.** WOPI clients, macros, add-ins, print drivers, e-signature flows.

**Strategic read:** do not compete on "opens every Word file perfectly". Compete on **"opens the documents our customers actually use, deterministically, offline, on infrastructure they own, at zero per-seat cost"** — and instrument fidelity (a corpus + diff harness) from day one so the long tail is measured, not discovered by a ministry.

---

## 3. Uganda infrastructure reality

### 3.1 NITA-U National Data Centre (Kampala) and Jinja DR
From NITA-U's own service page ([nita.go.ug](https://www.nita.go.ug/services/technical-services/nita-u-national-data-centre)):
- Services: **IaaS, PaaS, SaaS** (explicitly including "email, collaboration tools, ERP"), **Backup-as-a-Service**, **Disaster Recovery**.
- Power: **dual diesel generators + 150 kVA modular UPS**, **N+1**, "at least **72-hour** power outage protection".
- Cooling: precision air conditioning. Connectivity: multiple providers — SEACOM, MTN, Airtel, Blue Crane, Liquid, UTCL, Roke, Telkom, **RENU**, Tangerine.
- **99.98% SLA.**
- ⚠ **Certification is stated vaguely**: "On track for Q4 2024 and Q4 2025 certifications". The page does **not** claim Tier III. NITA-U's own social post says the NDC and DR site "have been upgraded to Tier 3" ([Facebook, NITA-U](https://www.facebook.com/NITA.Uganda/posts/3151579028241222)), and a third-party facility database dates the Jinja Tier 3 site to Q3 2019 ([dcbyte](https://www.dcbyte.com/facility/jinja-data-centre)). **Treat "Tier III certified" as unconfirmed**; ask for the Uptime Institute certificate (or equivalent) in procurement.
- **Pricing is not published.** No public price list for IaaS/PaaS/BaaS. This is a real barrier to modelling and a real opportunity (a published price list would win trust).

### 3.2 Raxio UG1, Namanve
Vendor specs ([raxiogroup.com/data-centres/uganda](https://www.raxiogroup.com/data-centres/uganda)):
- **Uptime Institute Tier III certified**; Uganda's first, opened 2021.
- **400 racks**, **1,000 m²** white space, **1.5 MW IT power**; 54U 600×1200 racks; 5.6 m slab-to-slab; 15 kN/m² floor loading.
- **2N** from MV transformer → generator → UPS → busbar → rack PDU; on-site fuel for **48 h at full capacity** with 24×7×365 refuelling; 7 min UPS autonomy.
- 2 MW cooling, indirect adiabatic, N+1 minimum.
- **Carrier- and cloud-neutral, 15 connectivity providers** terminating fibre (BCS, CSquared, Liquid, Simbanet/Wananachi, Roke, Seacom, NITA-U, GVA, BCC, Airtel, UETCL, DataNet and others); 2 meet-me rooms, 2 diverse fibre entry points; "plug-and-play… cloud, carrier, and IXP connections".
- 15 km from Kampala CBD, on the Kampala–Jinja highway.
- **No public pricing** (colocation is quoted). ○ Expect a small footprint (quarter/half rack) in the low thousands of USD per month including power; get a quote.

Third-party confirmation of scale: 1,000 m², up to 250–400 racks, 1.5 MW ([DCD, Mar 2026](https://www.datacenterdynamics.com/en/news/equity-bank-uganda-migrates-data-center-operations-to-raxio-data-center-in-namanve-uganda)).

**Verdict:** Raxio UG1 is a genuinely credible Tier III facility by spec. It is the realistic colocation target for a sovereign deployment, and it is carrier-neutral enough to avoid single-carrier lock-in.

### 3.3 UIXP (Uganda Internet Exchange Point)
From the Internet Society Pulse IXP tracker, **November 2026** ([pulse.internetsociety.org](https://pulse.internetsociety.org/en/ixp-tracker/country/UG)):
- **1 active IXP, 29 members.**
- **80%** of Uganda's 55 active networks are IXP members or customers of members (Africa average 68%, East Africa 60%).
- **42%** of the 1,000 most-visited sites in Uganda are reachable via an in-country server or cache.
- **Internet Resilience Score 54/100**; market competition rated **"Poor"**; international connections **"Very Good"**.
- IXPs present in only **1 of 4** population centres over 300,000.

UIXP advertises "Free 100 Mbps ports" ([uixp.co.ug](https://www.uixp.co.ug/)) — a real cost lever for a domestic service: serving editors and document traffic over peering instead of transit.

**Reading:** Uganda's international capacity is good and its *domestic* interconnection is thin with poor retail competition. That combination is exactly why locally hosted document editing can feel faster than US-hosted SaaS — and why a local deployment must peer at UIXP rather than buy transit for local traffic.

### 3.4 Bandwidth cost — the structural gap
Cable.co.uk's fixed-broadband price study (data collected Sep–Nov 2023, published 2024, 223 countries) ([table via ISPreview](https://www.ispreview.co.uk/index.php/2024/05/study-uk-falls-to-rank-96th-cheapest-in-the-world-for-broadband.html)):

| Country | Rank (cheapest) | Avg monthly package | **USD per Mbps/month** |
|---|---|---|---|
| Uganda | 131 | **$52.59** | **$2.81** |
| Kenya | 125 | $47.73 | $1.54 |
| Rwanda | 111 | $43.22 | $0.36 |
| Tanzania | 113 | $43.44 | $1.00 |
| South Africa | 127 | $48.24 | $0.50 |
| United States | 155 | $65.00 | $0.08 |
| United Kingdom | 96 | $38.79 | $0.36 |
| **World average** | — | **$55.89** | — |

The headline is not the monthly price (Uganda is close to the world average) — it is **USD 2.81 per Mbps, ~35× the US and ~8× Kenya**. Ugandan institutions buy *committed capacity*, not gigabytes, so **"self-hosting saves bandwidth" is false unless you peer locally**. Conversely, every gigabyte of egress you avoid is worth far more in Kampala than in Cape Town or Frankfurt.

Also relevant: Uganda added a **12% excise levy on internet data** from 1 July 2021, replacing the OTT tax ([CIPESA, Jul 2021](https://cipesa.org/2021/07/uganda-abandons-social-media-tax-but-slaps-new-levy-on-internet-data)). Data is a taxed input; a document format that is 10× smaller on the wire is a tax saving, not just a UX win. *(This is a legitimate product argument nobody in this market makes.)*

### 3.5 Power
ERA's approved **Q1 2026** end-user tariffs for UEDCL ([era.go.ug, 2 Jan 2026](https://www.era.go.ug/era-sets-2026-base-electricity-end-user-tariffs-maintains-stability-for-first-quarter)):

| Category | UGX/kWh | ≈ USD/kWh @ 3,624.91 |
|---|---|---|
| Domestic | 756.2 | $0.209 |
| Commercial | 546.4 | $0.151 |
| Medium industrial (manufacturing) | 355.1 | $0.098 |
| **Large industrial (manufacturing)** | **300.4** | **$0.083** |
| Extra-large industrial / extra-large service | 203.6 | $0.056 |
| Public amenities (hospitals, street lighting) | 360.0 | $0.099 |

(ERA states the tariff basis uses UGX 3,624.91/USD — a useful official FX reference for any model.)

Notes:
- **Umeme's concession ended and distribution moved to UEDCL** — the Q1 2026 schedule is issued to UEDCL, and tariffs were held flat vs Q4 2025. ✅ (same source)
- Data-centre-grade power in Uganda is therefore **cheap by regional standards (~$0.08–0.10/kWh) but unreliable**; every serious facility carries 48–72 h of fuel (Raxio 48 h; NITA-U 72 h). ○ Budget generator maintenance + fuel at ~15–25% of energy cost for a small deployment.
- Solar is attractive for *cooling/office* load but not for a 24×7 rack without batteries; treat as a resilience add-on, not a power source. ⚠ (no current Ugandan capex figures verified in this run)

### 3.6 Institutional connectivity (what users actually have)
- **Universities** sit on **RENU** (Research and Education Network for Uganda), which NITA-U lists as a connectivity partner at the NDC. RENU provides dedicated capacity to member institutions — typically far better than consumer broadband on campus, and frequently congested in halls of residence. ⚠ *(no current RENU capacity/price figures verified; ask RENU directly — this is the single most useful unknown for a university pilot.)*
- **Government** MDAs are steered onto NITA-U's **NBI** (National Data Transmission Backbone Infrastructure) for bandwidth, and NITA-U explicitly uses the N7 approval to push shared services "like the NBI… to lower costs and avoid duplication" ([NITA-U N7 page](https://www.nita.go.ug/services/e-government-services/n7-approval)).
- **Everyone else** is on mobile data. Uganda had ~21.4 M active internet subscriptions by Dec 2020 against a ~45 M population ([CIPESA](https://cipesa.org/2021/07/uganda-abandons-social-media-tax-but-slaps-new-levy-on-internet-data)); 1 GB cost up to **8.07% of average monthly income** vs 3.1% for Sub-Saharan Africa (2020 A4AI Affordability Report, cited in the same article). **Design for 2G/3G-grade links and metered data, not for fibre.**

### 3.7 Cost model: 1 TB + 10,000 active users

**Baseline assumptions** (state them in any pitch): 10,000 *active* users; ~5% concurrent editors (~500); 1 TB stored = **100 MB/user**, i.e. an unusually light document corpus (≈200–1,000 docs/user-share). Treat as a floor, then scale.

**A. AWS af-south-1 (Cape Town) / EU** — list prices, ○ monthly estimate

| Line item | Basis | 1 TB | 20 TB |
|---|---|---|---|
| Object storage | $0.023/GB-mo (us-east-1 list; ◐ [Upstash, Oct 2026](https://upstash.com/blog/aws-s3-pricing-explained-2026)) — af-south-1 typically carries a premium ○ | $24 (≈$26–30 af-south-1) | $471 (≈$520) |
| Compute | 3 × m7i.xlarge (4 vCPU/16 GB) @ ~$0.20/hr ◐ (≈$0.1008/hr for large → $0.2016 for xlarge, [ActivePieces, Nov 2026](https://www.activepieces.com/blog/aws-ec2-pricing-explained-a-2026-guide-to-costs)) | $442 | $442 |
| Egress | $0.09/GB after 100 GB free ◐ | 1 TB → $83 | 5 TB → $441 |
| NAT gateways | 2 × $0.045/hr | $66 | $66 |
| Load balancer + misc | — | ~$40 | ~$40 |
| **Total** | | **≈ $650–700** | **≈ $1,500–1,600** |

**B. Kampala colocation (Raxio UG1 or NITA-U NDC)** — ○ estimate, no published prices

| Line item | Basis | 1 TB | 20 TB |
|---|---|---|---|
| Colo footprint | ¼ rack, quoted; ○ $400–700 | $400–700 | $400–700 |
| Power | 3 kW × 730 h × $0.09/kWh (cited tariff) | $197 | $260 (4 kW) |
| Domestic bandwidth | 100 Mbps committed ○ $400–1,200; UIXP peering free 100 Mbps ports | $400–1,200 | $400–1,200 |
| Hardware amortised | 3 app nodes + Ceph cluster, ~$18k/4 yr (1 TB) → ~$34k (20 TB) | ~$375 | ~$700 |
| Ops staff | 0.5 FTE ○ $800–1,500 | $800–1,500 | $800–1,500 |
| **Total** | | **≈ $2,200–3,900** | **≈ $2,600–4,300** |

**C. What the numbers actually say**
1. **At 1 TB, cloud is 3–5× cheaper than sovereign colocation** — and it is not close. The sovereignty premium at this scale is real money, mostly staff and committed bandwidth, not hardware.
2. **Storage is never the driver.** Even at 20 TB, S3 is <$500/month. The drivers are **egress**, **committed bandwidth**, **ops staff**, and **GPU** if AI is included.
3. **The crossover is around 15–40 TB** *if* egress is heavy; and **immediately** if the workload is egress-dominated (e.g., every edit round-trips large DOCX files to users on metered links).
4. **GPU changes the maths completely.** One L40S-class server (~$10–15k capex ○, ~600 W) is ~$1,400/month if rented by the hour in cloud; at steady-state utilisation, on-prem wins within a year. This, not the document engine, is the real reason to host locally.
5. **The honest pitch is not "cheaper".** It is "same order of cost, but the data, the keys, the audit trail and the AI inference are inside Uganda, and it keeps working when the international link doesn't."

---

## 4. Self-hosted AI

### 4.1 Models worth deploying (Nov 2026)

| Role | Candidate(s) | Size | Licence | Notes |
|---|---|---|---|---|
| General LLM | **Qwen3** (4B/8B/14B/32B dense; 30B-A3B MoE) | 4–32B | Apache-2.0 (per Qwen repo; ⚠ verify `LICENSE` per size) | 100+ languages claimed; 32k native ctx, 131k with YaRN; thinking/non-thinking switch ([model card](https://huggingface.co/Qwen/Qwen3-8B)) |
| General LLM | **Llama 3.3 70B** | 70B | **Llama 3.3 Community Licence** — 700 M MAU cap, "Built with Llama" attribution, AUP ([licence text](https://huggingface.co/meta-llama/Llama-3.3-70B-Instruct)) | "Supported languages: English, German, French, Italian, Portuguese, Hindi, Spanish, Thai" — **no African language is supported**; needs ≥1× A100/H100 80 GB at 4-bit |
| Small/fast drafting | Qwen3-4B, Gemma 3 4B/12B, Mistral Small 3.x | 4–12B | Gemma: Gemma Terms (non-OSI) ⚠; Mistral: Apache-2.0 ⚠ | 8B 4-bit is the sweet spot for CPU/consumer-GPU drafting |
| Embeddings | **BGE-M3** | 568 M ○ | MIT ⚠ | **100+ languages, 8192 tokens**, dense+sparse+ColBERT in one model ([model card](https://huggingface.co/BAAI/bge-m3)) |
| Embeddings | nomic-embed-text-v1.5 | 137 M | Apache-2.0 ⚠ | 8192 ctx, English-centric |
| Reranker | bge-reranker-v2-m3 | ~568 M | Apache-2.0 ⚠ | Cross-encoder; +5–15 pts nDCG over dense-only ○ |
| ASR | **Whisper** tiny→large-v3-turbo | 39 M–1.55 B | MIT (per repo) ⚠ | **99 language tokens, no Luganda/Runyankole/Acholi/Ateso/Lugbara/Lusoga** ([tokenizer.py](https://raw.githubusercontent.com/openai/whisper/main/whisper/tokenizer.py)); "strong ASR results in ~10 languages" ([card](https://huggingface.co/openai/whisper-large-v3-turbo)) |
| ASR (Ugandan) | Sunbird AI SALT / Luganda ASR | ⚠ | ⚠ | Exists as a Ugandan effort; see 4.5 |
| TTS | **Piper** | 20–60 MB/voice ○ | MIT (per [repo](https://github.com/rhasspy/piper)) | VITS, real-time on Raspberry Pi 4 class CPU |
| MT | **NLLB-200** distilled 600M / 1.3B / 3.3B | 0.6–3.3 B | **CC-BY-NC** — *"a research model and is not released for production deployment… not intended for document translation"* ([card](https://huggingface.co/facebook/nllb-200-distilled-600M)) | **Legally unusable in a commercial product** |
| MT (Ugandan) | **Sunbird `translate-nllb-1.3b-salt`** | 1.3 B | ⚠ check | eng↔Acholi/Lugbara/Luganda/Runyankole/Ateso, NLLB-1.3B fine-tune ([Sunbird SALT docs](https://salt.sunbird.ai/tutorials/08-translation-models)) |
| MT (generic) | OPUS-MT (Helsinki-NLP) | 70–300 M/pair | CC-BY-4.0 ⚠ | Hundreds of pairs; no Ugandan languages except via community models |
| OCR | Tesseract 5 | — | Apache-2.0 ⚠ | English/Latin decent; poor on scans and handwriting |
| OCR | PaddleOCR / docTR | — | Apache-2.0 ⚠ | Better on photos/skew; still weak on handwritten Ugandan forms |
| Doc understanding | Layout models (LayoutLMv3-class), VLM (Qwen2.5-VL class) | 0.3–8 B | ⚠ varies | Practical use: table/field extraction from scanned forms |

### 4.2 Inference servers

| Server | Licence ⚠ | Best for | Reality |
|---|---|---|---|
| **llama.cpp / llama-server** | MIT | CPU-only, Apple silicon, single binary, GGUF | The only sane default for a Uganda deployment with no GPU |
| **Ollama** | MIT | Developer laptops, easy model pull | Thin wrapper over llama.cpp; fine for pilots, not for multi-tenant serving |
| **vLLM** | Apache-2.0 | GPU throughput, continuous batching, OpenAI-compatible | Needs NVIDIA GPU; the right answer once you have an L40S/A100 |
| **LocalAI** | MIT | OpenAI-compatible façade over multiple backends | Useful for parity with cloud APIs |

### 4.3 Hardware sizing — first-principles, not benchmarks

Decode is **memory-bandwidth bound**: tokens/sec ≈ effective_bandwidth ÷ bytes_per_weight.

| Model | Quant | Weight bytes | DDR4 dual-channel (~25 GB/s eff.) | Consumer GPU (RTX 4060 Ti/4070, ~288–504 GB/s) | L40S (864 GB/s) | A100 80 GB (2 TB/s) |
|---|---|---|---|---|---|---|
| 4B | Q4_K_M | ~2.5 GB | 8–10 tok/s ○ | 60–120 tok/s ○ | 150–250 ○ | 300+ ○ |
| 8B | Q4_K_M | ~4.7 GB | 4–6 tok/s ○ | 35–70 tok/s ○ | 90–150 ○ | 180–250 ○ |
| 14B | Q4_K_M | ~8.5 GB | 2–3 tok/s ○ | 20–40 tok/s ○ | 60–100 ○ | 120–180 ○ |
| 32B | Q4_K_M | ~19 GB | <1 tok/s ○ (unusable) | needs 24 GB card, 8–15 tok/s ○ | 30–50 ○ | 60–90 ○ |
| 70B | Q4_K_M | ~40 GB | no | no (needs 2×24 GB) | 12–20 ○ | 25–40 ○ |

Prefill (prompt processing) is compute-bound: expect **30–120 tok/s on 16 CPU cores** for an 8B-Q4, **1,000–3,000 tok/s** on an L40S. ○

**Practical recommendations:**
- **Drafting assistant at institutional scale, CPU-only:** Qwen3-4B or 8B Q4_K_M on a 32-core/128 GB node; ~5 tok/s feels slow but is usable for "rewrite this paragraph" (200 tokens ≈ 40 s). Budget **1 node per ~15–25 concurrent AI users** ○.
- **One GPU changes everything:** a single L40S (48 GB) serves 8B at 100+ tok/s and hosts embeddings + reranker + Whisper-turbo + Piper on the same card. This is the single highest-leverage hardware purchase for an AI-enabled sovereign stack. ○
- **Embeddings:** BGE-M3 on CPU ≈ 20–60 short chunks/s per 16 cores ○; a 1 M-chunk corpus indexes in ~5–14 hours, incrementally thereafter. GPU: 500–2,000 chunks/s.
- **Whisper:** large-v3-turbo (809 M) on 8-core CPU ≈ 1–3× real-time ○; on GPU ≈ 20–60× real-time. For Luganda it will not work at all (see 4.5).

### 4.4 Licence traps to design around
1. **NLLB-200 is CC-BY-NC and explicitly "not released for production deployment"** — do not ship it, even fine-tuned, without a legal opinion. This is the trap most "we'll add Luganda translation" plans fall into.
2. **Llama's 700 M MAU clause and attribution** are survivable for a Ugandan public-sector vendor, but the licence is not OSI-open and Meta can change terms for future versions.
3. **Gemma's terms are not OSI** either — fine for internal deployment, awkward for redistribution.
4. **Qwen3 (Apache-2.0) is the cleanest default** for a product you intend to redistribute inside a sovereign stack.
5. **Whisper's MIT licence is fine; its language coverage is the problem.**

### 4.5 Ugandan languages — what is actually verifiable (and what is not)

**Verified in this run:**
- **Luganda has a real, large, CC-0 speech corpus.** Mozilla Common Voice `cv-corpus-27.0-2026-09-11` Luganda: **348,837 clips, 560.5 h recorded, 436.96 h validated, 672 speakers, 191,588 sentences**, average clip 5.78 s, released **CC-0**. ([Mozilla Data Collective datasheet](https://mozilladatacollective.com/datasets/cmu5x8jne00f6nq07v8g558pv)) This is enough to fine-tune a usable read-speech ASR model and to build TTS.
- **Sunbird AI (Kampala) ships an NLLB-1.3B fine-tune covering English↔Acholi, Lugbara, Luganda, Runyankole, Ateso**, with published dev-set BLEU: **lug→eng 41.98, eng→lug 30.36, eng→nyn 15.31, eng→ach 20.97, eng→lgg 22.36, eng→teo 21.39**. ([Sunbird SALT](https://salt.sunbird.ai/tutorials/08-translation-models))
- **Crucial technical detail from the same page:** their code maps `ach→luo_Latn`, `nyn→ace_Latn`, `teo→afr_Latn`, `lgg→aka_Latn` ("custom token mappings for African languages **not in the original NLLB vocabulary**"). Only **Luganda (`lug_Latn`)** is a native NLLB token. So: **NLLB-200 does not cover Acholi, Runyankole, Ateso or Lugbara natively** — Sunbird proxies them through unrelated language tokens and fine-tunes. Anyone claiming "NLLB covers 200 languages including Uganda's" is wrong on four of six.
- **Whisper has no token for any of the six languages** — its 99-language list includes Swahili, Yoruba, Hausa, Shona, Somali, Amharic, Lingala, but **not** Luganda, Runyankole, Acholi, Ateso, Lugbara or Lusoga. ([tokenizer.py](https://raw.githubusercontent.com/openai/whisper/main/whisper/tokenizer.py)) Out of the box, Whisper will transcribe Luganda speech as gibberish or as the nearest token it has.
- **Consequence:** any Luganda ASR must be **fine-tuned** (Common Voice + Sunbird data), not merely "configured". Budget GPU time and evaluation, and expect WER far worse than English.

**Not verified in this run (do not repeat as fact):**
- ⚠ Google Translate's Luganda coverage and quality (reported since 2022; not confirmed here).
- ⚠ Meta SeamlessM4T / NLLB-Seamless speech coverage for Luganda.
- ⚠ Any Lusoga (xog) MT/ASR resource of usable size.
- ⚠ Sunbird model licences and commercial terms — **check before embedding**; their models are on HF as `Sunbird/translate-nllb-1.3b-salt`.
- ⚠ Masakhane / Lacuna Fund project status for Runyankole, Acholi, Ateso, Lugbara in 2025–26.

**Honest capability statement for the product:** English is solved; Luganda is *feasible* (corpus + one vendor + fine-tuning); Runyankole, Acholi, Ateso, Lugbara and Lusoga are *research-grade* — useful for gisting, not for official correspondence. Never let a minister discover that by having a land title translated.

### 4.6 Recommended AI stack (if asked to ship one)
- **LLM:** Qwen3-8B (Q4_K_M) on llama.cpp for CPU nodes; Qwen3-32B or Llama-3.3-70B on one L40S for quality tier.
- **Embeddings + rerank:** BGE-M3 + bge-reranker-v2-m3 (one GPU partition or CPU at night).
- **ASR:** Whisper large-v3-turbo for English; a **fine-tuned Whisper-small/medium on Common Voice Luganda** for Luganda; never claim the base model handles it.
- **TTS:** Piper, MIT, CPU-real-time — the accessibility win (screen reading of documents in Luganda) that costs almost nothing.
- **MT:** Qwen3 for en↔lug drafts (weak but licence-clean), Sunbird's NLLB fine-tune for the five-language set **after licence review**; do **not** ship base NLLB.
- **OCR:** Tesseract 5 for clean scans; PaddleOCR for photos; human-in-the-loop for forms.

---

## 5. Adoption dynamics

### 5.1 Why institutions pick Google/Microsoft (and it is not the editor)
1. **$0 at the margin.** Google Workspace for Education Fundamentals is free for qualifying institutions with 100 TB pooled storage ([edu.google.com](https://edu.google.com/intl/ALL_us/workspace-for-education/editions/compare-editions/)); Office 365 A1 has been free for a decade. A university IT director cannot defend spending donor money on a paid alternative when the incumbent is free and the email domain already lives there.
2. **Identity and email are the real product.** Docs comes attached to the mail domain, SSO, calendar, LMS integration and alumni accounts. Replacing the editor without replacing identity is a non-starter; replacing identity is a two-year project.
3. **Donor and vendor programmes.** Free tiers, Azure/AWS credits, and device-plus-licence bundles from development partners lower the perceived cost to zero and make the alternative look expensive even when it isn't.
4. **Procurement risk aversion.** Choosing Microsoft is never a career risk; choosing a local vendor is. (See 5.4.)
5. **Skills.** Every graduate already knows Word. Training cost of an alternative is real and is charged to the institution, not the vendor.

### 5.2 The 2026–2028 window (the strongest finding in this brief)
Microsoft's published changes (5 Nov 2026, effective at first renewal on/after 1 Jan 2028) ([source](https://learn.microsoft.com/en-us/training/educator-center/instructor-materials/microsoft-365-education-portfolio)):
- **Office 365 A1 retired 1 Jan 2028** (end of sale 1 May 2027).
- **Student Use Benefit retired 1 Jan 2028.**
- **100 TB base allocation removed**; storage now per-licence (e.g. MA2 = 4 GB/student + 50 GB/faculty).
- Free **MA0** exists but requires *paid* faculty coverage on MA2+, and **has no Exchange Online, SharePoint or Teams**.
- Faculty suites keep their prices — but an institution's actual renewal "might vary based on… the retirement of Student Use Benefit and Office 365 A1".

Translation: a university with 30,000 students and 2,000 staff that currently enjoys 100 TB pooled + free A1 mail will, at its 2028 renewal, be asked to buy faculty licences to keep a free student tier, and to buy storage it used to get free. **That is the moment a locally hosted, per-institution-licensed, flat-cost alternative becomes commercially interesting to a vice-chancellor** — provided it can hold Word files and work offline.

This window closes: Google has not announced an equivalent withdrawal, and Microsoft will re-anchor with MA0/MA2 bundling. **The go-to-market has a deadline, not just a market.**

### 5.3 What has worked and failed in the region
**Worked (patterns, not products):**
- **Mobile money (M-Pesa et al.)** — succeeded by being *cheaper and faster than the incumbent* for the specific job, on the devices people had, with an agent network. Not by being "local".
- **Rwanda's Irembo / Kenya's Huduma** — succeeded because a *government mandate* created the demand and the service was the only channel. (Background; ⚠ not re-verified in this run.)
- **NITA-U's own shared-services model** — the NDC/NBI exist because a mandate pushed MDAs onto them. This is the proven distribution channel in Uganda, and it is administrative, not commercial.

**Failed or struggled (verified Ugandan examples):**
- **OTT/social-media tax (2018–2021).** UGX 200/day on ~50 platforms; revenue came in **83% below target** in year one; Uganda **lost ~5 million internet subscriptions** in the first year; replaced on 1 July 2021 by a **12% levy on internet data**. ([CIPESA](https://cipesa.org/2021/07/uganda-abandons-social-media-tax-but-slaps-new-levy-on-internet-data)) Lesson: price sensitivity at the bottom of the market is brutal, and taxes on access suppress adoption faster than they raise revenue.
- **The January 2021 internet shutdown.** ~5 days, **17.5 M subscribers affected**, **≈US$9 M** estimated cost (Internet Society COST tool). ([ISOC Pulse](https://pulse.internetsociety.org/en/blog/2021/01/the-cost-of-internet-shutdowns-uganda-january-2021)) Lesson: this is the single strongest argument for **offline-capable, locally hosted** software in Uganda — and it is a political argument, so make it carefully and factually.
- **Cloud-only architectures** fail this test by construction. Google Docs offline mode is a Chrome-only, pre-meditated-cache compromise.

### 5.4 Procurement friction for a local vendor
- **N7 approval is mandatory** for all ICT goods and services procured by MDAs and Local Governments — hardware, software, consultancy, managed services (consumables excepted). NITA-U reviews within **7 working days**, and approvals "often [come] with recommendations for shared services or existing infrastructure utilization" — i.e. the reviewer is incentivised to route you to NBI/NDC rather than approve a standalone purchase. ([NITA-U N7](https://www.nita.go.ug/services/e-government-services/n7-approval))
  - **Implication:** the fastest route to revenue is **not** selling licences to 40 ministries. It is (a) selling to one university or one agency as a *pilot*, or (b) being hosted/listed as a **NITA-U shared service** so that N7 approvals flow toward you instead of blocking you.
- **Data protection.** Uganda's Data Protection and Privacy Act 2019, **s.19** governs processing/storing personal data outside Uganda (safeguards/consent), rather than mandating localisation. ◐ (Sections confirmed via [ULII](https://ulii.org/akn/ug/act/2019/9/eng@2019-05-03/source) and [Legal500 summary](https://www.legal500.com/intelligence/uganda/privacy/data-protection-and-privacy-act-2019-what-you-need-to-know); the ULII full text was bot-blocked in this run, so **quote s.19 from the gazette before relying on it in a contract**.) ⚠ Note also that enforcement began in 2025 ◐ ([Ligomarc, Nov 2026](https://www.ligomarc.com/insights/data-protection-enforcement-phase)) — a registration/compliance obligation for any processor you host for.
- **Local-content preference** exists in PPDA rules, but in practice the binding constraint is the N7 gate plus the incumbent's zero price. ⚠ (PPDA Act amendments not verified here.)
- **Payments and FX.** Public bodies pay in UGX on quarterly releases; USD-denominated per-seat SaaS creates budget shocks at UGX 3,600+/USD. A **flat, UGX-denominated institutional licence** is a genuine differentiator versus $33/connection/year denominated abroad.

### 5.5 What this implies for positioning
1. **Sell to institutions, not users.** One university, one ministry, one district. Flat annual licence, UGX, invoiced, offline-capable.
2. **Lead with the 2028 cliff and the shutdown, not with features.** "Your storage and your free licences change in 2028; your link goes down before that."
3. **Be the thing that keeps working when the fibre is cut** — that is the only claim Google and Microsoft cannot match in Uganda.
4. **Do not attack Word fidelity head-on.** Offer a fidelity report ("this document will render identically / will shift 3 lines") rather than a promise.
5. **Partner with RENU and NITA-U**, not against them: RENU for university distribution, NITA-U NDC/Raxio for hosting, UIXP for peering.
6. **Ship the Luganda story only where it is true** — UI localisation and Luganda TTS/ASR pilots are credible now; Luganda legal translation is not.

---

## 6. Verification gaps (explicit)
| # | Gap | Why it matters | Suggested next step |
|---|---|---|---|
| 1 | **NITA-U NDC pricing** — no public list | Cannot model sovereign hosting | Formal RFI to NITA-U; ask for IaaS/BaaS/DR price schedule + Uptime certificate |
| 2 | **Raxio colocation pricing** — quoted only | Same | RFQ for ¼ and ½ rack, 3–6 kW, 100 Mbps |
| 3 | **NITA-U Tier certification** — page says "on track", social post says Tier 3 | Procurement/audit claim | Request certificate; verify with Uptime Institute registry |
| 4 | **RENU capacity & pricing to universities** | Determines whether campus pilots are viable | Direct enquiry; ask for per-institution committed bandwidth |
| 5 | **AWS af-south-1 exact list prices** | Cost model uses us-east-1 + estimate | Pull from AWS Price List API or console for S3/EBS/EC2/egress |
| 6 | **Google Workspace USD list prices** | Page geo-localised to SGD in this run | Re-check from a US egress or use the reseller price list |
| 7 | **Microsoft A3/A5 education list prices** | Only secondary source found | Partner price list / quote |
| 8 | **Sunbird model licences** | Blocks/commercialises the only credible Ugandan MT | Read HF model card licence fields; contact Sunbird AI |
| 9 | **Collabora source licence (MPL-2.0?)** | Legal review before any embedding | Read `LICENSE` in the Gerrit/mirror repo |
| 10 | **Qwen3 / Gemma / BGE / Tesseract / Paddle licences** | Redistribution safety | Read `LICENSE` per repo; automate a licence inventory |
| 11 | **Google Translate Luganda coverage/quality** | Competitive baseline for the MT feature | Empirical eval on a 200-sentence ministry corpus |
| 12 | **DPPA 2019 s.19 exact text** | Contractual data-residency language | Obtain gazette copy (ULII blocked bots) |

---

## 7. References (all accessed 16 Nov 2026)

**Competitors / licensing**
1. ONLYOFFICE licence FAQ — https://www.onlyoffice.com/license-faq
2. ONLYOFFICE pricing — https://www.onlyoffice.com/pricing.aspx
3. ONLYOFFICE Enterprise FAQ (20-connection CE cap) — https://helpcenter.onlyoffice.com/docs/installation/enterprise/faq
4. ONLYOFFICE Linux system requirements — https://helpcenter.onlyoffice.com/docs/installation/community/linux/sys-reqs
5. Collabora Online subscriptions & prices — https://www.collaboraonline.com/subscriptions
6. Collabora Online FAQs (CODE, sizing, "uninterrupted network") — https://www.collaboraonline.com/faqs
7. Collabora Online source repo — https://github.com/CollaboraOnline/online
8. CryptPad pricing — https://cryptpad.org/pricing/
9. CryptPad documentation (OnlyOffice optional; ChainPad) — https://docs.cryptpad.org/en/user_guide/index.html
10. Google Workspace for Education editions — https://edu.google.com/intl/ALL_us/workspace-for-education/editions/compare-editions/
11. Google Workspace pricing — https://workspace.google.com/pricing
12. Google Docs canvas rendering — https://workspaceupdates.googleblog.com/2021/05/Google-Docs-Canvas-Based-Rendering-Update.html
13. Microsoft 365 Education portfolio changes (5 Nov 2026) — https://learn.microsoft.com/en-us/training/educator-center/instructor-materials/microsoft-365-education-portfolio
14. Microsoft 365 Education A1/A3/A5 pricing (secondary) — https://o365hq.com/blog/microsoft-365-education-licensing-a1-a3-a5-faculty-vs-student-and-the-student-use-benefit
15. WOPI protocol — https://learn.microsoft.com/en-us/microsoft-365/cloud-storage-partner-program/online/

**Uganda infrastructure**
16. NITA-U National Data Centre — https://www.nita.go.ug/services/technical-services/nita-u-national-data-centre
17. NITA-U N7 approval — https://www.nita.go.ug/services/e-government-services/n7-approval
18. Raxio UG1 technical specification — https://www.raxiogroup.com/data-centres/uganda
19. DCD on Raxio UG1 capacity — https://www.datacenterdynamics.com/en/news/equity-bank-uganda-migrates-data-center-operations-to-raxio-data-center-in-namanve-uganda
20. Internet Society Pulse — Uganda IXP tracker (Nov 2026) — https://pulse.internetsociety.org/en/ixp-tracker/country/UG
21. UIXP — https://www.uixp.co.ug/
22. Cable.co.uk broadband price league 2024 (full table) — https://www.ispreview.co.uk/index.php/2024/05/study-uk-falls-to-rank-96th-cheapest-in-the-world-for-broadband.html
23. Cable.co.uk study landing page — https://www.cable.co.uk/broadband/pricing/worldwide-comparison/
24. ERA Q1 2026 end-user tariffs (UEDCL) — https://www.era.go.ug/era-sets-2026-base-electricity-end-user-tariffs-maintains-stability-for-first-quarter
25. AWS S3 pricing — https://aws.amazon.com/s3/pricing/
26. AWS EC2 on-demand pricing — https://aws.amazon.com/ec2/pricing/on-demand
27. S3 price summary (secondary, Oct 2026) — https://upstash.com/blog/aws-s3-pricing-explained-2026
28. EC2 m7i rates (secondary, Nov 2026) — https://www.activepieces.com/blog/aws-ec2-pricing-explained-a-2026-guide-to-costs

**AI models & languages**
29. Qwen3-8B model card — https://huggingface.co/Qwen/Qwen3-8B
30. Llama 3.3 70B licence & card — https://huggingface.co/meta-llama/Llama-3.3-70B-Instruct
31. NLLB-200-distilled-600M card (CC-BY-NC, not for production) — https://huggingface.co/facebook/nllb-200-distilled-600M
32. BGE-M3 card (100+ languages, 8192 tokens) — https://huggingface.co/BAAI/bge-m3
33. Whisper large-v3-turbo card — https://huggingface.co/openai/whisper-large-v3-turbo
34. Whisper language token list (99, no Ugandan languages) — https://raw.githubusercontent.com/openai/whisper/main/whisper/tokenizer.py
35. Piper TTS — https://github.com/rhasspy/piper
36. Sunbird AI SALT translation models (5 Ugandan languages, BLEU, token mapping) — https://salt.sunbird.ai/tutorials/08-translation-models
37. Mozilla Common Voice Luganda cv-corpus-27.0 datasheet — https://mozilladatacollective.com/datasets/cmu5x8jne00f6nq07v8g558pv

**Adoption dynamics**
38. CIPESA — Uganda abandons OTT tax, 12% data levy — https://cipesa.org/2021/07/uganda-abandons-social-media-tax-but-slaps-new-levy-on-internet-data
39. Internet Society — cost of the January 2021 shutdown — https://pulse.internetsociety.org/en/blog/2021/01/the-cost-of-internet-shutdowns-uganda-january-2021
40. Data Protection and Privacy Act 2019 (ULII) — https://ulii.org/akn/ug/act/2019/9/eng@2019-05-03/source
41. DPPA s.19 summary (secondary) — https://www.legal500.com/intelligence/uganda/privacy/data-protection-and-privacy-act-2019-what-you-need-to-know

*Repo note: this file is the only artifact written by this task; no repository source was modified.*
