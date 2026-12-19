// The ten cards of the bili dashboard's Overview page, in display order.
// The server fills in their values (bili/overview.ts); the panel shows the
// titles while the first values load. The app bundle includes this file, so
// it must not import Node modules.

export const OVERVIEW_CARDS = [
  { id: "sessions", title: "Total sessions" },
  { id: "requests", title: "Total requests" },
  { id: "gross", title: "Compressed savings" },
  { id: "net", title: "Net savings" },
  { id: "payback", title: "Compression payback" },
  { id: "hitPct", title: "Cache hit rate" },
  { id: "input", title: "Input tokens" },
  { id: "cached", title: "Cached tokens" },
  { id: "output", title: "Output tokens" },
  { id: "spend", title: "Spend (USD)" },
] as const;

export type OverviewCardId = (typeof OVERVIEW_CARDS)[number]["id"];

export type CardTone = "good" | "bad" | null;

export type OverviewCard = {
  id: string;
  title: string;
  value: string;
  tone: CardTone;
};
