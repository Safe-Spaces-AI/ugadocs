# Uganda legal & regulatory research — document platform

**Scope:** legal basis for a data-sovereign, self-hostable word-processing platform sold in/for Uganda.
**Research date:** 16 November 2026. Law stated as at that date.
**Method / limits:** primary legislation read from ULII/Laws.Africa text PDFs and regulator sites. The
Data Protection and Privacy Regulations, 2021 gazette PDF on ULII is an **image-only scan**; regulation
numbers and quoted text below are taken from (a) the DataGuidance GDPR-v-Uganda comparison, which quotes
the gazetted text section by section, and (b) DLA Piper's Uganda chapter. Where a figure or rule could not
be read from the primary text, it is flagged **[unverified from primary]**. Nothing here is legal advice.

---

## 1. Data Protection and Privacy Act, 2019 (now Cap. 97)

Primary text: <https://ulii.org/akn/ug/act/2019/9/eng@2019-05-03> (text PDF used:
<https://media.ulii.org/media/legislation/18002/source_file/b6ae5cce4290322a/2019-9.pdf>).
Assented 25 Feb 2019, commenced 3 May 2019; revised and consolidated as Cap. 97 in the 2023 Revised Edition
(PDPO refers to "the Data Protection and Privacy Act, Cap. 97" — <https://pdpo.go.ug/>). No amending Act
located.

**Territorial scope — s.1.** Applies to a person, institution or public body "(a) collecting, processing,
holding or using personal data within Uganda; (b) outside Uganda who collects, processes, holds, or uses
personal data relating to Ugandan citizens." This is why a foreign SaaS vendor is caught: PDPO applied it
to Google LLC (see §3).

**Roles.**
- *Data controller*: determines purposes and manner of processing (s.2).
- *Data processor*: "a person other than an employee of the data controller who processes the data on behalf
  of the data controller" (s.2). There is also a third category, *data collector* (s.2), with its own duties.
- Controller/processor contract must require the processor to maintain confidentiality and security
  measures (s.21(2)); a controller may not permit a processor to process data unless the processor meets the
  Act's security measures (s.21(1)). Processor must act only on the controller's authorisation and keep data
  confidential (s.22).

**Principles — s.3(1):** accountability; fairness and lawfulness; adequacy/relevance/non-excessiveness;
retention limited to what law or purpose requires; quality; transparency and data-subject participation;
security safeguards. Minimality is restated in s.14; purpose limitation in s.17; quality in s.15.

**Lawful basis — s.7.** Processing requires prior consent, subject to exceptions: authorised/required by law;
proper performance of a public duty; national security; crime prevention/detection/prosecution; performance
of a contract with the data subject; medical purposes; compliance with a legal obligation. s.7(3) gives an
objection right outside those bases. Special personal data (religious/philosophical belief, political
opinion, sexual life, **financial information**, health status, medical records) is prohibited absent
consent or another s.9(3) gateway — note "financial information" is in this list, which matters for
document platforms holding payroll or bank details. Children's data requires parental consent, legal
compliance, or research/statistical use (s.8).

**Notice duties — s.13(1):** before collection, inform the data subject of nature/category of data,
identity and address of the responsible person, purpose, whether supply is discretionary or mandatory,
consequences of failure to provide, legal requirement, **recipients of the data**, right of access and
rectification, and retention period.

**Cross-border transfer — s.19** (the pivotal provision):
> "Where a data processor or data controller based in Uganda processes or stores personal data outside
> Uganda, the data processor or data controller shall ensure that— (a) the country in which the data is
> processed or stored has adequate measures in place for the protection of personal data at least equivalent
> to the protection provided for by this Act; or (b) the data subject has consented."

Two routes only: adequacy, or consent. There is no prior-authorisation requirement in the Act itself, and
**no requirement that data be stored in Uganda**.

**Security — s.20:** appropriate, reasonable technical and organisational measures against loss, damage,
unauthorised destruction, unlawful access or unauthorised processing; identify foreseeable internal and
external risks, maintain safeguards, verify them regularly, update them; observe "generally accepted
information security practices" and sector rules (s.20(3)).

**Breach notification — s.23(1):** on reasonable belief that personal data has been accessed or acquired by
an unauthorised person, notify the Authority (PDPO) **"immediately"** in the prescribed manner, with the
remedial action taken. The Authority then decides whether data subjects must be notified (s.23(2)); methods
include registered mail, email, website notice or mass media (s.23(3)).

**Data subject rights.**
- Access — s.24: confirm whether data is held, description of data, identity of third parties with access;
  controller must comply "promptly and in any event within thirty days" (s.24(9)).
- Prevent processing causing unwarranted substantial damage or distress — s.25 (controller replies within
  14 days; Authority may order compliance within 7 days).
- Stop direct marketing — s.26.
- Automated decision-making — s.27 (reconsideration within 21 days; complaint to Authority within 14 days).
- Rectification/blocking/erasure/destruction — s.16 (controller must comply, or give written reasons; must
  inform recipients of the data of any correction) and s.28 (Authority may order rectification, erasure,
  destruction; controller must notify third parties to whom data was disclosed).
- Compensation — s.33 (court action; defence of reasonable care).

**Registration — ss.29–30.** The Authority keeps a data protection register and "shall register … every
person, institution or public body collecting or processing personal data and the purpose" (s.29(2)).
The *obligation on the entity* to apply is spelled out in the Regulations (reg. 15), not in the Act.

**Offences — ss.35–38.** Unlawful obtaining/disclosure of personal data: fine up to 240 currency points
and/or up to 10 years. Unlawful destruction/deletion/concealment/alteration: not less than 240 currency
points and/or up to 10 years. Sale of personal data: up to 245 currency points and/or 10 years. Corporate
offence: officers liable, and the court may fine the corporation **up to 2% of annual gross turnover**
(s.38(2)). Schedule: one currency point = UGX 20,000, so 240 points = **UGX 4,800,000** (245 = UGX 4,900,000).

**Exemptions / carve-outs found in the Act:** s.9(2) (data collected under the Uganda Bureau of Statistics
Act); s.7(2) legal bases; s.18(2) retention exceptions (crime, national security, revenue, legal
proceedings, historical/statistical/research); s.25(5) (objection right does not apply to s.7(2) processing);
s.27(4) (automated-decision rights do not apply to contract steps or legally required decisions). There is
**no general SME or non-profit exemption** in the Act.

---

## 2. Data Protection and Privacy Regulations, 2021 (S.I. No. 21 of 2021)

Gazette: <https://ulii.org/akn/ug/act/si/2021/21/eng@2021-03-12> (published 12 March 2021; 52-page scan).
Quoted text below is from the DataGuidance comparison, which reproduces the regulations section by section:
<https://www.dataguidance.com/sites/default/files/gdpr_v._uganda.pdf>.

**Registration — reg. 15.** "Subject to subregulation (2), every data collector, data processor or data
controller shall register with the PDPO." Reg. 15(2): PDPO may, by notice in the Gazette, exempt categories
of collectors/processors/controllers. **No such exemption notice has been identified** — and PDPO's 2025
Google decision states the requirement applies "until a specific exemption is gazetted" (see §3).
Application is **Form 2** in Schedule 1, accompanied by the **fee in Schedule 2** (reg. 16(1)). The register
contents are prescribed in reg. 14. *Note a citation conflict:* DLA Piper describes registration as
"Regulation 13"; the gazetted heading and DataGuidance both put the duty at **reg. 15**. Treat reg. 15 as
correct, reg. 13 as a secondary-source error.

**Fees.** Schedule 2 prescribes the fee. The amount I could verify is **UGX 100,000** for initial
registration and **UGX 100,000** on annual renewal, with a 4–7 working day and 2–3 working day turnaround
respectively — figure and process from DLA Piper's Uganda chapter
(<https://www.dlapiperdataprotection.com/index.html?t=law&c=UG>) **[unverified from primary: Schedule 2 is
inside the image-only gazette]**. Registration is annual (PDPO renews yearly; DLA Piper; and PDPO's portal
guidance at <https://datagovernance.africa/registration-with-personal-data-protection-office-uganda> says the
certificate is valid one year and renewed online).

**Cross-border transfers — reg. 30.**
> "A data collector, data processor or data controller shall not process or store personal data outside
> Uganda unless the data collector, processor, or controller demonstrates to the PDPO (a) the country outside
> Uganda … has adequate measures in place … at least equivalent to the protection provided for by the Act;
> or (b) the data subject has consented to the processing." (reg. 30(1))
Reg. 30(2) prohibits onward transfer from a third country without the data subject's consent. Reg. 30(4)
requires PDPO to specify countries with adequate protection — **PDPO has not published that list**
(DLA Piper, Uganda chapter). Reg. 30(5): where the destination is not on the list, the burden is on the
controller/processor to prove adequacy.

**DPIA — reg. 12.** "Where the collection or processing of personal data poses a high risk, data collectors,
processors, and controllers must, prior to the collection or processing carry out an assessment of the impact
of the processing…" Reg. 12(2): the DPIA must contain a systematic description of the processing and
purposes, an assessment of risks to personal data and the measures to address them, and any other matter PDPO
requires.

**Security — reg. 32(1):** a controller must ensure any processor "develops and implements appropriate
security measures to safeguard the personal data" (quoted in DataGuidance, p.35ff).

**Breach — reg. 33(1):** notification under s.23(1) "shall be made **immediately after the occurrence** of the
data breach"; reg. 33(3) prescribes content (nature of breach, data affected, categories and approximate
number of data subjects, likely consequences, remedial measures, DPO contact). Reg. 33(4)–(5): PDPO then
guides the controller on dealing with the breach and on notifying data subjects.

