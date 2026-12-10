# VisionSIS Integrations Hub: module design and connector catalogue

**Date:** 2026-12-10
**Status:** Approved by Ali on 2026-12-10, with the choices recorded in section 10. Nothing here is built yet.
**Belongs with:** the approved architecture design (section 9a), the Phase 0 foundation plan (Task 14 builds the framework this module grows from), and the integrations research document.

**How to read the API details.** Connection facts for Canvas, Moodle, Blackboard, Brightspace, Google Classroom, Microsoft School Data Sync, Microsoft Graph class creation, CourseKey, the Clearinghouse, the IRS and text-message registration were checked against vendor documentation on 10 December 2026 (search extracts, not full reads). Everything else (endpoint names, permission names, vendor setup steps) is from general knowledge of these products and must be confirmed against the vendor's current documentation when that connector is built. Each connector's first build task is "read the current docs and correct this section".

---

## 1. What this module is

The Integrations Hub is the one place where VisionSIS meets every outside system. A school administrator opens it, picks a product from a catalogue, follows a short setup, and from then on the two systems stay in step. Support staff open the same place to see what moved, what failed and why.

**Goals**

- One way to connect, whatever the vendor: same screens, same log, same rules.
- A school can connect its own tools without a developer for anything in the catalogue.
- Nothing moves silently. Every exchange is recorded, previewable before it runs, and repeatable.
- Other vendors can build their own connection to VisionSIS through a public API, webhooks and a sandbox.
- A new connector is a small, isolated piece of code that an AI agent can build and test alone.

**Not goals**

- No scripting language for schools. Automation stays a menu of triggers and actions.
- No copy of the outside system's data beyond what VisionSIS needs.
- No connector decides business rules. Billing decides what a payment means; the connector only delivers it.

**What would make it a failure even if it works**

- A sync that overwrites a staff member's manual correction without saying so.
- One school's credentials or data ever reaching another school.
- A failed exchange that nobody is told about.
- A different setup screen and vocabulary for every vendor.

## 2. Approaches considered

| Approach | What it means | Trade-off |
| --- | --- | --- |
| A. One hub module with capability contracts (chosen) | The hub owns connections, credentials, scheduling, logs, mapping and the catalogue. Each domain module (billing, enrollment, attendance) defines a small contract such as "payment provider". Connectors implement contracts. | More design up front. Every later connector is cheap, and schools get one consistent place. |
| B. Each module writes its own connections | Billing talks to Authorize.Net directly, enrollment to Canvas, and so on. | Fast for the first two. By the tenth there are ten logs, ten credential stores and ten setup screens. This is the pattern that hurts in existing SIS products. |
| C. Rely on an outside integration platform | VisionSIS exposes an API and leaves all connections to Zapier, Power Automate or a paid integration service. | Least to build. Schools pay extra, sensitive data flows through a third party, and regulated exchanges (payments, federal files) cannot be done this way. |

A is chosen. C remains available to schools as an extra, through the public API.

## 3. What people see

| Screen | Who uses it | What it does |
| --- | --- | --- |
| Catalogue | School administrator | Every available connector, grouped by category, with what it does, what it needs and whether it is connected. |
| Connection setup | School administrator | A guided setup per connector: vendor-side steps in plain words, credential entry, a test button, then options. |
| Mapping | School administrator, registrar | Tables that match VisionSIS codes to the other system's codes (terms, roles, grade scales, ledger accounts, statuses). Unmapped values are listed and block only the records that use them. |
| Preview | Anyone who runs a sync | Shows what the next run would create, change and remove, before anything is sent. |
| Activity | Administrator, support | One log for every exchange in both directions: when, what, result, error text, retry. Filter by connector, person or record. |
| Health | Administrator | Per connection: last success, next run, failures waiting, credentials about to expire. Problems also raise a notification. |
| File exchange | Registrar, business office, aid office | Scheduled and manual files: what was produced, delivered, acknowledged or rejected, with the returned error file attached. |
| Developer | School IT, outside vendors | API keys with chosen permissions, webhook subscriptions, delivery history, sandbox access, API reference. |
| Data sharing register | Administrator, compliance | Which student data each connection sends to which company. Supports privacy reviews and records requests. |

On a student, course, payment or other record, an "Outside systems" panel shows that record's IDs in each connected system and its recent exchanges.

## 4. Building blocks

### 4.1 Connector

A connector is one folder of code with a manifest and one or more capability implementations.

