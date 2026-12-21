// The few things Crumb Line says itself, not through the model: the AI
// disclosure, the safety and hand-off lines, and the contact ask. Kept short
// and plain. Languages beyond these fall back to English; the model replies
// in the customer's language either way.

export type LineLang = "en" | "es" | "pt" | "fr";

type Strings = {
  disclosure: (team: string) => string;
  greeting: string;
  safety: string;
  handoff: string;
  human: string;
  fallback: string;
  askContact: string;
  gotContact: string;
  busy: string;
  closed: string;
  // A request that matched a public roadmap entry: what we say, by its lane,
  // so a shipped feature is never described as a new request.
  matched: (lane: "now" | "next" | "later" | "shipped", name: string) => string;
};

const EN: Strings = {
  disclosure: team => `I'm ${team}'s automated assistant. Ask for a person at any time.`,
  greeting: "Hi! Tell me what's working or what's getting in your way, in your own words.",
  safety: "Thank you for telling us. I've alerted a person on the team right now. If anyone is in danger, call 911 or your local emergency number.",
  handoff: "I've passed this to a person on the team. They'll reply here.",
  human: "A person on the team has this conversation and will reply here.",
  fallback: "Thanks, I've passed your message to the team. A person will read it.",
  askContact: "If you'd like a message when this is fixed or ready, send your email or mobile number.",
  gotContact: "Thanks, we'll let you know.",
  busy: "We're getting a lot of messages today. I've passed yours to the team and a person will read it.",
  closed: "This conversation was closed. Write again any time.",
  matched: (lane, n) => lane === "shipped" ? `Good news: "${n}" is already available.` : lane === "now" ? `We're building "${n}" right now. I added your vote to it.` : lane === "next" ? `"${n}" is planned next. I added your vote to it.` : `"${n}" is on our list for later. I added your vote to it.`,
};

const ES: Strings = {
  disclosure: team => `Soy el asistente automático de ${team}. Puede pedir hablar con una persona cuando quiera.`,
  greeting: "¡Hola! Cuénteme qué le funciona y qué le estorba, con sus propias palabras.",
  safety: "Gracias por avisarnos. Ya alerté a una persona del equipo. Si alguien está en peligro, llame al 911 o al número de emergencias local.",
  handoff: "Le pasé esto a una persona del equipo. Le responderá aquí.",
  human: "Una persona del equipo tiene esta conversación y le responderá aquí.",
  fallback: "Gracias, le pasé su mensaje al equipo. Una persona lo leerá.",
  askContact: "Si quiere un aviso cuando esto esté listo, envíe su correo o su número de celular.",
  gotContact: "Gracias, le avisaremos.",
  busy: "Hoy recibimos muchos mensajes. Le pasé el suyo al equipo y una persona lo leerá.",
  closed: "Esta conversación se cerró. Escríbanos cuando quiera.",
  matched: (lane, n) => lane === "shipped" ? `Buenas noticias: "${n}" ya está disponible.` : lane === "now" ? `Estamos construyendo "${n}" ahora mismo. Sumé su voto.` : lane === "next" ? `"${n}" es lo próximo que haremos. Sumé su voto.` : `"${n}" está en nuestra lista para más adelante. Sumé su voto.`,
};

const PT: Strings = {
  disclosure: team => `Sou o assistente automático da ${team}. Peça para falar com uma pessoa quando quiser.`,
  greeting: "Olá! Conte o que está funcionando e o que está atrapalhando, com suas palavras.",
  safety: "Obrigado por nos avisar. Já alertei uma pessoa da equipe. Se alguém estiver em perigo, ligue para o número de emergência local.",
  handoff: "Passei isto para uma pessoa da equipe. Ela vai responder aqui.",
  human: "Uma pessoa da equipe está com esta conversa e vai responder aqui.",
  fallback: "Obrigado, passei sua mensagem para a equipe. Uma pessoa vai ler.",
  askContact: "Se quiser um aviso quando isto estiver pronto, envie seu e-mail ou número de celular.",
  gotContact: "Obrigado, vamos avisar você.",
  busy: "Estamos recebendo muitas mensagens hoje. Passei a sua para a equipe e uma pessoa vai ler.",
  closed: "Esta conversa foi encerrada. Escreva quando quiser.",
  matched: (lane, n) => lane === "shipped" ? `Boa notícia: "${n}" já está disponível.` : lane === "now" ? `Estamos construindo "${n}" agora. Adicionei seu voto.` : lane === "next" ? `"${n}" é o próximo da lista. Adicionei seu voto.` : `"${n}" está na nossa lista para depois. Adicionei seu voto.`,
};

const FR: Strings = {
  disclosure: team => `Je suis l'assistant automatique de ${team}. Vous pouvez demander une personne à tout moment.`,
  greeting: "Bonjour ! Dites-moi ce qui marche et ce qui vous gêne, avec vos propres mots.",
  safety: "Merci de nous avoir prévenus. J'ai alerté une personne de l'équipe. Si quelqu'un est en danger, appelez le 911 ou le numéro d'urgence local.",
  handoff: "J'ai transmis ceci à une personne de l'équipe. Elle vous répondra ici.",
  human: "Une personne de l'équipe suit cette conversation et vous répondra ici.",
  fallback: "Merci, j'ai transmis votre message à l'équipe. Une personne va le lire.",
  askContact: "Pour recevoir un message quand ce sera prêt, envoyez votre e-mail ou votre numéro de mobile.",
  gotContact: "Merci, nous vous préviendrons.",
  busy: "Nous recevons beaucoup de messages aujourd'hui. J'ai transmis le vôtre à l'équipe et une personne va le lire.",
  closed: "Cette conversation est fermée. Écrivez-nous quand vous voulez.",
  matched: (lane, n) => lane === "shipped" ? `Bonne nouvelle : "${n}" est déjà disponible.` : lane === "now" ? `Nous construisons "${n}" en ce moment. J'ai ajouté votre vote.` : lane === "next" ? `"${n}" est prévu juste après. J'ai ajouté votre vote.` : `"${n}" est sur notre liste pour plus tard. J'ai ajouté votre vote.`,
};

const ALL: Record<LineLang, Strings> = { en: EN, es: ES, pt: PT, fr: FR };

export function lineLang(code: string | null | undefined): LineLang {
  const c = (code ?? "").toLowerCase().slice(0, 2);
  return c === "es" || c === "pt" || c === "fr" ? c : "en";
}

export function lineStrings(code: string | null | undefined): Strings {
  return ALL[lineLang(code)];
}