**Conflict to flag:** NITA-U's National Information Security Framework 2026 states a "**72-hour** data breach
notification rule under the Data Protection and Privacy Act (2019) and Regulations (2021)"
(<https://www.nita.go.ug/sites/default/files/2026-07/Updated-National%20Information%20Security%20Framework%20%28NISF%29.pdf>,
p.2). The gazetted text I can verify says "immediately", and the Act says "immediately". The 72-hour figure
appears to be a policy aspiration or a mis-transposition of GDPR Art. 33. **Design to the stricter rule
(immediate, and in any event well inside 72 hours).**

**DPO — reg. 47.** DPO duties: regular assessments and audits, serve as PDPO contact point, maintain records
of processing, respond to data subjects. Reg. 47 also requires PDPO to specify which entities must designate
a DPO; **that list has not been published** (DLA Piper).

**Records of processing.** The Act does not impose a GDPR-style Art. 30 record; the Regulations' DPO duty
includes maintaining records of processing (reg. 47(3)(c), quoted in DataGuidance). PDPO's registration form
also captures purposes, retention, recipients and transfers (portal guidance, link above).

---

## 3. PDPO — enforcement, registration practice, cloud guidance

Official site: <https://pdpo.go.ug/>. PDPO sits **under NITA-U** (s.4 DPPA) but "shall not be under the
direction or control of any person or Authority" in performing its functions (s.5(3)). National Director:
Baker Birikujja (PDPO site). Operational since August 2021 (DLA Piper).

