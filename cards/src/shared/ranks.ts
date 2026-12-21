// The 12 CAP ranks, highest first, as the Cap Government app defines them
// (mirrored bundle public/assets/index-DzLh3DQ7.js, array `ny`).
// `dot` is the colour of the rank pill's dot on the card: the app's colours, as on its Ranks page.

export interface Rank {
  key: string;
  tier: string;
  title: string;
  summary: string;
  dot: string;
}

export const RANKS: readonly Rank[] = [
  { key: "founder", tier: "I", title: "Founder", summary: "Establishes the registry and sets its founding charter.", dot: "#fbbf24" },
  { key: "governor", tier: "II", title: "Governor", summary: "Directs the registry's affairs and its executive offices.", dot: "#059669" },
  { key: "chancellor", tier: "III", title: "Chancellor", summary: "Oversees the chartered schools and academies.", dot: "#0284c7" },
  { key: "magistrate", tier: "IV", title: "Magistrate", summary: "Settles disputes and interprets the charter.", dot: "#6366f1" },
  { key: "bureau-director", tier: "V", title: "Bureau Director", summary: "Heads a bureaucracy and the clerks within it.", dot: "#0d9488" },
  { key: "treasurer", tier: "VI", title: "Treasurer", summary: "Guards the cash reserve and levies assessments.", dot: "#ca8a04" },
  { key: "registrar", tier: "VII", title: "Registrar", summary: "Keeps the ledger of records and memberships.", dot: "#f43f5e" },
  { key: "archivist", tier: "VIII", title: "Archivist", summary: "Curates the vault's documents and sealed records.", dot: "#78716c" },
  { key: "schoolmaster", tier: "IX", title: "Schoolmaster", summary: "Runs a chartered school on the registry's behalf.", dot: "#0891b2" },
  { key: "chartered-member", tier: "X", title: "Chartered Member", summary: "Represents a recognized organization or guild.", dot: "#8b5cf6" },
  { key: "citizen", tier: "XI", title: "Citizen", summary: "A full member of the registry in good standing.", dot: "#94a3b8" },
  { key: "resident", tier: "XII", title: "Resident", summary: "Newly enrolled; standing pending charter review.", dot: "#d4d4d8" },
];

export const RANK_KEYS: readonly string[] = RANKS.map((r) => r.key);

/** The rank for a key; unknown keys show as Resident, like the app. */
export function rankOf(key: string): Rank {
  return RANKS.find((r) => r.key === key) ?? RANKS[RANKS.length - 1]!;
}
