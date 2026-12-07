// Submit a general-play card to myFPG on a member's behalf — server-side only.
//
// myFPG ("Player Area", Datagolf, ASP.NET WebForms) flow, mapped from two HARs of real
// submissions (6–7 Dec 2026). Every step reads the page first and posts the whole form
// back, hidden state included (__VIEWSTATE, __EVENTVALIDATION), like a browser does:
//
//   1. Pre-register  GET  SingleScoreRegister.aspx?PP=0
//                    POST (urlencoded) __EVENTTARGET=ctl00$MainContent$btnSave
//                         txtDtSS=YYYY-MM-DD txtTime=HH:MM txbScoreDesc DpCourse=<course+tee id>
//                         DpHoles=18|9f|9b DpScoring=4 (Stabl. Net) radioHcpRound=1
//                    → 302 SingleScoreCard.aspx?id=<card id>
//   2. Marker        POST card (multipart) txtMarker=<fed no> + submit button btnMarkerConfirm=Validate
//                    → 200, page shows lblMarkerName / lblMarkerFedno / lblMarkerHCP / lblMarkerClub
//                    POST card (multipart) __EVENTTARGET=ctl00$MainContent$btnSave2 (persist)
//   3. Scores        POST card (multipart) inpScoreH1..18, a hole not finished = 0 + chkFuro<n>=on,
//                    __EVENTTARGET=ctl00$MainContent$btnSave ("Save/Recalc")
//   4. Send          GET  SingleScoreSend.aspx?id=<card id>&PP=0
//                    POST (urlencoded) __EVENTTARGET=ctl00$MainContent$btnSend → 302 SingleScoresLST.aspx
//                    The list then shows the card status, e.g. "Approved (HCP)".
//
// Handicap rules this follows (FPG Regras de Handicap 2024): the card must be
// pre-registered BEFORE the round starts (Rule 2.1a(iii)), with the marker, and sent the
// same day before midnight (Rule 4.3). Hence: step 1+2 when the round starts in Play,
// steps 3+4 when it's finished.
import crypto from "node:crypto";

const BASE = "https://my.fpg.pt/Home/";
export const REGISTER_URL = `${BASE}SingleScoreRegister.aspx?PP=0`;
const LIST_URL = `${BASE}SingleScoresLST.aspx?PP=0`;
const cardUrl = (id) => `${BASE}SingleScoreCard.aspx?id=${encodeURIComponent(id)}&PP=0`;
const sendUrl = (id) => `${BASE}SingleScoreSend.aspx?id=${encodeURIComponent(id)}&PP=0`;
const F = (n) => `ctl00$MainContent$${n}`;

// ---------- HTML helpers (no DOM on the server; the pages are regular enough) ----------

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export const unescapeHtml = (s) => String(s ?? "")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:$.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = unescapeHtml(m[3] ?? m[4] ?? "");
  for (const m of tag.matchAll(/\s(checked|selected|disabled)(?=[\s>/])/gi)) out[m[1].toLowerCase()] ??= m[1];
  return out;
}

// Every field a browser would post for the page's form, with its current value.
// Buttons and file inputs are left out (a postback names its button itself).
export function readForm(html) {
  const form = {};
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if (!a.name) continue;
    const type = (a.type || "text").toLowerCase();
    if (["submit", "button", "image", "reset", "file"].includes(type)) continue;
    if ((type === "checkbox" || type === "radio") && !a.checked) continue;
    form[a.name] = a.value ?? (type === "checkbox" ? "on" : "");
  }
  for (const m of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const a = attrs(`<select ${m[1]}>`);
    if (!a.name) continue;
    const opts = [...m[2].matchAll(/<option\b[^>]*>/gi)].map((o) => attrs(o[0]));
    const sel = opts.find((o) => o.selected) || opts[0];
    if (sel) form[a.name] = sel.value ?? "";
  }
  for (const m of html.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
    const a = attrs(`<textarea ${m[1]}>`);
    if (a.name) form[a.name] = unescapeHtml(m[2]);
  }
  return form;
}

const spanText = (html, id) => {
  const m = html.match(new RegExp(`<span[^>]*id="${id}"[^>]*>([\\s\\S]*?)</span>`, "i"));
  return m ? unescapeHtml(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() : "";
};

// Best-effort message from a page that refused a postback.
export function pageMessage(html) {
  for (const m of html.matchAll(/<span[^>]*id="MainContent_(lb|lbl)(Msg|Error|Erro|Message|Aviso)\w*"[^>]*>([\s\S]*?)<\/span>/gi)) {
    const t = unescapeHtml(m[3].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (t && !/as soon as possible by clicking on the Send icon/i.test(t)) return t;
  }
  const a = html.match(/alert\(\s*['"]([^'"]{3,200})['"]\s*\)/);
  return a ? unescapeHtml(a[1]) : "";
}

function multipart(form, fileField) {
  const boundary = `----GPF${crypto.randomBytes(12).toString("hex")}`;
  const parts = [];
  for (const [k, v] of Object.entries(form)) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v ?? ""}\r\n`);
  }
  // The card form has an image upload; the browser sends it empty when no photo is attached.
  if (fileField) parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename=""\r\nContent-Type: application/octet-stream\r\n\r\n\r\n`);
  parts.push(`--${boundary}--\r\n`);
  return { body: Buffer.from(parts.join(""), "utf8"), type: `multipart/form-data; boundary=${boundary}` };
}

