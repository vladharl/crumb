# Crumb for Chrome and Edge

A Manifest V3 extension. On any https page it takes the page link and the
text you selected, shows what that customer already asked for in Crumb, and
logs it as a new request or adds it to an existing one.

- Toolbar button, right-click "Send to Crumb", or Alt+Shift+C.
- Calls `GET /api/v2/extension/requests` and `POST /api/v2/extension/feedback`
  with a Crumb API key. The key and Crumb's address stay in the browser's
  extension storage. The extension asks for access to that one address only.
- Reads a page only when you open it there (`activeTab`): the selection and
  `mailto:` addresses, to fill in the customer.
- The customer is never emailed by Crumb.

## Install

Settings > Integrations > Browser extension > Download. Unzip, open
`chrome://extensions` (or `edge://extensions`), turn on Developer mode,
then Load unpacked and pick the folder.

## Change it

Edit the files here, then run `node integrations/browser-extension/pack.mjs`
to rebuild the zip Crumb serves. A unit test fails when the zip is stale.
