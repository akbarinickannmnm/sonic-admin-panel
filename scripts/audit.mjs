// Completeness + data-quality audit. Pure functions; rules come from data/rules.json
export const SECTIONS = ['scenario', 'history', 'physicalExam', 'investigations', 'diagnosis', 'management', 'learning'];
const norm = s => s.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
const count = o => Object.values(o).reduce((a, v) => a + (Array.isArray(v) ? v.length : 0), 0);

export function auditCase(c, data, R) {
  const bank = data.banks[c.course];
  const out = {};
  const mk = (status, reasons, stat) => ({ status, reasons, stat });
  const grade = (empty, short, review) => empty ? 'Missing' : short.length ? 'Incomplete' : review.length ? 'Needs Review' : 'Complete';

  { // scenario
    const s = [], r = [];
    const len = c.scenario.narrative.length;
    if (len < R.scenario.minNarrativeChars) s.push(`متن سناریو کوتاه/خالی است (${len} کاراکتر، حداقل ${R.scenario.minNarrativeChars})`);
    if (R.scenario.requireChiefComplaint && !c.scenario.chiefComplaint) s.push('Chief complaint ثبت نشده');
    r.push(...c.issues.filter(i => i.type === 'name' || i.type === 'source-mismatch').map(i => i.msg));
    out.scenario = mk(grade(len === 0, s, r), [...s, ...r], `${len} chars`);
  }
  { // history
    const ids = Object.keys(c.history.answers), s = [], r = [];
    const hasSrc = ids.length > 0;
    if (hasSrc && ids.length < R.history.minAnswered) s.push(`فقط ${ids.length} پاسخ ثبت شده (حداقل ${R.history.minAnswered})`);
    if (hasSrc && R.history.requireKeyQuestionsAnswered) {
      const miss = c.history.keyQuestions.filter(k => !c.history.answers[k]);
      if (miss.length) r.push(`سؤال‌های کلیدی بدون پاسخ صریح: ${miss.join(', ')}`);
    }
    r.push(...c.issues.filter(i => i.type === 'invalid-ref' && /^پاسخ H/.test(i.msg)).map(i => i.msg));
    out.history = mk(grade(!hasSrc, s, r), hasSrc ? [...s, ...r] : ['هیچ پاسخی برای شرح‌حال این کیس ثبت نشده'], `${ids.length}/${bank.history.length}`);
  }
  { // physical exam
    const f = c.pe.findings, s = [], r = [];
    const tot = f.length + (c.pe.regions || []).filter(x => !x.implicit).length;
    if (tot < R.physicalExam.minFindings) s.push(`فقط ${tot} یافته ثبت شده (حداقل ${R.physicalExam.minFindings})`);
    if (R.physicalExam.requireVitalSigns && f.length && !f.some(x => /^vital signs$/i.test(x.key))) s.push('Vital Signs ثبت نشده');
    r.push(...c.issues.filter(i => i.type === 'invalid-ref' && /معاینه/.test(i.msg)).map(i => i.msg));
    out.physicalExam = mk(grade(tot === 0, s, r), tot ? [...s, ...r] : ['هیچ یافته‌ی معاینه‌ای ثبت نشده'], `${tot} findings`);
  }
  { // investigations
    const x = c.inv.results, s = [], r = [];
    if (x.length < R.investigations.minResults) s.push(`فقط ${x.length} نتیجه ثبت شده (حداقل ${R.investigations.minResults})`);
    if (R.investigations.requireExpectedTests && x.length) {
      const have = new Set(x.flatMap(y => y.bank.map(norm)));
      const poolN = new Set(data.banks[c.course].inv.cats.flatMap(k => k.items.map(i => i.n)));
      const miss = c.inv.expectedTests.filter(t => poolN.has(norm(t)) && !have.has(norm(t)));
      if (miss.length) r.push(`تست‌های مورد انتظار (طبق ماتریس بانک) بدون نتیجه: ${miss.join('، ')}`);
    }
    r.push(...c.issues.filter(i => i.type === 'invalid-ref' && /تست/.test(i.msg)).map(i => i.msg));
    out.investigations = mk(grade(x.length === 0, s, r), x.length ? [...s, ...r] : ['هیچ نتیجه‌ی Investigation ثبت نشده'], `${x.length} results`);
  }
  { // diagnosis
    const d = c.diagnosis, s = [];
    if (R.diagnosis.requirePrimary && !d.primary) s.push('تشخیص اصلی ثبت نشده');
    if (d.differentials.length < R.diagnosis.minDifferentials) s.push(`تشخیص افتراقی: ${d.differentials.length} مورد (حداقل ${R.diagnosis.minDifferentials})`);
    const empty = !d.primary && !d.differentials.length;
    out.diagnosis = mk(grade(empty, s, []), s, `${d.differentials.length} ddx`);
  }
  { // management
    const k = count(c.management);
    out.management = mk(k >= R.management.minItems ? 'Complete' : k ? 'Incomplete' : 'Missing', k ? [] : ['هیچ محتوای Management ثبت نشده'], `${k} items`);
  }
  { // learning
    const k = count(c.learning);
    out.learning = mk(k >= R.learning.minItems ? 'Complete' : k ? 'Incomplete' : 'Missing', k ? [] : ['Clinical pearl / توضیح / Key takeaway ثبت نشده'], `${k} items`);
  }
  const w = R.weights;
  const pct = Math.round(100 * SECTIONS.reduce((a, k) => a + w[out[k].status], 0) / SECTIONS.length);
  return { sections: out, pct };
}

