import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { auditCase, buildReport } from './audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.PORT || 4321;
const OV_DIR = path.join(ROOT, 'data/overrides'); // edits live here; data/source is never written
fs.mkdirSync(OV_DIR, { recursive: true });
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const build = () => execFileSync(process.execPath, [path.join(ROOT, 'scripts/extract.mjs')], { stdio: 'inherit' });
build();

// ---- overrides ----
const SCALARS = new Set(['scenario.chiefComplaint', 'scenario.narrative', 'info.difficulty', 'info.category', 'diagnosis.primary']);
const LISTS = new Set(['info.relatedDiagnoses', 'diagnosis.differentials', 'diagnosis.supporting', 'diagnosis.contradictory',
  ...['initial', 'definitive', 'medications', 'procedures', 'followUp', 'complications'].map(k => 'management.' + k),
  ...['pearls', 'explanations', 'takeaways', 'references'].map(k => 'learning.' + k)]);
const KEYRE = /^(history\|H\d{2}|(pe\.region|pe\.item|inv\.item)\|.{1,150})$/;
const keyKind = k => SCALARS.has(k) ? 'scalar' : LISTS.has(k) ? 'list' : KEYRE.test(k) ? 'scalar' : null;
const ovFile = id => path.join(OV_DIR, id + '.json');
const readOv = id => { try { return JSON.parse(fs.readFileSync(ovFile(id), 'utf8')).fields || {}; } catch { return {}; } };
const NORMAL = /^یافته قابل توجهی ندارد\.?$/;

function applyOverrides(c, fields, banks) {
  c.overrides = Object.keys(fields);
  for (const [k, v] of Object.entries(fields)) {
    if (k.includes('|')) {
      const [kind, ...rest] = k.split('|'), arg = rest.join('|'), has = String(v).trim();
      if (kind === 'history') { if (has) c.history.answers[arg] = v; else delete c.history.answers[arg]; }
      else if (kind === 'pe.item') {
        c.pe.findings = c.pe.findings.filter(x => !x.bank.includes(arg));
        c.pe.explicitNormal = c.pe.explicitNormal.filter(x => x !== arg);
        if (has) c.pe.findings.push({ key: arg, text: v, bank: [arg] });
        c.pe.hasSource = true;
      } else if (kind === 'pe.region') {
        let r = c.pe.regions.find(x => x.cat === arg);
        if (!r) { const cat = banks[c.course].pe.cats.find(x => x.name === arg); r = { cat: arg, text: '', normal: false, items: (cat?.items || []).map(i => i.label) }; c.pe.regions.push(r); }
        r.text = v; r.implicit = !has; r.normal = !has || NORMAL.test(String(v).trim()); c.pe.hasSource = true;
      } else if (kind === 'inv.item') {
        c.inv.results = c.inv.results.filter(x => !x.bank.includes(arg));
        if (has) c.inv.results.push({ key: arg, text: v, abnormal: /[↑↓]/.test(v), bank: [arg] });
        c.inv.hasSource = true;
      }
    } else { const [a, b] = k.split('.'); c[a][b] = v; if (k === 'diagnosis.primary') c.info.primaryDiagnosis = v; }
  }
}

function payload() {
  const data = JSON.parse(read('data/normalized.json'));
  const rules = JSON.parse(read('data/rules.json')); // re-read each request: rules are live-editable
  data.cases.forEach(c => applyOverrides(c, readOv(c.id), data.banks));
  const audits = Object.fromEntries(data.cases.map(c => [c.id, auditCase(c, data, rules)]));
  return { ...data, rules, audits, report: buildReport(data, audits) };
}

function saveOverride({ caseId, key, value }) {
  const ids = JSON.parse(read('data/normalized.json')).cases.map(c => c.id);
  if (!ids.includes(caseId)) throw new Error('unknown caseId');
  const kind = keyKind(key);
  if (!kind) throw new Error('field not editable');
  const fields = readOv(caseId);
  if (value === null) delete fields[key];
  else {
    if (kind === 'list' ? !(Array.isArray(value) && value.every(x => typeof x === 'string')) : typeof value !== 'string') throw new Error('bad value type');
    if (JSON.stringify(value).length > 20000) throw new Error('value too long');
    fields[key] = value;
  }
  const f = ovFile(caseId);
  if (!Object.keys(fields).length) { fs.rmSync(f, { force: true }); return; }
  fs.writeFileSync(f + '.tmp', JSON.stringify({ caseId, updated: new Date().toISOString(), fields }, null, 2));
  fs.renameSync(f + '.tmp', f);
}

http.createServer((req, res) => {
  const send = (code, body, type = 'text/plain; charset=utf-8') => { res.writeHead(code, { 'content-type': type }); res.end(body); };
  try {
    if (req.url.startsWith('/api/data')) return send(200, JSON.stringify(payload()), 'application/json; charset=utf-8');
    if (req.url.startsWith('/api/rebuild')) { build(); return send(200, 'ok'); }
    if (req.url.startsWith('/api/override') && req.method === 'PUT') {
      if (req.headers['x-sonic-edit'] !== '1' || !/application\/json/.test(req.headers['content-type'] || '')) return send(403, 'forbidden');
      let body = '';
      req.on('data', d => { body += d; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => { try { saveOverride(JSON.parse(body)); send(200, '{"ok":true}', 'application/json'); } catch (e) { send(400, JSON.stringify({ error: String(e.message) }), 'application/json'); } });
      return;
    }
    send(200, read('public/index.html'), 'text/html; charset=utf-8');
  } catch (e) { send(500, String(e.stack)); }
}).listen(PORT, '127.0.0.1', () => console.log(`SONIC Inspector: http://localhost:${PORT}`));
