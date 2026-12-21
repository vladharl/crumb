# Crumb for Zendesk

A ticket sidebar app. An agent sees what the ticket's customer asked for in Crumb, and logs the ticket as a new request or adds it to an existing one. Crumb never emails the customer about it. The agent answers in Zendesk.

## Install (Zendesk admin)

1. In Crumb, open **Settings > API keys** and create a key with write access. Use a key from an admin or PM. A viewer key can read but not log.
2. Zip this folder: `cd integrations/zendesk && zip -r ../crumb-zendesk.zip manifest.json assets translations`.
3. In Zendesk Admin Center, open **Apps and integrations > Zendesk Support apps > Upload private app**, and upload the zip.
4. Paste the API key. Zendesk stores it as a secure setting, and agents never see it.

Self-hosted Crumb: set **Crumb URL** to your address, and replace `crumb-app.localhostlabs.net` in `domainWhitelist` in `manifest.json` with your host before you zip it. Zendesk only sends the key to hosts on that list.

## How it finds the customer

By the requester's email (a known person), then their company domain, then the ticket's organization name. When nothing matches, logging creates the account from the organization, else from the email domain.

## What it calls

- `GET /api/v2/zendesk/requests?requester_email=&organization=&ticket_url=`
- `POST /api/v2/zendesk/feedback` with `ticket_url`, `requester_email`, `type`, `title`, and optional `body`, `organization` and `add_to` (a request id like `FB-12`)
- `GET /api/v2/items/search?query=`

All calls go through Zendesk's request proxy with the secure setting. See the [ZAF docs on secure settings](https://developer.zendesk.com/documentation/apps/app-developer-guide/making-api-requests-from-a-zendesk-app/).

## Not tested in Zendesk yet

The app was tested in a local page that stands in for the Zendesk SDK, against a local Crumb. It has not run inside a real Zendesk account.
