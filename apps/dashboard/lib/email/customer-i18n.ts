// Customer email strings by language. Client-safe: no server imports.
//
// Only the emails customers get about their own request (status change and
// reply) are translated. Team-facing mail stays English. The vendor's own
// words (a reply, a reason, a title) are never translated.
//
// Each recipient's language comes from pickCustomerLang: the contact's saved
// language (CRM field, API, or set by hand), else the browser language the
// widget sent with the request, else the language detected in its text, else
// English. Canadian French uses the French strings, which say "courriel".

export const CUSTOMER_LANGS = ["en", "es", "fr", "de", "pt"] as const;
export type CustomerLang = (typeof CUSTOMER_LANGS)[number];

export const LANG_NAMES: Record<CustomerLang, string> = {
  en: "English",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  pt: "Português",
};

// "fr-CA", "es_MX", "PT-br", "French", "Español" → the language we write in,
// or null when we don't write that language.
export function normalizeLang(raw: unknown): CustomerLang | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  const code = s.split(/[-_]/)[0];
  if ((CUSTOMER_LANGS as readonly string[]).includes(code)) return code as CustomerLang;
  for (const l of CUSTOMER_LANGS) {
    if (s === LANG_NAMES[l].toLowerCase()) return l;
  }
  const words: Record<string, CustomerLang> = {
    english: "en", spanish: "es", french: "fr", german: "de", portuguese: "pt",
    "français": "fr", "francais": "fr", "español": "es", "espanol": "es", "deutsch": "de", "português": "pt", "portugues": "pt",
  };
  return words[s] ?? null;
}

// The saved language wins. Then the widget's browser locale, then detection.
export function pickCustomerLang(saved: unknown, browser?: unknown, detected?: unknown): CustomerLang {
  return normalizeLang(saved) ?? normalizeLang(browser) ?? normalizeLang(detected) ?? "en";
}

type Strings = {
  status: Record<string, string>;
  blurb: Record<string, string>;
  combined: string;
  moved: (vendor: string, from: string | null, to: string) => string;
  replied: (vendor: string) => string;
  repliedOn: (vendor: string, title: string) => string;
  repliedSubject: (vendor: string, title: string) => string;
  on: string;
  sentFor: (ws: string) => string;
  via: string;
  unsubscribe: string;
  openTab: string;
  viewConversation: string;
  openWs: (ws: string) => string;
  replyToAnswer: string;
};

const en: Strings = {
  status: {
    open: "Open", review: "In review", planned: "Planned", progress: "In progress",
    shipped: "Shipped", declined: "Won’t ship", deferred: "Set aside", duplicate: "Duplicate", resolved: "Resolved",
  },
  blurb: {
    review: "Nothing is decided yet.",
    planned: "Work hasn't started yet.",
    progress: "Work on it has started.",
    shipped: "It's live now.",
    declined: "The team decided not to take this on.",
    deferred: "It's on hold, with no decision yet.",
    duplicate: "It's tracked under another request.",
  },
  combined: "Combined",
  moved: (v, from, to) => `${v} moved this${from ? ` from ${from}` : ""} to ${to}.`,
  replied: (v) => `${v} replied to your feedback`,
  repliedOn: (v, t) => `${v} replied to your feedback on "${t}"`,
  repliedSubject: (v, t) => `${v} replied: ${t}`,
  on: "On",
  sentFor: (ws) => `You're getting this because you sent feedback to ${ws}.`,
  via: "Sent via",
  unsubscribe: "Unsubscribe",
  openTab: "Open the Feedback tab",
  viewConversation: "View the conversation",
  openWs: (ws) => `Open ${ws}'s Feedback tab to read and reply.`,
  replyToAnswer: "Reply to this email to answer.",
};

const es: Strings = {
  status: {
    open: "Abierta", review: "En revisión", planned: "Planificada", progress: "En curso",
    shipped: "Disponible", declined: "No se hará", deferred: "En pausa", duplicate: "Duplicada", resolved: "Resuelta",
  },
  blurb: {
    review: "Todavía no hay nada decidido.",
    planned: "El trabajo aún no ha empezado.",
    progress: "El trabajo ya ha empezado.",
    shipped: "Ya está disponible.",
    declined: "El equipo decidió no hacerlo.",
    deferred: "Está en pausa, sin decisión todavía.",
    duplicate: "Se sigue en otra solicitud.",
  },
  combined: "Combinada",
  moved: (v, from, to) => `${v} cambió el estado${from ? ` de ${from}` : ""} a ${to}.`,
  replied: (v) => `${v} respondió a tus comentarios`,
  repliedOn: (v, t) => `${v} respondió a tus comentarios sobre "${t}"`,
  repliedSubject: (v, t) => `${v} respondió: ${t}`,
  on: "Sobre",
  sentFor: (ws) => `Recibes esto porque enviaste comentarios a ${ws}.`,
  via: "Enviado con",
  unsubscribe: "Darse de baja",
  openTab: "Abrir la pestaña de comentarios",
  viewConversation: "Ver la conversación",
  openWs: (ws) => `Abre la pestaña de comentarios de ${ws} para leer y responder.`,
  replyToAnswer: "Responde a este correo para contestar.",
};

