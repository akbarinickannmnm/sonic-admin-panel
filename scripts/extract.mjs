// Extraction + normalization. Reads data/source/* (never modifies it) -> data/normalized.json
// Configure file mapping in data/sources.config.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/sources.config.json'), 'utf8'));
const SRC = path.resolve(ROOT, CFG.sourceDir);

const PD = '۰۱۲۳۴۵۶۷۸۹';
const fixDigits = s => s.replace(/[۰-۹]/g, d => PD.indexOf(d));
const n = s => s.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
const toks = s => new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(w => /[a-z]/.test(w) && w.length >= 2));
const sub = (a, b) => a.size > 0 && [...a].every(x => b.has(x));
const sameName = (a, b) => { const x = toks(a), y = toks(b); return sub(x, y) || sub(y, x); };
const AL = {
  'msk ultrasound': 'musculoskeletal ultrasound', 'msk us': 'musculoskeletal ultrasound',
  'x-ray pelvis & si joints': 'x-ray pelvis & sacroiliac joints',
  'arterial doppler & abi': 'arterial doppler & ankle-brachial index',
};

async function readText(file) {
  if (!file) return null;
  const p = path.join(SRC, file);
  if (!fs.existsSync(p)) return null;
  const buf = fs.readFileSync(p);
  let t;
  if (buf[0] === 0x50 && buf[1] === 0x4b) { // real .docx (zip)
    const mammoth = (await import('mammoth')).default;
    t = (await mammoth.extractRawText({ path: p })).value;
  } else t = buf.toString('utf8');
  // strip markdown bold/italic markers (also the split-run artifacts "**** ****")
  return t.replace(/\r/g, '').replace(/\*+/g, '').split('\n').map(l => l.replace(/\s+$/, ''));
}

// ---------- bank parsers ----------
function parseItem(s) {
  const al = [];
  const m = s.match(/\(([^)]*)\)\s*$/);
  if (m) m[1].split(/[،,]/).map(x => x.trim()).filter(x => /^[A-Z0-9-]{2,8}$/.test(x)).forEach(x => al.push(x.toLowerCase()));
  return { label: s.trim(), n: n(s), al };
}

