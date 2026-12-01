# DIFM IT Hub

A web-based IT service management platform for an in-house IT team. It covers the same ground as commercial ITSM suites, with its own design and code:

| Module | What it does |
|---|---|
| **Service desk** | Incidents, service requests, problems and changes. Categories, priorities, SLA timers (response and resolution), assignment, a public reply/internal note thread, an activity history, and close/reopen by the requester |
| **Self-service portal** | Employees sign in, raise tickets, follow their tickets, see the equipment issued to them and report a problem with a specific item |
| **Asset inventory** | Laptops, desktops, monitors, phones, printers, network gear, licences and accessories. Auto-generated asset tags (`LAP-0007`), serial numbers, vendor, cost, warranty tracking and location |
| **Equipment assignment** | Check out to an employee (condition, accessories, expected return), check in (condition, then back to stock, repair, retired or lost), full history per asset and per person, and a **printable handover form** with terms and signature lines |
| **Projects** | IT projects with lead, budget, timeline, team members and a drag-and-drop task board (To do, In progress, Review, Done) |
| **People & organisation** | Employees, employee codes, departments, **designations with grade levels**, reporting line, location and access role |
| **Reports** | SLA compliance, average first-response and resolution time, technician performance, tickets by department, asset value by type, and CSV exports (tickets, assets, assignments, people) |
| **Administration** | SLA policies, ticket categories, asset types and tag prefixes, user management, and an audit log of every change |
| **Knowledge base** | Self-help articles for staff and internal articles for IT, with search and suggestions as people type their problem |

## What's new in version 2

| Feature | Why it matters |
|---|---|
| **Business-hours SLA** | SLA timers count working hours only (your days, hours, time zone and public holidays), and **pause while a ticket is On hold**. Critical tickets stay 24×7. Overdue figures are now accurate. |
| **Assignment rules** | New tickets go to the right person automatically, by category, priority or type: one person, or shared across a team (fewest open tickets first). |
| **Saved replies** | One-click replies with placeholders such as `{{requester_first_name}}` and `{{ticket_number}}`. Shared team replies, plus each technician's own. |
| **Customer satisfaction (CSAT)** | One-click ratings in the "resolved" email and in the portal. CSAT is shown on the dashboard, in reports and per technician, and ratings of 1 or 2 out of 5 alert the team. |
| **Knowledge base** | Articles in simple Markdown, public or IT-only, draft or published. Ranked full-text search; "Was this helpful?" votes; staff get **suggested articles as they type their problem**; technicians can link articles into replies. |
| **Asset QR labels** | Print labels on standard A4 sheets of 21 (63.5 × 38.1 mm, e.g. Avery L7160). Scanning one takes IT to the asset record and staff to "report a problem with this device". |
| **Automatic backups** | Nightly verified backups (database, files and the 2FA key), 14 kept, a Backups page, and a safe restore command. |
| **Automated tests** | `npm test` runs nearly 300 end-to-end checks against throwaway copies of the app in about 15 seconds. |

## Employee portal (for site teams and all staff)

A simple, phone-friendly page at **`/portal`** (for example `https://ithub.yourcompany.com/portal`) where anyone can report an IT problem and follow their tickets.

- **Sign in with employee number + name.** No password. With *Keep me signed in* ticked (the default), the device remembers them for **180 days after their last visit**, so most people sign in once. On shared computers they untick it and are signed out when the browser closes.
- **Their details are saved:** location (site, cabin, floor) and phone are stored on their profile and pre-filled next time. IT sees them on every ticket.
- **Reporting a problem:** they pick a tile (Laptop, Email, Printer, Wi-Fi, Password, Software, Request equipment, Other), describe it, choose how badly it affects them, and can **take a photo** with their phone. They get a ticket number, can follow IT's replies, add information, and confirm a fix or reopen.
- **New people (common on sites):** if their employee number isn't in IT Hub yet, they can **register themselves**. They can report problems straight away, but show as **Unverified** until IT confirms them under **People → Waiting for verification → Verify employee**. Turn self-registration off under **Settings → Employee portal** if HR keeps IT Hub up to date.
- **No email needed:** site staff without an email address are fully supported. IT can also add them under *People → Add user* with just a name and employee number.
- **Name matching** ignores capitals, extra spaces and middle names (*"sara mansoori"* matches *Sara Al Mansoori*), but first and last name must both match.
- **Posters:** **Settings → Employee portal → Print poster** prints a QR code to put on notice boards and site cabins.

