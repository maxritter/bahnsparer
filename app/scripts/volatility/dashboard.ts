// Live dashboard for the price-volatility experiment. A zero-dependency local
// web server: open it in a browser and watch the fluctuations build up while the
// collector runs in another terminal. It only ever READS the database (WAL mode
// lets it read while the collector writes), so it is safe to start, stop and
// restart independently of collection.
//
//   node scripts/volatility/dashboard.ts     # then open http://localhost:7654
//
// It answers the question that matters while data comes in: is the story paying
// off? The scenario summary compares what each kind of traveller pays and how
// much their price moves, and each card charts one journey over real sample
// time, so a week of DB repricing is visible at a glance.

import { createServer } from 'node:http'
import { DASHBOARD_PORT, DB_PATH, loadScenarios, seriesList } from './config.ts'
import { allSamples, errorCounts, openDb, totals } from './db.ts'
import { byFilter, byHorizon, byPriceBand, headline, seriesStats } from './analyze.ts'
import type { Sample } from './types.ts'

const scenarios = loadScenarios()
const SERIES = seriesList(scenarios)
const SERIES_KEYS = new Set(SERIES.map(s => s.key))
const db = openDb()

const MAX_POINTS = 600

const downsample = <T>(points: T[], max: number): T[] => {
	if (points.length <= max) return points
	const step = points.length / max
	const out: T[] = []
	for (let i = 0; i < max; i++) out.push(points[Math.floor(i * step)])
	const last = points[points.length - 1]
	if (out[out.length - 1] !== last) out.push(last)
	return out
}

const buildPayload = (filter: string) => {
	const samples = allSamples(db)
	const stats = seriesStats(samples)
	const forFilter = samples.filter((s: Sample) => s.filter === filter)

	const grouped = new Map<string, Sample[]>()
	for (const s of forFilter) {
		const k = `${s.origin}|${s.dest}|${s.travelDay}`
		const list = grouped.get(k)
		if (list) list.push(s); else grouped.set(k, [s])
	}

	const statsFor = new Map(stats.filter(s => s.filter === filter)
		.map(s => [`${s.origin}|${s.dest}|${s.travelDay}`, s]))

	const journeys = [...grouped.entries()].map(([k, list]) => {
		const st = statsFor.get(k)
		const head = list[0]
		const priced = list.filter(s => s.minPrice !== null)
		return {
			from: head.origin, to: head.dest, day: head.travelDay,
			horizon: head.horizon, daysUntil: list[list.length - 1].daysUntil,
			requests: list.length, priced: priced.length,
			current: priced.length ? priced[priced.length - 1].minPrice : null,
			min: st?.min ?? null, max: st?.max ?? null, swing: st?.swing ?? null,
			swingPercent: st?.swingPercent ?? null, changes: st?.changes ?? 0,
			durationHours: st?.cheapestDurationHours ?? null,
			series: downsample(priced.map(s => ({ t: s.tsEpoch, p: s.minPrice as number })), MAX_POINTS),
		}
	}).sort((a, b) => (b.swing ?? -1) - (a.swing ?? -1) || b.changes - a.changes)

	const t = totals(db)
	return {
		meta: {
			dbPath: DB_PATH, intervalMin: scenarios.intervalMinutes,
			filter, filters: SERIES,
			totalSamples: t.rows, okSamples: t.ok,
			collectingSince: t.first ? new Date(t.first).toISOString() : null,
			lastSample: t.last ? new Date(t.last).toISOString() : null,
			errors: errorCounts(db).slice(0, 5),
			headline: headline(stats, samples),
		},
		byFilter: byFilter(stats),
		byHorizon: byHorizon(stats),
		byPriceBand: byPriceBand(stats),
		journeys,
	}
}

const PAGE = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bahnsparer - Preisvolatilität</title>
<style>
  :root{--bg:#0e1319;--panel:#161f27;--panel2:#1c2731;--ink:#dfe4ea;--muted:#8a97a5;
        --fare:#f0a63a;--cheap:#a3c487;--line:#2a3742;--grid:#243039}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);
       font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  header{padding:16px 22px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:18px;align-items:baseline}
  h1{font-size:17px;margin:0;letter-spacing:.3px}
  h1 span{color:var(--fare)}
  .meta{color:var(--muted);font-size:12.5px}
  .meta b{color:var(--ink);font-variant-numeric:tabular-nums}
  .wrap{padding:18px 22px;max-width:1560px;margin:0 auto}
  .banner{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 18px;margin-bottom:16px;color:var(--muted)}
  .banner b{color:var(--fare)}
  .tables{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:14px;margin-bottom:18px}
  table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden}
  caption{text-align:left;padding:10px 14px 8px;color:var(--ink);font-weight:600;font-size:13px}
  th,td{padding:6px 12px;font-size:12.5px;text-align:right;font-variant-numeric:tabular-nums;border-top:1px solid var(--line)}
  th{color:var(--muted);font-weight:500}
  th:first-child,td:first-child{text-align:left}
  tbody tr:hover{background:var(--panel2)}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(350px,1fr));gap:14px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 15px 10px}
  .card h3{margin:0 0 2px;font-size:14px;font-weight:600}
  .card .day{color:var(--muted);font-size:12px;margin-bottom:8px}
  .row{display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:6px}
  .cur{font-size:26px;font-weight:700;color:var(--fare);font-variant-numeric:tabular-nums}
  .stat{color:var(--muted);font-size:12px;text-align:right;font-variant-numeric:tabular-nums}
  .stat b{color:var(--ink)}
  svg{display:block;width:100%;height:96px;margin-top:6px}
  .empty{color:var(--muted);text-align:center;padding:40px}
  .foot{color:var(--muted);font-size:11.5px;margin-top:16px;line-height:1.6}
  .pill{display:inline-block;padding:1px 7px;border-radius:20px;background:var(--panel2);color:var(--cheap);font-size:11px}
  .fsel{color:var(--muted);font-size:12.5px}
  .fsel select{background:var(--panel2);color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:4px 8px;font-size:13px;margin-left:4px}
