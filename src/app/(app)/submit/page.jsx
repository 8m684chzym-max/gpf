"use client";
import { useEffect, useRef, useState } from "react";
import { Camera, Upload, Loader2, AlertCircle, Sparkles, CircleCheck, Plus, Users, ChevronRight, Image as ImageIcon, FileText } from "lucide-react";
import { MAJOR } from "@/lib/major";
import { api } from "@/lib/client";
import { prepareScorecardImage } from "@/lib/scorecardImage";

function fileToB64(file) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(",")[1]); r.onerror = rej; r.readAsDataURL(file); });
}
const sum = (a) => a.reduce((s, x) => s + (Number(x) || 0), 0);
const NEW_COURSE = "__new__";

export default function Submit() {
  const [tab, setTab] = useState("manual");
  const [members, setMembers] = useState([]);
  const [courses, setCourses] = useState([]);
  const [done, setDone] = useState(false);
  const [fpgLinked, setFpgLinked] = useState(false);
  const [hasFpg, setHasFpg] = useState(false);
  const [sendFpg, setSendFpg] = useState(true);
  const [sending, setSending] = useState(false);
  const [addingCourse, setAddingCourse] = useState(false);
  const [newCourseName, setNewCourseName] = useState("");
  const [newCoursePar, setNewCoursePar] = useState("");
  const [newTee, setNewTee] = useState("White");
  const [newRating, setNewRating] = useState("");
  const [newSlope, setNewSlope] = useState("");
  const TEE_COLOURS = ["White", "Yellow", "Black", "Blue", "Red"];
  const blank = { type: "QUALIFYING", roundNo: 1, date: new Date().toISOString().slice(0, 10), courseId: "", teeId: "", gross: "", partnerId: "", points: "", cardHandicap: "", holes: Array(18).fill(""), nine: "", fairwaysPct: "", girPct: "", putts: "", source: "MANUAL" };
  const [f, setF] = useState(blank);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

  const loadCourses = async () => { const c = await api("/api/courses"); setCourses(c.courses); return c.courses; };

  useEffect(() => {
    api("/api/profile/myfpg").then((x) => { setFpgLinked(!!x.linked); setHasFpg(!!x.fpgNumber); }).catch(() => {});
    Promise.all([api("/api/members"), loadCourses()]).then(([m, cs]) => {
      setMembers(m.members);
      const c0 = cs[0];
      setF((p) => ({ ...p, courseId: c0?.id || "", teeId: c0?.tees?.[0]?.id || "" }));
    }).catch(() => {});
  }, []);

  const course = courses.find((c) => c.id === f.courseId);
  // f.nine: "" = 18 holes, "front" = holes 1–9, "back" = holes 10–18 (qualifying only).
  const [from, to] = f.nine === "back" ? [9, 18] : f.nine === "front" ? [0, 9] : [0, 18];
  const played = f.holes.slice(from, to);
  const out = f.nine === "back" ? 0 : sum(f.holes.slice(0, 9)), inn = f.nine === "front" ? 0 : sum(f.holes.slice(9, 18));
  const filled = played.filter((h) => h !== "").length;
  const valid = !addingCourse && f.date && f.courseId && f.teeId && f.gross !== "" && (f.type !== "QUALIFYING" || f.partnerId);

  const resetNewCourse = () => { setNewCourseName(""); setNewCoursePar(""); setNewTee("White"); setNewRating(""); setNewSlope(""); };
  const addNewCourse = async () => {
    if (!newCourseName.trim()) return;
    try {
      const r = await api("/api/courses", { method: "POST", body: JSON.stringify({
        name: newCourseName.trim(),
        par: newCoursePar || undefined,
        tees: [{
          name: newTee,
          par: newCoursePar || undefined,
          rating: newRating === "" ? undefined : Number(newRating),
          slope: newSlope === "" ? undefined : Number(newSlope),
        }],
      }) });
      await loadCourses();
      setF((p) => ({ ...p, courseId: r.course.id, teeId: r.course.tees?.[0]?.id || "" }));
      setAddingCourse(false); resetNewCourse();
    } catch (e) { alert(e.message); }
  };

  const submit = async () => {
    const holes = filled === to - from ? played.map(Number) : [];
    try {
      const res = await api("/api/rounds", { method: "POST", body: JSON.stringify({
        type: f.type, roundNo: f.roundNo, date: f.date, courseId: f.courseId, teeId: f.teeId, gross: Number(f.gross),
        partnerId: f.partnerId || null, source: f.source, holes, out: out || null, in: inn || null,
        holesPlayed: f.nine ? 9 : 18, startHole: f.nine === "back" ? 10 : 1,
        points: f.points === "" ? null : Number(f.points), cardHandicap: f.cardHandicap === "" ? null : Number(f.cardHandicap), fairwaysPct: f.fairwaysPct === "" ? null : Number(f.fairwaysPct),
        girPct: f.girPct === "" ? null : Number(f.girPct), putts: f.putts === "" ? null : Number(f.putts),
      }) });
      const witness = members.find((m) => m.id === f.partnerId);
      if (fpgLinked && sendFpg && !fpgBlock && f.type === "QUALIFYING" && holes.length && witness?.fpgNumber) {
        setSending(true);
        try { res.fpg = await api(`/api/myfpg/rounds/${res.id}`, { method: "POST" }); }
        catch (e) { res.fpgError = e.message; }
        setSending(false);
      }
      setDone(res);
    } catch (e) { alert(e.message); }
  };
  const witnessM = members.find((m) => m.id === f.partnerId);
  const today = new Date().toISOString().slice(0, 10);
  const oldest = (() => { const d = new Date(); d.setDate(d.getDate() - 7); return d.toISOString().slice(0, 10); })();
  const fpgBlock = !fpgLinked ? null
    : f.type !== "QUALIFYING" ? null
    : f.date < oldest ? "myFPG only takes cards from the last 7 days."
    : filled !== to - from ? "myFPG needs every hole score."
    : f.partnerId && !witnessM?.fpgNumber ? `${witnessM?.name || "The witness"} has no FPG number on GPF, so can't be the myFPG marker.`
    : null;

  if (done) return (
    <div className="stack"><div className="card success">{done.held ? <AlertCircle size={40} /> : <CircleCheck size={40} />}<h3>{done.held ? "Sent for review" : "Round added"}</h3>
      {done.held
        ? <p className="muted">{done.message} It will count once the committee approves it.</p>
        : <p className="muted">It's on the boards now{done.points != null ? (done.nine
            ? ` — ${done.ninePoints ?? "—"} Stableford points on the ${done.nine} 9 off your registered index ${done.index ?? ""} (9-hole course handicap ${done.courseHcp ?? "—"}), which counts on Rank as ${done.points} points (WHS 18-hole equivalent: your expected score added for the 9 not played). These points are locked: later handicap changes won't rescore this card`
            : ` — worth ${done.points} Stableford points off your registered index ${done.index ?? ""} (course handicap ${done.courseHcp ?? "—"}). These points are locked: later handicap changes won't rescore this card`) : ""}. The committee can still edit or remove it from Admin if anything looks off.</p>}
      {done.hcpNote && <p className="ocr-note">{done.hcpNote}</p>}
      {done.fpg && <p className="ocr-note">{done.fpg.already ? "Already on myFPG." : `Sent to myFPG (card ${done.fpg.cardId}, marker ${done.fpg.marker})${done.fpg.status ? ` — ${done.fpg.status}` : ""}.${done.fpg.late ? " Sent after the day of the round: FPG rules ask for the same day, so the club may review it." : ""}`}</p>}
      {done.fpgError && <p className="ocr-note warn-strip">Not sent to myFPG: {done.fpgError} You can retry from your profile.</p>}
      <button className="btn btn-primary" onClick={() => { setF(blank); setDone(false); }}>Submit another</button></div></div>
  );

  const memberOptions = members.filter((m) => m.role !== "ADMIN");
  return (
    <div className="stack">
      <div className="page-top">
        <div className="eyebrow">Submit score</div>
        <h1 className="page-h">Log a round.</h1>
      </div>
      <div className="seg">
        <button className={tab === "manual" ? "seg-on" : ""} onClick={() => setTab("manual")}>Enter manually</button>
        <button className={tab === "upload" ? "seg-on" : ""} onClick={() => setTab("upload")}>Upload scorecard</button>
      </div>
      {tab === "upload" && (
        <ScorecardUpload
          courses={courses}
          loadCourses={loadCourses}
          onApply={(data) => { setF((p) => ({ ...p, ...data, source: "OCR" })); setAddingCourse(false); setTab("manual"); }}
        />
      )}
      <div className="card form">
        <div className="grid2">
          <label className="field"><span className="label">Round type</span><select className="input" value={f.type} onChange={(e) => { const t = e.target.value; setF((p) => ({ ...p, type: t, ...(t === "WEEKEND" ? { date: MAJOR.dateISO, roundNo: 1, nine: "" } : {}) })); }}>
            <option value="QUALIFYING">Qualifying (Road to GPF)</option><option value="WEEKEND">GPF Open</option></select></label>
          {f.type === "WEEKEND" ? (
            <label className="field"><span className="label">Round</span><input className="input" readOnly value={`${MAJOR.dateLabel} · ${MAJOR.course}`} /></label>
          ) : (
            <label className="field"><span className="label">Member witness</span><select className="input" value={f.partnerId} onChange={(e) => set("partnerId", e.target.value)}>
              <option value="">Select a member…</option>{memberOptions.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
          )}
        </div>
        <div className="grid2">
          <label className="field"><span className="label">Date</span><input className="input" type="date" value={f.date} onChange={(e) => set("date", e.target.value)} /></label>
          <label className="field"><span className="label">Course</span>
            <select className="input" value={addingCourse ? NEW_COURSE : f.courseId} onChange={(e) => {
              if (e.target.value === NEW_COURSE) { setAddingCourse(true); return; }
              setAddingCourse(false);
              const c = courses.find((x) => x.id === e.target.value);
              set("courseId", e.target.value); set("teeId", c?.tees?.[0]?.id || "");
            }}>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value={NEW_COURSE}>+ Add a new course…</option>
            </select>
          </label>
        </div>
        {addingCourse && (
          <div className="card" style={{ background: "var(--paper)" }}>
            <div className="grid2">
              <label className="field"><span className="label">New course name</span><input className="input" value={newCourseName} onChange={(e) => setNewCourseName(e.target.value)} placeholder="e.g. Penha Longa" /></label>
              <label className="field"><span className="label">Par (optional)</span><input className="input" inputMode="numeric" value={newCoursePar} onChange={(e) => setNewCoursePar(e.target.value)} placeholder="72" /></label>
            </div>
            <div className="grid3">
              <label className="field"><span className="label">Tee played</span>
                <select className="input" value={newTee} onChange={(e) => setNewTee(e.target.value)}>
                  {TEE_COLOURS.map((c) => <option key={c} value={c}>{c}</option>)}
                </select></label>
              <label className="field"><span className="label">Course rating</span><input className="input" inputMode="decimal" value={newRating} onChange={(e) => setNewRating(e.target.value)} placeholder="e.g. 71.2" /></label>
              <label className="field"><span className="label">Slope</span><input className="input" inputMode="numeric" value={newSlope} onChange={(e) => setNewSlope(e.target.value)} placeholder="e.g. 129" /></label>
            </div>
            <div className="hint">The tee mark drives your handicap — rating and slope are the WHS inputs (find them on the scorecard). Leave them blank and we default to par / slope 113, which is less accurate. You can add the other tee colours later under Admin → Courses.</div>
            <div className="btn-row"><button className="btn btn-ghost" onClick={() => { setAddingCourse(false); resetNewCourse(); }}>Cancel</button><button className="btn btn-primary" onClick={addNewCourse} disabled={!newCourseName.trim()}><Plus size={15} /> Add course</button></div>
          </div>
        )}
        <div className="grid2">
          <label className="field"><span className="label">Tee</span><select className="input" value={f.teeId} onChange={(e) => set("teeId", e.target.value)} disabled={addingCourse}>
            {course?.tees?.map((t) => <option key={t.id} value={t.id}>{t.name} · par {t.par}</option>)}</select></label>
          <label className="field"><span className="label">Gross score{f.nine ? " (9 holes)" : ""}</span><input className="input" inputMode="numeric" value={f.gross} onChange={(e) => set("gross", e.target.value)} placeholder={f.nine ? "e.g. 45" : "e.g. 91"} /></label>
        </div>
        {f.type === "QUALIFYING" && (
          <label className="field"><span className="label">Holes played</span>
            <select className="input" value={f.nine} onChange={(e) => set("nine", e.target.value)}>
              <option value="">18 holes</option><option value="front">9 holes — front (1–9)</option><option value="back">9 holes — back (10–18)</option>
            </select>
            {f.nine && <span className="hint">A 9-hole card counts on Rank as its WHS 18-hole equivalent: your points on the 9 plus your expected score on the 9 not played.</span>}
          </label>)}
        <details className="more"><summary>Add hole-by-hole &amp; stats (optional)</summary>
          <div className="holes-grid">{f.holes.map((h, i) => (i < from || i >= to) ? null : (
            <div key={i} className="hole-cell"><span className="hole-no">{i + 1}</span>
              <input className="hole-in" inputMode="numeric" value={h} onChange={(e) => { const arr = [...f.holes]; arr[i] = e.target.value; set("holes", arr); }} /></div>))}</div>
          <div className="outin">{f.nine !== "back" && <span>OUT <b>{out || "—"}</b></span>}{f.nine !== "front" && <span>IN <b>{inn || "—"}</b></span>}<span>Total <b>{out + inn || "—"}</b></span>
            <button className="link" type="button" onClick={() => set("gross", String(out + inn))} disabled={!(out + inn)}>Use as gross</button></div>
          <div className="grid3">
            <label className="field"><span className="label">Points on card</span><input className="input" inputMode="numeric" value={f.points} onChange={(e) => set("points", e.target.value)} /></label>
            <label className="field"><span className="label">Hcp on card</span><input className="input" inputMode="numeric" value={f.cardHandicap} onChange={(e) => set("cardHandicap", e.target.value)} /></label>
            <label className="field"><span className="label">Fairways %</span><input className="input" inputMode="numeric" value={f.fairwaysPct} onChange={(e) => set("fairwaysPct", e.target.value)} /></label>
            <label className="field"><span className="label">GIR %</span><input className="input" inputMode="numeric" value={f.girPct} onChange={(e) => set("girPct", e.target.value)} /></label>
            <label className="field"><span className="label">Putts</span><input className="input" inputMode="numeric" value={f.putts} onChange={(e) => set("putts", e.target.value)} /></label>
          </div>
        </details>
        {f.source === "OCR" && <div className="ocr-note"><Sparkles size={14} /> Pre-filled from your scorecard image. Check every value, then submit.</div>}
        {fpgLinked && f.type === "QUALIFYING" && (fpgBlock
          ? <div className="hint">{fpgBlock} This round won't be sent to myFPG.</div>
          : <label className="small" style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={sendFpg} onChange={(e) => setSendFpg(e.target.checked)} /> Also send to myFPG (marker: the witness){f.date < today ? " — the round isn't from today, so it goes in late" : ""}</label>)}
        {hasFpg && f.type === "QUALIFYING" && (!fpgLinked || fpgBlock || !sendFpg) && <div className="hint">You have an FPG handicap, so Rank only counts your rounds that are on myFPG. {!fpgLinked ? "Link myFPG in your profile so GPF can send your cards." : "This card will stay on GPF only and won't count on Rank."}</div>}
        <button className="btn btn-primary full" disabled={!valid || sending} onClick={submit}>{sending ? <><Loader2 size={15} className="spin" /> Sending to myFPG…</> : "Submit round"}</button>
        {!valid && <div className="hint center">Fill date, course, tee, gross{f.type === "QUALIFYING" ? " and a member witness" : ""}.</div>}
      </div>
    </div>
  );
}

