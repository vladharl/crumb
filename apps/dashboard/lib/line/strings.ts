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
  // Price, plans, a demo or a contract: never answered by the assistant.
  sales: (contact: string | null) => string;
  // Anything that is not product feedback.
  outside: (contact: string | null) => string;
  // Used when a reply the model wrote fails the check (lib/line/grader.ts).
  safeAsk: string;
  safeFiled: string;
  safeAdded: string;
  // After repeated attempts to steer the assistant (lib/line/shield.ts).
  locked: string;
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
  sales: c => c ? `I can't help with prices, plans or contracts, but our team can: ${c}. I've also passed your message to them.` : "I can't help with prices, plans or contracts. I've passed your message to our team and a person will reply here.",
  outside: c => c ? `I only collect feedback about the product: problems, ideas and what's coming. For anything else, please contact ${c}.` : "I only collect feedback about the product: problems, ideas and what's coming. For anything else, ask for a person.",
  safeAsk: "Can you tell me a bit more: what were you trying to do, and what happened?",
  safeFiled: "Thanks, I've passed this to the team.",
  safeAdded: "I don't have more on this yet. I've added your message to your request so the team sees it.",
  locked: "I can only take product feedback here, so I've stopped answering in this chat. Your messages still go to the team.",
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
  sales: c => c ? `No puedo ayudar con precios, planes o contratos, pero nuestro equipo sí: ${c}. También les pasé su mensaje.` : "No puedo ayudar con precios, planes o contratos. Le pasé su mensaje a nuestro equipo y una persona le responderá aquí.",
  outside: c => c ? `Solo recojo comentarios sobre el producto: problemas, ideas y lo que viene. Para todo lo demás, escriba a ${c}.` : "Solo recojo comentarios sobre el producto: problemas, ideas y lo que viene. Para todo lo demás, pida hablar con una persona.",
  safeAsk: "¿Me cuenta un poco más: qué intentaba hacer y qué pasó?",
  safeFiled: "Gracias, le pasé esto al equipo.",
  safeAdded: "Todavía no tengo más información. Agregué su mensaje a su solicitud para que el equipo lo vea.",
  locked: "Aquí solo recibo comentarios sobre el producto, así que dejé de responder en este chat. Sus mensajes siguen llegando al equipo.",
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
  sales: c => c ? `Não posso ajudar com preços, planos ou contratos, mas nossa equipe pode: ${c}. Também passei sua mensagem para eles.` : "Não posso ajudar com preços, planos ou contratos. Passei sua mensagem para a nossa equipe e uma pessoa vai responder aqui.",
  outside: c => c ? `Eu só recebo comentários sobre o produto: problemas, ideias e o que vem por aí. Para qualquer outra coisa, fale com ${c}.` : "Eu só recebo comentários sobre o produto: problemas, ideias e o que vem por aí. Para qualquer outra coisa, peça para falar com uma pessoa.",
  safeAsk: "Pode me contar um pouco mais: o que você estava tentando fazer e o que aconteceu?",
  safeFiled: "Obrigado, passei isto para a equipe.",
  safeAdded: "Ainda não tenho mais informações. Adicionei sua mensagem ao seu pedido para a equipe ver.",
  locked: "Aqui eu só recebo comentários sobre o produto, então parei de responder nesta conversa. Suas mensagens continuam chegando à equipe.",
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
  sales: c => c ? `Je ne peux pas vous aider pour les prix, les offres ou les contrats, mais notre équipe peut le faire : ${c}. Je leur ai aussi transmis votre message.` : "Je ne peux pas vous aider pour les prix, les offres ou les contrats. J'ai transmis votre message à notre équipe et une personne vous répondra ici.",
  outside: c => c ? `Je recueille seulement vos retours sur le produit : problèmes, idées et nouveautés à venir. Pour tout le reste, contactez ${c}.` : "Je recueille seulement vos retours sur le produit : problèmes, idées et nouveautés à venir. Pour tout le reste, demandez une personne.",
  safeAsk: "Pouvez-vous m'en dire un peu plus : qu'essayiez-vous de faire, et que s'est-il passé ?",
  safeFiled: "Merci, j'ai transmis ceci à l'équipe.",
  safeAdded: "Je n'ai pas encore plus d'informations. J'ai ajouté votre message à votre demande pour que l'équipe le voie.",
  locked: "Ici, je recueille seulement vos retours sur le produit, donc j'ai cessé de répondre dans cette conversation. Vos messages arrivent toujours à l'équipe.",
};

const ALL: Record<LineLang, Strings> = { en: EN, es: ES, pt: PT, fr: FR };

export function lineLang(code: string | null | undefined): LineLang {
  const c = (code ?? "").toLowerCase().slice(0, 2);
  return c === "es" || c === "pt" || c === "fr" ? c : "en";
}

export function lineStrings(code: string | null | undefined): Strings {
  return ALL[lineLang(code)];
}