export function buildReport(data, audits) {
  const F = []; const add = (type, severity, course, caseId, message) => F.push({ type, severity, course, caseId, message });
  // duplicate cases
  const names = {};
  data.cases.forEach(c => (names[norm(c.name)] ||= []).push(c));
  Object.values(names).filter(a => a.length > 1).forEach(a => add('duplicate-case', 'error', a[0].course, a.map(c => c.id).join(','), `کیس تکراری: «${a[0].name}»`));
  data.cases.forEach(c => { if (!c.name) add('no-primary-dx', 'error', c.course, c.id, 'کیس بدون تشخیص اصلی'); });
  for (const course of data.courses) {
    const b = data.banks[course], cs = data.cases.filter(c => c.course === course);
    // duplicate questions
    const q = {};
    b.history.forEach(x => (q[norm(x.text)] ||= []).push(x.id));
    Object.values(q).filter(a => a.length > 1).forEach(a => add('duplicate-question', 'warn', course, '', `سؤال تکراری: ${a.join(', ')}`));
    [...b.pe.dupes.map(m => ['PE', m]), ...b.inv.dupes.map(m => ['Investigation', m])].forEach(([k, m]) => add('duplicate-bank-item', 'warn', course, '', `بانک ${k}: ${m}`));
    // source files
    Object.entries(data.sourceStatus).filter(([k, v]) => k.startsWith(course + '/') && !v.found).forEach(([k]) => add('broken-relationship', 'error', course, '', `منبع «${k.split('/')[1]}» برای این دوره وجود ندارد (فایل تنظیم نشده یا یافت نشد)`));
    // unused content
    const answered = new Set(cs.flatMap(c => Object.keys(c.history.answers)));
    if (answered.size) b.history.filter(x => !answered.has(x.id)).forEach(x => add('unused-content', 'info', course, '', `سؤال ${x.id} در هیچ کیسی پاسخ ندارد: ${x.text.slice(0, 60)}`));
    const used = (sel) => new Set(cs.flatMap(c => sel(c)));
    const peUsed = used(c => [...c.pe.findings.flatMap(f => f.bank), ...c.pe.explicitNormal, ...(c.pe.regions || []).flatMap(r => r.items)]);
    if (cs.some(c => c.pe.hasSource)) b.pe.cats.flatMap(k => k.items).filter(i => !peUsed.has(i.label)).forEach(i => add('unused-content', 'info', course, '', `آیتم معاینه «${i.label}» در هیچ کیسی استفاده نشده`));
    const invUsed = used(c => c.inv.results.flatMap(r => r.bank));
    if (cs.some(c => c.inv.hasSource)) b.inv.cats.flatMap(k => k.items).filter(i => !invUsed.has(i.label)).forEach(i => add('unused-content', 'info', course, '', `تست «${i.label}» در هیچ کیسی استفاده نشده`));
  }
  (data.orphans || []).forEach(o => add('broken-relationship', 'error', o.course, '', o.msg));
  for (const c of data.cases) {
    const a = audits[c.id];
    c.issues.forEach(i => add(i.type === 'name' ? 'inconsistent-name' : i.type === 'source-mismatch' ? 'source-mismatch' : 'invalid-reference', 'warn', c.course, c.id, i.msg));
    if (a.sections.history.status === 'Missing') add('missing-answers', 'error', c.course, c.id, 'کیس بدون پاسخ شرح‌حال');
    if (a.sections.management.status === 'Missing') add('no-management', 'warn', c.course, c.id, 'کیس بدون Management');
    const empt = [['difficulty', !c.info.difficulty], ['category', !c.info.category], ['chief complaint', !c.scenario.chiefComplaint], ['differentials', !c.diagnosis.differentials.length], ['learning', a.sections.learning.status === 'Missing']].filter(x => x[1]).map(x => x[0]);
    if (empt.length) add('empty-field', 'info', c.course, c.id, `فیلدهای خالی: ${empt.join(', ')}`);
  }
  const by = {}; F.forEach(f => by[f.type] = (by[f.type] || 0) + 1);
  return { findings: F, byType: by };
}