function assertLoggedIn(page) {
  if (/ExternalLandingPage|area\.my\.fpg\.pt|\/login/i.test(page.url) || /id="MainContent_txtUser"|myfpg_login/i.test(page.text)) {
    throw new Error("myFPG session expired — try again.");
  }
}

async function load(s, url) {
  const page = await s.get(url);
  assertLoggedIn(page);
  if (page.status !== 200) throw new Error(`myFPG returned HTTP ${page.status} for ${url.replace(BASE, "")}`);
  return page;
}

async function postCard(s, id, form) {
  const { body, type } = multipart(form, F("imgUpload"));
  return s.post(cardUrl(id), body, type);
}

// ---------- course + tee (DpCourse) ----------

// [{ value: "790", text: "Lisbon Sports Club - AMARELAS", course, tee }]
export function courseOptions(html) {
  const m = html.match(/<select\b[^>]*id="MainContent_DpCourse"[^>]*>([\s\S]*?)<\/select>/i);
  if (!m) return [];
  return [...m[1].matchAll(/<option\b([^>]*)>([^<]*)<\/option>/gi)].map((o) => {
    const value = attrs(`<option ${o[1]}>`).value || "";
    const text = unescapeHtml(o[2]).trim();
    const k = text.lastIndexOf(" - ");
    return { value, text, course: k > 0 ? text.slice(0, k) : text, tee: k > 0 ? text.slice(k + 3) : "" };
  }).filter((o) => o.value && o.value !== "0" && o.value !== "-1");
}

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const words = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const COLOUR = { white: "brancas", branca: "brancas", brancas: "brancas", yellow: "amarelas", amarela: "amarelas", amarelas: "amarelas", red: "vermelhas", vermelha: "vermelhas", vermelhas: "vermelhas", blue: "azuis", azul: "azuis", azuis: "azuis", black: "pretas", preta: "pretas", pretas: "pretas", green: "verdes", verde: "verdes", verdes: "verdes", purple: "roxas", roxa: "roxas", roxas: "roxas", gold: "douradas", dourada: "douradas", douradas: "douradas", orange: "laranjas", laranja: "laranjas", laranjas: "laranjas" };

// Best DpCourse option for a GPF course + tee name. null when nothing convincing.
export function matchCourse(options, courseName, teeName) {
  const tee = COLOUR[norm(teeName)] || norm(teeName);
  const cn = norm(courseName), cw = words(courseName);
  let best = null, bs = 0, bl = 1e9;
  for (const o of options) {
    if (tee && norm(o.tee) !== tee) continue;
    const on = norm(o.course);
    let sc = 0;
    if (on === cn) sc = 4;
    else if (on.includes(cn)) sc = 3;
    else if (cn.includes(on)) sc = 2;
    else if (cw.length && cw.every((w) => words(o.course).includes(w))) sc = 1;
    if (sc > bs || (sc === bs && sc > 0 && on.length < bl)) { best = o; bs = sc; bl = on.length; }
  }
  return best;
}

// ---------- steps ----------

// 1. Pre-register. Returns { cardId, course } where course is the DpCourse option used.
export async function preRegister(s, { date, time, description = "GPF", fpgCourseId, courseName, teeName, holes = "18" }) {
  const page = await load(s, REGISTER_URL);
  const options = courseOptions(page.text);
  if (!options.length) throw new Error("myFPG: couldn't read the course list on the new card page (the page may have changed).");
  const course = (fpgCourseId && options.find((o) => o.value === String(fpgCourseId))) || matchCourse(options, courseName, teeName);
  if (!course) throw new Error(`myFPG has no course matching "${courseName}${teeName ? ` - ${teeName}` : ""}". Ask the committee to map this tee.`);

  const form = readForm(page.text);
  Object.assign(form, {
    __EVENTTARGET: F("btnSave"), __EVENTARGUMENT: "",
    [F("txtDtSS")]: date, [F("txtTime")]: time, [F("txbScoreDesc")]: description,
    [F("DpCourse")]: course.value, [F("DpHoles")]: holes, [F("DpScoring")]: "4", [F("radioHcpRound")]: "1",
  });
  const r = await s.post(REGISTER_URL, new URLSearchParams(form).toString());
  const id = r.location?.match(/SingleScoreCard\.aspx\?id=(\d+)/i)?.[1];
  if (!id) throw new Error(pageMessage(r.text) || `myFPG didn't create the card (HTTP ${r.status}).`);
  return { cardId: id, course };
}

