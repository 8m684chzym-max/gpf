// What the member typed in an email to cartoes@gpf.golf (subject + body): date, tee and marker.
// Golf GameBook and Garmin share images often lack them. Examples that work:
//   "Data: 13/12/2026" · "Data 13 dez" · "ontem" · "Tees: Amarelas" · "marcas brancas"
//   "Marcador: Diogo Castro" · "Marcador 31087" · subject "Lisbon Amarelas Diogo Castro"
// A labelled value beats an unlabelled one. Only the member's own words count: forwarded or
// quoted emails, hashtags and the signature block are dropped first.
import { htmlToLines, teeColourFrom, plain } from "@/lib/hole19";

const up = (s) => plain(s).toUpperCase();
const words = (s) => plain(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

const QUOTED = /^(>|-{2,}\s*(forwarded|original|mensagem)|begin forwarded message|inicio da mensagem reencaminhada|mensagem reencaminhada|(on|em|no dia|a)\b.{6,120}\b(wrote|escreveu)\s*:?\s*$|(from|de):\s.*@)/i;
const SIGNATURE = /^(--\s*$|sent from (my|yahoo|outlook)|enviado (do meu|a partir d|de meu|do (iphone|yahoo|outlook))|get outlook|obter o outlook)/i;

export function ownLines({ subject, text, html }) {
  const body = String(text || "").trim() ? String(text).split(/\r?\n/) : htmlToLines(html);
  const out = [];
  for (const raw of body) {
    const l = raw.replace(/[ ​﻿]/g, " ").replace(/\s+/g, " ").trim().replace(/\*/g, "");
    if (QUOTED.test(plain(l)) || SIGNATURE.test(plain(l))) break;
    const clean = l.replace(/#\S+/g, "").trim();
    if (clean) out.push(clean);
  }
  // A forwarded subject is the app's ("You shot 42 at Oeiras Green Valley"), not the member's.
  const s = String(subject || "").trim();
  const own = /^(fwd?|enc|tr|rv)\s*:/i.test(s) || /hole19 scorecard/i.test(s) ? "" : s.replace(/^(re\s*:\s*)+/i, "").trim();
  return own ? [own, ...out] : out;
}

// ---- Labels ----
const LABELS = {
  date: "data|date|dia|jogad[oa] (?:em|a|no dia)|played on",
  tee: "tees?|marcas|saidas?",
  marker: "marcador(?:a)?|marker|testemunha|witness|marcado por|marked by",
};
const ANY_LABEL = `(?:${Object.values(LABELS).join("|")})`;

// Value after a label: "Marcador: X", "marcador X", "Marcador é o X", or on the next line.
// plain() keeps the length of the (NFC) line, so positions match the original text.
function labelled(lines, kind) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].normalize("NFC");
    const m = plain(line).match(new RegExp(`\\b(?:${LABELS[kind]})\\b\\s*(?:[:=–-]|\\b(?:e|foi|is|was)\\b)?\\s*(.*)$`, "i"));
    if (!m) continue;
    let v = line.slice(line.length - m[1].length).replace(/^(?:o|a|the)\s+/i, "");
    if (!v && lines[i + 1] && !new RegExp(`^${ANY_LABEL}\\b`, "i").test(plain(lines[i + 1]))) v = lines[i + 1];
    v = v.slice(0, plain(v).split(new RegExp(`[;,|]|\\s[–-]\\s|\\b${ANY_LABEL}\\b`, "i"))[0].length).trim();
    if (v) return v;
  }
  return null;
}

// ---- Date ----
const MONTHS = { jan: 1, fev: 2, feb: 2, mar: 3, abr: 4, apr: 4, mai: 5, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, set: 9, sep: 9, out: 10, oct: 10, nov: 11, dez: 12, dec: 12 };
const MONTH = "(jan(?:eiro|uary)?|fev(?:ereiro)?|feb(?:ruary)?|mar(?:co|ch)?|abr(?:il)?|apr(?:il)?|maio?|may|junh?o?|june?|julh?o?|july?|ago(?:sto)?|aug(?:ust)?|set(?:embro)?|sept?(?:ember)?|out(?:ubro)?|oct(?:ober)?|nov(?:embro|ember)?|dez(?:embro)?|dec(?:ember)?)";
const WEEKDAYS = [["domingo", "sunday"], ["segunda", "monday"], ["terca", "tuesday"], ["quarta", "wednesday"], ["quinta", "thursday"], ["sexta", "friday"], ["sabado", "saturday"]];
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function iso(y, m, d, today) {
  const make = (yy) => {
    const s = `${yy}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const t = new Date(`${s}T12:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
  };
  if (y) return make(Number(y) < 100 ? 2000 + Number(y) : Number(y));
  const s = make(Number(today.slice(0, 4))); // no year → the latest one that isn't in the future
  return s && s > today ? make(Number(today.slice(0, 4)) - 1) : s;
}