function parseBank(lines, startRe, endRe) {
  const cats = [], dupes = [];
  let on = !startRe, cur = null;
  for (const l of lines) {
    if (startRe && startRe.test(l)) { on = true; continue; }
    if (endRe && endRe.test(l)) break;
    if (!on) continue;
    let m = l.match(/^#{2,3}\s*(\d+)\.\s*(.+)$/);
    if (m) {
      const name = m[2].replace(/\s*[—-]\s*Automatic Display/, '').trim();
      cur = cats.find(c => c.name === name);
      if (cur) dupes.push(`دسته‌ی «${name}» تکراری است`); else { cur = { name, auto: /Automatic Display/.test(m[2]), items: [] }; cats.push(cur); }
      continue;
    }
    if (/^Automatic Display$/.test(l) && cur) { cur.auto = true; continue; }
    m = l.match(/^- (.+)$/);
    if (m && cur) {
      const it = parseItem(m[1]);
      if (cur.items.some(x => x.n === it.n)) dupes.push(`آیتم «${it.label}» در «${cur.name}» تکراری است`);
      else cur.items.push(it);
    }
  }
  return { cats, dupes };
}

function parseHistoryBank(lines) {
  const qs = []; let cat = '', part = '';
  for (const l of lines) {
    let m;
    if ((m = l.match(/^##\s*بخش\s*(\S+)/))) part = m[1];
    else if ((m = fixDigits(l).match(/^#{2,3}\s*(\d+)\.\s*(.+)$/))) cat = l.replace(/^#{2,3}\s*\S+\s*/, '').trim();
    else if (!l.startsWith('|') && (m = l.match(/\bH(\d{2})\.\s*(.+)$/))) qs.push({ id: 'H' + m[1], text: m[2].trim(), category: cat, part });
  }
  return qs;
}

function parseMatrix(lines, startRe) {
  const rows = []; let on = false;
  for (const l of lines) {
    if (startRe.test(l)) { on = true; continue; }
    if (!on || !l.startsWith('|') || /^\|[\s-|]+$/.test(l)) continue;
    const c = l.split('|').slice(1, -1).map(x => x.trim());
    if (c.length >= 2) rows.push(c);
  }
  return rows;
}

// ---------- case-file parsers ----------
function splitCases(lines) {
  const out = []; let cur = null;
  for (const l of lines) {
    const m = l.match(/^##\s*(\d+)\.\s*(.+)$/);
    if (m) { cur = { num: +m[1], head: m[2].trim(), lines: [] }; out.push(cur); }
    else if (/^#{1,2}\s/.test(l)) cur = null;
    else if (cur) cur.lines.push(l);
  }
  return out;
}
function parseEntries(lines) {
  const e = [], paren = [];
  for (const l of lines) {
    let m;
    if ((m = l.match(/^- \((.+)\)\s*$/))) paren.push(...m[1].split(/[،,:]/).map(s => s.trim()).filter(s => /[A-Za-z]/.test(s) && !/[ء-ي]/.test(s)));
    else if ((m = l.match(/^- (.+?):\s+(.+)$/)) && /^[A-Za-z0-9]/.test(m[1])) e.push({ key: m[1].trim(), text: m[2].trim() });
  }
  return { e, paren };
}

function matchOne(key, pool, strict) {
  const k = n(AL[n(key)] || key);
  const tiers = [i => i.n === k || i.al.includes(k), i => i.n === k + ' examination',
    ...(strict ? [] : [i => i.n.startsWith(k + ' '), i => k.length >= 6 && i.n.startsWith(k)])];
  for (const f of tiers) { const r = pool.find(f); if (r) return r; }
  return null;
}
function matchKey(key, pool, strict = false) {
  const whole = matchOne(key, pool, strict);
  if (whole) return [whole];
  if (key.includes('/')) return key.split('/').map(x => matchOne(x.trim(), pool, strict)).filter(Boolean);
  return [];
}
const flat = cats => cats.flatMap(c => c.items.map(i => ({ ...i, cat: c.name })));


function newCase(course, num, en, fa) {
  return {
    id: `${course.toLowerCase().slice(0, 4)}-${String(num).padStart(2, '0')}`, course, num,
    name: (en || '').trim(), nameFa: (fa || '').trim(),
    info: { difficulty: null, category: null, primaryDiagnosis: (en || '').trim(), relatedDiagnoses: [] },
    scenario: { chiefComplaint: null, narrative: '' }, history: { answers: {}, keyQuestions: [] },
    pe: { findings: [], explicitNormal: [], regions: [], hasSource: false },
    inv: { results: [], hasSource: false, expectedTests: [], trap: null, otherText: null },
    diagnosis: { primary: (en || '').trim(), differentials: [], supporting: [], contradictory: [] },
    management: { initial: [], definitive: [], medications: [], procedures: [], followUp: [], complications: [] },
    learning: { pearls: [], explanations: [], takeaways: [], references: [] }, issues: [],
  };
}

function parseGiDocx(lines) {
  const m = new Map();
  for (const sc of splitCases(lines)) {
    let mode = '', nar = [], cc = null;
    for (const l of sc.lines) {
      let x;
      if (/^Scenario:/.test(l)) { mode = 's'; continue; }
      if ((x = l.match(/^CC:\s*(.*)$/))) { cc = x[1].trim(); mode = 'c'; continue; }
      if (mode === 's' && l.trim() && l.trim() !== '---') nar.push(l.trim());
    }
    m.set(n(sc.head), { narrative: nar.join('\n'), cc });
  }
  return m;
}

// JSON-based course (structured exports). Files are mapped in sources.config.json.
async function ingestJson(course, f, data) {
  const J = {}, caseIds = new Map(), extra = new Map();
  if (f.casesDir) { // one-file-per-case package: index.json + cases/*.json + banks/*.json
    const dir = path.join(SRC, f.casesDir), rj = rel => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
    const st = (k, rel) => { const ok = fs.existsSync(path.join(dir, rel)); data.sourceStatus[`${course}/${k}`] = { file: path.join(f.casesDir, rel), found: ok }; return ok; };
    const idx = st('index', 'index.json') ? rj('index.json') : { cases: [] };
    const cs = [];
    for (const e of idx.cases) {
      if (!st(`case ${e.caseNumber}`, e.file)) { (data.orphans ||= []).push({ course, msg: `فایل کیس ${e.caseNumber} (${e.file}) در index هست ولی وجود ندارد` }); continue; }
      cs.push({ ...rj(e.file), _idx: e });
    }
    for (const [k, rel] of [['historyBank', 'banks/history_questions.json'], ['peBank', 'banks/physical_examination_bank.json'], ['invBank', 'banks/investigations_bank.json']]) J[k] = st(k, rel) ? rj(rel) : null;
    J.diseases = cs.map(c => c.disease);
    J.scenarios = cs.map(c => ({ disease: c.disease, scenario: c.scenario }));
    J.cc = cs.map(c => ({ disease: c.disease, cc: c.chiefComplaint }));
    J.historyAnswers = cs.map(c => ({ disease: c.disease, case_id: c.caseNumber, chief_complaint: c.chiefComplaint, history: Object.fromEntries((c.history || []).map(h => [h.id, h.answer])) }));
    J.peAnswers = cs.map(c => ({ disease: c.disease, ...(c.physicalExamination || {}) }));
    J.invAnswers = cs.map(c => ({ disease: c.disease, ...(c.investigations || {}) }));
    cs.forEach(c => { caseIds.set(c.disease, c.caseId); extra.set(c.disease, c); });
    f.files = {};
  }
  for (const [k, file] of Object.entries(f.files || {})) {
    const p = path.join(SRC, file), ok = fs.existsSync(p);
    data.sourceStatus[`${course}/${k}`] = { file, found: ok };
    J[k] = ok ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
  }
  data.courses.push(course);
  const dupes = cats => cats.flatMap(k => k.items.filter((i, x) => k.items.findIndex(y => y.n === i.n) !== x).map(i => `آیتم «${i.label}» در «${k.name}» تکراری است`));
  const bank = {
    history: (J.historyBank || []).flatMap(g => g.questions.map(q => ({ id: q.id, text: q.question, category: g.category, part: '' }))),
    pe: { cats: (J.peBank || []).map(k => ({ name: k.category, auto: /^1\./.test(k.category), items: (k.items || k.subcategories.flatMap(s => s.items)).map(parseItem) })), dupes: [] },
    inv: { cats: (J.invBank || []).map(k => ({ name: k.category, auto: false, items: k.items.map(parseItem) })), dupes: [] },
    defaultHistoryAnswer: null,
  };
  bank.pe.dupes = dupes(bank.pe.cats); bank.inv.dupes = dupes(bank.inv.cats);
  data.banks[course] = bank;
  const invPool = flat(bank.inv.cats), histIds = new Set(bank.history.map(q => q.id));
  const names = J.diseases || (J.scenarios || []).map(x => x.disease);
  const idx = arr => new Map((arr || []).map(x => [x.disease, x]));
  const sc = idx(J.scenarios), cc = idx(J.cc), ha = idx(J.historyAnswers), pe = idx(J.peAnswers), ia = idx(J.invAnswers);
  const orph = (label, mp) => [...mp.keys()].filter(k => !names.includes(k)).forEach(k => (data.orphans ||= []).push({ course, msg: `${label}: بیماری «${k}» در فهرست بیماری‌ها نیست` }));
  [['سناریو', sc], ['CC', cc], ['پاسخ شرح‌حال', ha], ['یافته‌های معاینه', pe], ['نتایج Investigation', ia]].forEach(([l, mp]) => orph(l, mp));

  const legacy = f.legacyDocx ? await readText(f.legacyDocx) : null;
  const legacyMap = legacy ? parseGiDocx(legacy) : null;
  const ws = t => (t || '').replace(/\s+/g, ' ').trim();

  names.forEach((name, i) => {
    const h = ha.get(name), c = newCase(course, h?.case_id ?? i + 1, name, '');
    const ex = extra.get(name);
    if (caseIds.get(name)) c.id = caseIds.get(name);
    if (ex) { // cross-checks inside the per-case package
      if (ex._idx.caseId !== ex.caseId) c.issues.push({ type: 'source-mismatch', msg: `caseId در index («${ex._idx.caseId}») با فایل کیس («${ex.caseId}») یکسان نیست` });
      if (ex._idx.caseNumber !== ex.caseNumber) c.issues.push({ type: 'source-mismatch', msg: 'caseNumber در index با فایل کیس یکسان نیست' });
      if (ws(ex._idx.chiefComplaint) !== ws(ex.chiefComplaint)) c.issues.push({ type: 'source-mismatch', msg: 'CC در index با فایل کیس یکسان نیست' });
      const bq = new Map(bank.history.map(q => [q.id, q]));
      for (const q of ex.history || []) {
        const b = bq.get(q.id);
        if (b && (ws(b.text) !== ws(q.question) || ws(b.category) !== ws(q.category))) c.issues.push({ type: 'source-mismatch', msg: `متن/دسته‌ی سؤال ${q.id} داخل کیس با بانک سؤال‌ها فرق دارد` });
        if (!ws(q.answer)) c.issues.push({ type: 'invalid-ref', msg: `پاسخ ${q.id} خالی است` });
      }
    }
    c.scenario.narrative = sc.get(name)?.scenario || '';
    c.scenario.chiefComplaint = cc.get(name)?.cc || h?.chief_complaint || null;
    if (cc.get(name) && h?.chief_complaint && ws(cc.get(name).cc) !== ws(h.chief_complaint))
      c.issues.push({ type: 'source-mismatch', msg: 'CC در gi_cc.json با CC داخل پاسخ‌های شرح‌حال متفاوت است' });
    if (legacyMap) {
      const L = legacyMap.get(n(name));
      if (!L) c.issues.push({ type: 'source-mismatch', msg: 'این بیماری در فایل docx قدیمی سناریو وجود ندارد' });
      else {
        if (ws(L.narrative) !== ws(c.scenario.narrative)) c.issues.push({ type: 'source-mismatch', msg: 'متن سناریو در JSON با فایل docx متفاوت است' });
        if (ws(L.cc) !== ws(c.scenario.chiefComplaint)) c.issues.push({ type: 'source-mismatch', msg: 'CC در JSON با فایل docx متفاوت است' });
      }
    }
    if (h) {
      c.history.answers = { ...h.history };
      for (const id of Object.keys(c.history.answers)) if (!histIds.has(id)) c.issues.push({ type: 'invalid-ref', msg: `پاسخ ${id} در بانک سؤال‌ها وجود ندارد` });
    }
    const p = pe.get(name);
    if (p) {
      c.pe.hasSource = true;
      const ad = p.auto_display || {};
      if (ad.vital_signs) c.pe.findings.push({ key: 'Vital Signs', text: ad.vital_signs, bank: ['Vital Signs'] });
      if (ad.initial_impression) c.pe.findings.push({ key: 'General Appearance', text: ad.initial_impression, bank: ['General Appearance'] });
      const c1 = bank.pe.cats.find(k => /^1\./.test(k.name));
      if (c1) c.pe.regions.push({ cat: c1.name, text: [ad.vital_signs && `Vital Signs: ${ad.vital_signs}`, ad.initial_impression && `Initial impression: ${ad.initial_impression}`].filter(Boolean).join('\n'), normal: false, items: c1.items.map(x => x.label) });
      for (const [k, v] of Object.entries(p.categories || {})) {
        const num = k.match(/^(\d+)_/)?.[1], cat = bank.pe.cats.find(x => x.name.startsWith(num + '.'));
        if (!cat) { c.issues.push({ type: 'invalid-ref', msg: `کلید ناحیه‌ی معاینه «${k}» در بانک معاینه پیدا نشد` }); continue; }
        c.pe.regions.push({ cat: cat.name, text: v, normal: /^یافته قابل توجهی ندارد\.?$/.test(String(v).trim()), items: cat.items.map(x => x.label) });
      }
      const out = bank.pe.cats.find(k => /^Outside/.test(k.name));
      if (out) c.pe.regions.push({ cat: out.name, text: p.outside_bank_maneuvers || '', normal: !p.outside_bank_maneuvers, implicit: !p.outside_bank_maneuvers, items: out.items.map(x => x.label) });
    }
    const a = ia.get(name);
    if (a) {
      c.inv.hasSource = true; c.inv.otherText = a.all_other_items || null;
      for (const [k, v] of Object.entries(a.key_results || {})) {
        const hit = matchKey(k, invPool);
        c.inv.results.push({ key: k, text: v, abnormal: false, bank: hit.map(x => x.label) });
        if (!hit.length) c.issues.push({ type: 'invalid-ref', msg: `تست «${k}» در کاتالوگ Investigation پیدا نشد` });
      }
    }
    data.cases.push(c);
  });
}

// ---------- main ----------
const data = { generated: new Date().toISOString(), courses: [], banks: {}, cases: [], sourceStatus: {} };

for (const [course, f] of Object.entries(CFG.courses)) {
  if (f.format === 'json') { await ingestJson(course, f, data); continue; }
  const L = {};
  for (const [k, file] of Object.entries(f.files)) {
    L[k] = await readText(file);
    data.sourceStatus[`${course}/${k}`] = { file, found: L[k] !== null };
  }
  data.courses.push(course);

  // banks
  const bank = { history: [], pe: { cats: [], dupes: [] }, inv: { cats: [], dupes: [] }, defaultHistoryAnswer: f.defaultHistoryAnswer || null };
  if (L.historyBank) bank.history = parseHistoryBank(L.historyBank);
  const range = f.bankRange || {};
  if (L.peBank) bank.pe = parseBank(L.peBank, range.start && new RegExp(range.start), range.end && new RegExp(range.end));
  if (L.invBank) bank.inv = parseBank(L.invBank, range.start && new RegExp(range.start), range.end && new RegExp(range.end));
  data.banks[course] = bank;
  const pePool = flat(bank.pe.cats), invPool = flat(bank.inv.cats);

  // matrices (key questions / expected tests) when the bank files contain them
  const keyQ = L.historyBank ? parseMatrix(L.historyBank, /^\|\s*بیماری\s*\|\s*سؤالات کلیدی/) : [];
  const invMx = L.invBank ? parseMatrix(L.invBank, /^\|\s*بیماری\s*\|\s*تست‌های تشخیصی/) : [];

  // scenarios -> case skeletons
  const cases = [];
  for (const sc of splitCases(L.scenario || [])) {
    const [en, fa] = f.scenarioFormat === 'gi' ? [sc.head, ''] : sc.head.split(/\s+—\s+/);
    const c = newCase(course, sc.num, en, fa);
    if (f.scenarioFormat === 'gi') {
      let mode = '', nar = [];
      for (const l of sc.lines) {
        let m;
        if (/^Scenario:/.test(l)) { mode = 's'; continue; }
        if ((m = l.match(/^CC:\s*(.*)$/))) { c.scenario.chiefComplaint = m[1].trim(); mode = 'c'; continue; }
        if (mode === 's' && l.trim() && l.trim() !== '---') nar.push(l.trim());
      }
      c.scenario.narrative = nar.join('\n');
    } else c.scenario.narrative = sc.lines.filter(l => l.trim() && l.trim() !== '---').join('\n');
    cases.push(c);
  }
  const byNum = new Map(cases.map(c => [c.num, c]));
  const attach = (key, label, fn) => {
    for (const blk of splitCases(L[key] || [])) {
      const c = byNum.get(blk.num);
      if (!c) { (cases._orphans ||= []).push(`${label}: بخش ${blk.num}. ${blk.head} در سناریوها وجود ندارد`); continue; }
      if (!sameName(c.name + ' ' + (c.nameFa || ''), blk.head))
        c.issues.push({ type: 'name', msg: `نام در «${label}» («${blk.head}») با سناریو («${c.name}») همخوان نیست` });
      fn(c, blk);
    }
  };

  attach('historyAnswers', 'پاسخ‌های شرح‌حال', (c, blk) => {
    for (const l of blk.lines) { const m = l.match(/^- (H\d+):\s*(.+)$/); if (m) c.history.answers[m[1]] = m[2].trim(); }
    const ids = new Set(bank.history.map(q => q.id));
    for (const id of Object.keys(c.history.answers)) if (!ids.has(id)) c.issues.push({ type: 'invalid-ref', msg: `پاسخ ${id} در بانک سؤال‌ها وجود ندارد` });
  });
  attach('peAnswers', 'یافته‌های معاینه', (c, blk) => {
    const { e, paren } = parseEntries(blk.lines);
    c.pe.hasSource = true;
    for (const x of e) {
      const hit = matchKey(x.key, pePool);
      c.pe.findings.push({ key: x.key, text: x.text, bank: hit.map(h => h.label) });
      if (!hit.length) c.issues.push({ type: 'invalid-ref', msg: `آیتم معاینه «${x.key}» در بانک معاینه پیدا نشد` });
    }
    for (const t of paren) { const h = matchOne(t, pePool); if (h) c.pe.explicitNormal.push(h.label); }
  });
  attach('invAnswers', 'نتایج Investigation', (c, blk) => {
    const { e } = parseEntries(blk.lines);
    c.inv.hasSource = true;
    for (const x of e) {
      const hit = matchKey(x.key, invPool);
      c.inv.results.push({ key: x.key, text: x.text, abnormal: /[↑↓]/.test(x.text), bank: hit.map(h => h.label) });
      if (!hit.length) c.issues.push({ type: 'invalid-ref', msg: `تست «${x.key}» در کاتالوگ Investigation پیدا نشد` });
    }
  });

  // matrices -> per-case design metadata
  for (const c of cases) {
    const ct = toks(c.name);
    const kq = keyQ.find(r => sub(toks(r[0]), ct)) || (keyQ.length === cases.length ? keyQ[cases.indexOf(c)] : null);
    if (kq) c.history.keyQuestions = kq[1].split(/[,،]/).map(s => s.trim()).filter(s => /^H\d+$/.test(s));
    const im = invMx.find(r => sub(toks(r[0]), ct)) || (invMx.length === cases.length ? invMx[cases.indexOf(c)] : null);
    if (im) {
      c.inv.expectedTests = im[1].split(/[،,]/).map(s => s.trim()).filter(Boolean);
      c.inv.trap = im[2] || null;
    }
  }
  if (cases._orphans) data.orphans = [...(data.orphans || []), ...cases._orphans.map(m => ({ course, msg: m }))];
  data.cases.push(...cases);
}

fs.writeFileSync(path.join(ROOT, 'data/normalized.json'), JSON.stringify(data, null, 1));
console.log(`extracted ${data.cases.length} cases from ${data.courses.join(', ')} -> data/normalized.json`);