// 2. Marker: validate the federation number, then save. Returns { name, fedNo, hcp, club }.
export async function setMarker(s, cardId, fedNo) {
  const page = await load(s, cardUrl(cardId));
  const form = readForm(page.text);
  Object.assign(form, { __EVENTTARGET: "", __EVENTARGUMENT: "", [F("txtMarker")]: String(fedNo), [F("btnMarkerConfirm")]: "Validate" });
  const v = await postCard(s, cardId, form);
  const marker = {
    name: spanText(v.text, "MainContent_lblMarkerName"),
    fedNo: spanText(v.text, "MainContent_lblMarkerFedno"),
    hcp: spanText(v.text, "MainContent_lblMarkerHCP"),
    club: spanText(v.text, "MainContent_lblMarkerClub"),
  };
  if (v.status !== 200 || !marker.name || marker.fedNo !== String(fedNo)) {
    throw new Error(pageMessage(v.text) || `myFPG didn't accept ${fedNo} as marker.`);
  }
  const save = readForm(v.text);
  Object.assign(save, { __EVENTTARGET: F("btnSave2"), __EVENTARGUMENT: "" });
  const r = await postCard(s, cardId, save);
  if (r.status >= 400) throw new Error(pageMessage(r.text) || `myFPG didn't save the marker (HTTP ${r.status}).`);
  return marker;
}

// 3. Hole scores. holes: 18 numbers, or 9 for a 9-hole card starting at hole `startHole`
// (1 = front, 10 = back; registered with DpHoles 9f / 9b). null/0 = hole not finished
// (myFPG applies its own max). The other nine's fields are left as myFPG has them.
export async function saveScores(s, cardId, holes, startHole = 1) {
  if (!Array.isArray(holes) || (holes.length !== 18 && holes.length !== 9)) throw new Error("myFPG needs 9 or 18 hole scores.");
  const first = holes.length === 9 && Number(startHole) === 10 ? 10 : 1;
  const page = await load(s, cardUrl(cardId));
  const form = readForm(page.text);
  holes.forEach((v, i) => {
    const n = i + first, strokes = Number(v) || 0;
    form[F(`inpScoreH${n}`)] = String(strokes);
    if (strokes > 0) delete form[`chkFuro${n}`]; else form[`chkFuro${n}`] = "on";
  });
  Object.assign(form, { __EVENTTARGET: F("btnSave"), __EVENTARGUMENT: "" });
  const r = await postCard(s, cardId, form);
  if (r.status >= 400) throw new Error(pageMessage(r.text) || `myFPG didn't save the scores (HTTP ${r.status}).`);
  // Read back what myFPG kept.
  const back = readForm(r.status === 200 ? r.text : (await load(s, cardUrl(cardId))).text);
  const bad = holes.findIndex((v, i) => Number(back[F(`inpScoreH${i + first}`)] ?? -1) !== (Number(v) || 0));
  if (bad >= 0) throw new Error(pageMessage(r.text) || `myFPG didn't keep the score on hole ${bad + first}.`);
}

// 4. Send to the FPG. Returns the status shown in the cards list (e.g. "Approved (HCP)").
export async function sendCard(s, cardId) {
  const page = await load(s, sendUrl(cardId));
  if (!/MainContent_btnSend/.test(page.text)) throw new Error(pageMessage(page.text) || "myFPG won't send this card yet (is it complete?).");
  const form = readForm(page.text);
  Object.assign(form, { __EVENTTARGET: F("btnSend"), __EVENTARGUMENT: "" });
  const r = await s.post(sendUrl(cardId), new URLSearchParams(form).toString());
  if (!(r.status === 302 && /SingleScoresLST/i.test(r.location || ""))) throw new Error(pageMessage(r.text) || `myFPG didn't confirm the send (HTTP ${r.status}).`);
  return cardStatus(s, cardId);
}

// Status cell of a card in My cards ("Incomplete (HCP)", "Approved (HCP)", …). "" if not listed.
export async function cardStatus(s, cardId) {
  const page = await load(s, LIST_URL);
  const i = page.text.indexOf(`SingleScoreCard.aspx?id=${cardId}&`);
  if (i < 0) return "";
  const m = page.text.slice(i).match(/<div class="alncenter">([\s\S]*?)<\/div>/i);
  return m ? unescapeHtml(m[1].replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").replace(/\s*-\s*$/, "").trim() : "";
}
