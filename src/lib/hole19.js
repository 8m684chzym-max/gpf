// Read a Hole19 "Here's your Hole19 scorecard!" email (sent after a round, usually
// forwarded by the member to cartoes@gpf.golf). Everything is in the HTML as text:
//   "Here is your latest round at Palácio Estoril Golf (Blue) (9)."   course
//   "07/12/2026"                                                      date (dd/mm/yyyy)
//   "9 HOLES PAR: 34 TEE: YELLOW (M) 2331 M"                         holes, par, tee, gender
//   Leaderboard: rank, first name, "49 15" (gross, Stableford)        playing partners
//   My Scorecard: hole numbers (1–9 / 10–18, OUT/IN/TOTAL), then the strokes; 18 holes = two such blocks
// Returns null when the email isn't a Hole19 scorecard.
import { unescapeHtml } from "@/lib/myfpgSubmit";

export function htmlToLines(html) {
  let t = String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>|<\/(p|div|tr|td|th|h\d|li|table)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  t = unescapeHtml(t).replace(/[ ​﻿]/g, " ");
  return t.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l && l !== "|");
}

export const COLOURS = { WHITE: "White", YELLOW: "Yellow", RED: "Red", BLUE: "Blue", BLACK: "Black", GREEN: "Green", PURPLE: "Purple", GOLD: "Gold", ORANGE: "Orange",
  BRANCAS: "White", AMARELAS: "Yellow", VERMELHAS: "Red", AZUIS: "Blue", PRETAS: "Black", VERDES: "Green", ROXAS: "Purple", DOURADAS: "Gold", LARANJAS: "Orange" };

export function parseHole19(html) {
  const L = htmlToLines(html);
  const all = L.join("\n");
  if (!/hole19/i.test(all) || !/My Scorecard/i.test(all)) return null;

  const course = all.match(/latest round at (.+?)\.\s*$/m)?.[1]?.trim() || all.match(/You shot \d+ at (.+?)(?:\n|$)/)?.[1]?.trim() || null;
  const dm = all.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
  const date = dm ? `${dm[3]}-${dm[2]}-${dm[1]}` : null;
  const hdr = all.match(/(\d{1,2}) HOLES PAR:\s*(\d+)\s*TEE:\s*([A-Z]+)\s*(?:\((M|F|W|L)\))?/i);
  const holesCount = hdr ? Number(hdr[1]) : null;
  const par = hdr ? Number(hdr[2]) : null;
  const tee = hdr ? COLOURS[hdr[3].toUpperCase()] || null : null;
  const women = hdr ? /^(F|W|L)$/i.test(hdr[4] || "") : false;

  // Leaderboard: "<rank>" · "<name>" · "<gross> <pts>"
  const players = [];
  const lb0 = L.findIndex((l) => /^Leaderboard$/i.test(l));
  const lb1 = L.findIndex((l, i) => i > lb0 && /View Full Leaderboard|My Scorecard/i.test(l));
  if (lb0 >= 0) {
    const seg = L.slice(lb0 + 1, lb1 > 0 ? lb1 : undefined).filter((l) => !/^(PLAYER|SCORE)$/i.test(l));
    for (let i = 0; i + 2 < seg.length + 1; i++) {
      if (/^\d{1,2}$/.test(seg[i]) && seg[i + 1] && !/^\d/.test(seg[i + 1]) && /^\d{2,3}(\s+\d{1,2})?$/.test(seg[i + 2] || "")) {
        const [g, p] = seg[i + 2].split(/\s+/).map(Number);
        players.push({ rank: Number(seg[i]), name: seg[i + 1], gross: g, points: p ?? null });
        i += 2;
      }
    }
  }

  // My Scorecard: after the "<gross> <pts>" line, one or more blocks of hole numbers (+ OUT/IN/TOTAL)
  // followed by that block's values. 9 holes = one block; 18 holes = two (1–9 OUT, strokes, 10–18 IN, strokes).
  const sc = L.findIndex((l) => /^My Scorecard$/i.test(l));
  const tokens = sc >= 0 ? L.slice(sc + 1, sc + 80) : [];
  let i = /^\d{2,3}\s+\d{1,2}$/.test(tokens[0] || "") ? 1 : 0;
  // Three consecutive hole numbers from k: tells a row of holes from strokes (a 10 can be either).
  const holeRow = (k, from) => [0, 1, 2].every((d) => tokens[k + d] === String(from + d));
  const holeNos = [], strokes = [];
  while (i < tokens.length && holeNos.length < 18) {
    const start = holeRow(i, 1) ? 1 : holeRow(i, 10) ? 10 : null;
    if (start == null || holeNos.includes(start)) break;
    const header = [];
    for (let next = start; i < tokens.length; i++) {
      const tk = tokens[i];
      if (/^(OUT|IN|TOTAL)$/i.test(tk)) { header.push(tk.toUpperCase()); continue; }
      const afterTotal = typeof header[header.length - 1] === "string";
      if (tk === String(next) && next <= 18 && (!afterTotal || holeRow(i, next))) { header.push(next++); continue; }
      break;
    }
    const values = [];
    for (; i < tokens.length && values.length < header.length; i++) {
      if (/^\d{1,4}$/.test(tokens[i])) values.push(tokens[i]); else break;
    }
    header.forEach((h, k) => { if (typeof h === "number") { holeNos.push(h); strokes.push(values[k] != null ? Number(values[k]) : null); } });
    if (values.length < header.length) break;
  }
  // The TOTAL cell is "<gross><pts>" run together (e.g. "4911"); the leaderboard line has them apart.
  const me = sc >= 0 && /^\d{2,3}\s+\d{1,2}$/.test(tokens[0] || "") ? tokens[0].split(/\s+/).map(Number) : null;
  const gross = me ? me[0] : strokes.every((x) => x) ? strokes.reduce((a, b) => a + b, 0) : null;

  const firstName = all.match(/^Hi ([^,]+),/m)?.[1]?.trim() || null;
  const sentTo = all.match(/^To:\s*(\S+@\S+)/m)?.[1]?.replace(/[<>]/g, "") || null;
  return {
    course, date, holesCount: holesCount ?? holeNos.length, par, tee, women,
    startHole: holeNos[0] ?? 1, holeNos, strokes, gross, points: me ? me[1] : null,
    firstName, sentTo, players,
  };
}

// Text without accents (same length as the NFC original).
export const plain = (s) => String(s ?? "").normalize("NFC").replace(/[\u00c0-\u024f]/g, (c) => c.normalize("NFD")[0]);

// Tee colour from free text ("Amarelas", "tee amarelo", "yellow tees", "TEE: WHITE") → GPF colour name.
const PT_TEES = { BRANC: "White", AMAREL: "Yellow", VERMELH: "Red", PRET: "Black", ROX: "Purple", DOURAD: "Gold" };
const TEE_WORD = new RegExp(`\\b(?:(${Object.keys(COLOURS).join("|")})S?|(${Object.keys(PT_TEES).join("|")})[OA]S?|(AZUL)|(VERDE)|(LARANJA))\\b`);
export function teeColourFrom(text) {
  const m = plain(text).toUpperCase().match(TEE_WORD);
  if (!m) return null;
  return m[1] ? COLOURS[m[1]] : m[2] ? PT_TEES[m[2]] : m[3] ? "Blue" : m[4] ? "Green" : "Orange";
}
