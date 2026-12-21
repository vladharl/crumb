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
| `lwc/crumbRequests` | The component: the record's requests, newest first. On an Opportunity, the requests linked to that deal come first. On a Case, the ones logged from or added to that Case come first. "Log request" opens a short form: a new request, or "Add to a request" with a search. |
| `lwc/crumbCaseAction`, `quickActions/Case.Crumb_Request` | The "Crumb request" quick action for Cases, for the Service Console. It opens the same form. |
| `classes/CrumbController` | Calls Crumb's REST API v2 (`GET /api/v2/salesforce/requests`, `POST /api/v2/salesforce/feedback`, `GET /api/v2/items/search`) through the `Crumb` named credential. From a Case it also sends the Case number and the Case's return orders (`ReturnOrder`, when the org has it), and Crumb shows them on the request with links back. |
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
7. For the Service Console, add the "Crumb request" action to the Case page layout (Mobile & Lightning Actions).

## Managed package

The package is `Crumb` (namespace `Crumb`, id `0HogL00000064XBSAY`) in Crumb's
Dev Hub org. It also has `externalClientApps/Crumb_Connect`, Crumb's sign-in
app. Its OAuth consumer (key, secret, callback URL) lives only in the Dev Hub,
in the `Crumb_Connect` external client app there. `oauthLink` in
`Crumb_Connect_oauth` points at it. If that app is deleted from the Dev Hub,
sign-in breaks in every org that installed the package. `.forceignore` keeps
any global OAuth settings file out of the package.

Build a beta version:

```bash
sf package version create --package Crumb --installation-key-bypass --code-coverage --definition-file config/project-scratch-def.json --wait 60 --target-dev-hub <dev hub>
```

## Status

Beta 1.0.0.1 (`04tgL000000pzmDQAQ`) built on 2026-12-20: Apex tests 5 of 5,
CrumbController coverage 92%. It installed in a scratch org without a
namespace, with the Crumb sign-in app, the component, the object, the
permission set and the named credential. It is not promoted. The AppExchange
listing needs the security review.

Not in a package version yet: the Case quick action, "Add to a request", and
the Case and return order links (branch `claude/service-cloud-cases`). They
need a new beta version, and a promoted version before customers get them.