const fr: Strings = {
  status: {
    open: "Ouverte", review: "En examen", planned: "Prévue", progress: "En cours",
    shipped: "Disponible", declined: "Ne sera pas faite", deferred: "En suspens", duplicate: "Doublon", resolved: "Résolue",
  },
  blurb: {
    review: "Rien n'est encore décidé.",
    planned: "Le travail n'a pas encore commencé.",
    progress: "Le travail a commencé.",
    shipped: "C'est disponible maintenant.",
    declined: "L'équipe a décidé de ne pas la réaliser.",
    deferred: "C'est en suspens, sans décision pour l'instant.",
    duplicate: "Elle est suivie dans une autre demande.",
  },
  combined: "Regroupée",
  moved: (v, from, to) => `${v} a changé le statut${from ? ` de ${from}` : ""} à ${to}.`,
  replied: (v) => `${v} a répondu à votre commentaire`,
  repliedOn: (v, t) => `${v} a répondu à votre commentaire sur « ${t} »`,
  repliedSubject: (v, t) => `${v} a répondu : ${t}`,
  on: "Sur",
  sentFor: (ws) => `Vous recevez ce courriel parce que vous avez envoyé un commentaire à ${ws}.`,
  via: "Envoyé avec",
  unsubscribe: "Se désabonner",
  openTab: "Ouvrir l'onglet Commentaires",
  viewConversation: "Voir la conversation",
  openWs: (ws) => `Ouvrez l'onglet Commentaires de ${ws} pour lire et répondre.`,
  replyToAnswer: "Répondez à ce courriel pour donner suite.",
};

const de: Strings = {
  status: {
    open: "Offen", review: "In Prüfung", planned: "Geplant", progress: "In Arbeit",
    shipped: "Verfügbar", declined: "Wird nicht umgesetzt", deferred: "Zurückgestellt", duplicate: "Duplikat", resolved: "Erledigt",
  },
  blurb: {
    review: "Es ist noch nichts entschieden.",
    planned: "Die Arbeit hat noch nicht begonnen.",
    progress: "Die Arbeit hat begonnen.",
    shipped: "Es ist jetzt verfügbar.",
    declined: "Das Team hat entschieden, dies nicht umzusetzen.",
    deferred: "Es ist zurückgestellt, noch ohne Entscheidung.",
    duplicate: "Es wird unter einer anderen Anfrage verfolgt.",
  },
  combined: "Zusammengeführt",
  moved: (v, from, to) => `${v} hat den Status${from ? ` von ${from}` : ""} auf ${to} geändert.`,
  replied: (v) => `${v} hat auf Ihr Feedback geantwortet`,
  repliedOn: (v, t) => `${v} hat auf Ihr Feedback zu „${t}“ geantwortet`,
  repliedSubject: (v, t) => `${v} hat geantwortet: ${t}`,
  on: "Zu",
  sentFor: (ws) => `Sie erhalten diese E-Mail, weil Sie ${ws} Feedback geschickt haben.`,
  via: "Gesendet mit",
  unsubscribe: "Abmelden",
  openTab: "Feedback-Tab öffnen",
  viewConversation: "Unterhaltung ansehen",
  openWs: (ws) => `Öffnen Sie den Feedback-Tab von ${ws}, um zu lesen und zu antworten.`,
  replyToAnswer: "Antworten Sie auf diese E-Mail, um zu reagieren.",
};

const pt: Strings = {
  status: {
    open: "Aberta", review: "Em análise", planned: "Planejada", progress: "Em andamento",
    shipped: "Disponível", declined: "Não será feita", deferred: "Em espera", duplicate: "Duplicada", resolved: "Resolvida",
  },
  blurb: {
    review: "Ainda não há nada decidido.",
    planned: "O trabalho ainda não começou.",
    progress: "O trabalho já começou.",
    shipped: "Já está disponível.",
    declined: "A equipe decidiu não fazer isso.",
    deferred: "Está em espera, ainda sem decisão.",
    duplicate: "É acompanhada em outra solicitação.",
  },
  combined: "Combinada",
  moved: (v, from, to) => `${v} mudou o status${from ? ` de ${from}` : ""} para ${to}.`,
  replied: (v) => `${v} respondeu ao seu feedback`,
  repliedOn: (v, t) => `${v} respondeu ao seu feedback sobre "${t}"`,
  repliedSubject: (v, t) => `${v} respondeu: ${t}`,
  on: "Sobre",
  sentFor: (ws) => `Você está recebendo isto porque enviou feedback para ${ws}.`,
  via: "Enviado com",
  unsubscribe: "Cancelar inscrição",
  openTab: "Abrir a aba de feedback",
  viewConversation: "Ver a conversa",
  openWs: (ws) => `Abra a aba de feedback de ${ws} para ler e responder.`,
  replyToAnswer: "Responda a este e-mail para continuar.",
};

const ALL: Record<CustomerLang, Strings> = { en, es, fr, de, pt };

export function customerStrings(lang?: CustomerLang | null): Strings {
  return ALL[lang ?? "en"] ?? en;
}

export function customerStatusLabel(status: string, lang?: CustomerLang | null): string {
  return customerStrings(lang).status[status] ?? en.status[status] ?? status;
}
