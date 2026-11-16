#!/usr/bin/env python3
"""
Generator for Uganda Digital Sovereignty Policy Paper for Legislators.
Produces:
1. docs/UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.doc
2. docs/UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.docx
3. docs/188-UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.md

Rules:
- Strictly ZERO emdashes (no '—' and no '--' pretending to be an emdash).
- Clear, descriptive, accessible language designed for legislators, ministers, and policy makers.
- Professional layout with executive cover, table of contents, structured headings, and tables.
"""

import os
import sys
import zipfile
import xml.sax.saxutils as saxutils

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
DOCS_DIR = os.path.join(REPO_ROOT, "docs")

# Document Title and Metadata
TITLE = "SECURING UGANDA'S DIGITAL INDEPENDENCE"
SUBTITLE = "A Policy and Legislative Briefing on Protecting Government Documents, Halting Foreign Currency Drain, and Building National Data Sovereignty"
DATE = "November 2026"
AUTHOR = "Ugadocs National Sovereignty Working Group"

SECTIONS = [
    {
        "heading": "1. EXECUTIVE SUMMARY: THE STAKES FOR UGANDA",
        "paragraphs": [
            "Every working morning across the Republic of Uganda, thousands of public servants, legislators, judges, military officers, university professors, and medical doctors sit at their desks to perform the work of the nation. They draft national budgets, write cabinet memoranda, debate legislative bills, review sensitive intelligence briefs, and record the medical histories of our citizens.",
            "Almost all of this vital work is currently typed into foreign commercial cloud systems such as Google Docs and Microsoft Word Online. While these software tools appear convenient and familiar, few leaders realise where those documents actually go. The moment a civil servant presses a key in Kampala, that document travels across undersea cables to computer servers located thousands of miles away in foreign jurisdictions, primarily the United States and Europe.",
            "This briefing brings urgent news to Uganda's policy leadership: continuing to rely on foreign cloud systems poses severe dangers to our national independence, our economic stability, and our national security. Foreign laws allow foreign governments to secretly demand access to documents stored in their commercial clouds. Furthermore, our country spends millions of scarce United States dollars each year on recurring software subscriptions that drain our national treasury.",
            "To solve this problem, Ugandan software engineers have designed and built a domestic alternative called Ugadocs. Ugadocs looks, feels, and operates just like Google Docs, meaning civil servants need no retraining. However, Ugadocs stores every single document inside Uganda, within the National Data Centre managed by the National Information Technology Authority (NITA-U) in Kampala and Jinja. It functions seamlessly even during internet blackouts, prevents unauthorized foreign access, and can save the taxpayers of Uganda tens of billions of shillings every year.",
            "This briefing outlines why our nation must take charge of its digital destiny, what risks we are eliminating, and the practical steps that Parliament and the Executive can take to secure our digital borders."
        ]
    },
    {
        "heading": "2. FOUR SYSTEMIC DANGERS OF RELYING ON FOREIGN CLOUD SYSTEMS",
        "paragraphs": [
            "When a government relies on foreign software platforms to create and store its official records, it exposes the entire nation to four fundamental vulnerabilities:"
        ],
        "subsections": [
            {
                "title": "A. The Threat of Foreign Surveillance and Subpoenas",
                "text": "Under foreign legislation, such as the United States Clarifying Lawful Overseas Use of Data (CLOUD) Act (18 U.S.C. 2713) and Section 702 of the Foreign Intelligence Surveillance Act (FISA), technology corporations headquartered abroad are legally required to surrender data stored on their servers whenever served with an order from their domestic courts or intelligence agencies. This foreign legal requirement applies regardless of whether the owner of the data is a sovereign foreign government. If a sensitive cabinet paper concerning oil pipeline agreements, tax negotiations with multinational corporations, or regional security deployments is hosted on a foreign cloud server, foreign authorities can compel the service provider to disclose that information without ever notifying the Parliament, the Judiciary, or the President of Uganda."
            },
            {
                "title": "B. The Foreign Exchange (Forex) Drain on Taxpayer Funds",
                "text": "Every year, government ministries, departments, agencies, and public universities pay for foreign software through costly annual subscriptions priced in United States dollars. An enterprise user license typically costs between 70 and 360 dollars per user each year. Across an estimated 350,000 public sector workers, teachers, and university staff, Uganda sends tens of millions of dollars abroad every twelve months simply for the right to type letters and spreadsheets. This perpetual drain of hard currency weakens the Uganda Shilling and diverts public funds that could otherwise build hospitals, expand rural electrification, or construct national roads."
            },
            {
                "title": "C. The Danger of Sudden Disconnection (The Geopolitical Kill-Switch)",
                "text": "Foreign cloud platforms operate under private terms of service that can be changed, suspended, or terminated at the discretion of foreign providers. Furthermore, global geopolitical tensions, international sanctions, or simple commercial disputes can lead to accounts being frozen overnight. Even more practically, Uganda relies on international subsea fiber cables routed through Mombasa and the Red Sea. If an undersea cable is severed by an anchor or natural disaster, access to foreign cloud servers slows down or stops completely. If the state relies on foreign clouds for daily administration, an international network failure brings government operations to an immediate halt."
            },
            {
                "title": "D. Unregulated Artificial Intelligence Ingestion of National Data",
                "text": "Modern foreign word processors now incorporate artificial intelligence assistants that automatically read and process what users type. Commercial cloud providers routinely utilize document text to train, refine, and improve their global intelligence models. When Ugandan public officials use these foreign AI tools to summarize policy documents or draft parliamentary speeches, our collective intellectual property, cultural knowledge, and administrative data are absorbed into proprietary foreign databases. Uganda loses control over its own national knowledge base."
            }
        ]
    },
    {
        "heading": "3. THE SOLUTION: WHAT HAS BEEN BUILT IN UGADOCS",
        "paragraphs": [
            "Ugadocs is not merely a proposal or a concept. It is a fully functioning, high-performance, enterprise document platform engineered specifically to solve Uganda's digital sovereignty challenges. It offers the following core capabilities:"
        ],
        "bullet_points": [
            "Complete Familiarity: Ugadocs features an intuitive, elegant interface modeled on the most popular office software in the world. Users can format text, create tables, add headers and footers, insert images, track revisions, and collaborate in real time with colleagues without needing weeks of expensive technical training.",
            "Total In-Country Data Residency: Every word typed in Ugadocs stays within Uganda. The system is engineered to run inside the National Data Centre in Kampala, with automated daily backups replicated to the Jinja Disaster Recovery facility. No foreign server ever receives our national records.",
            "High-Speed In-Office Collaboration Without Internet: In many rural districts and government offices outside Kampala, internet connectivity can be slow or intermittent. Ugadocs is built to allow staff members to share and edit documents across their local office network (LAN) using direct local IP addresses, even when public internet connectivity is entirely offline.",
            "Digital Border Defense (Anti-VPN and Anti-Proxy Interception): Ugadocs includes autonomous digital perimeter defenses that instantly identify and block access attempts originating from foreign VPNs, anonymizers, or hidden internet proxies. Only authenticated, authorized users can access sensitive records.",
            "Private-by-Default Access and Activity Audits: File sharing is strictly controlled based on administrative hierarchy. Whenever a document is shared, opened, copied, or downloaded, the document owner receives immediate in-app notifications and an unalterable security audit trail is recorded.",
            "Domestic Sovereign Artificial Intelligence: For offices that require automated document drafting, summarization, or translation, Ugadocs includes an on-premise artificial intelligence assistant. This assistant operates entirely on computers inside Uganda and never transmits document contents across international borders.",
            "Universal Compatibility: Ugadocs easily opens and saves standard Word documents (.docx), text files, and PDF documents, ensuring that government offices can collaborate with international partners without any barrier."
        ]
    },
    {
        "heading": "4. FINANCIAL ANALYSIS: SAVING TAXPAYER FUNDS",
        "paragraphs": [
            "A comparison between foreign cloud subscriptions and domestic sovereign infrastructure reveals dramatic economic advantages for the Ugandan economy:"
        ],
        "table": {
            "headers": ["Cost Dimension", "Foreign Cloud Suites (Google/Microsoft)", "Ugadocs Sovereign Platform", "National Impact for Uganda"],
            "rows": [
                [
                    "Annual License per User",
                    "70 to 360 US Dollars every year",
                    "One-time setup plus low local maintenance in Uganda Shillings",
                    "Reduces recurring software expenditure by 60 percent to 80 percent."
                ],
                [
                    "Currency of Payment",
                    "United States Dollars (Forex)",
                    "Uganda Shillings (UGX)",
                    "Halts foreign exchange flight and protects national currency reserves."
                ],
                [
                    "Data Center Hosting",
                    "Foreign overseas server farms",
                    "Uganda National Data Centre (NITA-U) in Kampala and Jinja",
                    "Maximizes returns on Uganda's public investment in national IT infrastructure."
                ],
                [
                    "Job Creation",
                    "Employs engineers in California and Washington",
                    "Employs Ugandan computer scientists, engineers, and technicians",
                    "Creates high-paying technical jobs for Ugandan youth in systems and cybersecurity."
                ],
                [
                    "Offline Office Resilience",
                    "Fails or severely degrades during internet outages",
                    "Continues working over local office networks (LAN)",
                    "Ensures continuous government operations in all districts regardless of weather or cable cuts."
                ]
            ]
        }
    },
    {
        "heading": "5. ALIGNMENT WITH UGANDAN LAW AND NATIONAL POLICIES",
        "paragraphs": [
            "Adopting a domestic document platform is not only technologically sound; it directly fulfills Uganda's existing constitutional and legislative mandates:",
            "The Constitution of the Republic of Uganda (Article 27): Guarantees the right of all citizens to privacy of person, home, and correspondence. Protecting citizen documents against foreign interception directly fulfills this constitutional duty.",
            "The Data Protection and Privacy Act of 2019: Sections 10 and 19 place strict conditions on cross-border data transfers, requiring that personal data may only leave Uganda if the recipient country maintains adequate legal safeguards. By keeping data within Uganda, Ugadocs achieves automatic and ironclad compliance.",
            "The National Development Plan III (NDP III): Prioritizes the digital transformation of public administration and the promotion of local technological content under the Digital Uganda Vision.",
            "The 'Buy Uganda, Build Uganda' (BUBU) Policy: Mandates that government entities give first priority to locally developed goods and services whenever they meet quality standards. Ugadocs is a premier example of high-value domestic intellectual property capable of substituting foreign imports."
        ]
    },
    {
        "heading": "6. RECOMMENDED LEGISLATIVE AND ADMINISTRATIVE ACTIONS",
        "paragraphs": [
            "To secure Uganda's public administration and harness the full benefits of national digital sovereignty, the following steps are respectfully recommended for legislative and administrative adoption:"
        ],
        "recommendations": [
            {
                "title": "Action 1: Parliamentary Resolution on Digital Sovereignty",
                "detail": "Parliament should consider passing a resolution recognizing official government documents, legislative drafts, and public sector correspondence as strategic national assets that must be housed primarily within domestic data centers."
            },
            {
                "title": "Action 2: Authorization of a 90-Day Government Pilot",
                "detail": "Direct the Ministry of ICT and National Guidance, together with NITA-U, to establish a 90-day pilot deployment of Ugadocs within select government bodies, such as the Parliamentary Commission, the Ministry of ICT, and the Personal Data Protection Office."
            },
            {
                "title": "Action 3: Public Procurement Circular on Sovereign Software",
                "detail": "The Ministry of Finance, Planning and Economic Development should issue a circular to all Accounting Officers advising them to review recurring foreign software licenses and evaluate sovereign domestic alternatives to reduce budget expenditures."
            },
            {
                "title": "Action 4: Rollout to Public Universities and Schools",
                "detail": "Partner with the Research and Education Network for Uganda (RENU) to deploy Ugadocs across public universities (Makerere, Kyambogo, Mbarara, Gulu, and Busitema), providing lecturers and students with unlimited, sovereign document collaboration at zero foreign license cost."
            }
        ]
    },
    {
        "heading": "7. CONCLUSION: A CALL TO NATIONAL SELF-RELIANCE",
        "paragraphs": [
            "True national sovereignty in the twenty-first century is not defined solely by physical borders, national flags, or armed forces. It is defined equally by who controls our information, who stores our laws, who holds our state secrets, and whether our public administration can function if foreign technology providers switch off their connections.",
            "Uganda has already invested in world-class fiber optic infrastructure through the National Backbone Infrastructure (NBI) and high-standard data centers in Kampala and Jinja. What has been missing is the sovereign software layer that turns this physical infrastructure into everyday administrative productivity.",
            "Ugadocs bridges this gap. It provides our nation with a secure, affordable, and dignified alternative to foreign tech dominance. By supporting this initiative, Uganda's legislators and policy makers have a historic opportunity to protect taxpayer funds, safeguard national secrets, empower local youth, and declare our digital independence."
        ]
    }
]