The manifest states: key, name, category, version, the capabilities it implements, how it authenticates, the credential fields, the setup steps shown to the school, the settings it offers, the vendor permissions it needs, the data it sends (for the data sharing register), its rate limits, and whether it supports a vendor sandbox.

### 4.2 Capabilities

A capability is a small contract owned by the domain module that needs it. The hub supplies the plumbing; the domain module supplies the meaning.

| Capability | Owned by | What a connector must do |
| --- | --- | --- |
| Identity provider | Platform | Sign people in (OpenID Connect or SAML). |
| Directory provisioning | Persons | Create, update, suspend accounts and group memberships in the school's directory. |
| Roster sink | Enrollment | Receive terms, courses, sections, people and enrollments; report what it created. |
| Grade source | Grading | Return final grades, and optionally assignment scores, for a section. |
| Attendance source | Attendance | Deliver attendance for a class meeting in minutes, with its origin. |
| Meeting provider | Scheduling | Create and cancel online meetings for class sessions; return participant reports. |
| Applicant source | Enrollment | Deliver accepted applicants; receive status updates back. |
| Payment provider | Billing | Start a hosted payment, report the result, refund, void, store a token, return settlement reports. |
| Ledger export | Billing | Accept a summarised journal; return the accounting system's reference. |
| Message sender | Notifications | Send email or text; report delivery, bounce, reply and opt-out. |
| Signature provider | Documents | Send a filled document for signing; return the signed file and audit trail. |
| File store | Documents | Copy documents to the school's own storage. |
| Aid servicer | Financial aid | Send enrollment and charge data; receive awards, disbursements and refunds. |
| Compliance file | Compliance | Produce a file in a mandated layout; deliver it; process the response. |
| Transcript delivery | Records | Receive orders; deliver transcripts; report status. |
| Credential issuer | Records | Issue a verifiable credential for an award. |
| Calendar feed | Scheduling | Publish schedules to personal calendars. |
| Roster file | Enrollment | Produce a configurable roster file for systems with no API. |

### 4.3 Authentication kinds

| Kind | Used by | Notes |
| --- | --- | --- |
| OAuth 2 with administrator consent | Microsoft, Google, Canvas, QuickBooks, Xero, Salesforce, HubSpot, Zoom, DocuSign | The school's administrator approves once; VisionSIS stores and refreshes tokens. |
| OAuth 2 client credentials | Microsoft Graph app-only, OneRoster 1.2, Zoom server apps, Brightspace | Key and secret entered by the school. |
| OAuth 1 signing | OneRoster 1.1 consumers that still require it | Kept only for compatibility. |
| API key or token | Moodle, Twilio, SendGrid, Stripe, Authorize.Net, CourseKey | Stored encrypted; shown once. |
| Signed tokens with key pairs | LTI 1.3 | VisionSIS publishes its public keys; rotates them on a schedule. |
| Secure file transfer keys | Clearinghouse, bookstores, some servicers | Key pair per connection. |
| Service account with delegated authority | Google Workspace | The school authorises specific scopes for the service account. |

All secrets use the per-institution encryption from Phase 0. The API never returns a secret after it is saved.

### 4.4 Sync engine

- **Triggers:** an event inside VisionSIS (student enrolled), a schedule (nightly), an incoming webhook, or a person pressing Run.
- **Full and delta:** every roster-type connector supports a full comparison and a changes-only run. Delta runs are the default; a full comparison runs weekly to catch changes made on the other side.
- **Identity map:** each VisionSIS record's ID in each outside system is kept in the single external ID table. Connectors never match by name.
- **Ownership:** VisionSIS only changes or removes outside records it created. Anything made by hand on the other side is left alone and reported.
- **Conflict rule per field:** each mapped field has one owner (VisionSIS or the other system). The owner always wins and the loser's change is logged, never silently dropped.
- **Preview:** any run can be executed as a preview that writes nothing.
- **Safety limit:** a run that would remove or deactivate more than a set share of records (default 10%) stops and asks a person to confirm.
- **Rate limits and retries:** each connector declares its limits. Failures retry with growing delays; after the last attempt the item waits in a failed list with a Retry button.
- **Repeat safety:** every outgoing change carries a key so that sending it twice has the effect of sending it once. Every incoming message is checked against keys already seen.

### 4.5 Webhooks, files and the public API