**Security, because an employee number and name aren't secret:**
- A portal sign-in can only **raise and follow that person's own tickets** and see their own equipment. It never gets IT access, even if the account has an IT role. IT staff must use the normal sign-in, and the portal refuses IT accounts. If someone's role changes while they're signed in, their portal session stays self-service only.
- The portal uses its own cookie, separate from the IT sign-in, so the two never mix on a shared PC.
- Wrong number-and-name attempts are limited (6 per employee number and 20 per device, per 15 minutes), as are registrations.
- Turning the portal off signs everyone out of it immediately.
- **Never put passwords or other sensitive information in ticket replies.** Anyone who knows a colleague's employee number and name could read that colleague's tickets.

## Users, roles and the master account

Access is built from **permissions** (17 of them, such as *Work on tickets*, *Issue and return equipment* or *View audit log*). These are grouped into **roles**, and each person has one role. Give each person the smallest role that lets them do their job.

**Built-in roles** (see *Administration → Roles & permissions* for the full comparison table):

| Role | For | Notes |
|---|---|---|
| Employee | Everyone outside IT: self-service only (own tickets, own equipment) | Locked |
| Service Desk Agent | Front-line support: works tickets, can look up assets and people | |
| Asset Coordinator | Inventory and equipment handovers; no access to other people's tickets | |
| Technician | Tickets, assets, equipment issue and return, project tasks | |
| IT Manager | Technician access plus projects, reports and exports; no system settings or user admin | |
| Administrator | Everything | Locked |

You can edit the unlocked built-in roles, or **create your own** (for example *Helpdesk Lead* = tickets + create users + reports). **Duplicate** is the quickest way to start.

### The master account
Exactly **one** account is the master. It has every permission, whatever its role. In addition:
- **Administrators can edit everyone's profile and reset anyone's password, including the master's.** Open the person (People & access), click **Edit**, change the details, or type or *Generate* a new password.
- Administrators can also **reset the master's two-factor sign-in** (lost phone): *Edit* → tick *Reset two-factor sign-in*. The master sets up their authenticator app again at the next sign-in.
- What stays with the master alone: **nobody else can demote, deactivate, or take over the master account** (only the master can hand it on).
- Whenever someone else resets a password or 2FA, that person is **signed out everywhere** and gets a **security email** ("Your password was reset" / "Your two-factor sign-in was reset", never containing the password). Every reset is in the audit log. Because an Administrator can now reset both the master's password and 2FA, **give the Administrator role only to people you fully trust.**
- Roles with *manage people* but **not** full Administrator access (e.g. a Helpdesk Lead or HR) still can't edit anyone with more access than themselves, including the master.
- It can **always sign in with its password**, even when password sign-in is turned off for everyone else. This is your break-glass access if Microsoft 365 is down.
- Only the master can hand the role to someone else (*People → open the person → Make master*), and must re-enter their password to do it. The previous owner becomes an Administrator.
- On first start, the first administrator (`admin@difm.local` in the demo data) becomes the master. **Change its password straight away**, use a long, unique password, and keep it somewhere safe such as your company password manager.

### Built-in safeguards
- **No privilege escalation:** people can only give out roles and permissions they hold themselves, can't edit anyone who has more access than they do, and can't change their own role.
- **Temporary passwords:** a new account (or a password reset) gets a temporary password. The person must choose their own at first sign-in before they can do anything else. *Generate* creates a strong one for you. **Share it in person or by phone, never by email.**
- **Welcome email (optional):** includes the sign-in link and their access level, but never the password.
- **Changes take effect immediately:** permissions are checked on every request on the server; menus and buttons just follow along. Deactivating someone signs them out at once.
- Every account and role change, and every master transfer, is recorded in the audit log.

### Two-factor sign-in (2FA)
Password sign-ins can require a 6-digit code from an authenticator app (Microsoft Authenticator, Google Authenticator, 1Password and so on).

- **Who must use it:** by default, the **master account and every administrator**, meaning anyone whose role can create users, edit roles, change settings or view the audit log. The master can widen this to all IT staff or to everyone under **Settings → Security**, which also lists who still needs to set it up. Anyone else can turn it on for themselves under **My profile**.
- **Setup:** people who need it are guided through setup with a QR code straight after their next password sign-in, and can't do anything else until it's done. They receive **10 one-time recovery codes** to save, for use if they lose their phone.
- **Lost phone:** someone with permission to manage that person's account opens them in **People → Edit** and ticks *Reset two-factor sign-in*. They set it up again at their next sign-in.
- **Master lost both phone and recovery codes:** run this on the server itself (deliberately impossible over the web):
  ```powershell
  npm run reset-2fa -- admin@yourcompany.com
  ```
