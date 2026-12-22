# ChatGPT plugin

These files are the listing for Crumb in ChatGPT's plugin directory. The plugin has no code. It points ChatGPT to Crumb's MCP server and holds the listing text, the icon and the test cases.

To make the ZIP for OpenAI's Plugins page, run this in the folder:

```bash
zip -r crumb-chatgpt-plugin.zip plugin.json mcp.json assets
```

Raise `version` in `plugin.json` for each upload. Enter the reviewer sign-in only in OpenAI's form. Never put it in these files.
