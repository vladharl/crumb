# Crumb for Salesforce

A Lightning component for Account, Opportunity and Case pages. Reps see what
the customer asked for and its status in Crumb, and log a new request without
leaving Salesforce. The package also has the `Crumb_Request__c` object, which
Crumb's hourly sync fills with each request's status and link, so Salesforce
reports can count requests by account and deal.

Crumb finds records by their Salesforce Id, so connect Salesforce in Crumb
first (Settings, Integrations, Salesforce). Its sync brings in accounts,
contacts, opportunities and renewal dates every hour.

## What's in it

| Part | What it does |
| --- | --- |
| `lwc/crumbRequests` | The component: the record's requests, newest first. On an Opportunity, the requests linked to that deal come first. "Log request" opens a short form. |
| `classes/CrumbController` | Calls Crumb's REST API v2 (`GET /api/v2/salesforce/requests`, `POST /api/v2/salesforce/feedback`) through the `Crumb` named credential. |
| `objects/Crumb_Request__c` | One record per request, upserted by `Crumb_Id__c`. Crumb writes it, so the Crumb integration user needs create and edit on it. |
| `externalCredentials/Crumb`, `namedCredentials/Crumb` | Hold the Crumb API key and Crumb's address. The key is never in the package. |
| `permissionsets/Crumb_User` | Gives reps the component, read access to Crumb Requests and use of the key. |

## Install from source

Needs the Salesforce CLI (`sf`).

1. Deploy: `sf project deploy start --source-dir force-app --target-org <your org>`.
2. In Crumb, make an API key (Settings, API keys) with read and write scope. A request logged from Salesforce is logged as the key's owner, so use an admin's or a PM's key.
3. In Salesforce Setup, open Named Credentials, External Credentials, Crumb. Under Principals, edit `Crumb_Key` and add an authentication parameter named `ApiKey` with the key.
4. On a self-hosted Crumb, edit the `Crumb` named credential's URL to your Crumb address.
5. Assign the `Crumb User` permission set to your reps.
6. Open an Account, Opportunity or Case page, then Edit Page, and drag "Crumb requests" onto it.

## Status

Deployed to a Developer Edition org on 2026-12-20: all 15 components, Apex
tests 4 of 4, CrumbController coverage 92%. The component on an Account page
reached Crumb Cloud with the org's API key. The managed package and the AppExchange listing need
a Salesforce partner account, a Dev Hub with a namespace (Crumb's write-back
already reads a `crumb__` prefix), and the AppExchange security review.
