export const dynamic = "force-dynamic";

// OpenAI checks that we own this address before it lists the MCP server in
// ChatGPT: it reads back the token its form gave us. The token isn't a secret.
export function GET() {
  const token = process.env.OPENAI_APPS_CHALLENGE?.trim();
  return token
    ? new Response(token, { headers: { "content-type": "text/plain; charset=utf-8" } })
    : new Response("Not found", { status: 404 });
}