- **Outgoing webhooks:** signed, retried for 24 hours, with delivery history and a replay button. Event list is generated from the same events modules already publish.
- **Incoming webhooks:** one address per connection; signature verified with that connection's secret; processed once.
- **File exchange:** layouts are defined as data (fields, widths, formats, rules), so a new award year is a new layout version, not new code. Delivery by secure file transfer, HTTPS upload or manual download. Response files are matched to what was sent.
- **Public API:** the same generated contract the web app uses. Keys belong to one institution and carry chosen permissions. Versioned, rate limited, with a sandbox school of invented data.

### 4.6 Data kept by the hub

| Table | Holds |
| --- | --- |
| integration_connection | One row per connected product per school: connector, status, encrypted credentials, settings. (Phase 0) |
| integration_log | Every exchange attempt. (Phase 0) |
| integration_mapping | Code and field mappings per connection. |
| integration_schedule | When each sync or file runs. |
| integration_run | One row per run: trigger, preview or real, counts created, changed, removed, failed. |
| integration_item | Items that failed and wait for retry or a decision. |
| external_id | VisionSIS record to outside ID, per system. (Core) |
| webhook_subscription, webhook_delivery | Outgoing webhooks and their history. |
| api_key | Public API keys, hashed, with permissions. |
| file_layout, file_exchange | Layout versions; files produced, delivered and acknowledged. |
| data_sharing_entry | What data each connection sends to whom. |

All are institution-owned tables under the Phase 0 rules (row security, audit, no delete).

## 5. Connector catalogue

Each entry gives the API, how the school sets it up, and what moves. "Setup" lists the vendor side first, then VisionSIS.

### 5.1 Microsoft 365 and Teams

One Microsoft connection covers six jobs. The school registers (or approves) one application in its Microsoft Entra tenant and grants only the permissions for the jobs it switches on.

**Setup, once per school**

1. A Microsoft administrator opens the VisionSIS setup screen and chooses the jobs wanted.
2. VisionSIS shows the exact permissions those jobs need and sends the administrator to Microsoft's consent screen.
3. The administrator approves. Microsoft returns to VisionSIS, which stores the tenant ID and tokens.
4. VisionSIS runs a test for each job and shows a tick or the missing permission.
5. The administrator maps VisionSIS campuses to Microsoft schools and picks naming rules for classes and mail addresses.

| Job | Microsoft API | Permissions (application type, administrator consent) | What moves |
| --- | --- | --- | --- |
| Sign-in | OpenID Connect | Sign-in and basic profile | People sign in to VisionSIS with their school account. |
| School accounts | Microsoft Graph users, groups, licences | User and group write | Create the student's account and mailbox when they start; add to groups; assign licence; suspend at exit. |
| Teams classes | Microsoft Graph education API: schools, classes, members, teachers | EduRoster.ReadWrite.All | A class per section with its teachers and students, kept in step with adds and drops. |
| Class meetings and attendance | Microsoft Graph online meetings and attendance reports | Online meeting write, attendance report read, limited to chosen organisers by a Teams policy | A Teams meeting per online class session; after each session the participant report feeds the attendance source with join and leave times. |
| Assignments and grades | Microsoft Graph education assignments and submissions | Education assignments read | Scores from Teams Assignments flow to grading as a grade source. |
| Email and calendar | Microsoft Graph mail and calendar | Mail send for one shared mailbox; calendar write | Notifications sent from the school's own address; class schedules on personal calendars. |

**Points to respect**

