export type MailSearchScope = {
  explicit: boolean; quote: string; query: string; thread: boolean; body: boolean;
};
export type MailCursor = { messagePage: string; threadPage?: string; threads: string[] };
export type MailMessage = {
  id: string; threadId?: string; subject?: string; sender?: string; toRecipients?: string[];
  snippet?: string; date?: string; viewUrl?: string; plaintextBody?: string;
};

// Private to the original search. A prompt can interrupt any Google tool call.
export type GmailCheckpoint = {
  generation: string;
  turn: string;
  page: number;
  scope: MailSearchScope;
  threads?: string[];
  threadPage?: string;
  messagePage?: string;
  candidates?: { id: string; threadId: string }[];
  nextPage?: string;
  scanned: number;
  read: number;
  messages: MailMessage[];
};

export type ApprovedMailResult = {
  generation: string;
  data: string;
  next?: { turn: string; page: number };
};