**Registration in practice.** Online portal only — organisation details, DPO details, data sources and
categories, purposes and retention, third-party disclosure and **transfers outside Uganda**, security
measures; upload signed Form 3 plus proof of payment; certificate downloadable, no physical certificate
(<https://datagovernance.africa/registration-with-personal-data-protection-office-uganda>). PDPO's home
page states organisations "must register and obtain a certificate from PDPO to process personal data
legally". Annual **compliance report** is also required: PDPO notice of 12 Nov 2026 requires registered
controllers/processors to submit Annual Data Protection and Privacy Compliance Reports by **23 Nov 2026**
(<https://pdpo.go.ug/>).

**Enforcement 1 — Google LLC, decision 18 July 2025** (Complaint No. 08/11/24/6683, *Ssekamwa Frank & 3
others v. Google LLC*). PDPO held that obligations "attach not only to entities physically present in Uganda
but to any entity handling personal data of Ugandan citizens, including those established abroad"; that
registration is mandatory for every qualifying entity until an exemption is gazetted; that **no prior
approval is needed for each cross-border transfer**, but the controller must keep records of the legal basis,
safeguards and justification, available for audit. Google was ordered within 30 days to register, supply DPO
contacts, and evidence its cross-border compliance framework; it was found in breach for failing to evidence
a lawful basis for transfers. PDPO confirmed it cannot award compensation (courts only) but **may issue
administrative fines**. Source: DLA Piper Privacy Matters, 6 Aug 2025,
<https://privacymatters.dlapiper.com/2025/08/uganda-data-protection-regulator-clarifies-compliance-requirements-for-offshore-entities>.

**Enforcement 2 — first criminal conviction, 10 July 2025.** *Nano Loans Microfinance Ltd* director convicted
by the Standards, Utilities and Wildlife Court on a count of **operating without PDPO registration** after a
borrower's photo and contacts were circulated in a debt-collection video; the unlawful-processing count was
resolved by court-sanctioned reconciliation with compensation. Source: Lex Africa (Katende, Ssempebwa),
30 Sep 2025,
<https://lexafrica.com/2025/09/uganda-data-protection-conviction-digital-privacy-enforcement-africa>.
This is the clearest signal that non-registration is enforced criminally, not just administratively.

**Guidance for cloud/hosting providers.** No standalone PDPO cloud-hosting guideline was located. The
operative instruments are: the **Form 3 cross-border undertaking** filed at registration (an undertaking not
to process/store outside Uganda unless the destination has equivalent protection — DLA Piper Privacy
Matters), the s.19/reg. 30 tests, and the Google decision's record-keeping expectation. PDPO's site also
operates a breach-report channel and a public register search.

**Not verified:** a published PDPO list of "adequate" countries; a gazetted registration-exemption notice;
any PDPO-issued administrative fine amount (the Google decision authorised fines but the published outcome is
orders, not a quantified fine).

---

## 4. NITA-U — mandate, National Data Centre, hosting/localisation for government

**Statute.** National Information Technology Authority, Uganda Act, 2009 (Act 4 of 2009):
<https://ulii.org/akn/ug/act/2009/4/eng@2027-12-23>; NITA-U copy:
<https://www.nita.go.ug/laws-and-regulations/nita-u-act-act-no-4-2009>. Functions include regulating and
enforcing IT standards and equipment procurement across government (s.5; quoted as s.5(d) in NITA-U's
IT standards: "To regulate and enforce standards for Information Technology Hardware & software planning,
equipment procurement in all Government Ministries, departments, agencies and Parastatals").

**E-Government Regulations, 2015 (S.I. No. 27 of 2015)** — the instrument that actually governs where
government systems sit. Text:
<https://pmlawhub.com/wp-content/uploads/2026/01/NITA-U-E-Government-Regulations-2015-SI-No.-27-of-2015.pdf>
(gazette supplement, 10 June 2015).
- Reg. 5: NITA-U establishes a national data centre providing "(a) hosting services; (b) data centre
  services; (c) disaster recovery services"; the NDC "shall be linked or integrated with other data centres
  established by a private or public body" (reg. 5(4)).
- **Reg. 10(1): "All public bodies shall use the National Data Transmission Backbone (NBI) and Electronic
  Government infrastructure (EGI) as the primary vehicle for all Government data, Internet and voice
  services."** Public bodies pay NITA-U's board-set rates (reg. 10(3)).
- Reg. 11: NITA-U establishes the e-government PKI "in accordance with the Electronic Signatures Act, 2011".
- Reg. 14: public bodies must keep personal data only for specified lawful purposes and not longer than
  necessary.

**What this means legally.** Reg. 10(1) is mandatory and is a *procurement/routing* mandate (use government
infrastructure as the primary vehicle), not a blanket "data must never leave Uganda" statute. Reg. 5(4)
expressly contemplates integration with private data centres. So the correct characterisation is
**government-first hosting with an integration path**, not absolute localisation.

**National Data Centre services** (<https://www.nita.go.ug/services/technical-services/nita-u-national-data-centre>):
IaaS, PaaS, SaaS (email, collaboration, ERP), Backup-as-a-Service, Disaster Recovery; 99.98% SLA; dual
generators and 150 kVA modular UPS with "at least 72-hour power outage protection"; iris/biometric access
control. NITA-U reported in July 2026 that the NDC and DR centre host **more than 308 government
applications** (<https://ict.go.ug/media/news/familiarisation-visit-highlights-nita-us-digital-progress>).

**Certification gate for selling to government.** NITA-U states: "**All government procurement of IT products
and services must be from NITA-U certified providers**, as mandated by the government"
(<https://nita.go.ug/services/legal-and-regulatory/conformity-assessment-it-products>). Certification is
by conformity assessment (Levels 1–3), at source or before market entry, via the NITA-U IT Certification
Office. NITA-U's 2013 IT Hardware & Software Standards add that preference shall be for "an authorised dealer
licensed and accredited by NITA-U", and that all office-automation software must meet the minimum standards
unless NITA-U grants a written exception
(<https://sironko.go.ug/sites/files/Standards%20-%20IT-Hardware-Software-Standards.pdf>).

**National Information Security Framework / NISP 2026** (NITA-U):
<https://www.nita.go.ug/sites/default/files/2026-07/Updated-National%20Information%20Security%20Framework%20%28NISF%29.pdf>.
Mandatory minimum-security requirements for MDAs, local governments, **Critical Information Infrastructure
operators**, and "other public and private sector entities that process national information" (Preface;
s.1.2). Cloud clause (s.5.2.4.1) requires: CSP compliance with ISO/IEC 27017/27018 or CSA CCM; **"define data
sovereignty, encryption requirements … and the shared responsibility model in all contracts and SLAs"**;
joint IRO/DPO risk assessment before cloud adoption; MFA; verifiable cryptographic erasure on exit; annual
review of SOC 2 / ISO reports. Note it requires *defining* data sovereignty contractually — it does not
itself prohibit foreign hosting.

---

## 5. Electronic Transactions Act, 2011 and Electronic Signatures Act, 2011

**ETA 2011 (Act 8 of 2011)** — text: <https://media.ulii.org/media/legislation/18551/source_file/2011-8.pdf>.
- s.5(1): information shall not be denied legal effect, validity or enforcement solely because it is wholly
  or partly a data message. s.5(3)–(4): writing requirements are met by a data message accessible for
  subsequent reference.
- s.6: where a law requires a signature, the requirement is fulfilled by **an electronic signature**
  (technology-neutral — no certificate required).
- **s.7 integrity/original test:** where a law requires an original, a data message suffices if integrity
  from first generation in final form is intact and it can be displayed; authenticity is assessed on whether
  the information "has remained complete and unaltered, except for the addition of an endorsement and any
  change which arises in the normal course of communication, storage or display".
- **s.8 evidential weight:** admissibility cannot be denied merely because it is a data message; the party
  introducing it bears the burden of proving authenticity (s.8(2)); the court weighs reliability of
  generation/storage/communication, how authenticity was maintained, how the originator was identified
  (s.8(4)); the system's authenticity is presumed where there is evidence it operated properly (s.8(5)).
- **s.9 retention:** an electronic record satisfies a retention duty only if it remains accessible, is kept in
  the format generated/sent/received or a format that accurately represents it, and **enables identification
  of origin, destination, and date and time sent/received**; s.9(3) allows retention by a third-party service
  provider.
- s.11: notarisation/acknowledgement/oath requirements are met only by an **advanced or secure electronic
  signature** of the authorised person.
- s.29: intermediary/service-provider liability shield for third-party material it merely provides access to,
  subject to contract, regulatory obligations and court orders.
- **Exclusions (Schedule 2, via s.3):** wills and codicils; trusts created by will; powers of attorney;
  documents creating or transferring an interest in property that require registration to be effective
  against third parties; negotiable instruments. A document platform must therefore not present itself as
  valid execution for these categories.

**ESA 2011 (Act 7 of 2011)** — text:
<https://media.ulii.org/media/legislation/18460/source_file/16e0c597e715489b/2011-7.pdf>.
- "Advanced electronic signature" = uniquely linked to the signatory, capable of identifying the signatory,
  created with a secure signature-creation device the signatory can maintain, and linked to the data so that
  later changes are detectable (s.2).
- **s.14:** a signature requirement is satisfied by a **digital signature** where it is verified against a
  public key in a **valid certificate issued by a licensed certification service provider**, affixed with
  intent to sign, and the recipient has no notice of breach/misuse. Such a document is "as legally binding as
  a document signed with a handwritten signature" (s.14(2)). s.14(3) preserves other law, so simple
  e-signatures remain possible under ETA s.6.
- s.16: a message bearing a digital signature verified by a licensed CSP's certificate is as valid as a
  written document. s.17: a copy of a digitally signed message is as valid as the original unless a unique
  original was designated. s.18–19: authentication and court presumptions attach to licensed-CSP
  certificates.
- **Practical consequence:** an in-platform signature with an audit trail can satisfy ETA s.6 and support
  s.8 evidential weight, but the *statutory presumptions* and notarisation equivalence (ETA s.11) require a
  certificate from a **licensed CSP** under ESA. Whether any CSP is currently licensed by NITA-U as
  Controller was **not verified** in this pass; NITA-U operates the e-government PKI (E-Gov Regs reg. 11).

**Platform requirements that follow from s.8/s.9 ETA:** tamper-evident version history, integrity hashes,
originator identity binding, and retention metadata (sender, recipient, date/time) — i.e. the audit trail is
not just a feature, it is the evidentiary basis for the document's legal weight.

---

## 6. Computer Misuse Act and national cybersecurity requirements

**Computer Misuse Act, 2011 (Cap. 96)** — <https://ulii.org/akn/ug/act/2011/2/eng@2023-12-31>. Creates
offences for unauthorised access, unauthorised modification, unauthorised disclosure of information, and
includes protection for "protected computers". Amended by the **Computer Misuse (Amendment) Act, 2022**
(<https://bills.parliament.ug/attachments/Computer%20Misuse%20(Amendment)Act,%202022.pdf>), which added
offences around sharing information likely to ridicule/degrade, child data online without consent, and
expanded "protected computer" to systems used for national security, defence/diplomacy/law enforcement,
communications infrastructure, banking and financial services, public utilities, PKI and public safety
(as summarised in NISF 2026, s.1.2).

**National Information Security Policy/Framework (NISF) 2026, NITA-U** — see §4. Relevant to a platform
vendor: it is mandatory for CII operators and entities processing personal data; it mandates an ISMS aligned
to ISO/IEC 27001, incident management, security accreditation, and contractual data-sovereignty terms with
cloud providers. A Ugandan government buyer will therefore require ISO 27001-style evidence, an incident
process, and contractual data-sovereignty/exit terms.

**No standalone cybersecurity Act** was located for Uganda (as at Nov 2026); the framework is
CMA + NITA-U Act/Regulations + NISF policy. **[unverified: a draft Cybersecurity Bill may exist; not
located.]**

---

## 7. Sector rules

### 7.1 Financial services — Bank of Uganda
**Cyber and Technology Risk Management Guidelines, 2024** (in force 1 Dec 2024; applies to institutions
supervised under the Financial Institutions Act 2004 and the MDI Act 2003):
<https://bou.or.ug/uploads/BOU_Guidance_Note_on_Cyber_and_Technology_Risk_Management_DECEMBER_2024_cf607ac891.pdf>.
- Outsourcing (s.3.3): governance of outsourcing agreements, due diligence, monitoring, register of all
  third-party providers including cloud, exit strategies, and contracts must reserve BoU (or designees) a
  right of access to vendor facilities or require internationally recognised certifications.
- **Cloud (s.3.4):** BoU "must be notified of plans to contract with Cloud Service Providers … with
  sufficient lead time of at least three months (90 calendar days)" for a risk assessment and **No-Objection**;
  board approval; cloud register; institutions must "retain logical access over the location of stored and
  processed financial and personal data within CSPs"; cloud storage/processing "must be restricted to
  jurisdictions with laws or international treaties that ensure the same level of protection … as domestic
  legislation"; tenant separation; and **"All SFIs must ensure that they have in place In-country Primary Data
  Centers and Disaster Recovery Sites as stipulated in the Bank of Uganda Directive date 5 November 2015"**.
- **Bottom line:** for banks, in-country primary + DR is a *regulatory requirement*, and foreign cloud use for
  critical services is subject to a 90-day notification and no-objection process.

### 7.2 Health — Ministry of Health
**Uganda Health Data Protection, Privacy and Confidentiality Guidelines, January 2023** (approved 18 Sep
2024): <https://library.health.go.ug/file-download/download/public/1884>; landing page
<https://library.health.go.ug/health-information-systems/digital-health/uganda-health-data-protection-privacy-and-confidentiality>.
- s.5.4 "Processing personal data outside Uganda": a collector/processor/controller **"shall not process or
  store personal data outside Uganda unless … [it] seeks authorisation from the PDPO"**, and the destination
  must have adequate protection at least equivalent to the DPPA.
- s.5.5: health information stored as guided by MoH/DHIM; encryption required; **"All persons and entities
  collecting, processing and storing health data shall be registered by the PDPO"**; MoH maintains a registry
  of third-party processors acting for MoH.
- s.11.3: DPIA required; s.8: controller/processor/DPO governance; s.12: data-sharing restrictions.
- **Legal status:** a ministerial guideline, not a statutory instrument. It is binding on public health
  facilities through MoH authority and is the standard PDPO will apply in the sector; it is **stricter than
  the Act** because it adds a PDPO authorisation step for offshore health data. MoH has reportedly directed
  health facilities to comply, including appointing DPOs (DataGuidance news, 29 Apr 2026:
  <https://www.dataguidance.com/news/uganda-health-facilities-comply-data-protection-law>).

### 7.3 Education
No Ministry of Education and Sports data-protection policy or statutory instrument was located. What exists:
the EMIS platform's own privacy policy (<https://emis.go.ug/privacy-policy>) and a draft ICT-in-Education
policy validated with UNESCO support in 2026
(<https://www.unesco.org/en/articles/uganda-lays-foundation-digital-education-through-validation-draft-ict-education-policy>).
Education data is therefore governed by the DPPA directly — notably **s.8 (children's data requires parental
consent)** and s.9 (special personal data). **[unverified: no sector-specific education data instrument
found.]** Note the contrast with Kenya, where basic education is a "strategic interest" triggering a local
copy requirement (§10).

### 7.4 Public records — National Records and Archives Act
**National Records and Archives Act, 2001 (Act 12 of 2001)**:
<https://ulii.org/akn/ug/act/2001/12/eng@2001-06-15>. Provides for rationalised management of all government
and other public records and archives under one authority, including procedures for disposal of records of no
continuing value and transfer of public records to the archives.
**National Records and Archives (Amendment) Act, 2024**
(<https://bills.parliament.ug/attachments/National%20Records%20and%20Archives%20(Amedment)%20Act,%202024.pdf>):
dissolves the National Records and Archives Agency and mainstreams its functions into the Ministry
responsible for the public service (s.3, s.6), as part of the government agencies rationalisation. Retention
and disposal of government documents therefore remains statutorily controlled — **a document platform holding
public records cannot let users delete at will; disposal must follow the applicable retention/disposal
schedule and Ministry oversight.** The ETA retention conditions (s.9) apply in parallel.

---

## 8. Constitution of Uganda, Article 27 (privacy)

Official consolidated English text (as at 31 Dec 2023): <https://www.uggovagent.ug/constitution/article-27>.
> "(1) No person shall be subjected to— (a) unlawful search of the person, home or other property of that
> person; or (b) unlawful entry by others of the premises of that person.
> (2) No person shall be subjected to interference with the privacy of that person's home, correspondence,
> communication or other property."

Art. 27 is the constitutional root of informational privacy (relied on by DLA Piper and PDPO), but its text
is framed around home/correspondence/property rather than data. The DPPA is the operative data statute;
Art. 27 matters as an interpretive backdrop and as a limit on state access to hosted documents.

---

## 9. Public procurement (PPDA) — what a vendor needs

**Public Procurement and Disposal of Public Assets Act, Cap. 205** (Act 1 of 2003 as revised):
<https://www.ppda.go.ug/wp-content/uploads/2026/03/Public-Procurement-and-Disposal-of-Public-Assets-Act-Cap.-205.pdf>
(also <https://www.finance.go.ug/sites/default/files/2024-09/The-PPDA-Act-Cap.-205.pdf>). The Act provides
for **preference schemes (s.63) and reservation schemes (s.64)** — PPDA confirms preference/reservation for
local providers is lawful under s.50 of the 2003 Act
(<https://www.facebook.com/PPDAUganda/posts/it-is-legal-preference-and-reservation-for-local-providers-is-legal-provided-for/1429026223860259>).
A procuring entity wanting a reservation scheme must apply to PPDA for permission (Act, reservation-scheme
provisions).

**Practical certification stack for government sales:**
1. PPDA-compliant procurement (the buyer runs it; vendor must be bid-compliant).
2. **NITA-U certification** — government "must" procure IT products/services from NITA-U certified providers
   (§4).
3. Compliance with NITA-U IT standards/minimum specifications (2013 standards, still the published baseline).
4. Where hosted for a public body: NBI/EGI as primary vehicle (E-Gov Regs reg. 10(1)); NDC hosting/IaaS/PaaS
   available; PKI for signatures (reg. 11).
5. Data protection registration with PDPO + DPPA compliance evidence (registration certificate is commonly
   requested in bids).
**Not verified:** whether PPDA or NITA-U operates a distinct "local software" certification beyond IT product
conformity assessment; no such scheme was located.

---

## 10. International comparison (positioning only)

**GDPR (Regulation (EU) 2016/679)** — <https://eur-lex.europa.eu/eli/reg/2016/679/oj>. Core: Art. 5 principles
(lawfulness, purpose limitation, **data minimisation**, accuracy, storage limitation, integrity and
confidentiality, accountability); Art. 6 lawful bases; Arts. 44–49 transfers — Art. 45 adequacy decision,
Art. 46 appropriate safeguards (SCCs/BCRs), Art. 47 BCRs, Art. 49 derogations. **No EU-wide localisation
mandate:** transfers are permitted subject to a transfer mechanism. Uganda's s.19 is narrower than GDPR
because it recognises only adequacy or consent — no SCC/BCR equivalent (DataGuidance comparison makes the
same point). So a Ugandan platform cannot rely on "standard contractual clauses" as a transfer basis for
Uganda-origin data; it needs adequacy or consent.

**EU Data Act (Regulation (EU) 2023/2854)** — <https://eur-lex.europa.eu/eli/reg/2023/2854/oj/eng>, applicable
from 12 September 2025. Relevant to sovereignty positioning: Chapter VI creates **switching and portability
obligations for data processing services (IaaS/PaaS/SaaS)**, Art. 28 imposes contractual transparency on
international access/transfer, and **Art. 32 (Chapter VII) addresses unlawful international governmental
access and transfer of non-personal data**. None of this mandates EU-only hosting — it regulates switching,
transparency and foreign governmental access. **Data Governance Act (Regulation (EU) 2022/868)** —
<https://eur-lex.europa.eu/eli/reg/2022/868/oj> — builds data intermediation and public-sector data re-use
structures; again not a localisation mandate. Implication: "sovereign" claims in the EU are about control,
portability and lawful access, not physical location. A credible Ugandan product should make the same
distinction.

**Nigeria — Data Protection Act 2023** (text:
<https://placng.org/i/wp-content/uploads/2023/06/Nigeria-Data-Protection-Act-2023.pdf>). **s.41** prohibits
transfer of personal data out of Nigeria by default; **s.42** permits transfer only where the recipient is
subject to adequate protection, or on specified derogations (contract, consent, legal claims, public
interest), with the Commission able to prescribe further conditions. Analysis: "Section 41(1) … prohibits the
transfer of personal data outside Nigeria by default … [with] exceptions"
(<https://www.inplp.com/publications/cross-border-data-transfer-navigating-compliance-under-the-nigerian-data-protection-act-2023>);
ITIF describes the same default-prohibition structure (<https://itif.org/publications/2025/06/09/nigeria-cross-border-data-transfer-regulation>).
**No general localisation mandate**, but a default-prohibition-plus-adequacy model that is stricter in
practice than Uganda's, because the burden sits on the exporter for every transfer.

**Kenya — Data Protection Act 2019 + ODPC Guidance Note on Cross-Border Data Transfers (2026)**
(<https://www.odpc.go.ke/wp-content/uploads/2026/04/Guidance-Note-on-Cross-border-Data-Transfers.pdf>).
Transfers rest on appropriate safeguards, an adequacy decision, necessity, or consent (ss.48–50 DPA;
reg. 40 General Regulations; guidance §7). **Kenya does mandate limited localisation:** s.50 requires
personal data for the **"strategic interests of the state"** to be processed on a server/data centre in Kenya
or to have **at least one serving copy** in a Kenyan data centre. Reg. 26 deems these to include civil
registration/identity, elections, public finance systems, protected computer systems, **early childhood and
basic education**, and **primary/secondary health care** (guidance §10.0). This is the closest regional model
to a "sovereign document platform" mandate, and it is sector-scoped rather than economy-wide. The guidance also
treats cloud storage abroad as a cross-border transfer and requires due diligence, audit-trail logging and
ongoing monitoring of the CSP (§14).

**Rwanda — Law No. 058/2021 of 13/10/2021** (<https://rwandalii.org/akn/rw/act/law/2021/58/eng@2021-10-15>;
summary: <https://www.dlapiperdataprotection.com/?t=law&c=RW>). **Article 50 requires storage of personal data
in Rwanda**; storage outside Rwanda is permitted only where the controller/processor holds a valid registration
certificate authorising transfer/storage abroad. Article 48 permits transfer only on NCSA authorisation after
proof of appropriate safeguards, or on listed grounds (consent, contract, public interest, legal claims,
vital interests, etc.); Article 49 requires a written transfer contract. **This is a conditional localisation
regime** — the strictest of the four comparators, and the closest analogue to a "sovereignty-by-default"
product story.

**Comparison in one line:** Uganda permits offshore storage with adequacy-or-consent (no localisation law);
Nigeria prohibits by default with derogations; Kenya requires a local copy only for strategic sectors
(including education and health); Rwanda requires in-country storage unless specifically authorised.

---

## 11. Practical bottom line — what the law requires vs what is merely recommended

### (a) A Ugandan SaaS, hosted in Uganda
**Required:** register with PDPO and renew annually (reg. 15; s.29); pay the Schedule 2 fee
(UGX 100,000 per DLA Piper **[unverified from primary]**); appoint/designate a DPO and give effect to reg. 47
duties; publish s.13 notice (recipients, retention, rights); obtain a lawful basis under s.7 (consent or
contract); comply with access (30 days), rectification/erasure (s.16/s.28), objection (s.25) and automated
decision (s.27) timelines; maintain s.20 security and s.21 processor contracts; notify PDPO **immediately** on
a breach (s.23/reg. 33); file the annual compliance report (PDPO deadline 23 Nov 2026); keep records of
processing and of any transfer basis.
**Not required:** in-country hosting as such. Hosting in Uganda is a *commercial/sovereignty* choice, not a
statutory obligation, for a private SaaS. It does, however, remove the s.19/reg. 30 transfer analysis entirely
and simplifies the Form 3 undertaking.

### (b) An institution self-hosting on-premises
**Required:** the same DPPA duties (an on-prem deployment is still processing); s.20 security; s.21 contract
terms if the platform vendor processes data for the institution; s.23 breach notification; s.13 notice; s.16/
s.24/s.28 rights handling. Public institutions additionally: use NBI/EGI as the primary vehicle for
government data services (E-Gov Regs reg. 10(1)); NITA-U-certified products (NITA-U conformity policy);
NISF 2026 minimum controls (ISO 27001-aligned ISMS, incident management, cloud/sovereignty clauses);
records retention/disposal under the National Records and Archives Act (as amended 2024).
**Not required:** a PDPO "self-hosting licence" — none exists. On-prem removes cross-border transfer issues
but **not** registration, DPO, security or breach duties.
**Health institutions:** MoH guidelines s.5.4 add a PDPO authorisation step for any offshore processing, so
on-prem is the path of least resistance; s.5.5 requires PDPO registration for all entities storing health data.

### (c) Foreign clouds (AWS/Azure regions outside Uganda)
**Lawful, but conditional.** s.19 + reg. 30 permit processing/storage outside Uganda only if (i) the
destination has protection at least equivalent to the DPPA **and** the controller can demonstrate this to
PDPO, or (ii) the data subject consents. There is **no prior approval per transfer** (PDPO, Google decision),
but there is a **documentation duty**: legal basis, safeguards and justification must be inspectable during
audits (Google decision). PDPO has **not published** an adequacy list, so in practice the exporter must build
the adequacy case (destination law + contractual safeguards + technical controls) and file the Form 3
undertaking at registration.
**Blocked or heavily conditioned for:**
- **Banks/SFIs:** in-country primary data centre and DR site required (BoU 2024 s.3.4, referencing the
  5 Nov 2015 Directive); foreign cloud for critical services needs 90 days' notice and a BoU No-Objection.
- **Health data:** MoH guidelines require PDPO authorisation before offshore processing/storage (s.5.4).
- **Government/public bodies:** NBI/EGI must be the primary vehicle (E-Gov Regs reg. 10(1)); procurement must
  be from NITA-U-certified providers. A foreign-hosted service is therefore not the default for MDAs, even
  where DPPA would allow it.
**Merely recommended / policy aspiration, not law:**
- "Data must be hosted in Uganda" as a general rule for private sector — **no such statute found**. Any
  product claim that Ugandan law *requires* local hosting for ordinary private documents would be inaccurate.
- NISF 2026's "define data sovereignty" clause is a contractual/controls requirement, not a location mandate.
- The 72-hour breach deadline stated in NISF 2026 is inconsistent with the "immediately" standard in
  s.23/reg. 33(1); treat 72 hours as a ceiling, not a safe harbour.
- A national cloud/localisation policy may be in preparation; **not verified** in this pass.

### Design implications for opendoc (evidence-based)
1. **Hosting-location switch is a compliance feature, not marketing:** a Uganda-region deployment eliminates
   the s.19/reg. 30 analysis; a foreign-region deployment must ship an adequacy/consent record and an
   exportable transfer log (Google decision).
2. **Audit trail must meet ETA s.8/s.9:** originator, recipient, timestamps, integrity proof, retention in
   original or faithfully reproducible format. Without it, documents lose evidential weight.
3. **Signature tiers:** simple e-signature (ETA s.6) vs licensed-CSP digital signature (ESA s.14–19) for
   notarisation-equivalent and presumption-backed signing (ETA s.11). The product should expose which tier was
   used, per signature.
4. **Public-sector mode:** NITA-U certification, NDC/NBI deployment option, NISF controls, records-retention
   rules (no unrestricted hard delete for public records), and a DPO/compliance console.
5. **Sector modes:** bank mode (in-country primary + DR, BoU notification pack), health mode (PDPO
   authorisation workflow, encryption, MoH third-party registry entry).

---

## Open items / not verified
1. Exact Schedule 2 fee amounts in S.I. 21/2021 (image-only gazette); UGX 100,000 is from DLA Piper.
2. Whether PDPO has gazetted any registration exemptions (reg. 15(2)) — none found; Google decision implies
   none.
3. PDPO's list of adequate countries (reg. 30(4)) — not published.
4. Whether a licensed certification service provider currently exists under ESA (NITA-U as Controller) — not
   verified.
5. Education-sector data instrument — none located; DPPA applies directly.
6. Any Ugandan cybersecurity Bill/Act beyond CMA + NISF — not located.
7. Any national data-localisation policy in draft — not located.

## Suggested next steps
- Request from PDPO: (a) Schedule 2 fee confirmation, (b) any reg. 15(2) exemption notice, (c) adequacy list
  status, (d) the Form 3 cross-border undertaking template.
- Confirm with NITA-U: certification scope for software/SaaS (not just hardware), and NDC onboarding terms for
  a private-sector SaaS serving MDAs.
- For bank/health deals, obtain BoU's 5 Nov 2015 Directive text and MoH's ICT Policy Guidelines referenced in
  the 2023 health guidelines.
