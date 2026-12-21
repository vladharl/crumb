import { lineStrings } from "./strings";

// /<demo>/talk: the chat page of the public demo workspace. Stateless: it
// greets, and answers one message with what a live assistant does next.
const REPLY = {
  en: "Thanks! This is a demo, so your message wasn't saved. On a live page I'd ask a question or two, file it for the team, and tell you here when it's done.",
  es: "¡Gracias! Esto es una demo, así que su mensaje no se guardó. En una página real le haría una o dos preguntas, se lo pasaría al equipo y le avisaría aquí cuando esté listo.",
  pt: "Obrigado! Esta é uma demonstração, então sua mensagem não foi salva. Numa página real eu faria uma ou duas perguntas, passaria para a equipe e avisaria aqui quando estivesse pronto.",
  fr: "Merci ! Ceci est une démo, votre message n'a pas été enregistré. Sur une vraie page, je poserais une ou deux questions, je transmettrais à l'équipe et je vous préviendrais ici.",
} as const;

export function demoTalk(name: string, text: string | undefined, lang: string | undefined, now = new Date()) {
  const s = lineStrings(lang);
  const code = lang?.slice(0, 2).toLowerCase();
  const at = now.toISOString();
  const said = text?.trim();
  return {
    // Closed after one answer: the page then offers "New conversation".
    status: said ? "closed" as const : "assistant" as const,
    messages: [
      { id: "demo-hello", from: "assistant" as const, body: `${s.disclosure(name)} ${s.greeting}`, at },
      ...(said ? [
        { id: "demo-you", from: "you" as const, body: said, at },
        { id: "demo-reply", from: "assistant" as const, body: REPLY[code === "es" || code === "pt" || code === "fr" ? code : "en"], at },
      ] : []),
    ],
  };
}