</style></head>
<body>
<header>
  <h1>Bahn<span>sparer</span> · Preisvolatilität</h1>
  <label class="fsel">Szenario <select id="filter"></select></label>
  <div class="meta" id="meta"></div>
</header>
<div class="wrap">
  <div class="banner" id="banner"></div>
  <div class="tables" id="tables"></div>
  <div class="grid" id="grid"><div class="empty">Warte auf Daten...</div></div>
  <div class="foot" id="foot"></div>
</div>
<script>
const eur = n => n==null ? "-" : n.toLocaleString("de-DE",{minimumFractionDigits:2,maximumFractionDigits:2})+" €";
const num = n => n==null ? "-" : n.toLocaleString("de-DE");
const dt = iso => iso ? new Date(iso).toLocaleString("de-DE",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}) : "-";
const tday = d => { const p=d.split("-"); return p[2]+"."+p[1]+"."; };

function chart(series, min, max){
  const W=340,H=96,pad=6;
  if(!series.length) return '<svg viewBox="0 0 '+W+' '+H+'"></svg>';
  const t0=series[0].t, t1=series[series.length-1].t, tr=Math.max(1,t1-t0);
  const pr=Math.max(0.5,max-min);
  const x=t=>pad+(W-2*pad)*(t-t0)/tr;
  const y=p=>pad+(H-2*pad)*(1-(p-min)/pr);
  let d="", area="M"+x(series[0].t).toFixed(1)+" "+(H-pad)+" ";
  series.forEach((s,i)=>{ const px=x(s.t).toFixed(1), py=y(s.p).toFixed(1);
    d+=(i?"L":"M")+px+" "+py+" "; area+="L"+px+" "+py+" "; });
  const last=series[series.length-1];
  const low=series.reduce((a,b)=>b.p<a.p?b:a,series[0]);
  area+="L"+x(last.t).toFixed(1)+" "+(H-pad)+" Z";
  return '<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none">'
    +'<line x1="'+pad+'" x2="'+(W-pad)+'" y1="'+y(min).toFixed(1)+'" y2="'+y(min).toFixed(1)+'" stroke="var(--grid)"/>'
    +'<line x1="'+pad+'" x2="'+(W-pad)+'" y1="'+y(max).toFixed(1)+'" y2="'+y(max).toFixed(1)+'" stroke="var(--grid)"/>'
    +'<path d="'+area+'" fill="var(--fare)" opacity="0.08"/>'
    +'<path d="'+d+'" fill="none" stroke="var(--fare)" stroke-width="1.6" stroke-linejoin="round"/>'
    +'<circle cx="'+x(low.t).toFixed(1)+'" cy="'+y(low.p).toFixed(1)+'" r="3" fill="var(--cheap)"/>'
    +'<circle cx="'+x(last.t).toFixed(1)+'" cy="'+y(last.p).toFixed(1)+'" r="2.6" fill="var(--fare)"/></svg>';
}

function card(j){
  const lead = j.daysUntil==null ? "" : " · noch "+j.daysUntil+" Tage";
  const dur = j.durationHours==null ? "" : " · "+String(j.durationHours).replace(".",",")+" h";
  return '<div class="card"><h3>'+j.from.replace(" Hbf","")+' -> '+j.to.replace(" Hbf","")+'</h3>'
    +'<div class="day">'+tday(j.day)+lead+dur+' · '+j.priced+' Preise</div>'
    +'<div class="row"><div class="cur">'+eur(j.current)+'</div>'
    +'<div class="stat"><span class="pill">'+j.changes+'x geändert</span><br>'
    +'min <b>'+eur(j.min)+'</b> · max <b>'+eur(j.max)+'</b><br>Spanne <b>'+eur(j.swing)+'</b></div></div>'
    +chart(j.series,j.min,j.max)+'</div>';
}