- Creating a class through the education API creates the Microsoft 365 group with class features, but not the team itself. The team is created from that group in a second step, or by the teacher in Teams. Microsoft has tightened what application-only access may do when creating class teams and notebooks, so the connector must follow Microsoft's current provisioning guidance and test it on every release.
- **Second route, no code:** Microsoft School Data Sync. It pulls from VisionSIS's OneRoster service (once VisionSIS is on Microsoft's provider list) every 12 hours, or takes CSV files in its v2.1 layout. VisionSIS offers both: the direct route for speed and control, and the School Data Sync export for schools that already run it.
- **Third route:** VisionSIS as an app inside Teams (a tab showing the student's schedule, balance and attendance). Later, after the LTI tool exists.
- Meeting attendance is evidence, not truth: a joined device is not always an attentive student. The attendance module decides how minutes become attendance; the school sets the rule.

### 5.2 Google Workspace and Classroom

| Job | Google API | Authorisation | What moves |
| --- | --- | --- | --- |
| Sign-in | OpenID Connect | Standard | Sign-in with the school Google account. |
| School accounts | Admin SDK Directory | Service account with authority delegated by the school's administrator, limited scopes | Create and suspend accounts; place in organisational units and groups. |
| Classroom classes | Classroom API: courses, teachers, students, invitations | Same service account, Classroom scopes | A course per section; teachers and students added and removed. |
| Classroom grades | Classroom API coursework and student submissions | Same | Scores to grading. |
| Official roster and grade sync | OneRoster 1.1 or 1.2 served by VisionSIS | Google connects only SIS vendors that pass its published tests and join as partners; the school needs a paid Education edition | Teachers import rosters and export grades from inside Classroom. |
| Meet attendance, Calendar, Drive, Gmail | Reports API, Calendar API, Drive API, Gmail API | Same service account, added scopes | Meeting participation to the attendance source; schedules on calendars; optional document copies; mail from the school's address. |

**Setup:** the Google administrator creates nothing by hand. VisionSIS shows its service account ID and the list of scopes; the administrator pastes both into the domain-wide delegation screen in the Google Admin console; VisionSIS tests each job.

### 5.3 Learning platforms

| Connector | API and authorisation | Setup at the vendor | What moves | Schedule |
| --- | --- | --- | --- | --- |
| Canvas | REST API and SIS Imports API. Access token for an administrator-level service user, or a developer key with OAuth. | Create a service user with SIS import and grade permissions; issue a token; note the root account ID. | Out: users, terms, courses, sections, enrollments as diffed CSV batches; single adds and drops live. In: final grades, last activity date. | Live for adds and drops; nightly diffed batch; weekly full comparison. |
| Moodle | Web services (REST). Token for a web-service user. Optional: Moodle reads a VisionSIS enrollment view through its external-database plugin. | Enable web services; create a service with the user, course, enrolment and grade functions; issue a token. | Out: users, courses from a template, enrollments, role changes. In: course grades. | Same as Canvas. |
| Blackboard | SIS Integration Framework, Snapshot Flat File posted over HTTPS; REST API for grades. | Create a Snapshot Flat File integration; copy its endpoint addresses and shared credentials. | Out: users, courses, memberships as delimited files. In: grades. | Nightly files; grades at term end. |
| Brightspace | Its integration pack pulls from VisionSIS's OneRoster service; grade export back through OneRoster. | Add a OneRoster source in the integration pack with VisionSIS's address, key and secret; map roles and organisation levels. | Out: full roster. In: grades as results. | On Brightspace's schedule. |
| Schoology | OneRoster consumer. | Add VisionSIS as the OneRoster provider. | Roster out; gradebook in. | On Schoology's schedule. |
| Any OneRoster product | OneRoster 1.1 and 1.2, REST and CSV, served by VisionSIS. | Enter VisionSIS's address, key and secret. | Rostering out; gradebook results in (push accepted). | Consumer's schedule. |
| VisionSIS as an LTI tool | LTI 1.3 with membership and grade services. | Register VisionSIS as a tool in the platform with its keys and launch address. | VisionSIS screens (attendance, balance, progress) open inside the course. | On launch. |
| VisionSIS as an LTI platform | LTI 1.3 platform role. | Register each outside tool in VisionSIS. | Publisher and exam tools launch from the Learning module; scores return. | On launch. Phase 11. |

For every platform the school chooses, per section, whether the platform course is created automatically, and from which template.

### 5.4 Online meetings

| Connector | API and authorisation | What moves |
| --- | --- | --- |
| Zoom | REST API, server-to-server OAuth app created by the school's Zoom administrator; webhooks for meeting ended and participant events. | Meeting per online session under the instructor's Zoom user; participant report (join, leave, duration) to the attendance source; recording link to the section. |
| Microsoft Teams | See 5.1. | Same. |
| Google Meet | See 5.2. | Same. |

### 5.5 Payments

| Connector | API and authorisation | Setup | What moves |
| --- | --- | --- | --- |
| Authorize.Net | Hosted payment page and client-side tokenising library; transaction API; customer profiles for saved methods; webhooks; settled-batch reports. API login ID and transaction key. | Create keys in the merchant interface; add the VisionSIS webhook address; set a signature key. | Card and bank payments, refunds, voids, saved payment methods for plans, daily settlement for reconciliation. |
| Stripe | Hosted checkout and payment elements; payment intents; customers; webhooks; payout reports. Restricted API key. | Create a restricted key; add the webhook address. | The same, plus more payment methods. |
| PayPal and Braintree | Hosted fields and checkout; webhooks. | Create app credentials. | The same. |
| Payment suites (TouchNet, Transact, Nelnet, Flywire) | They call VisionSIS's public API. | The suite's team configures its side with a VisionSIS API key. | They read balances and charges; post payments, plan enrolments and refunds. |

Card numbers never enter VisionSIS in any of these. Each school uses its own merchant account; VisionSIS never holds the money.

### 5.6 Accounting

CCI has no accounting system to connect to, and Ali asked for accounting inside VisionSIS. So for CCI the first "accounting connector" is VisionSIS itself: a built-in finance ledger, a new module described in section 10. The connectors below stay in the catalogue for schools that already keep their books elsewhere.

| Connector | API and authorisation | What moves |
| --- | --- | --- |
| Journal file (any system) | CSV in a layout the school picks from a list or defines. | Daily and monthly journals for manual import. |
| QuickBooks Online | Accounting API, OAuth 2 with administrator consent; chart of accounts read; journal entry write. | Accounts pulled for mapping; journals posted; the QuickBooks reference stored on each journal. |
| Xero | Accounting API, OAuth 2. | The same. |
| Sage Intacct | Web services with a sender ID and company user. | The same, with dimensions for campus and program. |
| NetSuite | REST web services with token-based authentication. | The same, with subsidiaries and classes. |
| Dynamics 365 Business Central | REST API through Microsoft Entra. | The same. |

### 5.7 Messaging

| Connector | API and authorisation | Setup | What moves |
| --- | --- | --- | --- |
| Email relay (SendGrid, Amazon SES, Mailgun, Postmark) | Send API with API key; delivery webhooks. | Verify the school's sending domain by adding the provider's records to the school's DNS. | Messages out; delivered, bounced, complained back. |
| Microsoft 365 or Google mail | See 5.1 and 5.2. | Shared mailbox or delegated sender. | Messages out from the school's own mailbox. |
| Twilio | Messaging API; status and inbound webhooks; registration API for carrier brand and campaign. | VisionSIS registers the school as its own brand and campaign from details the school enters (legal name, tax ID, website, opt-in wording, privacy and terms links, sample messages). | Texts out; delivery, replies, STOP and HELP back. Opt-outs are stored on the person and always honoured. |
| TrueDialog (CCI today) | REST messaging API with account credentials; delivery and inbound callbacks. Details to be confirmed against TrueDialog's current documentation. | Use CCI's existing TrueDialog account and registered numbers; add the VisionSIS callback address. | Texts out; delivery, replies and opt-outs back. First text connector built. |
| RingCentral (CCI today) | Messaging and call-log APIs, OAuth. | Create an app in the RingCentral developer console; authorise it for the school account. | Texts, call logging and click-to-call on the student record. |
| Bandwidth, Telnyx | Messaging APIs. | As Twilio. | As Twilio. |

### 5.8 Documents and signatures

| Connector | API and authorisation | What moves |
| --- | --- | --- |
| DocuSign | eSignature REST API, OAuth; embedded signing; completion webhooks. | Filled agreement out; signed PDF and certificate back to the student's documents. |
| Adobe Acrobat Sign | REST API, OAuth; webhooks. | The same. |
| Dropbox Sign | REST API, API key; callbacks. | The same. |
| airSlate (CCI today) | REST API, OAuth. | The same. First signature connector built. |
| SharePoint, OneDrive, Google Drive | Microsoft Graph and Drive API through the existing Microsoft or Google connection. | Optional copies of stored documents in a folder per student. |

### 5.9 Admissions and CRM

| Connector | API and authorisation | What moves |
| --- | --- | --- |
| Applicant intake API (any CRM) | VisionSIS public API with a key limited to intake. | Accepted applicant in, exactly once per CRM record ID; status events back by webhook. |
| Microsoft Dynamics 365 | Dataverse Web API through Microsoft Entra application access; a Power Automate flow or webhook on stage change. | Opportunity at the enrolled stage becomes an applicant in VisionSIS; student ID and status written back to the record. |
| Salesforce | REST API with a connected app; platform events or flows. | The same. |
| HubSpot | CRM API with a private app token; webhooks. | The same. |
| Entrance exams | Vendor API or score file import. | Score and result against the program's entry requirement. |

### 5.10 Attendance and clinical

| Connector | API and authorisation | What moves |
| --- | --- | --- |
| Attendance source API | VisionSIS public API, key limited to attendance. | Any device or product posts attendance for a class meeting in minutes, with its origin. |
| CourseKey | CourseKey reads VisionSIS's API for campuses, terms, schedules, courses and people, and posts attendance. Either party can run the connection. | Roster out; attendance in. |
| Time clocks and badge readers | Device vendor's export or API into the attendance source API. | Clock-in and clock-out pairs. |
| Clinical placement (Trajecsys, Typhon, CORE ELMS, Exxat) | File or API. | Cohorts out; clinical hours and skills sign-offs in. |

### 5.11 Financial aid and compliance files

| Connector | Exchange | What moves |
| --- | --- | --- |
| Aid servicer (one contract, an adapter per servicer; Campus Ivy first, as CCI's servicer) | API where offered, otherwise scheduled files. | Out: identity, program, enrollment dates, status changes, hours, charges. In: awards, disbursements, refunds, verification status. |
| National Student Clearinghouse | Enrollment and degree files by secure file transfer; error report back. | Enrollment status for every aided student on the school's schedule; graduates after each award date. |
| IRS 1098-T | IRIS: XML application-to-application, or a file for portal upload or a filing vendor. | One return per student per tax year; corrections. |
| IPEDS, state and accreditor reports | Produced files and on-screen figures. | Annual statistics. |
| Federal aid records (COD) | Common Record XML through the school's federal mailbox. | Only if in-house aid packaging is built later. |

### 5.12 Identity, hubs and K-12

| Connector | API and authorisation | What moves |
| --- | --- | --- |
| Okta and other identity platforms | OpenID Connect or SAML; SCIM 2.0 served by VisionSIS. | Sign-in; accounts created in VisionSIS by the identity platform. |
| Clever | Clever reads VisionSIS through its SIS partner connection or OneRoster. | Rosters to every app the district uses; sign-in through Clever. |
| ClassLink | OneRoster served by VisionSIS. | The same. |
| Ed-Fi and state systems | Ed-Fi API or state file layouts. | State reporting. K-12 pack. |

### 5.13 Records, data and automation

| Connector | API and authorisation | What moves |
| --- | --- | --- |
| Transcript services (Parchment, Clearinghouse) | Order API or files. | Orders in; transcripts out; status back. |
| Digital credentials (Credly, Accredible, Parchment) | Issue API. | Award out; credential link back. |
| Reporting copy | Read-only database views or an export API. | The school's own data for Power BI, Tableau and warehouses. |
| Zapier, Make, Power Automate, n8n | Public API and webhooks; a published connector later. | Whatever the school builds. |
| Roster file | Configurable CSV on a schedule by secure file transfer. | Library, bookstore, survey and other systems with no API. |
| Assistant tools | A tool interface over the public API. | An AI assistant reads and acts under the signed-in person's permissions; every action audited. Later. |

## 6. How a school connects something

The same seven steps for every connector:

1. **Choose** the product in the catalogue and read what it will send and receive.
2. **Prepare the vendor side** by following the steps shown (create a key, approve permissions, add an address).
3. **Enter credentials** and press Test. Each job shows a tick or a specific fix.
4. **Map** codes: terms, roles, statuses, grade scales, ledger accounts. VisionSIS proposes matches by name; a person confirms.
5. **Preview** the first run. Nothing is sent. The preview lists what would be created, matched to existing outside records, or skipped.
6. **Go live** for one program or one term first, then everything.
7. **Watch** the Health screen. Failures raise a notification to the people the school names.

Disconnecting stops all exchange at once, keeps the history and the ID map, and never deletes anything on the other side.

## 7. Build order

| Phase | Hub work | Connectors that arrive |
| --- | --- | --- |
| 0 | Connections, encrypted credentials, one log, retries, repeat-safe receiving, test button (Task 14) | Microsoft and Google sign-in |
| 1 | Catalogue, setup screens, Health, message sender contract | Email relay, Microsoft and Google mail |
| 2 | Public intake API, API keys, incoming webhooks | Applicant intake, Dynamics 365 |
| 3 | Directory provisioning contract | Microsoft and Google school accounts |
| 4 | Sync engine, mapping, preview, ID map panel, roster and attendance contracts | Canvas, OneRoster service, Teams classes, Google Classroom courses, attendance source API, CourseKey, Zoom and Teams meetings |
| 5 | Grade source contract | Canvas, OneRoster gradebook, Teams and Classroom grades |
| 6 | Payment and ledger export contracts, settlement matching | Authorize.Net, built-in finance ledger, journal file; Stripe and QuickBooks Online on demand |
| 7 | Signature contract, text registration flow | airSlate, TrueDialog, RingCentral; other signature and text connectors on demand |
| 8 | File exchange service, layout versions | Clearinghouse, 1098-T, IPEDS |
| 9 | Outgoing webhooks, public API opening, sandbox, Developer screens, data sharing register | Campus Ivy, payment suites, automation tools |
| 11 to 14 | LTI platform role, pack connectors | Publisher tools, university, K-12 and resource connectors |
| On demand | None | Moodle, Blackboard, Xero, Sage Intacct, NetSuite, Salesforce, HubSpot, transcript and credential services |

Each connector is its own small plan: read the vendor's current documentation, write the manifest, implement the contracts against a recorded vendor sandbox, pass the shared connector test suite (credentials, test button, preview, repeat safety, rate-limit behaviour, failure and retry), then ship.

## 8. Rules every connector must follow

- Least access: ask the vendor only for the permissions the switched-on jobs need.
- Send the minimum data. No government ID numbers leave VisionSIS through any connector except the mandated compliance files.
- Never match people by name alone.
- Never delete on the other side; deactivate, and only what VisionSIS created.
- Every exchange is logged with the record it concerned.
- A vendor outage never blocks work inside VisionSIS; changes queue and send later.
- Vendor-specific words stay inside the connector. Screens use VisionSIS terms.

## 9. Open questions

1. **How far built-in accounting goes.** Student money only (recommended first cut, described in section 10), or also vendor bills, payroll and expenses? The second is a much larger product.
2. **CourseKey.** Decision deferred. Until then the attendance source API accepts CourseKey like any other source.
3. **TrueDialog and RingCentral.** Which one sends which kind of text (for example bulk notices from one, staff conversations from the other)?
4. **Vendor access.** TrueDialog, Campus Ivy and airSlate API details must be read from their current documentation, and each vendor asked for API or test access on CCI's account, before those connectors are planned.

## 10. Approval record

Approved by Ali on 2026-12-10 with these choices.

| # | Question | Ali's choice | What it changes |
| --- | --- | --- | --- |
| 1 | Classes at CCI | Canvas for classes; Teams for meetings, accounts and mail | The Teams class-per-section job stays in the catalogue but is switched off for CCI. |
| 2 | Products CCI uses | Accounting: none, wanted inside VisionSIS. E-signature: airSlate. Text messaging: TrueDialog and RingCentral. Aid servicer: Campus Ivy. Payments: Authorize.Net. | These are the first connector built in each category. Accounting becomes a built-in module (below). |
| 3 | CourseKey | Decide later | No CourseKey-specific work until decided. |
| 4 | 1EdTech membership and certification | Not for now | The OneRoster service is still built in Phase 4, uncertified. Google Classroom's official roster and grade sync, Microsoft School Data Sync's provider list and Brightspace may refuse an uncertified SIS. CCI is not affected: Canvas and Teams connect directly. |
| 5 | Legal view on federal third-party servicer status | Ali will arrange it before other schools' aid data is handled | Nothing for CCI's own data. |
| 6 | Verdict | Approved | This design is the basis for the hub's build plans. |

### Built-in finance ledger (new from this approval)

The student ledger says what each student owes and has paid. The finance ledger says what the school has earned, holds and is owed in total. VisionSIS already plans the first; this adds the second, so CCI needs no outside accounting product for student money.

First cut, delivered with billing in Phase 6:

- A chart of accounts per school, started from a template the school can edit.
- Automatic daily journals from the student ledger, using the mapping of charge types, payment methods and fund sources to accounts.
- Manual journals with a second person's approval.
- Deposits, and matching them to bank statement lines.
- Accounting periods that can be closed and, with permission, reopened.
- Reports: trial balance, income by program and campus, money owed by age, tuition billed but not yet earned.
- Journals and reports exportable as files for an outside accountant or auditor.

Not in the first cut until Ali decides (section 9, question 1): vendor bills, payroll, staff expenses, tax filings and full financial statements.

Campus Ivy belongs to Portico, a group that also sells its own SIS. The servicer contract in VisionSIS stays vendor-neutral so a second servicer can be added without rework.