- **Microsoft 365 sign-ins** rely on Microsoft's own verification, so make sure MFA is on in your tenant (Security defaults or Conditional Access). The app's 2FA protects password sign-ins, including the master's emergency sign-in.
- **Protections:** codes can't be reused; after 5 wrong codes the sign-in attempt ends; repeated failures from one address are blocked for 15 minutes; secrets are encrypted in the database (AES-256-GCM); recovery codes are stored only as hashes; turning 2FA on signs out your other sessions; and every 2FA change is audited.
- **Encryption key:** set `APP_SECRET` to a long random value in production (for example from Azure Key Vault). Without it, a key file `app.key` is created next to the database. **Back up the key with the database.** If the key is lost, everyone's 2FA must be reset.

### Creating accounts for your IT team
1. *(Optional)* **Administration → Roles & permissions → New role** if none of the built-in roles fit.
2. **People → Add user**: fill in their details and pick the role. The preview shows exactly what that role allows.
3. Click **Generate**, keep *Must choose their own password* ticked, and give them the password in person.

## Employees and contracts

### Employees tab (Organisation → Employees)
Your whole company directory: employee number, name, department, designation, contract, site and **how many IT assets each person holds**. Click anyone to see the assets they hold (tag, item, serial, date issued, value), with links to their full profile and the asset inventory. You can filter by contract, department or "not on a contract".

**Loading all your employees at once:** click **Import employees**.
1. In Excel, select your employee sheet **including the heading row**, copy it, and paste it into the box. You can also upload a `.csv` file, or click **Download a template** to get a blank one.
2. Click **Check**. You'll see a preview of every row (new, update, or error with the reason). Nothing is saved yet.
3. Click **Import** to save.

Columns recognised (any order, common names work too): `Employee No`, `Full Name`, `Email`, `Phone`, `Department`, `Designation`, `Contract` (code or name), `Location`/`Site`, `Joined On` (YYYY-MM-DD, DD/MM/YYYY or an Excel date).
- People are matched by **employee number**. Existing people are updated, and **empty cells never erase** what's already there.
- Departments, designations and contracts that don't exist yet are created for you, unless you untick that option.
- Imported staff can sign in to the IT Help Hub straight away with their employee number and name.
- Every import is recorded in the audit log.

### Contracts tab (Work → Contracts)
Each contract shows its client, site, period, manager, and totals: **employees, assets held, and asset value**. Open a contract to see who works on it. **Click an employee to expand the assets they hold**, or use *Show all assets* to expand everyone. **Export CSV** gives you a list of each employee and every asset on the contract, which is useful for handovers and contract-end recovery.
- **Add employees** moves people onto the contract. Someone on another contract is moved, because each person is on one contract at a time.
- A contract can't be deleted while it still has employees.
- You can also set a person's contract from their profile (**People & access → Edit**).

### Transferring equipment from one employee to another
Use **⇄ Transfer** when equipment changes hands directly, for example when someone leaves, a handover, or a site move. You don't have to return it to stock first.
- **From the asset inventory (pick and choose):** tick the items you want (they can be with different people), then click **⇄ Transfer** at the top. The button shows how many are ticked.
- **One item:** open the asset and click **⇄ Transfer**.
- **Several or all items:** click **⇄ Transfer assets** in the employee quick view (Employees tab), under the expanded employee on a contract, or **⇄ Transfer** on their profile. Everything they hold is ticked; untick anything that stays with them.
- Search for the person receiving it, pick the condition, and optionally add a note (reason, accessories handed over).

The previous holder's record is closed ("Transferred to …") and a new one is opened for the receiver ("Transferred from …"), so **both people keep it in their history**. The receiver gets an "equipment transferred to you" email and the previous holder gets a handover receipt. Each move is in the asset's activity log. Transfers need the *assign assets* permission.

**Who can do what:** viewing needs *view people*. Importing needs *manage people*, and it can never change someone with more access than the importer. Creating and editing contracts needs *manage organisation*. Staff using the IT Help Hub can't see either tab.

## Service desk tools (version 2)

### SLA and business hours
**Settings → SLA policies.** Set your **working days, hours, time zone and public holidays** (one per line, such as `2026-12-02 National Day`). Each priority uses either business hours or a 24×7 clock; *Critical* is 24×7 by default.
- A ticket raised on Friday at 16:00 with an 8-hour target is due on Monday at 16:00 (for Mon–Fri, 08:00–17:00), not on Saturday.
- **On hold pauses the clock.** Use it while waiting for the user or a supplier. When the ticket moves back, the due dates move later by the paused time. Tickets on hold never count as overdue.
- Changes apply to new tickets and to priority changes; existing due dates are not recalculated.

