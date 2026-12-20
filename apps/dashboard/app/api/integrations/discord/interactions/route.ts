import { NextResponse } from "next/server";
import {
  COMMAND_NAME, editActionReply, fileFromAction, verifyDiscordSignature, workspaceForGuild, type Interaction,
} from "@/lib/integrations/discord";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Discord's Interactions Endpoint URL: the "File in Crumb" message action.
// Replies are visible only to the person who used it (flags 64). Filing can
// take longer than Discord's 3-second limit (the decision engine may call the
// model), so Crumb answers "thinking" first and edits the reply when done.

const EPHEMERAL = 64;
const reply = (content: string) => NextResponse.json({ type: 4, data: { content, flags: EPHEMERAL } });

export async function POST(req: Request) {
  const key = process.env.DISCORD_PUBLIC_KEY?.trim();
  const sig = req.headers.get("x-signature-ed25519");
  const ts = req.headers.get("x-signature-timestamp");
  const body = await req.text();
  if (!key || !sig || !ts || !verifyDiscordSignature(key, sig, ts, body)) {
    return new NextResponse("invalid request signature", { status: 401 });
  }

  const i = JSON.parse(body) as Interaction;
  if (i.type === 1) return NextResponse.json({ type: 1 }); // PING
  if (i.type !== 2 || i.data?.name !== COMMAND_NAME) return reply("Crumb doesn't know that command.");
  if (!i.guild_id) return reply("Use this in a server.");

  const ws = await workspaceForGuild(i.guild_id);
  if (!ws) return reply("This server isn't connected to a Crumb workspace. An admin can connect it in Crumb under Settings, Integrations.");

  void fileFromAction(ws, i)
    .catch(err => {
      log.warn("discord: file from action failed", { scope: "crumb/discord", workspaceId: ws.id, err: String(err) });
      return "Crumb couldn't file that message. Try again in a minute.";
    })
    .then(text => editActionReply(i.application_id, i.token, text));

  return NextResponse.json({ type: 5, data: { flags: EPHEMERAL } });
}