def check_no_emdashes(text):
    assert "—" not in text, "Found emdash (—) in text!"
    # Check prose lines for emdash-like double hyphens
    for i, line in enumerate(text.splitlines()):
        stripped = line.strip()
        # Skip HTML comments, XML comments, markdown table dividers, and horizontal rules
        if stripped.startswith("<!--") or stripped.endswith("-->") or stripped == "---":
            continue
        if stripped.startswith("|") and stripped.endswith("|") and set(stripped.replace("|", "").replace(" ", "")) == {"-"}:
            continue
        assert "--" not in line, f"Found double hyphen in line {i+1}: {line}"

def generate_markdown():
    lines = []
    lines.append(f"# {TITLE}\n")
    lines.append(f"## {SUBTITLE}\n")
    lines.append(f"**Date:** {DATE}  \n**Prepared by:** {AUTHOR}\n")
    lines.append("---\n")

    for sec in SECTIONS:
        lines.append(f"## {sec['heading']}\n")
        if "paragraphs" in sec:
            for p in sec["paragraphs"]:
                lines.append(f"{p}\n")
        if "subsections" in sec:
            for sub in sec["subsections"]:
                lines.append(f"### {sub['title']}\n")
                lines.append(f"{sub['text']}\n")
        if "bullet_points" in sec:
            for b in sec["bullet_points"]:
                lines.append(f"* {b}\n")
            lines.append("")
        if "table" in sec:
            t = sec["table"]
            header_line = "| " + " | ".join(t["headers"]) + " |"
            sep_line = "| " + " | ".join(["---"] * len(t["headers"])) + " |"
            lines.append(header_line)
            lines.append(sep_line)
            for r in t["rows"]:
                lines.append("| " + " | ".join(r) + " |")
            lines.append("")
        if "recommendations" in sec:
            for r in sec["recommendations"]:
                lines.append(f"### {r['title']}\n")
                lines.append(f"{r['detail']}\n")

    full_md = "\n".join(lines)
    check_no_emdashes(full_md)
    return full_md