### Assignment rules
**Settings → Assignment rules.** Rules are checked from top to bottom, and the first match decides. A rule can require a category, priority and/or type, and assigns either to **one person** or **shares between** several people, giving each new ticket to whoever has the fewest open tickets. Deactivated people and people without "work on tickets" are skipped automatically; if nobody in a rule is available, the next rule is tried. Rules apply to tickets from the portal, email and the IT app. The ticket history shows which rule assigned it.

### Saved replies
In any ticket, **Insert a saved reply** fills in the reply box with placeholders replaced. Manage them under **Service desk → Saved replies**. Anyone who works tickets can keep personal replies; shared team replies are managed by service desk administrators. Placeholders: `{{requester_first_name}} {{requester_name}} {{ticket_number}} {{ticket_subject}} {{agent_name}} {{agent_first_name}} {{portal_link}}`.

### Customer satisfaction
After IT resolves a ticket, the requester can rate it from 1 to 5, with an optional comment:
- **From the email:** one click on a face in the "resolved" email opens a short page, and the rating counts when they press *Send feedback*. That extra step stops email security scanners, which open links automatically, from leaving fake ratings. Links are signed, tied to that ticket, and expire after 30 days.
- **From the portal or the IT app**, on the ticket itself.

Each ticket can be rated once. **Reports** shows CSAT (the percentage rating 4 or 5), the average, a per-technician score and recent comments; the dashboard shows the last 30 days. Ratings of 1–2 email the technician and the IT team, so someone can follow up.

### Knowledge base
**Service desk → Knowledge base** (staff see *Help articles*). Anyone with the *Write and publish knowledge base articles* permission (Technician, Service Desk Agent and IT Manager by default) can write articles in simple Markdown (`## heading`, `**bold**`, `- lists`, `1. steps`, `[links](https://…)`) and choose:
- **All staff** (also in the portal) or **IT team only**
- **Draft** or **Published**

Search ranks results by relevance and matches word forms ("printing" finds "printer"). Five starter articles are included (Wi-Fi, password, printer, phone email, lost device); edit them to match your environment. **Staff see suggested articles while typing a new problem**, in both the portal and the IT app, which is the main way a knowledge base reduces tickets. Technicians can add **Link an article** to a reply. *Reports* lists the most-read articles and how helpful readers found them.

### Asset QR labels
**Asset inventory:** tick assets (or the top box for all), then **Print labels**; or use **Print label** on one asset. The layout fits standard **A4 sheets of 21 labels (63.5 × 38.1 mm, e.g. Avery L7160)**; print at 100% scale, not "fit to page". Each label has the tag, name, serial number and a QR code pointing to `/a/<tag>`:
- **IT staff** who scan it land on the asset record.
- **Anyone else** lands in the portal on "report a problem" with that device selected (after signing in).

Set `APP_BASE_URL` before printing, so the QR codes point to your real address rather than `localhost`.

## Backups and restore

Backups run **every night at 02:00** (server time) and are also available on demand under **Settings → Backups**, which only the master account can see. Each backup contains:
- a consistent copy of the database, taken while the app keeps running and **checked for integrity**
- all uploaded files, copied incrementally into a shared mirror (only new files each night)
- the 2FA encryption key (unless you use `APP_SECRET`, which you then keep safely yourself)

The last **14** backups are kept (`BACKUP_KEEP`). Backups are written to `data/backups`; **set `BACKUP_DIR` to a different disk, network share or Azure Files** so that losing the server doesn't lose the backups too. `BACKUP_SCHEDULE=03:30` changes the time, and `BACKUP_SCHEDULE=off` turns the schedule off.

**To restore**, on the server:
```powershell
npm run restore-backup
```
lists the backups. Then stop IT Hub and run:
```powershell
npm run restore-backup -- ithub-20261126-020000
```
The restore refuses to run while the app is still running, checks the backup first, and moves the current database aside (to `data/pre-restore-…`) instead of deleting it, so it can be undone. Missing uploaded files are brought back too.

**Test a restore at least once**, on a spare machine, before you need it for real.

## Automated tests

```powershell
npm test
```
syntax-checks the browser scripts in `public/`, then runs every suite in `tests/` (permissions, 2FA, portal, SLA, assignment, satisfaction, knowledge base, labels, backups). Each suite starts its own copy of the app on a free port with a **throwaway database**, so tests never touch real data. Run one area with `npm test -- portal`. Run the tests before every deployment.

## Run it locally

Requires **Node.js 22.13 or newer** (it uses the SQLite engine built into Node, so there are no native packages to compile).

```powershell
npm install
npm start
```

