
import React, { useEffect, useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip as RTooltip } from "recharts";

/** ---------- Minimal Modal components (no external UI deps) ---------- */
function Modal({
  open,
  onClose,
  className = "",
  children,
}: { open: boolean; onClose: () => void; className?: string; children?: React.ReactNode }) {
  console.log("Modal open/close status", open);
  console.log("Modal rendered", children);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className={`relative max-w-3xl w-[92vw] max-h-[85vh] overflow-auto rounded-2xl glass p-6 ${className}`}>
        {children}
      </div>
    </div>
  );
}
const ModalHeader: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <div className="mb-3"><div className="text-lg font-semibold">{children}</div></div>
);

/** ---------- Simple fallback talking points (no AI key required) ---------- */
function buildNBAFallback(
  data: HcpInsight,
  company?: string | null,
  product?: string | null
): string[] {
  const tips: string[] = [];
  if (data.upcomingPatients > 0) tips.push(`You have ${data.upcomingPatients} patient(s) due within the next window; align outreach within 72 hours.`);
  if (data.recentPatients > 0) tips.push(`Recently saw ${data.recentPatients} patient(s); close the loop with a short recap and new-evidence bullet.`);
  if ((data.newPatientShare || 0) >= 0.3) tips.push(`High new‑patient mix (${pctFmt(data.newPatientShare)}). Share starter protocols and access steps.`);
  if (data.topDrugByCount?.drug_name) tips.push(`Top drug used: ${data.topDrugByCount.drug_name}. Prepare switch/combination data where relevant.`);
  if (company) tips.push(`Tailor message to ${company}${product ? ` – ${product}` : ""} positioning in this TA.`);
  if (!tips.length) tips.push("Focus on a concise value prop and offer a quick hall consult this week.");
  return tips;
}

type ClaimRow = Record<string, string> & {
  claim_date?: string;
  hcp_id?: string; hcp_specialty?: string; site_of_care?: string; ta?: string;
  drug_name?: string; drug_class?: string; paid_amount?: string;
  new_patient_flag?: string; last_seen_date?: string; next_appt_date?: string;
  company?: string; product?: string;
};

interface HcpInsight {
  hcp_id: string; hcp_specialty: string; site_of_care: string; ta: string;
  patients: number; recentPatients: number; upcomingPatients: number;
  newPatientShare: number; drugCounts: Record<string, number>; drugClassMix: Record<string, number>;
  topDrugByCount?: { drug_name: string; count: number } | null; lastSeenMax?: Date | null; nextApptMin?: Date | null; paidAmountSum: number;
}

const COMPANY_PRODUCTS: Record<string, string[]> = {
  Merck: ["Keytruda"],
  "Bristol Myers Squibb": ["Opdivo", "Opdualag", "Yervoy", "Abraxane"],
  Roche: ["Tecentriq", "Avastin"],
  AstraZeneca: ["Imfinzi", "Tagrisso", "Enhertu"],
  Novartis: ["Tafinlar", "Mekinist", "Kisqali"],
  Pfizer: ["Ibrance", "Lorbrena"],
  "Eli Lilly": ["Verzenio", "Retevmo"],
  Amgen: ["Lumakras"],
  Bayer: ["Vitrakvi"],
  Takeda: ["Alunbrig"],
  Janssen: ["Rybrevant"],
  GSK: ["Jemperli"],
  AbbVie: []
};

const parseDate = (s?: string) => {
  if (!s) return null; const cleaned = String(s).trim(); if (!cleaned) return null;
  const iso = /\d{4}-\d{2}-\d{2}/.test(cleaned) ? cleaned : /\d{2}\/\d{2}\/\d{4}/.test(cleaned) ? cleaned.split("/").reverse().join("-") : cleaned;
  const d = new Date(iso); return isNaN(d.getTime()) ? null : d;
};
const daysBetween = (a: Date, b: Date) => Math.round((+a - +b) / (1000 * 60 * 60 * 24));
const withinDays = (date: Date | null, from: Date, daysAhead: number) => date ? ((()=>{ const diff = daysBetween(date, from); return diff >= 0 && diff <= daysAhead; })()) : false;
const toNumber = (x?: string) => { if (!x) return 0; const n = Number(String(x).replace(/[^0-9.-]/g, "")); return isNaN(n) ? 0 : n; };
const numberFmt = (n: number) => n.toLocaleString();
const pctFmt = (n: number) => (n * 100).toFixed(0) + "%";
const dateFmt = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : "—");