// `strict` = unlabelled text, where "4/5" or "quinta" may well not be a date.
function dateIn(value, today, strict) {
  const t = plain(value).toLowerCase();
  let m;
  if ((m = t.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/))) return iso(m[1], m[2], m[3], today);
  if ((m = t.match(/\b(\d{1,2})([/.-])(\d{1,2})\2(20\d{2}|\d{2})\b/))) return iso(m[4], m[3], m[1], today);
  if ((m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:de |of )?\\s*${MONTH}\\b\\.?(?:\\s*(?:de |,)?\\s*(20\\d{2}))?`)))) return iso(m[3], MONTHS[m[2].slice(0, 3)], m[1], today);
  if ((m = t.match(new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s*(20\\d{2}))?`)))) return iso(m[3], MONTHS[m[1].slice(0, 3)], m[2], today);
  if ((m = t.match(strict ? /(?:^|\s)(\d{1,2})\/(\d{1,2})(?=$|[\s,;.])/ : /\b(\d{1,2})[/.-](\d{1,2})\b/))) {
    const s = iso(null, m[2], m[1], today);
    if (!strict || (s && s >= addDays(today, -30))) return s;
  }
  if (/\b(anteontem|antes de ontem|day before yesterday)\b/.test(t)) return addDays(today, -2);
  if (/\b(ontem|yesterday)\b/.test(t)) return addDays(today, -1);
  if (/\b(hoje|today)\b/.test(t)) return today;
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  for (let i = 0; i < 7; i++) {
    const [pt, en] = WEEKDAYS[i];
    // "Quinta da Marinha", "segunda volta": those weekdays need "-feira" when unlabelled.
    const ptRe = strict && i >= 1 && i <= 5 ? `${pt}[ -]feira` : pt;
    if (new RegExp(`\\b(${ptRe}|${en})\\b`).test(t)) return addDays(today, -((dow - i + 7) % 7));
  }
  return null;
}

// ---- Marker ----
const nameWords = (n) => words(n).filter((w) => w.length > 2); // "Francisco CP" → francisco

// Labelled value → { member } | { unknown: text } (nobody, or more than one fits).
function memberNamed(value, members, me) {
  const num = value.match(/\b\d{4,6}\b/)?.[0];
  if (num) {
    const m = members.find((x) => String(x.fpgNumber || "") === num && x.id !== me.id);
    return m ? { member: m } : { unknown: value };
  }
  const v = words(value);
  const same = members.filter((m) => m.id !== me.id && nameWords(m.name)[0] && nameWords(m.name)[0] === v[0]);
  const full = same.filter((m) => nameWords(m.name).length > 1 && nameWords(m.name).slice(1).some((w) => v.includes(w)));
  if (full.length === 1) return { member: full[0] };
  // One member with that first name: fine unless both give a surname and they differ.
  const surname = v.slice(1).some((w) => w.length > 2 && !["com", "with", "fed", "federado", "hcp"].includes(w));
  if (same.length === 1 && !(surname && nameWords(same[0].name).length > 1)) return { member: same[0] };
  return { unknown: value };
}

// Unlabelled: exactly one other member named in the subject or the body.
function memberMentioned(lines, members, me) {
  const mine = nameWords(me.name);
  const rows = lines.map((l) => words(l)).filter((w) => !(mine.length > 1 && mine.every((x) => w.includes(x)))); // the member's own signature
  const others = members.filter((m) => m.id !== me.id && nameWords(m.name).length);
  const full = others.filter((m) => nameWords(m.name).length > 1 && rows.some((w) => nameWords(m.name).every((x) => w.includes(x))));
  if (full.length) return full.length === 1 ? full[0] : null;
  const short = rows.filter((w) => w.length <= 8);
  const byFirst = others.filter((m) => nameWords(m.name)[0] !== mine[0] && short.some((w) => w.includes(nameWords(m.name)[0])));
  return byFirst.length === 1 ? byFirst[0] : null;
}

// → { date, tee, women, marker, markerUnknown, badDate }. `today` = day the email was sent
// (YYYY-MM-DD, Lisbon); `course` = course on the card, so "Estoril Blue" isn't read as a tee.
export function readEmailNotes({ subject, text, html, members = [], me, today, course = "" }) {
  const lines = ownLines({ subject, text, html });
  const out = { date: null, tee: null, women: false, marker: null, markerUnknown: null, badDate: null };

  const dl = labelled(lines, "date");
  out.date = dl ? dateIn(dl, today, false) : null;
  if (!out.date) for (const l of lines) { out.date = dateIn(l, today, true); if (out.date) break; }
  if (out.date && out.date > today) { out.badDate = out.date; out.date = null; }

  const ml = labelled(lines, "marker");
  if (ml) { const r = memberNamed(ml, members, me); out.marker = r.member || null; out.markerUnknown = r.unknown || null; }
  else out.marker = memberMentioned(lines, members, me);

  const tl = labelled(lines, "tee");
  let teeLine = tl;
  out.tee = teeColourFrom(tl);
  if (!out.tee) {
    const courseWords = new Set(words(course));
    for (const l of lines) {
      // "amarelas tees", "from the yellow tees" — or a short line such as the subject.
      const near = up(l).match(/\b([A-Z]+)\s+(?:TEES?|MARCAS)\b/)?.[1];
      let c = teeColourFrom(near);
      if (!c && words(l).length <= 8) {
        const rest = words(l).filter((w) => !courseWords.has(w));
        // "green" / "verde" in a sentence is usually the putting green: only count it alone.
        c = teeColourFrom(rest.filter((w) => !/^(green|verde)$/.test(w) || rest.length === 1).join(" "));
      }
      if (c) { out.tee = c; teeLine = l; break; }
    }
  }
  out.women = !!out.tee && /\b(senhoras?|ladies|women|damas)\b|\((?:w|f|s)\)/i.test(plain(teeLine));
  return out;
}