function table(title, rows, firstCol){
  if(!rows.length) return "";
  return '<table><caption>'+title+'</caption><thead><tr><th>'+firstCol+'</th><th>Serien</th>'
    +'<th>Ø Preis</th><th>Ø Spanne</th><th>Ø %</th><th>Ø Änd.</th><th>bewegt</th></tr></thead><tbody>'
    +rows.filter(r=>r.series>0).map(r=>'<tr><td>'+r.label+'</td><td>'+r.series+'</td><td>'+eur(r.meanPrice)
      +'</td><td>'+eur(r.meanSwing)+'</td><td>'+(r.meanSwingPercent==null?"-":r.meanSwingPercent.toLocaleString("de-DE")+" %")
      +'</td><td>'+(r.meanChanges==null?"-":r.meanChanges.toLocaleString("de-DE"))
      +'</td><td>'+(r.sharePercentMoved==null?"-":r.sharePercentMoved.toLocaleString("de-DE")+" %")+'</td></tr>').join("")
    +'</tbody></table>';
}

let current=null;
function populate(filters){
  const sel=document.getElementById("filter");
  if(sel.options.length) return;
  for(const f of filters){ const o=document.createElement("option"); o.value=f.key; o.textContent=f.label; sel.appendChild(o); }
  if(current==null) current=filters[0].key;
  sel.value=current;
  sel.onchange=()=>{ current=sel.value; tick(); };
}
const labelOf=m=>{ const f=(m.filters||[]).find(x=>x.key===m.filter); return f?f.label:m.filter; };

async function tick(){
  try{
    const r=await fetch("/api/data"+(current?"?filter="+encodeURIComponent(current):""));
    const d=await r.json(), m=d.meta;
    populate(m.filters);
    const errs=(m.errors||[]).map(e=>e.error+":"+e.count).join(", ");
    document.getElementById("meta").innerHTML=
      'Messpunkte <b>'+num(m.totalSamples)+'</b> · seit <b>'+dt(m.collectingSince)+'</b>'
      +' · zuletzt <b>'+dt(m.lastSample)+'</b> · alle '+m.intervalMin+' min'
      +(errs?' · Fehler: '+errs:'');
    const h=m.headline, mv=h&&h.mostVolatile, mr=h&&h.mostRepriced;
    document.getElementById("banner").innerHTML = mv
      ? 'Größte Schwankung: <b>'+mv.origin.replace(" Hbf","")+' -> '+mv.dest.replace(" Hbf","")+'</b> am '+tday(mv.travelDay)
        +' ('+mv.filter+') zwischen <b>'+eur(mv.min)+'</b> und <b>'+eur(mv.max)+'</b> - <b>'+eur(mv.swing)+'</b> Unterschied.'
        +(mr?' Am häufigsten neu bepreist: '+mr.origin.replace(" Hbf","")+' -> '+mr.dest.replace(" Hbf","")+' mit <b>'+mr.changes+'</b> Änderungen.':'')
        +' <br>'+num(h.observations)+' Preise über '+num(h.journeys)+' Fahrten, '+(h.hoursCovered||0).toLocaleString("de-DE")+' h Beobachtung.'
      : 'Sammle Daten... sobald mehrere Messpunkte je Strecke vorliegen, erscheinen hier die Schwankungen.';
    document.getElementById("tables").innerHTML=
      table("Nach Szenario", d.byFilter, "Szenario")
      +table("Nach Vorlaufzeit", d.byHorizon, "Buchung")
      +table("Nach Preisklasse", d.byPriceBand, "Preisklasse");
    document.getElementById("grid").innerHTML=
      d.journeys.length ? d.journeys.map(card).join("") : '<div class="empty">Warte auf Daten...</div>';
    document.getElementById("foot").innerHTML=
      "Szenario: <b>"+labelOf(m)+"</b>. Quelle: int.bahn.de angebote/tagesbestpreis, günstigster Preis je Szenario "
      +"(2. Klasse, 1 Erwachsener, keine BahnCard, Teilpreise ausgeschlossen). "
      +"Die Reisetage sind fest, jede Messung bepreist dieselben Fahrten neu. Aktualisiert alle 30 s.";
  }catch(e){ document.getElementById("banner").textContent="Dashboard wartet auf die Datenbank... ("+e.message+")"; }
}
tick(); setInterval(tick,30000);
</script>
</body></html>`

const server = createServer((req, res) => {
	try {
		const url = new URL(req.url ?? '/', 'http://localhost')
		if (url.pathname === '/api/data') {
			const requested = url.searchParams.get('filter')
			const filter = requested && SERIES_KEYS.has(requested) ? requested : SERIES[0].key
			res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
			res.end(JSON.stringify(buildPayload(filter)))
			return
		}
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
		res.end(PAGE)
	} catch (e) {
		res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
		res.end(`error: ${(e as Error).message}`)
	}
})

server.listen(DASHBOARD_PORT, () => {
	console.log(`dashboard: http://localhost:${DASHBOARD_PORT}  (DB: ${DB_PATH})`)
})