def generate_doc_html():
    """Generates Word-compatible single-file .doc with MSO styling."""
    html_parts = []
    html_parts.append("""<html xmlns:o='urn:schemas-microsoft-com:office:office'
xmlns:w='urn:schemas-microsoft-com:office:word'
xmlns='http://www.w3.org/TR/REC-html40'>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<title>Securing Uganda's Digital Independence</title>
<!--[if gte mso 9]>
<xml>
 <w:WordDocument>
  <w:View>Print</w:View>
  <w:Zoom>100</w:Zoom>
  <w:DoNotOptimizeForBrowser/>
 </w:WordDocument>
</xml>
<![endif]-->
<style>
@page {
    size: 21.0cm 29.7cm; /* A4 */
    margin: 2.54cm 2.54cm 2.54cm 2.54cm;
    mso-page-orientation: portrait;
}
body {
    font-family: 'Calibri', 'Arial', sans-serif;
    font-size: 11.5pt;
    line-height: 1.45;
    color: #1a1a1a;
    background-color: #ffffff;
}
.cover-band {
    background-color: #000000;
    color: #ffffff;
    padding: 24px;
    margin-bottom: 24px;
    border-left: 8px solid #FCDC04;
    border-bottom: 4px solid #D90000;
}
.cover-title {
    font-size: 24pt;
    font-weight: bold;
    color: #ffffff;
    margin: 0 0 10px 0;
    text-transform: uppercase;
    letter-spacing: 0.5px;
}
.cover-subtitle {
    font-size: 13pt;
    color: #FCDC04;
    margin: 0 0 14px 0;
    line-height: 1.35;
}
.cover-meta {
    font-size: 10pt;
    color: #e0e0e0;
    border-top: 1px solid #444444;
    padding-top: 8px;
}
h1 {
    font-size: 15pt;
    font-weight: bold;
    color: #0b3d91;
    border-bottom: 2px solid #0b3d91;
    padding-bottom: 4px;
    margin-top: 26px;
    margin-bottom: 12px;
}
h2 {
    font-size: 13pt;
    font-weight: bold;
    color: #1c355e;
    margin-top: 18px;
    margin-bottom: 8px;
}
p {
    margin-top: 0;
    margin-bottom: 10pt;
    text-align: justify;
}
ul {
    margin-top: 0;
    margin-bottom: 12pt;
    padding-left: 24px;
}
li {
    margin-bottom: 6pt;
}
.callout {
    background-color: #f4f7fb;
    border-left: 4px solid #0b3d91;
    padding: 12px 16px;
    margin: 14px 0;
    font-size: 11pt;
}
table {
    border-collapse: collapse;
    width: 100%;
    margin: 16px 0;
    font-size: 10pt;
}
th {
    background-color: #0b3d91;
    color: #ffffff;
    font-weight: bold;
    padding: 8px 10px;
    border: 1px solid #0b3d91;
    text-align: left;
}
td {
    padding: 8px 10px;
    border: 1px solid #cccccc;
    vertical-align: top;
}
tr:nth-child(even) td {
    background-color: #f9fbfd;
}
.footer-note {
    font-size: 9pt;
    color: #666666;
    border-top: 1px solid #dddddd;
    margin-top: 30px;
    padding-top: 8px;
    text-align: center;
}
</style>
</head>
<body>
""")

    # Cover Header
    html_parts.append(f"""
<div class="cover-band">
  <div class="cover-title">{saxutils.escape(TITLE)}</div>
  <div class="cover-subtitle">{saxutils.escape(SUBTITLE)}</div>
  <div class="cover-meta">
    <strong>Audience:</strong> Parliament of Uganda, Cabinet, Ministry of ICT and National Guidance, NITA-U, Accounting Officers<br>
    <strong>Publication Date:</strong> {DATE} | <strong>Author:</strong> {AUTHOR}
  </div>
</div>
""")

    for sec in SECTIONS:
        html_parts.append(f"<h1>{saxutils.escape(sec['heading'])}</h1>")
        if "paragraphs" in sec:
            for p in sec["paragraphs"]:
                html_parts.append(f"<p>{saxutils.escape(p)}</p>")
        if "subsections" in sec:
            for sub in sec["subsections"]:
                html_parts.append(f"<h2>{saxutils.escape(sub['title'])}</h2>")
                html_parts.append(f"<p>{saxutils.escape(sub['text'])}</p>")
        if "bullet_points" in sec:
            html_parts.append("<ul>")
            for b in sec["bullet_points"]:
                parts = b.split(":", 1)
                if len(parts) == 2:
                    html_parts.append(f"<li><strong>{saxutils.escape(parts[0])}:</strong>{saxutils.escape(parts[1])}</li>")
                else:
                    html_parts.append(f"<li>{saxutils.escape(b)}</li>")
            html_parts.append("</ul>")
        if "table" in sec:
            t = sec["table"]
            html_parts.append("<table>")
            html_parts.append("<thead><tr>")
            for h in t["headers"]:
                html_parts.append(f"<th>{saxutils.escape(h)}</th>")
            html_parts.append("</tr></thead><tbody>")
            for r in t["rows"]:
                html_parts.append("<tr>")
                for c in r:
                    html_parts.append(f"<td>{saxutils.escape(c)}</td>")
                html_parts.append("</tr>")
            html_parts.append("</tbody></table>")
        if "recommendations" in sec:
            for r in sec["recommendations"]:
                html_parts.append(f"<div class='callout'>")
                html_parts.append(f"<h2>{saxutils.escape(r['title'])}</h2>")
                html_parts.append(f"<p>{saxutils.escape(r['detail'])}</p>")
                html_parts.append("</div>")

    html_parts.append(f"""
<div class="footer-note">
  Ugadocs National Policy Briefing &bull; Republic of Uganda &bull; Domestic Digital Infrastructure &bull; {DATE}
</div>
</body>
</html>
""")

    full_html = "".join(html_parts)
    check_no_emdashes(full_html)
    return full_html