function buildCompanyProductMap(rows: ClaimRow[]): Record<string, Set<string>> {
  const map: Record<string, Set<string>> = {};
  for (const r of rows) {
    const c = (r.company || "").trim(); const p = (r.product || r.drug_name || "").trim();
    if (!c && !p) continue; if (c) { if (!map[c]) map[c] = new Set(); if (p) map[c].add(p); }
  }
  for (const [c, plist] of Object.entries(COMPANY_PRODUCTS)) { if (!map[c]) map[c] = new Set(); plist.forEach(p => map[c].add(p)); }
  for (const c of Object.keys(map)) map[c].delete("");
  return map;
}
function getProductOptions(rows: ClaimRow[], company: string | null): string[] {
  const map = buildCompanyProductMap(rows);
  if (!company) { const all = new Set<string>(); Object.values(map).forEach(set => set.forEach(v => all.add(v))); rows.forEach(r => { const p = (r.product || r.drug_name || "").trim(); if (p) all.add(p); }); return Array.from(all).filter(Boolean).sort(); }
  return (map[company] ? Array.from(map[company]) : []).sort();
}
function sanitizeProductSelection(rows: ClaimRow[], company: string | null, product: string | null): string | null {
  if (!product) return null; const options = getProductOptions(rows, company); return options.includes(product) ? product : null;
}

function aggregateByHcp(rows: ClaimRow[], taFilter: string | null, today: Date, lookbackDays: number, horizonDays: number): HcpInsight[] {
  const filtered = rows.filter(r => (taFilter ? (r.ta || "").toLowerCase().includes(taFilter.toLowerCase()) : true));
  const byHcp: Record<string, HcpInsight> = {};
  for (const r of filtered) {
    const hcp = r.hcp_id || "Unknown"; const lastSeen = parseDate(r.last_seen_date || r.claim_date); const nextAppt = parseDate(r.next_appt_date || "");
    const recent = lastSeen ? daysBetween(new Date(today), lastSeen) <= lookbackDays && daysBetween(new Date(today), lastSeen) >= 0 : false;
    const upcoming = withinDays(nextAppt, new Date(today), horizonDays); const paid = toNumber(r.paid_amount);
    if (!byHcp[hcp]) byHcp[hcp] = { hcp_id: hcp, hcp_specialty: r.hcp_specialty || "", site_of_care: r.site_of_care || "", ta: r.ta || "", patients: 0, recentPatients: 0, upcomingPatients: 0, newPatientShare: 0, drugCounts: {}, drugClassMix: {}, topDrugByCount: null, lastSeenMax: null, nextApptMin: null, paidAmountSum: 0 };
    const b = byHcp[hcp]; b.patients += 1; if (recent) b.recentPatients += 1; if (upcoming) b.upcomingPatients += 1; b.paidAmountSum += paid;
    const np = String(r.new_patient_flag || "").toUpperCase(); if (np === "Y") b.drugClassMix["__newPatientCount__"] = (b.drugClassMix["__newPatientCount__"] || 0) + 1;
    const drug = (r.drug_name || "Unknown").trim(); const dclass = (r.drug_class || "Unknown").trim(); b.drugCounts[drug] = (b.drugCounts[drug] || 0) + 1; b.drugClassMix[dclass] = (b.drugClassMix[dclass] || 0) + 1;
    if (lastSeen && (!b.lastSeenMax || lastSeen > b.lastSeenMax)) b.lastSeenMax = lastSeen; if (nextAppt && (!b.nextApptMin || nextAppt < b.nextApptMin)) b.nextApptMin = nextAppt;
  }
  Object.values(byHcp).forEach(b => { const newCount = b.drugClassMix["__newPatientCount__"] || 0; delete b.drugClassMix["__newPatientCount__"]; b.newPatientShare = b.patients ? newCount / b.patients : 0; const top = Object.entries(b.drugCounts).sort((a, c) => c[1] - a[1])[0]; b.topDrugByCount = top ? { drug_name: top[0], count: top[1] } : null; });
  return Object.values(byHcp).sort((a, b) => (b.upcomingPatients - a.upcomingPatients) || (b.recentPatients - a.recentPatients));
}