function fuzzyMatchCourse(name, courses) {
  if (!name) return null;
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const target = norm(name);
  if (!target) return null;
  return courses.find((c) => { const cn = norm(c.name); return cn === target || cn.includes(target) || target.includes(cn); }) || null;
}
function parseDetectedDate(d) {
  if (!d) return null;
  // Portuguese cards write day first (01/12/2026 = 1 December). new Date() would read it US-style.
  const m = String(d).trim().match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const day = Number(m[1]), mon = Number(m[2]);
    if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) return `${y}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  const t = new Date(d);
  return isNaN(t.getTime()) ? null : t.toISOString().slice(0, 10);
}
function buildReviewData(shared, pl) {
  return {
    player: pl?.player ?? "", course: shared?.course ?? "", date: shared?.date ?? "",
    totalGross: pl?.totalGross ?? "", points: pl?.points ?? "", cardHandicap: pl?.handicap ?? "", putts: pl?.putts ?? "",
    fairwaysPct: pl?.fairwaysPct ?? "", girPct: pl?.girPct ?? "",
    holes: Array.isArray(pl?.holes) ? pl.holes : [], out: pl?.out ?? "", inn: pl?.["in"] ?? "",
  };
}

function ScorecardUpload({ courses, loadCourses, onApply }) {
  const [state, setState] = useState("idle");
  const [preview, setPreview] = useState(null);
  const [extracted, setExtracted] = useState(null); // { date, course, players: [...] }
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [creating, setCreating] = useState(false);
  const [isPdf, setIsPdf] = useState(false);
  const cameraRef = useRef();
  const albumRef = useRef();
  const reset = () => { setExtracted(null); setData(null); setState("idle"); setIsPdf(false); };
  const pick = (e) => { const file = e.target.files?.[0]; e.target.value = ""; handleFile(file); };
  const handleFile = async (file) => {
    if (!file) return;
    setErr(""); setState("reading"); setIsPdf(false); setPreview(URL.createObjectURL(file));
    try {
      const { base64: imageBase64, mediaType } = await prepareScorecardImage(file);
      const r = await api("/api/scorecard/extract", { method: "POST", body: JSON.stringify({ imageBase64, mediaType }) });
      const p = r.data;
      const shared = { date: p.date ?? null, course: p.course ?? null };
      const players = Array.isArray(p.players) && p.players.length > 0 ? p.players : [p];
      setExtracted({ ...shared, players });
      if (players.length > 1) {
        setState("select");
      } else {
        setData(buildReviewData(shared, players[0]));
        setState("review");
      }
      // iPhone camera-roll photos are usually HEIC. Anthropic only accepts
// JPEG/PNG/GIF/WebP, so re-encode whatever is picked to JPEG via canvas.
// iOS Safari decodes HEIC into an <img>, so this works on device — and it
// also normalises EXIF rotation and shrinks the upload.
function imageToJpegB64(file, maxDim = 2000, quality = 0.9) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error("Couldn't process this photo. Try a screenshot instead."));
        const r = new FileReader();
        r.onload = () => resolve(r.result.split(",")[1]);
        r.onerror = () => reject(new Error("Couldn't read this photo."));
        r.readAsDataURL(blob);
      }, "image/jpeg", quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That image format isn't supported. Try a screenshot or a JPG/PNG.")); };
    img.src = url;
  });
}
    } catch (e) { setErr(e.message); setState("error"); }
  };
  const choosePlayer = (i) => {
    setData(buildReviewData(extracted, extracted.players[i]));
    setState("review");
  };
  const edit = (k, v) => setData((p) => ({ ...p, [k]: v }));
  const matched = fuzzyMatchCourse(data?.course, courses || []);
  const apply = async () => {
    // A 9-hole card read from the photo goes in as the front nine (switch to back if needed).
    const nine9 = Array.isArray(data.holes) && data.holes.length === 9;
    const holes = Array.isArray(data.holes) && data.holes.length === 18 ? data.holes.map((x) => String(x))
      : nine9 ? [...data.holes.map((x) => String(x)), ...Array(9).fill("")] : Array(18).fill("");
    const out = { nine: nine9 ? "front" : "", gross: data.totalGross === "" ? "" : String(data.totalGross), points: data.points === "" ? "" : String(data.points), cardHandicap: data.cardHandicap === "" || data.cardHandicap == null ? "" : String(data.cardHandicap), holes,
      fairwaysPct: data.fairwaysPct === "" ? "" : String(data.fairwaysPct), girPct: data.girPct === "" ? "" : String(data.girPct), putts: data.putts === "" ? "" : String(data.putts) };

    let courseId = matched?.id, teeId = matched?.tees?.[0]?.id;
    if (!matched && data.course?.trim()) {
      setCreating(true);
      try {
        const r = await api("/api/courses", { method: "POST", body: JSON.stringify({ name: data.course.trim() }) });
        await loadCourses();
        courseId = r.course.id; teeId = r.course.tees?.[0]?.id || "";
      } catch (e) {
        alert("Couldn't add that course automatically: " + e.message + ". You can pick or add it manually below.");
      }
      setCreating(false);
    }
    if (courseId) { out.courseId = courseId; out.teeId = teeId || ""; }

    const isoDate = parseDetectedDate(data.date);
    if (isoDate) out.date = isoDate;
    onApply(out);
  };
  return (
    <div className="card upload">
      {state === "idle" && (<>
        <div className="upload-drop" style={{ cursor: "default" }}>
          <Camera size={28} /><div className="upload-h">Upload a Hole19 scorecard</div>
          <div className="muted small">Take a photo, pick one from your camera roll, or choose a file — we'll read it and let you check every number before saving. If it shows several players, we'll ask which one is yours.</div>
          <div className="btn-row" style={{ flexWrap: "wrap", justifyContent: "center", marginTop: 4 }}>
            <button className="btn btn-ghost" type="button" onClick={() => cameraRef.current?.click()}><Camera size={15} /> Take a photo</button>
            <button className="btn btn-ghost" type="button" onClick={() => albumRef.current?.click()}><ImageIcon size={15} /> Camera roll</button>
          </div>
        </div>
        {/* Camera: capture forces the rear camera on phones */}
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={pick} />
        {/* Photo album: no capture attribute → opens the photo library on phones */}
        <input ref={albumRef} type="file" accept="image/*" hidden onChange={pick} />
        {/* Files: documents/downloads, including PDF scorecards */}
      </>)}
      {state === "reading" && <div className="reading"><Loader2 className="spin" size={26} /><div>Reading your scorecard…</div></div>}
      {state === "error" && <div className="reading"><AlertCircle size={26} className="bad-ic" /><div className="center">{err}</div><button className="btn btn-ghost" onClick={reset}>Try another image</button></div>}
      {state === "select" && extracted && (
        <div className="review">
          <div className="review-top">{preview && (isPdf ? <div className="thumb" style={{ display: "grid", placeItems: "center", background: "var(--paper)" }}><FileText size={22} /></div> : <img src={preview} alt="scorecard" className="thumb" />)}
            <div><div className="row-title"><Users size={15} style={{ verticalAlign: "-2px", marginRight: 5 }} />Multiple players found</div>
              <div className="muted small">{extracted.course || "Course unknown"} · {extracted.date || "date unknown"} — whose round is this?</div></div></div>
          <div className="stack">
            {extracted.players.map((pl, i) => (
              <button key={i} className="quick" onClick={() => choosePlayer(i)}>
                <span style={{ flex: 1 }}>{pl.player || `Player ${i + 1}`}</span>
                <span className="muted small">{pl.totalGross ?? "—"} gross{pl.points != null ? ` · ${pl.points} pts` : ""}</span>
                <ChevronRight size={16} className="chev" />
              </button>
            ))}
          </div>
          <div className="btn-row"><button className="btn btn-ghost" onClick={reset}>Cancel</button></div>
        </div>
      )}
      {state === "review" && data && (
        <div className="review">
          <div className="review-top">{preview && (isPdf ? <div className="thumb" style={{ display: "grid", placeItems: "center", background: "var(--paper)" }}><FileText size={22} /></div> : <img src={preview} alt="scorecard" className="thumb" />)}
            <div><div className="row-title">Detected — please confirm</div><div className="muted small">Screenshots can be misread. Fix anything that's wrong.</div></div></div>
          <div className="grid2">
            <label className="field"><span className="label">Player</span><input className="input" value={data.player} onChange={(e) => edit("player", e.target.value)} /></label>
            <label className="field"><span className="label">Date</span><input className="input" value={data.date} onChange={(e) => edit("date", e.target.value)} placeholder="as read off the card" /></label>
            <label className="field" style={{ gridColumn: "1 / -1" }}><span className="label">Course</span><input className="input" value={data.course} onChange={(e) => edit("course", e.target.value)} /></label>
            <label className="field"><span className="label">Total gross</span><input className="input" value={data.totalGross} onChange={(e) => edit("totalGross", e.target.value)} /></label>
            <label className="field"><span className="label">Points</span><input className="input" value={data.points} onChange={(e) => edit("points", e.target.value)} /></label>
            <label className="field"><span className="label">Hcp on card</span><input className="input" value={data.cardHandicap ?? ""} onChange={(e) => edit("cardHandicap", e.target.value)} /></label>
            <label className="field"><span className="label">Putts</span><input className="input" value={data.putts} onChange={(e) => edit("putts", e.target.value)} /></label>
            <label className="field"><span className="label">Fairways %</span><input className="input" value={data.fairwaysPct} onChange={(e) => edit("fairwaysPct", e.target.value)} /></label>
            <label className="field"><span className="label">GIR %</span><input className="input" value={data.girPct} onChange={(e) => edit("girPct", e.target.value)} /></label>
          </div>
          {data.course && (matched
            ? <div className="ocr-note"><Sparkles size={14} /> Matched to <b>{matched.name}</b> in your course list — it'll be pre-selected below.</div>
            : <div className="warn-strip"><AlertCircle size={14} /> "{data.course}" isn't in your saved courses yet — confirming will add it automatically with a default par. An admin can fix the real par/tees later under Admin → Courses.</div>)}
          {Array.isArray(data.holes) && data.holes.length > 0 && (
            <div className="detected-holes"><div className="muted small">Holes 1–18 · OUT {data.out || "—"} · IN {data.inn || "—"}</div>
              <div className="hole-chips">{data.holes.map((h, i) => <span key={i} className="hchip">{h}</span>)}</div></div>)}
          {extracted?.players?.length > 1 && (
            <button className="link" type="button" onClick={() => setState("select")}>← Not the right player? Choose again</button>
          )}
          <div className="warn-strip"><AlertCircle size={14} /> The round itself isn't saved yet. Confirming carries these values into the form for a final check.</div>
          <div className="btn-row">
            <button className="btn btn-ghost" onClick={reset} disabled={creating}>Discard</button>
            <button className="btn btn-primary" onClick={apply} disabled={creating}>{creating ? <Loader2 className="spin" size={15} /> : null} Confirm &amp; continue</button>
          </div>
        </div>
      )}
    </div>
  );
}