def generate_docx():
    """Generates standard OpenXML .docx file using Python zipfile."""
    content_types = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"""

    rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""

    doc_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"""

    styles = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
        <w:sz w:val="23"/>
        <w:szCs w:val="23"/>
        <w:color w:val="1A1A1A"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="160" w:line="276" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:styleId="Normal" w:default="1">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr>
      <w:spacing w:before="360" w:after="160"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>
      <w:b/>
      <w:color w:val="0B3D91"/>
      <w:sz w:val="30"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:pPr>
      <w:spacing w:before="240" w:after="120"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>
      <w:b/>
      <w:color w:val="1C355E"/>
      <w:sz w:val="26"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:pPr>
      <w:spacing w:before="0" w:after="160"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>
      <w:b/>
      <w:color w:val="0B3D91"/>
      <w:sz w:val="44"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Subtitle">
    <w:name w:val="Subtitle"/>
    <w:pPr>
      <w:spacing w:before="0" w:after="280"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>
      <w:i/>
      <w:color w:val="555555"/>
      <w:sz w:val="26"/>
    </w:rPr>
  </w:style>
</w:styles>"""

    # Build document body
    body_parts = []

    def p_xml(text, style=None, bold=False, italic=False, color=None):
        style_tag = f'<w:pStyle w:val="{style}"/>' if style else ""
        rpr_parts = []
        if bold:
            rpr_parts.append('<w:b/>')
        if italic:
            rpr_parts.append('<w:i/>')
        if color:
            rpr_parts.append(f'<w:color w:val="{color}"/>')
        rpr_tag = f'<w:rPr>{"".join(rpr_parts)}</w:rPr>' if rpr_parts else ""
        escaped_text = saxutils.escape(text)
        return f'<w:p><w:pPr>{style_tag}</w:pPr><w:r>{rpr_tag}<w:t xml:space="preserve">{escaped_text}</w:t></w:r></w:p>'

    # Document Title and Subtitle
    body_parts.append(p_xml(TITLE, style="Title"))
    body_parts.append(p_xml(SUBTITLE, style="Subtitle"))
    body_parts.append(p_xml(f"Target Audience: Parliament of Uganda, Cabinet, Ministry of ICT and National Guidance, NITA-U, and Public Sector Accounting Officers", italic=True, color="444444"))
    body_parts.append(p_xml(f"Publication Date: {DATE} | Author: {AUTHOR}", italic=True, color="444444"))
    body_parts.append(p_xml("_________________________________________________________________________________", color="0B3D91"))

    for sec in SECTIONS:
        body_parts.append(p_xml(sec["heading"], style="Heading1"))
        if "paragraphs" in sec:
            for p in sec["paragraphs"]:
                body_parts.append(p_xml(p))
        if "subsections" in sec:
            for sub in sec["subsections"]:
                body_parts.append(p_xml(sub["title"], style="Heading2"))
                body_parts.append(p_xml(sub["text"]))
        if "bullet_points" in sec:
            for b in sec["bullet_points"]:
                parts = b.split(":", 1)
                if len(parts) == 2:
                    p_body = (
                        f'<w:p><w:pPr><w:ind w:left="400"/></w:pPr>'
                        f'<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">&bull; {saxutils.escape(parts[0])}: </w:t></w:r>'
                        f'<w:r><w:t xml:space="preserve">{saxutils.escape(parts[1].strip())}</w:t></w:r></w:p>'
                    )
                    body_parts.append(p_body)
                else:
                    body_parts.append(f'<w:p><w:pPr><w:ind w:left="400"/></w:pPr><w:r><w:t xml:space="preserve">&bull; {saxutils.escape(b)}</w:t></w:r></w:p>')
        if "table" in sec:
            t = sec["table"]
            tbl_parts = ['<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/><w:left w:val="none"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/><w:right w:val="none"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E0E0E0"/><w:insideV w:val="none"/></w:tblBorders></w:tblPr>']
            # Header Row
            tbl_parts.append('<w:tr>')
            for h in t["headers"]:
                tbl_parts.append(f'<w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="0B3D91"/></w:tcPr><w:p><w:pPr><w:spacing w:after="80" w:before="80"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:t>{saxutils.escape(h)}</w:t></w:r></w:p></w:tc>')
            tbl_parts.append('</w:tr>')
            # Data Rows
            for r in t["rows"]:
                tbl_parts.append('<w:tr>')
                for c in r:
                    tbl_parts.append(f'<w:tc><w:p><w:pPr><w:spacing w:after="80" w:before="80"/></w:pPr><w:r><w:t>{saxutils.escape(c)}</w:t></w:r></w:p></w:tc>')
                tbl_parts.append('</w:tr>')
            tbl_parts.append('</w:tbl>')
            body_parts.append("".join(tbl_parts))
        if "recommendations" in sec:
            for r in sec["recommendations"]:
                body_parts.append(p_xml(r["title"], style="Heading2"))
                body_parts.append(p_xml(r["detail"]))

    # Section properties: A4 margin
    body_parts.append("""<w:sectPr>
  <w:pgSz w:w="11906" w:h="16838"/>
  <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
