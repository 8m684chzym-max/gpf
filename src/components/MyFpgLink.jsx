"use client";
// My profile › myFPG: link the member's myFPG account so Play can pre-register their
// card (with the marker) when a round starts and send it when it's finished.
// The password is checked against myFPG, stored encrypted, and never comes back here.
import { useEffect, useState } from "react";
import { Loader2, Link2, Unlink, ShieldCheck, AlertTriangle } from "lucide-react";
import { api } from "@/lib/client";

export default function MyFpgLink() {
  const [s, setS] = useState(null);
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const load = () => api("/api/profile/myfpg").then(setS).catch(() => setS({ error: null, linked: false }));
  useEffect(() => { load(); }, []);
  if (!s) return null;

  const link = async () => {
    setErr(""); setBusy(true);
    try { await api("/api/profile/myfpg", { method: "PUT", body: JSON.stringify({ password: pw, consent }) }); setPw(""); setOpen(false); await load(); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const unlink = async () => {
    if (!confirm("Remove your myFPG password from GPF? Play will stop sending your cards to myFPG.")) return;
    setBusy(true);
    try { await api("/api/profile/myfpg", { method: "DELETE" }); await load(); } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  return (
    <>
      <div className="sec-h">myFPG</div>
      <div className="card form" style={{ gap: 10 }}>
        {!s.fpgNumber ? (
          <div className="hint">Your FPG federation number isn&rsquo;t on GPF yet — ask the committee to add it, then you can link myFPG here.</div>
        ) : s.linked ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}><ShieldCheck size={16} /> <b>Linked</b> <span className="muted small">· federado {s.fpgNumber}{s.linkedAt ? ` · since ${new Date(s.linkedAt).toLocaleDateString("pt-PT")}` : ""}</span></div>
            {s.error && <div className="hint" style={{ color: "var(--bad)", display: "flex", gap: 6 }}><AlertTriangle size={14} /> myFPG refused the saved password last time — link again with your current one.</div>}
            <div className="hint">When you start a round in Play with a GPF member as marker, GPF pre-registers the card on myFPG for you and sends it when you finish.</div>
            <div className="btn-row" style={{ justifyContent: "flex-start" }}>
              <button className="btn btn-ghost small-btn" type="button" onClick={() => setOpen((x) => !x)} disabled={busy}><Link2 size={14} /> Update password</button>
              <button className="btn btn-ghost small-btn" type="button" onClick={unlink} disabled={busy}><Unlink size={14} /> Unlink</button>
            </div>
          </>
        ) : (
          <>
            <div className="hint">Link your myFPG account (federado <b>{s.fpgNumber}</b>) and GPF pre-registers your card when you start a round in Play and sends it to the FPG when you finish — no retyping on myFPG.</div>
            {!open && <div><button className="btn btn-ghost small-btn" type="button" onClick={() => setOpen(true)}><Link2 size={14} /> Link myFPG</button></div>}
          </>
        )}
        {open && s.fpgNumber && (
          <div className="stack" style={{ gap: 8 }}>
            <label className="field"><span className="label">myFPG password</span>
              <input className="input" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} style={{ maxWidth: 260 }} /></label>
            <label className="hint" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3 }} />
              <span>I authorise GPF to log in to myFPG as me to pre-register and send my general-play cards. My password is stored encrypted and I can remove it here at any time. The FPG treats myFPG access details as personal and non-transferable — this is my choice.</span>
            </label>
            {err && <div className="hint" style={{ color: "var(--bad)" }}>{err}</div>}
            <div className="btn-row" style={{ justifyContent: "flex-start" }}>
              <button className="btn btn-ghost small-btn" type="button" onClick={() => { setOpen(false); setErr(""); setPw(""); }} disabled={busy}>Cancel</button>
              <button className="btn btn-primary small-btn" type="button" onClick={link} disabled={busy || !pw || !consent}>{busy ? <Loader2 className="spin" size={14} /> : <Link2 size={14} />} Check &amp; link</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