**Easiest on Windows:** double-click **`Start IT Hub.cmd`** in the project folder. It opens a small window that runs the server (minimise it, don't close it) and opens the app in your browser. If the server ever stops, it restarts automatically after 5 seconds. Double-click **`Stop IT Hub.cmd`** to shut it down. Both the IT app (http://localhost:3000) and the IT Help Hub (http://localhost:3000/portal) run from this one server, so if either page says it can't connect, the server isn't running. Start it again.

**Auto-start:** a shortcut named **DIFM IT Hub** in your Windows Startup folder (`Win + R` → `shell:startup`) starts the server quietly, minimised, each time you sign in to Windows. To turn auto-start off, delete that shortcut. If the server is already running, the shortcut does nothing.

Open http://localhost:3000. On first start the app creates demo data:

| Account | Role |
|---|---|
| `admin@difm.local` | Administrator, **master account** |
| `omar.haddad@difm.local` | IT Manager |
| `priya.nair@difm.local`, `daniel.mensah@difm.local` | Technician |
| `james.carter@difm.local`, `sara.mansoori@difm.local` | Employee |

The demo password for all accounts is `Demo@1234` (or whatever you set in `SEED_PASSWORD` before first start). **Change these before real use.** To wipe the database and reseed it, stop the server and run `npm run reset-db`.

## Microsoft 365 sign-in (single sign-on)

Staff click **Sign in with Microsoft** and use their normal work account, including your MFA and Conditional Access policies. When someone leaves and IT disables them in Microsoft 365, they can no longer sign in to IT Hub.

### 1. Register the app in Azure (about 5 minutes, needs an Entra admin)
1. Go to **portal.azure.com**, open **Microsoft Entra ID**, then **App registrations**, and choose **New registration**.
   - Name: `DIFM IT Hub`
   - Supported account types: **Accounts in this organizational directory only (single tenant)**
   - Redirect URI: platform **Web**, value `https://<your IT Hub address>/api/auth/entra/callback`
     (also add `http://localhost:3000/api/auth/entra/callback` while testing locally)
2. On the app's **Overview** page, copy the **Application (client) ID** and the **Directory (tenant) ID**.
3. Go to **Certificates & secrets**, choose **New client secret** (24 months), and copy the secret's **Value** straight away. It is shown only once.
4. **API permissions:** the default *Microsoft Graph, User.Read (delegated)* is enough. No admin consent is needed for `openid profile email`.
5. *(Recommended)* Under **Enterprise applications**, open DIFM IT Hub, then **Properties**, and set **Assignment required = Yes**. Then, under **Users and groups**, add the groups allowed to use IT Hub (for example *All Staff*).
6. Put a calendar reminder about a month before the client secret expires, and create a new one before then.

### 2. Configure IT Hub
Copy `.env.example` to `.env` (local) or enter the same keys in your hosting settings:

```
APP_BASE_URL=https://ithub.yourcompany.com
ENTRA_TENANT_ID=<Directory (tenant) ID>
ENTRA_CLIENT_ID=<Application (client) ID>
ENTRA_CLIENT_SECRET=<secret value>
ENTRA_AUTO_CREATE=true
LOCAL_LOGIN=admins
```

Restart the app. The console prints `Microsoft 365 sign-in enabled` and the exact redirect URI it expects, which must match step 1.

### 3. How accounts are matched
- On first Microsoft sign-in, IT Hub links the person to the existing IT Hub user with the same email address (their Microsoft sign-in address or UPN). After that it recognises them by their permanent Microsoft account ID, so later email changes don't break the link.
- **So before go-live, make sure each person's email in IT Hub matches their Microsoft 365 sign-in address.** The demo `@difm.local` addresses will not match. Bulk-import or edit staff with real addresses, or delete the demo staff.
- If `ENTRA_AUTO_CREATE=true`, anyone in your tenant who has no IT Hub account gets one automatically with the **Employee** role. Admins then set their department, designation and role under **People**. If it is `false`, unknown people see "not registered, ask IT to add you".
- Roles (Technician, Manager, Admin) are always set in IT Hub by an admin, never taken from Microsoft.
- An admin can **unlink** a Microsoft account from the person's edit form, for example if it was linked to the wrong person.

### 4. Password sign-in policy (`LOCAL_LOGIN`)
| Value | Effect |
|---|---|
| `all` | Microsoft button plus password sign-in for everyone (the default; useful during roll-out) |
| `admins` | **Recommended.** Everyone uses Microsoft; people allowed to manage roles can also use a password |
| `off` | Microsoft sign-in only |

**In every mode, the master account can still sign in with its password** (the login page shows *Emergency sign-in*). Give it a strong password, not `Demo@1234`.

### What's protected
The sign-in uses the authorization-code flow with PKCE. Every ID token's signature is checked against Microsoft's published keys, along with its tenant, audience, issuer, expiry and nonce. A one-time state value, tied to the user's browser, blocks forged or replayed sign-in links. Sign-ins from other organisations are rejected, and each sign-in, account link and auto-created account is written to the audit log.

## Email notifications

| When | Who gets an email |
|---|---|
| Ticket raised | Requester (confirmation with ticket number and target time); IT team, or the assignee if one was set |
| Ticket assigned | The technician it was assigned to (not when they assign it to themselves) |
| IT replies (not internal notes) | Requester |
| Requester replies or reopens | Assigned technician, or the IT team if no one is assigned |
| Ticket resolved | Requester, with the resolution and a link to confirm or reopen |
| SLA resolution target missed | Assigned technician and the IT team, once per ticket |
| Equipment issued / returned | The employee: issue confirmation with terms, then a return receipt |
| Project task assigned | The task's assignee |
| Warranty ends within 30 days | IT team, one digest, each asset reported once |

Admins control everything under **Settings → Email notifications**: switch each event on or off, set the **IT team address** (a shared mailbox or distribution list), send a test email, and see the **outbox** with every email, its status, a preview and a retry button.

Emails are saved in the database first and sent in the background. If the mail service is down, the app keeps working normally and retries after 1, 5, 30, 120 and 480 minutes before marking an email as failed. Sent emails are removed from the outbox after 90 days.

### Option A: Microsoft 365 via Graph (recommended if you use Microsoft 365)
This reuses the app registration from *Microsoft 365 sign-in*.
1. Create a shared mailbox to send from, e.g. `itsupport@yourcompany.com` (Exchange admin centre → Recipients → Shared mailboxes). Shared mailboxes need no licence.
2. In Azure, open the **DIFM IT Hub** app registration, then **API permissions**, then **Add a permission**, then **Microsoft Graph**, then **Application permissions**. Add **Mail.Send** and click **Grant admin consent**.
3. **Important:** on its own, Mail.Send lets the app send as *any* mailbox. Restrict it to the IT mailbox. In Exchange Online PowerShell:
   ```powershell
   New-DistributionGroup -Name "IT Hub Senders" -Type Security -Members itsupport@yourcompany.com
   New-ApplicationAccessPolicy -AppId <Application (client) ID> -PolicyScopeGroupId "IT Hub Senders" -AccessRight RestrictAccess -Description "IT Hub may only send as itsupport"
   ```
   (Microsoft is moving to *RBAC for Applications*; either method works.)
4. Set `EMAIL_PROVIDER=graph` and `EMAIL_FROM=itsupport@yourcompany.com`, then restart. The console should print `Email: Microsoft 365 (Graph API)`.

### Option B: SMTP (Gmail/Google Workspace, SendGrid, Amazon SES, Mailgun, an on-prem relay)
Set `EMAIL_PROVIDER=smtp`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS`. Microsoft is retiring password-based SMTP for Microsoft 365, so use Option A for Microsoft 365 mailboxes.

### Preview mode
With no `EMAIL_PROVIDER` set, emails are written to the outbox but **not sent**. This is useful for checking the content and rules before go-live. Open **Settings → Email notifications** and click **Preview** on any email.

## File attachments

- **Tickets:** attach files when raising a ticket or replying: click *Attach files*, drag files onto the reply box, or **paste a screenshot** (Ctrl+V). Images show as thumbnails. Files added with an internal note are visible to IT only.
- **Assets:** a **Documents** section (IT only) for invoices, warranty certificates, photos and **signed handover forms**. Print the handover form, have it signed, then scan and upload it here.
- **Email-to-ticket:** attachments on incoming emails are imported automatically, including screenshots pasted into the email body. Small inline images such as signature logos are skipped. Anything that couldn't be imported is listed in the inbound email log.

**Allowed types:** images (png, jpg, gif, webp, bmp, heic), pdf, Office and OpenDocument files, txt/log/csv/rtf, zip/7z, eml/msg, mp4/mov. Programs, scripts, HTML and SVG are refused. Each file is checked to make sure its contents match its extension. The default size limit is **15 MB** per file (`ATTACHMENT_MAX_MB`).

**Security:** files are stored under random names outside the web folder, served only to people allowed to see the ticket or asset, and always downloaded as files (except image previews) with protective headers. Who can see what: requesters see their own ticket's files; IT sees everything; anyone can remove files they uploaded, and IT can remove any. Uploads and removals are recorded in the audit log.

**Storage:** files are saved next to the database in `attachments/` (for example `/data/attachments` in Docker, or `/home/data/attachments` on Azure App Service), or wherever `ATTACHMENTS_DIR` points. **Back up this folder together with the database.** Also back up `app.key` (the 2FA encryption key) unless you use `APP_SECRET`. When backing up the database while the app is running, copy all three files: `ithub.db`, `ithub.db-wal` and `ithub.db-shm`. Recent changes live in the `-wal` file until they are merged in. Alternatively, stop the app first.

## Email-to-ticket

Staff can email `itsupport@yourcompany.com` instead of opening the portal. IT Hub checks the mailbox every minute:

| Email | What happens |
|---|---|
| New email from a registered employee | New ticket (source *email*; *High* priority if sent with high importance). The sender gets the normal confirmation with the ticket number in the subject |
| Reply whose subject contains `[INC-1009]`, or in the same email thread | Added to that ticket as a reply, from the **requester or IT staff only**. Technicians can answer a requester straight from Outlook by replying to a notification |
| Reply from someone else, or to a **closed** ticket | A **new** ticket that references the old one. Nobody can add to another person's ticket by email |
| Unknown sender | **Held** for review (default), or an Employee account is created automatically, but only for domains you list |
| Out-of-office, bounces, newsletters, mail from IT Hub itself | Ignored, so there are no loops |
| More than 10 new tickets from one sender in an hour | Held |

Only the new text of a reply is used; quoted history is removed. Attachments are imported (see *File attachments*). The mailbox is marked read as each email is processed, and each email is processed only once, even if it arrives twice.

Admins manage it under **Settings → Email-to-ticket**: mailbox status, **Check mailbox now**, the unknown-sender policy, and a log of every email received with its result. Held emails can be viewed, turned into a ticket for any requester (or a new account), or dismissed.

### Setup (Microsoft 365)
Use the same shared mailbox and Azure app as *Email notifications*.
1. In the **DIFM IT Hub** app registration, open **API permissions**, then **Microsoft Graph**, then **Application permissions**. Add **Mail.ReadWrite** (needed to read messages and mark them read) and click **Grant admin consent**.
2. **Restrict it to the IT mailbox.** The `ApplicationAccessPolicy` from the notifications setup already covers every Mail permission the app has, so no extra step is needed if you created it. If you didn't, do it now: without it, Mail.ReadWrite gives the app access to every mailbox in the company.
3. Set `EMAIL_INBOUND=graph` (and `INBOUND_MAILBOX` if it differs from `EMAIL_FROM`), then restart. The console prints `Email-to-ticket: checking ... every 60s`.
4. Make sure staff email addresses in IT Hub match their Microsoft 365 addresses; that's how senders are recognised.

Spam filtering and sender checks (SPF/DKIM/DMARC) are done by Microsoft 365 before mail reaches the mailbox. Keep *Hold for review* for unknown senders unless you have a reason to change it.

## Deploy to the cloud

The app is a single Node process plus one SQLite database file. Put the database on persistent storage and serve the app over HTTPS.

**Option A: Azure App Service (a good fit if you already use Microsoft 365)**
1. Create an App Service (Linux, Node 22 LTS or newer, B1 plan is enough for about 200 users).
2. Deploy the folder with `az webapp up` or GitHub Actions.
3. App settings: `NODE_ENV=production`, `DB_PATH=/home/data/ithub.db` (`/home` is persistent on App Service).
4. Turn on "HTTPS only" and daily backups.

**Option B: Docker (any cloud VM, AWS Lightsail, or an on-prem server)**
```powershell
docker build -t difm-it-hub .
docker run -d -p 3000:3000 -v ithub-data:/data -e NODE_ENV=production --restart unless-stopped difm-it-hub
```
Put it behind a reverse proxy with TLS (Caddy, Nginx, Azure Front Door or an AWS ALB).

`NODE_ENV=production` makes session cookies HTTPS-only, so the site must be reached over HTTPS.

### Public review copy (Render)

A sample-data copy for reviewers runs at **https://difm-it-hub-review.onrender.com** (IT app) and **https://difm-it-hub-review.onrender.com/portal** (IT Help Hub). It is defined in `render.yaml` and redeploys automatically on every push to `main` of the GitHub repository.

- `REVIEW_MODE=1` shows a "Review copy · sample data only" banner and turns off 2FA, so reviewers can sign in without an authenticator app.
- All demo accounts use the password set in `SEED_PASSWORD` in `render.yaml`.
- On the free plan the site sleeps after about 15 minutes without visitors (the first visit then takes about a minute), and the sample database is **rebuilt from scratch** on every restart or redeploy. Reviewers' changes are not kept.
- **Never put real data in the review copy.** Your real system stays on your own server.

## Security built in

- Passwords hashed with scrypt; session tokens stored only as SHA-256 hashes; HttpOnly, SameSite cookies
- Login throttling (8 failed attempts per 15 minutes), sign-out of other sessions on password change, and immediate lock-out when an account is deactivated
- Role checks enforced on the server for every endpoint, not just hidden in the UI
- CSRF protection (SameSite plus a required request header), a strict Content-Security-Policy, and protection against formula injection in CSV exports
- Audit trail of logins, changes, assignments and exports

## Project layout

```
server/index.js     API routes, auth, roles, reports, exports
server/db.js        schema + first-run demo data
server/password.js  password hashing & policy
server/sso.js       Microsoft 365 / Entra ID sign-in
server/mailer.js    email outbox, retries, Graph/SMTP delivery
server/notify.js    notification rules + email templates
server/inbound.js   email-to-ticket (mailbox polling + routing)
server/tickets.js   ticket create/comment logic shared by the API and email
server/files.js     attachment validation, storage and downloads
server/sla.js       SLA policies on the business calendar, On-hold pause
server/sla-calc.js  business-hours maths (pure, unit-tested)
server/assign.js    auto-assignment rules
server/csat.js      customer satisfaction ratings and the survey page
server/kb.js        knowledge base search and visibility
server/backup.js    nightly verified backups
public/md.js        safe Markdown renderer for articles
scripts/restore-backup.js  restore a backup (app stopped)
tests/              npm test: end-to-end suites, each on a throwaway copy of the app
server/perms.js     permissions catalogue, built-in roles, master account and anti-escalation rules
server/mfa.js       two-factor sign-in: TOTP, encryption, recovery codes, policy
scripts/reset-2fa.js  emergency 2FA reset from the server console
server/portal.js    employee portal: sign-in by employee number + name, registration, saved details
server/workforce.js employees directory, Excel/CSV import, contracts and the assets each person holds
public/portal.*     employee portal pages (mobile-first)
public/             web client (index.html, app.css, app.js — no build step)
Dockerfile          container image
```

---

# Recommendations: what to add next

Ordered by value to an IT team. Phases 1 and 2 matter most.

### Phase 1: production readiness (first 2–4 weeks)
1. ~~Single sign-on with Microsoft Entra ID~~ **Done** (see *Microsoft 365 sign-in* above). Possible next step: sync department, job title and manager automatically from Microsoft 365 using Microsoft Graph.
2. ~~Email notifications and email-to-ticket~~ **Done** (see above).
3. ~~File attachments~~ **Done** (local disk). Optional later: Azure Blob/S3 storage if you run several app servers, and virus scanning of uploads (for example Microsoft Defender for Storage).
4. ~~Business-hours SLA~~ **Done in v2.**
5. ~~Automated backups~~ **Done in v2.** Point `BACKUP_DIR` at off-site storage.

### Phase 2: make the IT team faster
6. **Service catalogue with approvals.** Fixed request forms (new joiner, laptop, software, VPN access, shared-folder access) with a line-manager approval step before IT works on them.
7. **Onboarding and offboarding checklists.** One "New joiner" request creates tasks for account creation, a laptop assignment and the licences; "Leaver" lists every asset the person holds for collection. The data model already links people to assets, so this follows naturally.
8. ~~Knowledge base~~ **Done in v2.**
9. ~~Saved replies and auto-assignment rules~~ **Done in v2.**
10. ~~QR labels~~ **Done in v2.** Next: a phone **stock-take** mode that scans labels to confirm every asset is where the system says it is.

### Phase 3: maturity
11. **Licence management.** Seat counts against installations, renewal reminders, and cost per department.
12. **Purchase orders and vendor/contract management**, linking assets to PO numbers, invoices and AMC contracts.
13. **Automatic asset discovery** by importing from Intune, Lansweeper or an agent, so the inventory stays accurate without manual entry.
14. **Change management (CAB)** with risk, approval, schedule and rollback plan, plus a change calendar.
15. ~~Satisfaction surveys~~ **Done in v2.** Still to do: scheduled monthly PDF reports to management.
16. **Teams integration.** Raise or check tickets from Microsoft Teams and post critical-incident alerts to an IT channel.
17. **Arabic/English interface** with right-to-left support, and a dark mode.

### Scaling note
SQLite comfortably handles a few hundred staff and tens of thousands of tickets on one server. Beyond about 1,000 users, or if you need several app servers, move to **PostgreSQL** (Azure Database for PostgreSQL). The SQL is standard and the change is contained in `server/db.js`.
