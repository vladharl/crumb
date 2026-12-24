# Running Crumb for health information (self-host)

This guide is for teams that handle protected health information (PHI) and run Crumb in their own environment. Crumb Cloud does not take PHI. A healthcare buyer runs Crumb on its own servers or in its own cloud account, under its own HIPAA program.

Crumb gives you controls that support HIPAA work. Crumb alone does not make a deployment HIPAA compliant: that depends on your environment, your policies and your agreements.

## What Crumb does with PHI

Health information protection is an Enterprise feature. On self-host, it needs a license key that lists `phi` (`CRUMB_LICENSE_KEY`). An admin turns it on in **Settings > Privacy and AI > Health information**.

When it is on:

1. **Text is redacted before it is stored.** Every intake path (widget, API, email replies, connectors, portal comments, and replies and notes your team writes) removes the 18 identifiers of the HIPAA Safe Harbor method ([45 CFR 164.514(b)(2)](https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-C/part-164/subpart-E/section-164.514)) before the row is written and before any AI call. Names are found after a label ("Patient:", "Mr", "daughter") from a list of common first names, or from a list of common surnames. Dates, addresses, ZIP codes, record numbers, phone numbers, emails, URLs, IP addresses and long ID numbers are found by pattern.
2. **Screenshots are scanned on your server.** PNG and JPEG uploads go through OCR (tesseract.js, English) inside the Crumb process. PHI words are covered with black boxes, and only the covered image is stored. The OCR engine and its language model ship in the image, so no file leaves your server.
3. **Files that can't be read are held.** PDFs, Office files, WebP and other formats are stored sealed. Only a PHI reviewer can open them, from the vault.
4. **Session replays are off.** A replay records the screen as the customer saw it, so the replay endpoint refuses recordings while health information protection is on.
5. **Page logs are off.** A page's console and network logs can hold anything, so the widget doesn't send them and the server doesn't keep them. Reporting missed PHI on an older request deletes its logs.
6. **Page URLs lose their query string.** A widget submission keeps the page's origin and path only.

What it does not catch: a name with no label whose first name and surname are both uncommon, handwriting, faces in photos, and text in languages other than English. For those, any teammate can **Report missed PHI** on the request.

On a benchmark of 2,000 synthetic support tickets (`tests/unit/privacy-phi-recall.test.ts`), Crumb removed 100% of planted dates, record numbers, phone numbers, emails, addresses and SSNs, and 98.7% of full names. A first name alone ("Maria's chart") was removed 82% of the time. Six names on neither list were missed every time they had no label. The name lists were widened with this benchmark in view, so run a spot check on your own data before you rely on these numbers.

## Spot checks

A PHI reviewer can measure what redaction misses on your own data. In **Settings > Privacy and AI > PHI reports, vault and spot checks**, pick **Show: Spot checks**, choose 100, 500 or 1,000 requests and start. Crumb draws a random sample from the last 90 days and shows each request as your team sees it. The reviewer marks it **No PHI**, or **Missed PHI** with a note, which files a report and quarantines the request. The result ("99.6% clean, 4 missed") stays in the list, and the security log records the start and the result (`phi.spot_check_started`, `phi.spot_check_finished`).

## The vault

With **Keep originals in a sealed vault** on, Crumb keeps the original of every text or file that redaction changed. Originals are sealed with AES-256-GCM under `CRUMB_ENCRYPTION_KEY` and deleted by the hourly sweep after the days you pick (7, 30, 90 or 365). Without that key, the vault can't be turned on.

Only PHI reviewers open originals: the people who have **Open hidden health information** in **Settings > Team & roles**. Owners always have it. Opening one asks for a reason. Each opening is a `phi.original_viewed` entry in the security log, with the reason, the reviewer and the request.

## Reporting missed PHI

**Report missed PHI** on a request quarantines it at once:

- Its title, description and messages move into the vault, and every view shows "Quarantined for PHI review".
- Its files can't be downloaded (`423 quarantined_for_phi_review`).
- Its search embedding is deleted.
- A `phi.quarantined` webhook fires, and PHI reviewers see it under **Needs you**.

A reviewer then names the missed terms and picks **Remove and restore** (the terms are removed, and Safe Harbor redaction runs again), or **False alarm, release** (the text comes back as it was). Both write the security log and fire `phi.resolved`. Past reports are listed in **Settings > Privacy and AI > PHI reports, vault and spot checks**.

## Your side of the deployment

These are not things Crumb can do for you. Put them in your own HIPAA risk analysis.

- **Encryption at rest.** Run Postgres and the file store on encrypted disks. Set `CRUMB_ENCRYPTION_KEY` (32 bytes, 64 hex characters), and keep it in a secrets manager (see [Secrets from files](../README.md#secrets-from-files)).
- **Encryption in transit.** Serve Crumb over HTTPS only. Use TLS between Crumb and Postgres if they run on separate hosts.
- **Access.** Use SSO with MFA (Settings > SSO and SCIM) and SCIM deprovisioning. Give **Open hidden health information** to as few people as you can, with an end date.
- **Audit.** Send the security log to your SIEM with the `audit.event` webhook or `GET /api/v1/audit-events`. Entries are hash-chained and kept for at least 6 years.
- **Backups.** Encrypt backups and test a restore. Set a retention that matches your policy.
- **Email.** Notification emails carry request text after redaction. Send them through a mail provider that has signed a BAA with you, or turn email delivery off.
- **AI.** Self-host has no AI features. Nothing is sent to a model.
- **Retention.** Add retention rules in Settings > Privacy and AI so old requests are deleted on schedule.

## Business Associate Agreement

Crumb signs a BAA with self-host Enterprise customers. It covers the cases where Crumb staff could see PHI, such as a support session or a copy of data you send us to debug. Email hello@localhostlabs.net for a copy.

## Checking it works

1. Turn health information protection on, and paste a sample into **Try it** on the card.
2. Send a request with a fake patient name, date of birth and MRN through the widget. The request shows `[name removed]`, `[date removed]` and `[record number removed]`.
3. Upload a screenshot with the same details. The stored file has black boxes over them.
4. Open the original from the request's Health information card. The security log shows the opening with your reason.

Use synthetic data for these checks, never real patient records.