function LiquidBackground() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10" style={{overflow:'hidden'}}>
      <div style={{position:'absolute', inset:0, background: 'radial-gradient(1200px 800px at 10% -10%, rgba(255,255,255,0.08), transparent), radial-gradient(900px 600px at 110% 20%, rgba(99,102,241,0.12), transparent), radial-gradient(900px 700px at -10% 90%, rgba(56,189,248,0.12), transparent)'}}/>
      <div style={{position:'absolute', top:-100, left:-80, width:300, height:300, borderRadius:'999px', background:'rgba(255,255,255,0.10)', filter:'blur(70px)'}}/>
      <div style={{position:'absolute', top:'50%', right:-100, width:320, height:320, borderRadius:'999px', background:'rgba(99,102,241,0.15)', filter:'blur(80px)'}}/>
      <div style={{position:'absolute', bottom:0, left:'35%', width:360, height:360, borderRadius:'999px', background:'rgba(56,189,248,0.14)', filter:'blur(80px)'}}/>
    </div>
  )
}

export default function App() {
  useEffect(() => { document.documentElement.classList.add('dark'); document.body.style.color = '#fff'; }, []);

  const [rows, setRows] = useState<ClaimRow[]>([]);
  const [taFilter, setTaFilter] = useState<string | null>("NSCLC");
  const [lookbackDays, setLookbackDays] = useState(30);
  const [horizonDays, setHorizonDays] = useState(21);
  const [today] = useState<Date>(new Date());

  const [companySelection, setCompanySelection] = useState<string | null>(null);
  const [productSelection, setProductSelection] = useState<string | null>(null);
  useEffect(() => { const s = sanitizeProductSelection(rows, companySelection, productSelection); if (s !== productSelection) setProductSelection(s); }, [companySelection, rows]); // eslint-disable-line

  const tas = useMemo(() => Array.from(new Set(rows.map(r => r.ta || ""))).filter(Boolean).sort(), [rows]);
  const companies = useMemo(() => { const fromData = Array.from(new Set(rows.map(r => (r.company || '').trim()).filter(Boolean))); const curated = Object.keys(COMPANY_PRODUCTS); return Array.from(new Set([...fromData, ...curated])).filter(Boolean).sort(); }, [rows]);
  const productsForUI = useMemo(() => getProductOptions(rows, companySelection), [rows, companySelection]);
  const insights = useMemo(() => aggregateByHcp(rows, taFilter, today, lookbackDays, horizonDays), [rows, taFilter, today, lookbackDays, horizonDays]);
  const kpis = useMemo(() => ({ totalHcps: insights.length, totalPatients: insights.reduce((s, i) => s + i.patients, 0), flaggedHcps: insights.filter(i => i.upcomingPatients > 0 || i.recentPatients > 0).length, newShare: insights.length ? insights.reduce((s, i) => s + i.newPatientShare, 0) / insights.length : 0 }), [insights]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogHcp, setDialogHcp] = useState<HcpInsight | null>(null);

  const handleFile = (f: File) => {
    Papa.parse<ClaimRow>(f, { header: true, skipEmptyLines: true, complete: (results) => {
      const norm = results.data.map((r: any) => { const o: Record<string, string> = {}; Object.keys(r).forEach(k => { const nk = k?.toString?.().trim().toLowerCase().replace(/\\s+/g, "_"); if (nk) o[nk] = r[k]; }); return o as ClaimRow; }); setRows(norm);
    }});
  };

  const downloadCsv = () => {
    const headers = ["hcp_id","hcp_specialty","site_of_care","ta","patients","recentPatients","upcomingPatients","newPatientShare","topDrug","lastSeenMax","nextApptMin","paidAmountSum"];
    const csvRows = [headers.join(",")].concat(insights.map(i => [i.hcp_id, i.hcp_specialty, i.site_of_care, i.ta, i.patients, i.recentPatients, i.upcomingPatients, i.newPatientShare.toFixed(2), (i.topDrugByCount?.drug_name || "").replaceAll(',', ';'), dateFmt(i.lastSeenMax), dateFmt(i.nextApptMin), i.paidAmountSum].join(",")));
    const blob = new Blob([csvRows.join("\\n")], { type: "text/csv;charset=utf-8;" }); const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = `hcp_insights_${Date.now()}.csv`; a.click(); URL.revokeObjectURL(url);
  };

  return (
    <div>
      <LiquidBackground />
      <div className="container">
        <header className="glass p-16" style={{display:'flex', alignItems:'center', justifyContent:'space-between', gap:12}}>
          <div>
            <h1 style={{margin:0, fontSize:24, fontWeight:700}}>HCP Targeting – IQVIA Claims</h1>
            <p style={{margin:0, marginTop:4, opacity:.8, fontSize:13}}>Upload the weekly IQVIA Claims CSV. Filter by Therapy Area; choose Company & Product to tailor talking points.</p>
          </div>
          <div style={{display:'flex', gap:8}}>
            <button className="btn" onClick={()=>setRows([])}>Reset</button>
            <button className="btn" onClick={downloadCsv} disabled={!rows.length}>Export</button>
          </div>
        </header>

        <section className="glass p-16 mt-16">
          <div className="row cols-3">
            <div>
              <div className="label">Upload weekly claims CSV</div>
              <input className="input" type="file" accept=".csv" onChange={(e)=>{ const f=e.target.files?.[0]; if (f) handleFile(f); }} />
            </div>
            <div>
              <div className="label">Therapy Area</div>
              <select className="input" value={taFilter ?? "__ALL__"} onChange={(e)=> setTaFilter(e.target.value==="__ALL__"? null : e.target.value)}>
                {tas.map(ta => <option key={ta} value={ta}>{ta}</option>)}
                <option value="__ALL__">(All)</option>
              </select>
            </div>
            <div>
              <div className="label">Recently seen within (days)</div>
              <input className="input" type="number" value={lookbackDays} onChange={(e)=> setLookbackDays(Number(e.target.value)||0)} />
            </div>
            <div>
              <div className="label">Upcoming window (days)</div>
              <input className="input" type="number" value={horizonDays} onChange={(e)=> setHorizonDays(Number(e.target.value)||0)} />
            </div>
            <div>
              <div className="label">Company (messaging only)</div>
              <select className="input" value={companySelection ?? "__ALL__"} onChange={(e)=> setCompanySelection(e.target.value==="__ALL__"? null : e.target.value)}>
                {[...new Set([...companies])].map(c => <option key={c} value={c}>{c}</option>)}
                <option value="__ALL__">(All)</option>
              </select>
            </div>
            <div>
              <div className="label">Product (messaging only)</div>
              <select className="input" value={productSelection ?? "__ALL__"} onChange={(e)=> setProductSelection(e.target.value==="__ALL__"? null : e.target.value)}>
                {productsForUI.map(p => <option key={p} value={p}>{p}</option>)}
                <option value="__ALL__">(All)</option>
              </select>
            </div>
          </div>
        </section>

        <section className="row cols-4 mt-16">
          <div className="glass p-16">
            <div className="label">HCPs in view</div>
            <div style={{fontSize:24, fontWeight:700}}>{numberFmt(kpis.totalHcps)}</div>
          </div>
          <div className="glass p-16">
            <div className="label">Total claims (rows)</div>
            <div style={{fontSize:24, fontWeight:700}}>{numberFmt(kpis.totalPatients)}</div>
          </div>
          <div className="glass p-16">
            <div className="label">Flagged HCPs</div>
            <div style={{fontSize:24, fontWeight:700}}>{numberFmt(kpis.flaggedHcps)}</div>
          </div>
          <div className="glass p-16">
            <div className="label">New patient share</div>
            <div style={{fontSize:24, fontWeight:700}}>{pctFmt(kpis.newShare)}</div>
          </div>
        </section>

        <section className="glass p-16 mt-16">
          {!insights.length && <div style={{opacity:.8}}>Upload a CSV to see results.</div>}
          <div className="row cols-3 gap-8">
            {insights.map(i => (
              <div
                key={i.hcp_id}
                className="bg-white/10 shadow-md rounded-2xl p-4 flex flex-col"
                style={{
                  minWidth: 0,
                  marginBottom: 0,
                  marginTop: 0,
                  marginLeft: 0,
                  marginRight: 0,
                  boxShadow: '0 2px 12px 0 rgba(0,0,0,0.08)',
                  borderRadius: 18,
                  padding: 24,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 16,
                  height: '100%',
                }}
              >
                {/* Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: 22, lineHeight: 1.2, marginBottom: 2, color: '#fff' }}>
                      HCP {i.hcp_id}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 13, color: '#a1a1aa', fontWeight: 500 }}>
                        {i.hcp_specialty || "—"}
                      </span>
                      <span style={{ fontSize: 13, color: '#a1a1aa' }}>•</span>
                      <span style={{ fontSize: 13, color: '#a1a1aa' }}>
                        {i.site_of_care || "—"}
                      </span>
                    </div>
                  </div>
                  <div
                    title={`Last seen: ${dateFmt(i.lastSeenMax)} • Next appt: ${dateFmt(i.nextApptMin)}`}
                    style={{ opacity: 0.7, fontSize: 18, marginLeft: 8, cursor: 'help', color: '#e0e7ef' }}
                  >
                    ℹ️
                  </div>
                </div>
                {/* TA pill */}
                <div style={{ marginBottom: 8 }}>
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '2px 14px',
                      fontSize: 13,
                      fontWeight: 600,
                      borderRadius: 999,
                      background: 'rgba(99,102,241,0.13)',
                      color: '#6366f1',
                      letterSpacing: 0.2,
                    }}
                  >
                    {i.ta || "TA"}
                  </span>
                </div>
                {/* KPIs */}
                <div
                  style={{
                    display: 'flex',
                    gap: 12,
                    marginBottom: 6,
                  }}
                >
                  <div
                    style={{
                      flex: 1,
                      background: 'rgba(30,41,59,0.13)',
                      borderRadius: 14,
                      padding: '14px 0',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minWidth: 0,
                    }}
                  >
                    <div style={{ fontSize: 13, color: '#a1a1aa', marginBottom: 2, fontWeight: 500 }}>Patients</div>
                    <div style={{ fontWeight: 700, fontSize: 19, color: '#fff' }}>{numberFmt(i.patients)}</div>
                  </div>
                  <div
                    style={{
                      flex: 1,
                      background: 'rgba(30,41,59,0.13)',
                      borderRadius: 14,
                      padding: '14px 0',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minWidth: 0,
                    }}
                  >
                    <div style={{ fontSize: 13, color: '#a1a1aa', marginBottom: 2, fontWeight: 500 }}>New patient %</div>
                    <div style={{ fontWeight: 700, fontSize: 19, color: '#fff' }}>{pctFmt(i.newPatientShare)}</div>
                  </div>
                  <div
                    style={{
                      flex: 1,
                      background: 'rgba(30,41,59,0.13)',
                      borderRadius: 14,
                      padding: '14px 0',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minWidth: 0,
                    }}
                  >
                    <div style={{ fontSize: 13, color: '#a1a1aa', marginBottom: 2, fontWeight: 500 }}>Top drug</div>
                    <div style={{ fontWeight: 700, fontSize: 19, color: '#fff' }}>{i.topDrugByCount?.drug_name || "—"}</div>
                  </div>
                </div>
                {/* Snapshot Details */}
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontWeight: 500, fontSize: 15, marginBottom: 5, color: '#e0e7ef', letterSpacing: 0.01 }}>
                    Snapshot Details
                  </div>
                  <ul
                    style={{
                      paddingLeft: 20,
                      margin: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      fontSize: 14,
                      color: '#a1a1aa',
                      fontWeight: 400,
                      listStyleType: 'disc',
                    }}
                  >
                    <li>
                      <span style={{ color: '#e0e7ef' }}>Specialty:</span> {i.hcp_specialty || "—"}
                    </li>
                    <li>
                      <span style={{ color: '#e0e7ef' }}>Site:</span> {i.site_of_care || "—"}
                    </li>
                    <li>
                      <span style={{ color: '#e0e7ef' }}>Patients (total / recent / upcoming):</span> {i.patients} / {i.recentPatients} / {i.upcomingPatients}
                    </li>
                    <li>
                      <span style={{ color: '#e0e7ef' }}>New patient share:</span> {pctFmt(i.newPatientShare)}
                    </li>
                    <li>
                      <span style={{ color: '#e0e7ef' }}>Top drug:</span> {i.topDrugByCount?.drug_name || "—"}
                    </li>
                    <li>
                      <span style={{ color: '#e0e7ef' }}>Last seen:</span> {dateFmt(i.lastSeenMax)} <span style={{ color: '#a1a1aa' }}>•</span> <span style={{ color: '#e0e7ef' }}>Next appt:</span> {dateFmt(i.nextApptMin)}
                    </li>
                  </ul>
                </div>
              </div>
            ))}
          </div>
          {/* <div className="space-y-4 text-sm">
              <ModalHeader>Rep plan for HCP {dialogHcp.hcp_id}</ModalHeader>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3 rounded-2xl glass-soft">
                  <div className="font-medium mb-1">Snapshot</div>
                  <ul className="list-disc pl-5 space-y-1">
                    <li>Specialty: {dialogHcp.hcp_specialty || "—"}</li>
                    <li>Site: {dialogHcp.site_of_care || "—"}</li>
                    <li>Patients (total / recent / upcoming): {dialogHcp.patients} / {dialogHcp.recentPatients} / {dialogHcp.upcomingPatients}</li>
                    <li>New patient share: {pctFmt(dialogHcp.newPatientShare)}</li>
                    <li>Top drug: {dialogHcp.topDrugByCount?.drug_name || "—"}</li>
                    <li>Last seen: {dateFmt(dialogHcp.lastSeenMax)} • Next appt: {dateFmt(dialogHcp.nextApptMin)}</li>
                  </ul>
                </div>

                <div className="p-3 rounded-2xl glass-soft">
                  <div className="font-medium mb-1">Drug class mix</div>
                  <div className="h-40">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={Object.entries(dialogHcp.drugClassMix).map(([name, value]) => ({ name, value }))}>
                        <XAxis dataKey="name" hide />
                        <YAxis hide />
                        <RTooltip formatter={(v: any, n: any) => [v, n]} />
                        <Bar dataKey="value" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-2xl glass-soft">
                <div className="font-medium mb-2">Hyper-personalised talking points</div>
                <ol className="list-decimal pl-5 space-y-1">
                  {buildNBAFallback(dialogHcp, companySelection, productSelection).map((t, idx) => <li key={idx}>{t}</li>)}
                </ol>
              </div>

              <div className="p-3 rounded-2xl glass-soft">
                <div className="font-medium mb-2">Suggested outreach cadence</div>
                <ul className="list-disc pl-5 space-y-1">
                  <li><strong>T-72 to T-24 hours</strong>: Short email referencing 1–2 patients due (no PHI), attach two-slide summary.</li>
                  <li><strong>T-24 to T-0</strong>: WhatsApp/text with single data point + PDF link; request 10-minute hall consult.</li>
                  <li><strong>Post-visit</strong>: Capture feedback; log objections; schedule CME invite if interest shown.</li>
                </ul>
              </div>

              <div className="flex justify-end gap-2">
                <button className="btn" onClick={() => setDialogOpen(false)}>Close</button>
              </div>
            </div> */}
        </section>

        <section className="glass p-16 mt-16">
          <div className="label">Data table</div>
          <div style={{overflow:'auto'}}>
            <table>
              <thead>
                <tr>{"HCP ID,HCP Specialty,Site,TA,Patients,Recent,Upcoming,New %,Top Drug,Last Seen,Next Appt,Spend".split(",").map(h => <th key={h}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {insights.map(i => (
                  <tr key={i.hcp_id}>
                    <td>{i.hcp_id}</td><td>{i.hcp_specialty}</td><td>{i.site_of_care}</td><td>{i.ta}</td>
                    <td>{i.patients}</td><td>{i.recentPatients}</td><td>{i.upcomingPatients}</td>
                    <td>{pctFmt(i.newPatientShare)}</td><td>{i.topDrugByCount?.drug_name || "—"}</td>
                    <td>{dateFmt(i.lastSeenMax)}</td><td>{dateFmt(i.nextApptMin)}</td><td>₹{numberFmt(i.paidAmountSum)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
