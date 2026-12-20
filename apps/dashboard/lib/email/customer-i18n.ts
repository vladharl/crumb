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

export const CUSTOMER_LANGS = ["en", "es", "fr", "de", "pt", "ja", "zh"] as const;
export type CustomerLang = (typeof CUSTOMER_LANGS)[number];

export const LANG_NAMES: Record<CustomerLang, string> = {
  en: "English",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  pt: "Português",
  ja: "日本語",
  zh: "中文",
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
    english: "en", spanish: "es", french: "fr", german: "de", portuguese: "pt", japanese: "ja", chinese: "zh",
    "français": "fr", "francais": "fr", "español": "es", "espanol": "es", "deutsch": "de", "português": "pt", "portugues": "pt", "日本語": "ja", "中文": "zh",
  };
  return words[s] ?? null;
}

// The saved language wins. Then the widget's browser locale, then detection,
// then the workspace's default for customers (Settings > Branding).
export function pickCustomerLang(saved: unknown, browser?: unknown, detected?: unknown, workspaceDefault?: unknown): CustomerLang {
  return normalizeLang(saved) ?? normalizeLang(browser) ?? normalizeLang(detected) ?? normalizeLang(workspaceDefault) ?? "en";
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

const ja: Strings = {
  status: {
    open: "受付中", review: "検討中", planned: "予定", progress: "対応中",
    shipped: "リリース済み", declined: "対応しません", deferred: "保留", duplicate: "重複", resolved: "解決済み",
  },
  blurb: {
    review: "まだ何も決まっていません。",
    planned: "作業はまだ始まっていません。",
    progress: "作業が始まりました。",
    shipped: "現在ご利用いただけます。",
    declined: "チームはこの対応を見送ることにしました。",
    deferred: "保留中で、まだ決定していません。",
    duplicate: "別のリクエストで管理されています。",
  },
  combined: "統合済み",
  moved: (v, from, to) => `${v}がステータスを${from ? `${from}から` : ""}${to}に変更しました。`,
  replied: (v) => `${v}がフィードバックに返信しました`,
  repliedOn: (v, t) => `${v}が「${t}」へのフィードバックに返信しました`,
  repliedSubject: (v, t) => `${v}が返信しました：${t}`,
  on: "対象",
  sentFor: (ws) => `${ws}にフィードバックを送信したため、このメールをお送りしています。`,
  via: "送信元",
  unsubscribe: "配信停止",
  openTab: "フィードバックタブを開く",
  viewConversation: "やり取りを見る",
  openWs: (ws) => `${ws}のフィードバックタブを開いて、確認・返信してください。`,
  replyToAnswer: "このメールに返信して回答できます。",
};

const zh: Strings = {
  status: {
    open: "待处理", review: "评估中", planned: "已计划", progress: "进行中",
    shipped: "已发布", declined: "不予处理", deferred: "已搁置", duplicate: "重复", resolved: "已解决",
  },
  blurb: {
    review: "目前尚无定论。",
    planned: "工作尚未开始。",
    progress: "工作已经开始。",
    shipped: "现已上线。",
    declined: "团队决定不做这项工作。",
    deferred: "已搁置，尚未决定。",
    duplicate: "已在另一个请求中跟进。",
  },
  combined: "已合并",
  moved: (v, from, to) => `${v}已将状态${from ? `从${from}` : ""}改为${to}。`,
  replied: (v) => `${v}回复了你的反馈`,
  repliedOn: (v, t) => `${v}回复了你关于“${t}”的反馈`,
  repliedSubject: (v, t) => `${v}已回复：${t}`,
  on: "关于",
  sentFor: (ws) => `你收到这封邮件，是因为你向${ws}发送过反馈。`,
  via: "发送自",
  unsubscribe: "退订",
  openTab: "打开反馈标签页",
  viewConversation: "查看对话",
  openWs: (ws) => `打开${ws}的反馈标签页以查看和回复。`,
  replyToAnswer: "直接回复这封邮件即可作答。",
};

const ALL: Record<CustomerLang, Strings> = { en, es, fr, de, pt, ja, zh };

export function customerStrings(lang?: CustomerLang | null): Strings {
  return ALL[lang ?? "en"] ?? en;
}

export function customerStatusLabel(status: string, lang?: CustomerLang | null): string {
  return customerStrings(lang).status[status] ?? en.status[status] ?? status;
}
