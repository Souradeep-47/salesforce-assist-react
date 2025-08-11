
import React, { useEffect, useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip as RTooltip } from "recharts";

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
          <div className="row cols-3">
            {insights.map(i => (
              <div key={i.hcp_id} className="glass-soft p-16">
                <div style={{display:'flex', justifyContent:'space-between', alignItems:'flex-start'}}>
                  <div>
                    <div style={{fontWeight:600}}>HCP {i.hcp_id}</div>
                    <div style={{opacity:.8, fontSize:12}}>{i.hcp_specialty || "—"} • {i.site_of_care || "—"}</div>
                    <div className="mt-8"><span className="badge">{i.ta || "TA"}</span></div>
                  </div>
                  <div title={`Last seen: ${dateFmt(i.lastSeenMax)} • Next appt: ${dateFmt(i.nextApptMin)}`} style={{opacity:.7}}>ℹ️</div>
                </div>
                <div className="row cols-3 mt-12">
                  <div className="glass p-12">
                    <div className="label">Patients</div>
                    <div style={{fontWeight:600}}>{numberFmt(i.patients)}</div>
                  </div>
                  <div className="glass p-12">
                    <div className="label">New patient %</div>
                    <div style={{fontWeight:600}}>{pctFmt(i.newPatientShare)}</div>
                  </div>
                  <div className="glass p-12">
                    <div className="label">Top drug</div>
                    <div style={{fontWeight:600}}>{i.topDrugByCount?.drug_name || "—"}</div>
                  </div>
                </div>
                <div style={{height:144}}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={Object.entries(i.drugClassMix).map(([name, value]) => ({ name, value }))}>
                      <XAxis dataKey="name" hide /><YAxis hide /><RTooltip formatter={(v: any, n: any) => [v, n]} />
                      <Bar dataKey="value" radius={[6,6,0,0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-12" style={{display:'flex', gap:8}}>
                  <button className="btn" onClick={() => {}}>Rep plan & details</button>
                </div>
              </div>
            ))}
          </div>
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
