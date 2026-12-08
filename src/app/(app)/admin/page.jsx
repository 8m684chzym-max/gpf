"use client";
import { useEffect, useState, useCallback } from "react";
import { Shield, Check, X, Pencil, Lock, Unlock, Download, Plus, Sparkles, History, Loader2, KeyRound, AlertTriangle, Trash2, RefreshCw } from "lucide-react";
import { api, fmtHcp } from "@/lib/client";
import AdminShop from "@/components/admin/AdminShop";

const ROUNDING = { round: "Nearest whole (0.5 up)", floor: "Round down", ceil: "Round up", dp1: "One decimal" };
const TIEBREAK = { "final-net": "Net countback (last 9/6/3/1)", manual: "Committee decision" };

export default function Admin() {
  const [tab, setTab] = useState("rounds");
  const [d, setD] = useState(null);
  const load = useCallback(() => {
    Promise.all([api("/api/rounds?scope=all"), api("/api/members"), api("/api/courses"), api("/api/config")])
      .then(([r, m, c, cfg]) => setD({ rounds: r.rounds, members: m.members, courses: c.courses, config: cfg.config })).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!d) return <div className="loading"><Loader2 className="spin" size={22} /> Loading…</div>;
  const pending = d.rounds.filter((r) => r.status === "PENDING");
  const recent = d.rounds.slice(0, 30);

  const act = async (id, body) => { await api(`/api/rounds/${id}`, { method: "PATCH", body: JSON.stringify(body) }); load(); };
  const cfgPatch = async (patch) => { await api("/api/config", { method: "PATCH", body: JSON.stringify(patch) }); load(); };

  return (
    <div className="stack">
      <div className="page-top"><div className="eyebrow">Admin</div><h1 className="page-h">Committee panel.</h1></div>
      <div className="adm-tabs">
        {[["rounds", "Rounds"], ["members", "Members"], ["config", "Competition"], ["courses", "Courses"], ["shop", "Shop"]].map(([k, l]) => (
          <button key={k} className={tab === k ? "adm-on" : ""} onClick={() => setTab(k)}>{l}{k === "rounds" && pending.length ? <span className="pill">{pending.length}</span> : null}{k === "members" && d.members.some((u) => !u.approved) ? <span className="pill">{d.members.filter((u) => !u.approved).length}</span> : null}</button>))}
      </div>

      {tab === "rounds" && (<div className="stack">
        <p className="muted small">Rounds go on the boards automatically. Road points are always recomputed from the strokes and the player's appointed handicap. A card is held as <b>pending</b> when its hole scores don't add up to the gross, or its points claim more than the strokes are worth. Pending rounds don't count until approved.</p>
        {recent.length === 0 && <div className="card empty">No rounds submitted yet.</div>}
        {recent.map((r) => (
          <div key={r.id} className="card approve-card">
            <div><div className="row-title">{r.user?.name} · {r.gross} <span className={`badge badge-${r.status === "APPROVED" ? "ok" : r.status === "REJECTED" ? "bad" : "warn"}`}>{r.status.toLowerCase()}</span></div>
              <div className="muted small">{r.course?.name} {r.tee?.name} · {r.date?.slice(0, 10)} · {r.type === "WEEKEND" ? "GPF Open" : "Qualifying"}{r.source === "OCR" ? " · scorecard" : ""}</div>
              {r.type === "QUALIFYING" && <div className="muted small">Witness: {r.partner?.name || "—"}</div>}
              {r.audit && <div className={`small ${r.audit.flagged ? "warn-strip" : "muted"}`}>
                {r.audit.flagged && <AlertTriangle size={13} />} Counts {r.audit.computed ?? "—"} pts (CH {r.audit.ch ?? "—"}{r.audit.exact ? ", hole by hole" : ", from gross"})
                {r.audit.card != null && <> · card says {r.audit.card}{r.audit.pointsGap ? ` (${r.audit.pointsGap > 0 ? "+" : ""}${r.audit.pointsGap})` : ""} → implies CH {r.audit.impliedCH}</>}
                {r.audit.holesMismatch && <> · holes add up to {r.audit.holeSum}, gross is {r.gross}</>}
              </div>}</div>
            <div className="btn-row">
              {r.status !== "REJECTED" && <button className="btn btn-ghost" onClick={() => act(r.id, { action: "reject", reason: prompt("Reason?") || "rejected" })}><X size={15} /> Reject</button>}
              <button className="btn btn-ghost" onClick={() => { const g = prompt("Edit gross", r.gross); if (g) act(r.id, { action: "edit", gross: g }); }}><Pencil size={15} /> Edit</button>
              {r.status !== "APPROVED" && <button className="btn btn-primary" onClick={() => act(r.id, { action: "approve" })}><Check size={15} /> Approve</button>}
              {r.type === "QUALIFYING" && r.status !== "REJECTED" && r.myfpgCard?.status !== "SENT" && !r.fpgScoreId && r.scorecard?.holes?.length === (r.holesPlayed === 9 ? 9 : 18) && r.date?.slice(0, 10) >= new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10) && <button className="btn btn-ghost" title="Send to myFPG with the player's linked account (marker: witness)" onClick={async () => {
                if (!confirm(`Send ${r.user?.name}'s ${r.gross} on ${r.date?.slice(0, 10)} to myFPG, marker ${r.partner?.name || "—"}?`)) return;
                try { const x = await api(`/api/myfpg/rounds/${r.id}`, { method: "POST" }); alert(x.already ? "Already on myFPG." : `Sent to myFPG (card ${x.cardId})${x.status ? ` — ${x.status}` : ""}${x.late ? " · late" : ""}.`); load(); } catch (e) { alert(e.message); }
              }}>→ myFPG</button>}
              {r.myfpgCard?.status === "SENT" && <span className="badge badge-ok" title={r.myfpgCard.fpgStatus || ""}>FPG</span>}
              <button className="btn btn-ghost" title="Delete round" onClick={async () => { if (!confirm(`Delete ${r.user?.name}'s ${r.gross} on ${r.date?.slice(0, 10)}? This can't be undone.`)) return; try { await api(`/api/rounds/${r.id}`, { method: "DELETE" }); load(); } catch (e) { alert(e.message); } }}><Trash2 size={15} /> Delete</button>
            </div>
          </div>))}
      </div>)}

      {tab === "members" && <Members members={d.members} reload={load} />}

      {tab === "shop" && <AdminShop />}

      {tab === "config" && (<div className="card form">
        <div className="grid2">
          <label className="field"><span className="label">Qualifying rounds required</span><input className="input" type="number" defaultValue={d.config.qualifyingRoundsRequired} onBlur={(e) => cfgPatch({ qualifyingRoundsRequired: e.target.value })} /></label>
          <label className="field"><span className="label">Handicap allowance %</span><input className="input" type="number" defaultValue={d.config.handicapAllowance} onBlur={(e) => cfgPatch({ handicapAllowance: e.target.value })} /></label>
          <label className="field"><span className="label">Handicap rounding</span><select className="input" value={d.config.roundingMode} onChange={(e) => cfgPatch({ roundingMode: e.target.value })}>{Object.entries(ROUNDING).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="field"><span className="label">Tiebreak rule</span><select className="input" value={d.config.tiebreak} onChange={(e) => cfgPatch({ tiebreak: e.target.value })}>{Object.entries(TIEBREAK).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="field"><span className="label">GPF Open date</span><input className="input" type="date" defaultValue={d.config.weekendDates.r1 ? String(d.config.weekendDates.r1).slice(0, 10) : ""} onBlur={(e) => cfgPatch({ r1Date: e.target.value })} /></label>
        </div>
        <div className="lock-row">
          <button className="btn btn-ghost" onClick={() => cfgPatch({ qualifyingLocked: !d.config.qualifyingLocked })}>{d.config.qualifyingLocked ? <Unlock size={15} /> : <Lock size={15} />} {d.config.qualifyingLocked ? "Unlock" : "Lock"} qualifying</button>
          <button className="btn btn-ghost" onClick={() => cfgPatch({ weekendLocked: !d.config.weekendLocked })}>{d.config.weekendLocked ? <Unlock size={15} /> : <Lock size={15} />} {d.config.weekendLocked ? "Unlock" : "Lock"} Open</button>
        </div>
        <div className="lock-row">
          <a className="btn btn-accent" href="/api/export?type=standings"><Download size={15} /> Export standings</a>
          <a className="btn btn-accent" href="/api/export?type=road"><Download size={15} /> Export Road to GPF</a>
        </div>
      </div>)}

      {tab === "courses" && <Courses courses={d.courses} reload={load} />}
    </div>
  );
}

function Members({ members, reload }) {
  const [f, setF] = useState({ name: "", email: "", password: "", role: "MEMBER" });
  const [msg, setMsg] = useState("");
  const add = async () => {
    try { await api("/api/members", { method: "POST", body: JSON.stringify(f) }); setMsg(`Added ${f.name}. Temp password: ${f.password || "welcome123"}`); setF({ name: "", email: "", password: "", role: "MEMBER" }); reload(); }
    catch (e) { setMsg(e.message); }
  };
  const pending = members.filter((u) => !u.approved);
  const approved = members.filter((u) => u.approved);
  const approve = async (u) => { try { await api(`/api/members/${u.id}`, { method: "PATCH", body: JSON.stringify({ approve: true }) }); reload(); } catch (e) { alert(e.message); } };
  const reject = async (u) => { if (!confirm(`Reject and delete ${u.name}'s registration?`)) return; try { await api(`/api/members/${u.id}`, { method: "DELETE" }); reload(); } catch (e) { alert(e.message); } };
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState("");
  const syncFpg = async () => {
    setSyncing(true); setSyncMsg("");
    try {
      const r = await fetch("/api/fpg/sync", { method: "POST" });
      const b = await r.json().catch(() => ({}));
      if (r.status === 401) setSyncMsg("Admins only.");
      else setSyncMsg(`${b.updated ?? 0}/${b.total ?? 0} updated${b.problems?.length ? ` · ${b.problems.length} problem(s)${b.alerted ? " — alert emailed" : ""}` : ""}${b.note ? ` · ${b.note}` : ""}`);
      reload();
    } catch (e) { setSyncMsg(e.message); }
    setSyncing(false);
  };
  const [importing, setImporting] = useState(false);
  const importFpg = async () => {
    setImporting(true); setSyncMsg("");
    try {
      const r = await fetch("/api/fpg/results", { method: "POST" });
      const b = await r.json().catch(() => ({}));
      const add = (b.results || []).reduce((s, x) => s + (x.added || 0), 0), link = (b.results || []).reduce((s, x) => s + (x.linked || 0), 0);
      setSyncMsg(r.status === 401 ? "Admins only." : `Rounds import: ${add} added, ${link} linked${b.problems?.length ? ` · ${b.problems.length} problem(s)${b.alerted ? " — alert emailed" : ""}` : ""}`);
      reload();
    } catch (e) { setSyncMsg(e.message); }
    setImporting(false);
  };
  const fpgCount = approved.filter((u) => u.fpgNumber).length;
  const lastSync = approved.map((u) => u.fpgSyncedAt).filter(Boolean).sort().pop();
  return (
    <div className="stack">
      <div className="card row-card">
        <div><div className="row-title">FPG handicaps</div>
          <div className="muted small">{fpgCount} member{fpgCount === 1 ? "" : "s"} with an FPG number · handicaps and rounds synced weekly (Mondays){lastSync ? ` · last ${lastSync.slice(0, 10)}` : ""}</div>
          {syncMsg && <div className="small">{syncMsg}</div>}</div>
        <div className="btn-row">
          <button className="btn btn-ghost" disabled={syncing} onClick={syncFpg}>{syncing ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} Sync FPG now</button>
          <button className="btn btn-ghost" disabled={importing} onClick={importFpg}>{importing ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} Import FPG rounds</button>
        </div>
      </div>
      {pending.length > 0 && (<>
        <div className="sec-h">Waiting for approval</div>
        {pending.map((u) => (
          <div key={u.id} className="card approve-card">
            <div><div className="row-title">{u.name} <span className="badge badge-warn">pending</span></div>
              <div className="muted small">{u.email} · declared hcp {u.declaredHandicap != null ? fmtHcp(u.declaredHandicap) : "—"}{u.createdAt ? ` · registered ${u.createdAt.slice(0, 10)}` : ""}</div></div>
            <div className="btn-row">
              <button className="btn btn-ghost" onClick={() => reject(u)}><X size={15} /> Reject</button>
              <button className="btn btn-primary" onClick={() => approve(u)}><Check size={15} /> Approve</button>
            </div>
          </div>))}
        <div className="sec-h">Members</div>
      </>)}
      <div className="card form"><div className="row-title">Add a member</div>
        <div className="grid2">
          <input className="input" placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input className="input" placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          <input className="input" placeholder="Temp password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
          <select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="MEMBER">Member</option><option value="ADMIN">Admin</option></select>
        </div>
        <button className="btn btn-primary full" onClick={add}><Plus size={15} /> Add member</button>
        {msg && <div className="hint center">{msg}</div>}
      </div>
      {approved.map((u) => (
        <div key={u.id} className="card row-card">
          <div><div className="row-title">{u.name} {u.role === "ADMIN" && <span className="badge badge-accent">admin</span>}</div><div className="muted small">{u.email}</div>
            <div className="small">Declared hcp <b className="num">{u.declaredHandicap != null ? fmtHcp(u.declaredHandicap) : "—"}</b>
              {u.manualHandicap != null && <span className="muted"> · committee override in use</span>}</div>
            {u.fpgNumber && <div className="small">FPG <b className="num">{u.fpgIndex != null ? fmtHcp(u.fpgIndex) : "—"}</b>
              <span className="muted">{u.fpgStatus && u.fpgStatus !== "Válido" ? ` · ${u.fpgStatus}` : ""}{u.fpgClub ? ` · ${u.fpgClub}` : ""}{u.fpgSyncedAt ? ` · ${u.fpgSyncedAt.slice(0, 10)}` : " · not synced yet"}</span>
              {u.fpgError && <span className="badge badge-warn" title={u.fpgError}><AlertTriangle size={12} /> sync error</span>}</div>}</div>
          <div className="member-ctl">
            <input className="input mini" placeholder="FPG nº" inputMode="numeric" defaultValue={u.fpgNumber ?? ""} title="FPG federation number (blank = none)"
              onBlur={async (e) => { if ((e.target.value.trim() || null) === (u.fpgNumber || null)) return; try { await api(`/api/members/${u.id}`, { method: "PATCH", body: JSON.stringify({ fpgNumber: e.target.value }) }); reload(); } catch (err) { alert(err.message); } }} />
            <input className="input mini" placeholder="override" defaultValue={u.manualHandicap ?? ""} title="Committee handicap override (blank = use declared)"
              onBlur={async (e) => { await api(`/api/members/${u.id}`, { method: "PATCH", body: JSON.stringify({ manualHandicap: e.target.value }) }); }} />
            <button className="icon-btn" title="Reset password" onClick={async () => {
              if (!confirm(`Reset ${u.name}'s password? They'll need the new temporary password to log in.`)) return;
              const r = await api(`/api/members/${u.id}`, { method: "PATCH", body: JSON.stringify({ resetPassword: true }) });
              alert(`New temporary password for ${u.name}: ${r.tempPassword}\n\nShare this with them directly — it won't be shown again.`);
            }}><KeyRound size={15} /></button>
            {u.role !== "ADMIN" && <button className="icon-btn" onClick={async () => { if (confirm(`Remove ${u.name}?`)) { await api(`/api/members/${u.id}`, { method: "DELETE" }); reload(); } }}><X size={15} /></button>}
          </div>
        </div>))}
    </div>
  );
}

function Courses({ courses, reload }) {
  const [f, setF] = useState({ name: "", par: 72, tee: "White", rating: "", slope: "" });
  const add = async () => {
    if (!f.name) return;
    await api("/api/courses", { method: "POST", body: JSON.stringify({ name: f.name, par: f.par, tees: [{ name: f.tee, par: f.par, rating: f.rating || null, slope: f.slope || null }] }) });
    setF({ name: "", par: 72, tee: "White", rating: "", slope: "" }); reload();
  };
  return (
    <div className="stack">
      <div className="card form"><div className="row-title">Add a course</div>
        <div className="grid2">
          <input className="input" placeholder="Course name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input className="input" type="number" placeholder="Par" value={f.par} onChange={(e) => setF({ ...f, par: e.target.value })} />
          <input className="input" placeholder="Tee" value={f.tee} onChange={(e) => setF({ ...f, tee: e.target.value })} />
          <input className="input" type="number" placeholder="Rating" value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value })} />
          <input className="input" type="number" placeholder="Slope" value={f.slope} onChange={(e) => setF({ ...f, slope: e.target.value })} />
        </div>
        <button className="btn btn-primary full" onClick={add}><Plus size={15} /> Add course</button>
      </div>
      {courses.map((c) => (<div key={c.id} className="card row-card"><div><div className="row-title">{c.name}</div><div className="muted small">Par {c.par} · {c.tees.map((t) => t.name).join(", ")}</div></div></div>))}
    </div>
  );
}