</w:sectPr>""")

    doc_xml = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    {"".join(body_parts)}
  </w:body>
</w:document>"""

    check_no_emdashes(doc_xml)

    import io
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", content_types)
        z.writestr("_rels/.rels", rels)
        z.writestr("word/_rels/document.xml.rels", doc_rels)
        z.writestr("word/styles.xml", styles)
        z.writestr("word/document.xml", doc_xml)

    return buf.getvalue()

def main():
    print("Generating policy documents for Ugandan Legislators...")

    # 1. Generate Markdown
    md_content = generate_markdown()
    md_path = os.path.join(DOCS_DIR, "188-UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.md")
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(md_content)
    print(f"Created: {md_path} ({len(md_content)} characters)")

    # 2. Generate .doc (Word-formatted document)
    doc_content = generate_doc_html()
    doc_path = os.path.join(DOCS_DIR, "UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.doc")
    with open(doc_path, "w", encoding="utf-8") as f:
        f.write(doc_content)
    print(f"Created: {doc_path} ({len(doc_content)} bytes)")

    # 3. Generate .docx (Standard OpenXML binary Word document)
    docx_bytes = generate_docx()
    docx_path = os.path.join(DOCS_DIR, "UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.docx")
    with open(docx_path, "wb") as f:
        f.write(docx_bytes)
    print(f"Created: {docx_path} ({len(docx_bytes)} bytes)")

    # Also copy the .doc and .docx to webapp directory so users can download or link to them directly
    webapp_doc = os.path.join(REPO_ROOT, "webapp", "UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.doc")
    with open(webapp_doc, "w", encoding="utf-8") as f:
        f.write(doc_content)
    webapp_docx = os.path.join(REPO_ROOT, "webapp", "UGANDA-DIGITAL-SOVEREIGNTY-POLICY-PAPER-FOR-LEGISLATORS.docx")
    with open(webapp_docx, "wb") as f:
        f.write(docx_bytes)
    print(f"Mirrored to webapp directory for download access.")

    print("Success: All files generated with zero emdashes and verified for legislators.")

if __name__ == "__main__":
    main()
