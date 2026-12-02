'use strict';

// Vela for Android 3: the whole interface. The phone side (MainActivity) talks to the AI, the voice, the microphone,
// the camera, files and downloads, and sends events to window.velaReceive.
const byId = (id) => document.getElementById(id);
const native = window.VelaAndroid;
const chat = byId('chat');
const messages = byId('messages');
const composer = byId('composer');
const draft = byId('draft');
const connection = byId('connection');
const clearButton = byId('clear');
let settings = { mode: 'auto', provider: 'gemini', geminiModel: 'gemini-3.5-flash-lite', ollamaModel: '', server: '', offlineModel: '', offlineServer: 'http://127.0.0.1:11434', hasKey: false, speak: false, configured: false, internet: true, active: '', activeOffline: false, theme: 'peach', persona: 'balanced', lang: 'auto', name: '', onboarded: true, wifiOnly: true, remindAt: -1 };
let models = [];         // the offline model list: { id, name, tag, blurb, size, state, got, total, active, recommended, custom }
let study = { decks: [], exams: [], due: 0 };
let doc = null;          // the document attached to the chat on screen
let waiting = false;
let reply = null;        // the reply streaming in
let replyTool = null;    // the study tool the question used
let asked = null;        // the question being answered
let sentTool = null;     // the tool of the message just sent
let typing = null;       // the "thinking" bubble before the first words
let reading = null;      // the message being read aloud
let tool = null;         // the study tool picked for the next message
let translateTo = 'Filipino';
let hasPhoto = false;
let confirmingClear = false;
let lastFirst = null;    // { ms, route } of the reply streaming in
let chatId = -1;
let chatList = [];
const saved = (() => { try { return window.localStorage || null; } catch (e) { return null; } })();
const lists = (() => { try { return JSON.parse((saved && saved.getItem('vela-models')) || '{}') || {}; } catch (e) { return {}; } })();
const keepLists = () => { try { if (saved) saved.setItem('vela-models', JSON.stringify(lists)); } catch (e) { /* not kept */ } };
const buzz = () => { try { native && native.haptic(); } catch (e) { /* older page bridge */ } };
const call = (name, ...args) => { try { if (native && native[name]) native[name](...args); } catch (e) { /* bridge missing */ } };
const svg = (name, cls = 'i') => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', cls); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', `#i-${name}`); s.append(u); return s; };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const gb = (bytes) => `${(bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1)} GB`;

// ---------------------------------------------------------------- study tools
const LANGS = ['English', 'Filipino', 'Spanish', 'Japanese', 'Korean', 'Chinese', 'French', 'German', 'Arabic', 'Hindi'];
const TOOLS = {
  summary: { label: 'Summarize', icon: 'sparkle', ask: () => 'Summarize the following for a student. Use 3 to 6 short bullet points that start with "- ", then one final line that starts with "Key idea:".\n\n' },
  explain: { label: 'Explain simply', icon: 'bulb', ask: () => 'Explain the following simply, as if to a 12-year-old, in a few short sentences with one everyday example.\n\n' },
  homework: { label: 'Homework', icon: 'pen', ask: () => 'Help me with this homework. First give only a helpful hint and the first step, not the final answer, so I can try it myself. End by asking if I want the full solution.\n\n' },
  quiz: { label: 'Quiz me', icon: 'quiz', ask: () => 'Create a multiple-choice quiz with 5 questions about the following. Use exactly this format for every question, with nothing before or after the questions:\nQ: question\nA) option\nB) option\nC) option\nD) option\nAnswer: letter\n\nTopic or notes:\n' },
  cards: { label: 'Flashcards', icon: 'cards', ask: () => 'Create 6 study flashcards about the following. Use exactly this format and nothing else:\nFront: term or question\nBack: short answer\n\nTopic or notes:\n' },
  translate: { label: 'Translate', icon: 'globe', ask: () => `Translate the following into ${translateTo}. Reply with only the translation.\n\n` },
};
function toolLabel(name) { return name === 'translate' ? `Translate → ${translateTo}` : TOOLS[name].label; }
function pickTool(name) {
  if (name === 'translate' && tool !== 'translate') { openLangs(); return; }
  setTool(tool === name ? null : name);
}
function setTool(name) {
  tool = name;
  const chip = byId('tool-chip');
  chip.hidden = !tool;
  chip.replaceChildren();
  if (tool) { chip.append(svg(TOOLS[tool].icon), toolLabel(tool), ' ×'); }
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
  draft.placeholder = !tool ? 'Message Vela'
    : tool === 'translate' ? 'Type or paste what to translate'
    : tool === 'homework' ? 'Type the question, or add a photo of it'
    : doc ? `Ask about ${doc.name}, or just send` : (tool === 'quiz' || tool === 'cards' ? 'Type a topic, paste notes or add a photo' : 'Paste notes or add a photo');
  if (tool) { draft.focus(); buzz(); }
}
function openLangs() {
  const box = byId('lang-chips');
  box.replaceChildren();
  LANGS.forEach((l) => {
    const b = el('button', `chip${l === translateTo ? ' on' : ''}`, l);
    b.type = 'button';
    b.addEventListener('click', () => { translateTo = l; hideSheet(); setTool('translate'); });
    box.append(b);
  });
  showSheet('lang-sheet');
}

// ---------------------------------------------------------------- text: Markdown and math
// Replies come as Markdown. While streaming and while read aloud they show as clean text; when done, formatted.
const TEX = {
  times: '×', div: '÷', cdot: '·', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', infty: '∞',
  pi: 'π', theta: 'θ', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', lambda: 'λ', mu: 'μ', sigma: 'σ', Sigma: 'Σ', omega: 'ω', Omega: 'Ω',
  phi: 'φ', rho: 'ρ', tau: 'τ', epsilon: 'ε', eta: 'η', kappa: 'κ', nu: 'ν', xi: 'ξ', psi: 'ψ', chi: 'χ', zeta: 'ζ', Pi: 'Π', Gamma: 'Γ', Theta: 'Θ', Lambda: 'Λ', Phi: 'Φ', Psi: 'Ψ',
  rightarrow: '→', to: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔', iff: '⇔', implies: '⇒', degree: '°', circ: '°',
  sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇', in: '∈', notin: '∉', subset: '⊂', cup: '∪', cap: '∩', emptyset: '∅', forall: '∀', exists: '∃',
  therefore: '∴', because: '∵', angle: '∠', perp: '⊥', parallel: '∥', triangle: '△', ldots: '…', cdots: '⋯', dots: '…', prime: '′', propto: '∝', sim: '∼',
  quad: ' ', qquad: '  ', ',': ' ', ';': ' ', '!': '', '%': '%', '$': '$', '{': '{', '}': '}', '_': '_', '&': '&', '#': '#', lbrace: '{', rbrace: '}', vert: '|', mid: '|',
  log: 'log', ln: 'ln', sin: 'sin', cos: 'cos', tan: 'tan', lim: 'lim', max: 'max', min: 'min', exp: 'exp',
};
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', x: 'ˣ', '°': '°' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', o: 'ₒ', x: 'ₓ', n: 'ₙ', i: 'ᵢ' };
// A small TeX reader: returns a tree of strings and { frac, sup, sub, sqrt } nodes.
function texParse(src) {
  let i = 0;
  const group = () => { // one argument: {…} or one token
    while (src[i] === ' ') i++;
    if (src[i] === '{') { i++; const out = seq('}'); i++; return out; }
    return seq(null, true);
  };
  function seq(end, one) {
    const out = [];
    while (i < src.length && src[i] !== end) {
      const c = src[i];
      if (end === null && one && out.length) break;
      if (c === '\\') {
        const m = /^\\([a-zA-Z]+|.)/.exec(src.slice(i));
        i += m[0].length;
        const name = m[1];
        if (name === 'frac' || name === 'dfrac' || name === 'tfrac') out.push({ frac: [group(), group()] });
        else if (name === 'sqrt') { let idx = null; if (src[i] === '[') { const e = src.indexOf(']', i); idx = src.slice(i + 1, e); i = e + 1; } out.push({ sqrt: group(), idx }); }
        else if (name === 'text' || name === 'mathrm' || name === 'mathbf' || name === 'textbf' || name === 'mathit' || name === 'operatorname') out.push(...group());
        else if (name === 'left' || name === 'right' || name === 'displaystyle' || name === 'limits') { /* drop */ }
        else if (name === '\\') out.push(' ');
        else out.push(TEX[name] != null ? TEX[name] : name);
      } else if (c === '^' || c === '_') { i++; out.push({ [c === '^' ? 'sup' : 'sub']: group() }); }
      else if (c === '{') { i++; out.push(...seq('}')); i++; }
      else if (c === '}') { i++; }
      else { out.push(c); i++; }
      if (one && end === null) break;
    }
    return out;
  }
  return seq(undefined);
}
function texPlain(nodes) {
  return nodes.map((n) => {
    if (typeof n === 'string') return n;
    if (n.frac) { const a = texPlain(n.frac[0]), b = texPlain(n.frac[1]); return `${a.length > 1 ? `(${a})` : a}/${b.length > 1 ? `(${b})` : b}`; }
    if (n.sqrt) { const a = texPlain(n.sqrt); return `${n.idx ? n.idx : ''}√${a.length > 1 ? `(${a})` : a}`; }
    const key = n.sup ? 'sup' : 'sub', map = n.sup ? SUP : SUB, s = texPlain(n[key]);
    return [...s].every((ch) => map[ch]) ? [...s].map((ch) => map[ch]).join('') : `${n.sup ? '^' : '_'}(${s})`;
  }).join('');
}
function texDom(nodes, into) {
  for (const n of nodes) {
    if (typeof n === 'string') { into.append(n); continue; }
    if (n.frac) { const f = el('span', 'frac'); const a = el('span'), b = el('span'); texDom(n.frac[0], a); texDom(n.frac[1], b); f.append(a, b); into.append(f); continue; }
    if (n.sqrt) { into.append(`${n.idx || ''}√`); const s = el('span'); s.style.borderTop = '1px solid currentColor'; texDom(n.sqrt, s); into.append(s); continue; }
    const key = n.sup ? 'sup' : 'sub', map = n.sup ? SUP : SUB, plain = texPlain(n[key]);
    if ([...plain].every((ch) => map[ch])) into.append([...plain].map((ch) => map[ch]).join(''));
    else { const s = el(key); texDom(n[key], s); into.append(s); }
  }
}
function texToText(tex) { try { return texPlain(texParse(tex)); } catch (e) { return tex; } }
const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?=[^\s$])((?:\\\$|[^$\n])+?)\$(?![\d])/g;
function clean(text) {
  return text.replace(/\r/g, '')
    .replace(/```[a-z]*\n?/gi, '')
    .replace(MATH, (all, a, b, c, d) => texToText(a || b || c || d || ''))
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1')
    .replace(/(^|[\s(])\*(?!\s)([^*\n]+?)\*(?=[\s).,!?]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, '')
    .replace(/\n{3,}/g, '\n\n');
}
function inline(text, into) {
  const re = /(`[^`\n]+`)|(\$\$[\s\S]+?\$\$|\\\([\s\S]+?\\\)|\$(?=[^\s$])(?:\\\$|[^$\n])+?\$(?![\d]))|(\*\*[^*\n]+?\*\*|__[^_\n]+?__)|((?:^|(?<=[\s(]))[*_](?![\s*_])[^*_\n]+?[*_](?=[\s).,!?:;]|$))|(\[[^\]\n]+\]\([^)\s]+\))/g;
  let at = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > at) into.append(text.slice(at, m.index));
    const t = m[0];
    if (m[1]) into.append(el('code', null, t.slice(1, -1)));
    else if (m[2]) { const tex = t.startsWith('$$') ? t.slice(2, -2) : t.startsWith('\\(') ? t.slice(2, -2) : t.slice(1, -1); const s = el('span', 'math'); try { texDom(texParse(tex), s); } catch (e) { s.textContent = tex; } into.append(s); }
    else if (m[3]) { const b = el('strong'); inline(t.slice(2, -2), b); into.append(b); }
    else if (m[4]) { const e = el('em'); inline(t.slice(1, -1), e); into.append(e); }
    else if (m[5]) { const x = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t); const u = el('u', null, x[1]); into.append(u, ` (${x[2]})`); }
    at = m.index + t.length;
  }
  if (at < text.length) into.append(text.slice(at));
}
function markdown(text) {
  const out = document.createDocumentFragment();
  const lines = text.replace(/\r/g, '').split('\n');
  let i = 0;
  const isList = (l) => /^\s*([-*+•]|\d+[.)])\s+/.test(l);
  const isBlockStart = (l) => /^```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*>/.test(l) || isList(l) || /^\s*\$\$\s*$/.test(l) || /^\s*\|/.test(l) || /^(-{3,}|\*{3,}|_{3,})\s*$/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = /^```\s*([\w+-]*)/.exec(line))) {
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++;
      const box = el('div', 'codebox');
      const head = el('header', null, m[1] || 'code');
      const copy = el('button', 'act'); copy.type = 'button'; copy.append(svg('copy'), 'Copy');
      const body = code.join('\n');
      copy.addEventListener('click', () => { call('copy', body); buzz(); });
      head.append(copy);
      const pre = el('pre'); pre.append(el('code', null, body));
      box.append(head, pre);
      out.append(box);
      continue;
    }
    if (/^\s*\$\$/.test(line)) {
      const tex = [];
      let first = line.replace(/^\s*\$\$/, '');
      if (first.includes('$$')) { tex.push(first.split('$$')[0]); i++; }
      else {
        if (first.trim()) tex.push(first);
        i++;
        while (i < lines.length && !lines[i].includes('$$')) tex.push(lines[i++]);
        if (i < lines.length) { tex.push(lines[i].split('$$')[0]); i++; }
      }
      const s = el('div', 'math block');
      try { texDom(texParse(tex.join(' ')), s); } catch (e) { s.textContent = tex.join(' '); }
      out.append(s);
      continue;
    }
    if ((m = /^(#{1,6})\s+(.*)/.exec(line))) { const h = el(m[1].length <= 2 ? 'h3' : 'h4'); inline(m[2], h); out.append(h); i++; continue; }
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.append(el('hr')); i++; continue; }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const table = el('table'), head = el('tr');
      cells(line).forEach((c) => { const th = el('th'); inline(c, th); head.append(th); });
      table.append(head);
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) { const tr = el('tr'); cells(lines[i]).forEach((c) => { const td = el('td'); inline(c, td); tr.append(td); }); table.append(tr); i++; }
      const wrap = el('div', 'table-wrap'); wrap.append(table); out.append(wrap);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const q = el('blockquote'); const parts = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) parts.push(lines[i++].replace(/^\s*>\s?/, ''));
      inline(parts.join(' '), q); out.append(q);
      continue;
    }
    if (isList(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const list = el(ordered ? 'ol' : 'ul');
      while (i < lines.length && (isList(lines[i]) || (lines[i].trim() && /^\s{2,}/.test(lines[i]) && list.lastChild))) {
        if (isList(lines[i])) { const li = el('li'); inline(lines[i].replace(/^\s*([-*+•]|\d+[.)])\s+/, ''), li); list.append(li); }
        else { list.lastChild.append(' '); inline(lines[i].trim(), list.lastChild); }
        i++;
      }
      out.append(list);
      continue;
    }
    const p = el('p'); const parts = [];
    while (i < lines.length && lines[i].trim() && !(parts.length && isBlockStart(lines[i]))) parts.push(lines[i++]);
    parts.forEach((part, k) => { if (k) p.append(el('br')); inline(part, p); });
    out.append(p);
  }
  return out;
}

// ---------------------------------------------------------------- messages
function message(text, isUser) {
  const box = el('article', `message${isUser ? ' you' : ''}`);
  const who = el('p', 'who', isUser ? 'You' : 'Vela');
  const content = el('div', 'content');
  box.append(who, content);
  messages.append(box);
  const entry = { box, content, text, shown: isUser ? text : clean(text), said: -1, now: 0, widget: false, rich: false };
  render(entry);
  return entry;
}
function meta(entry, text) {
  let line = entry.box.querySelector('.meta');
  if (!line) { line = el('p', 'meta'); const acts = entry.box.querySelector('.actions'); if (acts) entry.box.insertBefore(line, acts); else entry.box.append(line); }
  line.textContent = text;
}
// While Vela reads a message aloud, the words already said are bright, the one being said glows, and the rest waits
// dimmed, all moved by the phone's own voice (word events from Android), so text and speech stay in step.
function render(entry) {
  if (entry.widget) return;
  const { content, shown, said, now } = entry;
  if (said < 0) {
    if (entry.rich) { content.classList.add('md'); content.replaceChildren(markdown(entry.text)); }
    else { content.textContent = shown; content.classList.remove('md'); }
    content.classList.remove('karaoke');
    return;
  }
  content.classList.remove('md');
  content.classList.add('karaoke');
  const spoken = el('span', 'said', shown.slice(0, said));
  const current = el('span', 'now', shown.slice(said, now));
  content.replaceChildren(spoken, current, document.createTextNode(shown.slice(now)));
}
function startReading(entry) {
  if (reading && reading !== entry) stopReading();
  if (entry.widget) return;
  reading = entry;
  entry.said = 0; entry.now = 0;
  render(entry);
}
function stopReading() {
  if (!reading) return;
  reading.said = -1;
  render(reading);
  reading = null;
}
function spokeWord(word) {
  pulse();
  if (!byId('talk-view').hidden && reading) talkCaption(reading, word);
  const entry = reading;
  if (!entry || !word) return;
  const at = entry.shown.indexOf(word, entry.now);
  if (at < 0 || at - entry.now > 160) return;
  entry.said = at; entry.now = at + word.length;
  render(entry);
  const glow = entry.content.querySelector('.now');
  if (glow && glow.getBoundingClientRect().bottom > chat.getBoundingClientRect().bottom - 8) glow.scrollIntoView({ block: 'end', behavior: 'smooth' });
}
function actions(entry, extra) {
  entry.box.querySelector('.actions')?.remove();
  const row = el('div', 'actions');
  const read = el('button', 'act'); read.type = 'button'; read.append(svg('play'), 'Read');
  read.addEventListener('click', () => { if (!native) return; startReading(entry); call('read', entry.shown); });
  const copy = el('button', 'act'); copy.type = 'button'; copy.append(svg('copy'), 'Copy');
  copy.addEventListener('click', () => { call('copy', clean(entry.text)); buzz(); copy.classList.add('on'); copy.lastChild.textContent = 'Copied'; });
  const share = el('button', 'act'); share.type = 'button'; share.append(svg('share'), 'Share');
  share.addEventListener('click', () => call('shareText', clean(entry.text)));
  row.append(read, copy, share);
  (extra || []).forEach((b) => row.append(b));
  entry.box.append(row);
}
function act(label, icon, onClick, strong) {
  const b = el('button', `act${strong ? ' strong' : ''}`); b.type = 'button'; b.append(svg(icon), label);
  b.addEventListener('click', (e) => { buzz(); onClick(b, e); });
  return b;
}

// ---------------------------------------------------------------- quizzes and flashcards
function parseQuiz(text) {
  const lines = text.replace(/\*\*/g, '').split('\n');
  const questions = [];
  let q = null;
  for (const raw of lines) {
    const line = raw.trim();
    let m;
    if ((m = line.match(/^(?:\d+[.)]\s*)?Q(?:uestion)?\s*\d*\s*[:.)]\s*(.+)$/i))) { q = { ask: m[1], options: [], answer: '' }; questions.push(q); }
    else if (q && (m = line.match(/^\(?([A-D])[).:]\s*(.+)$/))) q.options.push({ key: m[1].toUpperCase(), text: m[2] });
    else if (q && (m = line.match(/^(?:Correct\s+)?Answer\s*[:\-]\s*\(?([A-D])\b/i))) q.answer = m[1].toUpperCase();
  }
  const good = questions.filter((x) => x.options.length >= 2 && x.answer);
  return good.length >= 2 ? good : null;
}
function parseCards(text) {
  const lines = text.replace(/\*\*/g, '').split('\n');
  const cards = [];
  let front = null;
  for (const raw of lines) {
    const line = raw.trim().replace(/^\d+[.)]\s*/, '');
    let m;
    if ((m = line.match(/^Front\s*[:\-]\s*(.+)$/i))) front = m[1];
    else if (front && (m = line.match(/^Back\s*[:\-]\s*(.+)$/i))) { cards.push({ front, back: m[1] }); front = null; }
  }
  return cards.length >= 2 ? cards : null;
}
function quizWidget(entry, questions) {
  entry.widget = true;
  const box = el('div', 'quiz');
  const score = el('p', 'score');
  let right = 0, done = 0;
  const update = () => {
    score.textContent = done === questions.length ? `${right === questions.length ? '🎉 Perfect! ' : ''}You got ${right} of ${questions.length}` : `Score ${right} / ${done} · ${questions.length - done} left`;
    if (done === questions.length && right === questions.length) { const r = score.getBoundingClientRect(); fx.confetti(r.left + r.width / 2, r.top); }
  };
  questions.forEach((q, i) => {
    const card = el('section', 'q');
    card.style.setProperty('--i', i);
    card.append(el('h4', null, `${i + 1}. ${q.ask}`));
    q.options.forEach((o) => {
      const b = el('button', 'opt', `${o.key}) ${o.text}`);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (card.dataset.done) return;
        card.dataset.done = '1';
        done++;
        const ok = o.key === q.answer;
        if (ok) right++;
        b.classList.add(ok ? 'right' : 'wrong');
        if (!ok) card.querySelectorAll('.opt').forEach((x) => { if (x.textContent.startsWith(q.answer + ')')) x.classList.add('right'); });
        buzz();
        update();
      });
      card.append(b);
    });
    box.append(card);
  });
  update();
  box.append(score);
  entry.content.replaceChildren(box);
  entry.content.classList.add('rich');
}
function cardsWidget(entry, cards, topic) {
  entry.widget = true;
  const row = el('div', 'flash');
  const count = el('p', 'score', `${cards.length} cards · tap to flip, swipe for more`);
  cards.forEach((c, i) => {
    const card = el('button', 'flip'); card.type = 'button';
    card.style.setProperty('--i', i);
    const inner = el('span', 'inner');
    inner.append(el('span', 'face front', c.front), el('span', 'face back', c.back));
    card.append(inner, el('small', null, `${i + 1} / ${cards.length}`));
    card.addEventListener('click', () => { card.classList.toggle('flipped'); buzz(); });
    row.append(card);
  });
  entry.content.replaceChildren(row, count);
  entry.content.classList.add('rich');
  return act('Save deck', 'layers', (b) => {
    if (b.dataset.done) return;
    b.dataset.done = '1';
    const name = (topic || 'Flashcards').trim();
    call('saveDeck', name.charAt(0).toUpperCase() + name.slice(1), JSON.stringify(cards));
    b.replaceChildren(svg('check'), 'Saved');
    b.classList.remove('strong');
    b.classList.add('on');
  }, true);
}
/** After a reply is complete (and no longer being read): interactive cards, or formatted text, plus its actions. */
function enrich(entry, toolName, topic) {
  const extra = [];
  const quiz = parseQuiz(entry.text);
  if (quiz) quizWidget(entry, quiz);
  else {
    const cards = parseCards(entry.text);
    if (cards) extra.push(cardsWidget(entry, cards, topic));
    else { entry.rich = true; render(entry); }
  }
  if (toolName === 'homework') extra.push(act('Show full solution', 'pen', () => sendText('Show me the full step-by-step solution.'), true));
  if (toolName === 'quiz' && quiz) extra.push(act('New quiz', 'refresh', () => sendText('Give me 5 new, harder questions in the same format.')));
  actions(entry, extra);
}

// A question whose reply failed: say so under it, with Retry when it can be asked again as text.
function notAnswered(entry, retry, id) {
  meta(entry, '⚠ Not answered');
  if (!retry || entry.box.querySelector('.retry')) return;
  const again = el('button', 'retry'); again.type = 'button';
  again.append(svg('refresh'), 'Retry');
  again.addEventListener('click', () => {
    if (!native || waiting) return;
    entry.box.remove();
    buzz();
    native.send(JSON.stringify({ text: retry, display: retry, retryOf: id || 0 }));
  });
  entry.box.append(again);
}
function showPhotoReader() {
  openSettings('models-box');
}
document.querySelectorAll('code.cmd').forEach((c) => c.addEventListener('click', () => { call('copy', c.textContent.trim()); buzz(); }));

// ---------------------------------------------------------------- state on screen
function pet(mode) {
  byId('app').dataset.pet = mode;
  if (mode === 'idle' && reading && !waiting) stopReading();
}
function notice(text = '') {
  const status = byId('status');
  status.textContent = text;
  status.hidden = !text;
  if (text) { clearTimeout(notice.timer); notice.timer = setTimeout(() => { if (status.textContent === text && !waiting) status.hidden = true; }, 9000); }
}
function formError(text = '') {
  const error = byId('form-error');
  error.textContent = text;
  error.hidden = !text;
}
function scrollToEnd() { chat.scrollTop = chat.scrollHeight; }
function setWaiting(value) {
  waiting = value;
  byId('send').hidden = value;
  byId('stop').hidden = !value;
  byId('stop').disabled = false;
}
function daysUntil(ms) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const d = new Date(ms); d.setHours(0, 0, 0, 0);
  return Math.round((d - start) / 86400000);
}
function whenText(days) { return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`; }

function renderState() {
  document.documentElement.dataset.theme = settings.theme || 'peach';
  const web = settings.platform === 'web' || !!(native && native.isWeb);
  document.documentElement.classList.toggle('web', web);
  // On the web the "Offline AI" tile opens the Gemini settings instead.
  const offlineTile = document.querySelector('[data-goto="models-box"], [data-goto="online-box"]');
  if (offlineTile) { offlineTile.dataset.goto = web ? 'online-box' : 'models-box'; offlineTile.querySelector('b').textContent = web ? 'Gemini AI' : 'Offline AI'; }
  const configured = settings.configured;
  const badge = byId('badge');
  badge.dataset.kind = !configured ? 'none' : settings.activeOffline ? 'offline' : 'online';
  const short = (settings.active || '').replace(/^Gemini · /, '').replace(/^Offline · /, '').replace(/^PC · /, '');
  byId('badge-text').textContent = !configured ? (settings.downloading ? 'Downloading AI…' : 'Set up AI')
    : `${settings.activeOffline ? 'Offline' : settings.provider === 'ollama' ? 'PC' : 'Online'} · ${short}${settings.mode === 'auto' ? ' · Auto' : ''}`;
  byId('voice').setAttribute('aria-pressed', String(!!settings.speak));
  byId('welcome').hidden = !!messages.firstElementChild;
  const name = (settings.name || '').trim();
  const h = new Date().getHours();
  byId('hello').textContent = `${h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}${name ? `, ${name}` : ''}`;
  byId('welcome-note').textContent = configured
    ? (settings.activeOffline ? 'Running right here on your phone, no internet needed.' : 'Type, snap a photo, add a document, or just talk.')
    : settings.downloading ? 'Your offline AI is downloading. I’ll be ready soon!' : 'Set up an AI to start chatting.';
  byId('connect').hidden = configured || settings.downloading;
  byId('cards').hidden = false;
  const builtin = settings.offlineEngine !== 'ollama';
  document.querySelectorAll('#engine-pick button').forEach((b) => b.setAttribute('aria-checked', String((b.dataset.engine === 'builtin') === builtin)));
  byId('engine-builtin').hidden = !builtin;
  byId('engine-ollama').hidden = builtin;
  byId('engine-status').textContent = settings.engineModel
    ? `✅ ${settings.engineModel} · ${settings.engineGb} GB${settings.engineVision ? ' · photos ✓' : ''}`
    : 'No model yet. Download one above, or import a file.';
  document.querySelectorAll('#threads button').forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.threads) === (settings.threads ?? 6))));
  document.querySelectorAll('#persona button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.persona === settings.persona)));
  document.querySelectorAll('#lang button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.lang === settings.lang)));
  document.querySelectorAll('#themes button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.theme === settings.theme)));
  byId('persona-hint').textContent = PERSONA_HINT[settings.persona] || '';
  byId('speak-on').checked = !!settings.speak;
  byId('wifi-only').checked = settings.wifiOnly !== false;
  byId('about-version').textContent = `Version ${settings.version || ''}`;
  byId('update-pass').placeholder = settings.hasPass ? 'Saved on this phone' : 'github_pat_…';
  byId('phone-note').textContent = settings.ramGb ? `· your phone: ${Math.round(settings.ramGb)} GB` : '';
  if (document.activeElement !== byId('your-name')) byId('your-name').value = settings.name || '';
  const remind = settings.remindAt ?? -1;
  byId('remind-on').checked = remind >= 0;
  byId('remind-time-row').hidden = remind < 0;
  if (remind >= 0 && document.activeElement !== byId('remind-time')) byId('remind-time').value = `${String(Math.floor(remind / 60)).padStart(2, '0')}:${String(remind % 60).padStart(2, '0')}`;
  renderQuick();
  renderGlance();
  fx.retint();
}
const PERSONA_HINT = {
  balanced: 'Clear, friendly answers.',
  tutor: 'Step by step, checks you understand, hints before answers.',
  friend: 'Warm, casual and encouraging, with a bit of fun.',
  short: 'One or two sentences, straight to the point.',
};
function renderGlance() {
  const box = byId('glance');
  box.replaceChildren();
  if (study.due > 0) {
    const b = el('button'); b.type = 'button'; b.append(svg('layers'), `${study.due} card${study.due === 1 ? '' : 's'} to review`);
    b.addEventListener('click', () => openPage('decks-page'));
    box.append(b);
  }
  const next = (study.exams || [])[0];
  if (next) {
    const d = daysUntil(next.at);
    const b = el('button'); b.type = 'button'; b.append(svg('calendar'), `${next.title} ${whenText(d)}`);
    b.addEventListener('click', () => openPage('planner-page'));
    box.append(b);
  }
  byId('hub-dot').hidden = !(study.due > 0);
  byId('hub-due').textContent = study.due > 0 ? `${study.due} due` : '';
  byId('hub-exam').textContent = next ? whenText(daysUntil(next.at)) : '';
}

// ---------------------------------------------------------------- quick switch (tap the badge)
const MODE_HINT = {
  auto: 'Online when you have internet, offline on your phone when you don’t.',
  online: 'Always uses the online AI. Needs internet (or your PC for Ollama).',
  offline: 'Always uses the AI on this phone. No internet needed.',
};
function chipList(box, names, current, onPick, emptyText) {
  box.replaceChildren();
  const all = [...new Set([current, ...names].filter(Boolean))];
  if (!all.length) { box.append(el('p', 'hint', emptyText || 'Nothing set yet. Open Settings to add one.')); return; }
  for (const name of all) {
    const b = el('button', `chip${name === current ? ' on' : ''}`, name);
    b.type = 'button';
    b.addEventListener('click', () => onPick(name));
    box.append(b);
  }
}
function renderQuick() {
  document.querySelectorAll('#quick-mode button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === settings.mode)));
  byId('quick-hint').textContent = MODE_HINT[settings.mode] || '';
  const gemini = settings.provider === 'gemini';
  chipList(byId('quick-online'), (gemini ? lists.gemini : lists.pc) || [], gemini ? (settings.hasKey ? settings.geminiModel : '') : settings.ollamaModel,
    (name) => quickSave(gemini ? { geminiModel: name } : { ollamaModel: name }));
  const box = byId('quick-offline');
  box.replaceChildren();
  const ready = models.filter((m) => m.state === 'ready');
  if (!ready.length) box.append(el('p', 'hint', settings.downloading ? 'Downloading… it shows up here when ready.' : 'No offline model yet. Tap Manage to download one.'));
  ready.forEach((m) => {
    const b = el('button', `chip${m.active ? ' on' : ''}`, m.name); b.type = 'button';
    b.addEventListener('click', () => { if (!m.active) call('useModel', m.id); hideSheet(); });
    box.append(b);
  });
}
let quickSaving = false;
function quickSave(change) {
  if (!native) return;
  quickSaving = true;
  buzz();
  native.save(JSON.stringify(Object.assign({
    mode: settings.mode, provider: settings.provider, geminiModel: settings.geminiModel, key: '', removeKey: false,
    server: settings.server, ollamaModel: settings.ollamaModel, offlineServer: settings.offlineServer, offlineModel: settings.offlineModel,
  }, change)));
}

// ---------------------------------------------------------------- sheets
let openSheet = null;
function showSheet(id) {
  hideSheet();
  openSheet = byId(id);
  openSheet.hidden = false;
  byId('scrim').hidden = false;
  requestAnimationFrame(() => { openSheet.classList.add('open'); byId('scrim').classList.add('open'); });
}
function hideSheet() {
  if (!openSheet) return;
  const s = openSheet;
  openSheet = null;
  s.classList.remove('open');
  byId('scrim').classList.remove('open');
  setTimeout(() => { if (openSheet !== s) { s.hidden = true; if (!openSheet && byId('drawer').hidden) byId('scrim').hidden = true; } }, 220);
}
byId('scrim').addEventListener('click', () => { hideSheet(); closeDrawer(); });
byId('badge').addEventListener('click', () => { renderQuick(); showSheet('quick'); });
document.querySelectorAll('#quick-mode button').forEach((b) => b.addEventListener('click', () => quickSave({ mode: b.dataset.mode })));
document.querySelectorAll('[data-quick-load]').forEach((b) => b.addEventListener('click', () => loadModels(settings.provider === 'gemini' ? 'gemini' : 'pc', b)));
byId('quick-models').addEventListener('click', () => { hideSheet(); openSettings('models-box'); });
byId('plus').addEventListener('click', () => showSheet('add-sheet'));
document.querySelectorAll('[data-photo]').forEach((b) => b.addEventListener('click', () => { hideSheet(); call('photo', b.dataset.photo); }));
document.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => { hideSheet(); call('pickFile'); }));
byId('drop-photo').addEventListener('click', () => call('dropPhoto'));
byId('drop-doc').addEventListener('click', () => { call('dropDoc'); buzz(); });

// ---------------------------------------------------------------- full pages
const pages = [];
function openPage(id, focus) {
  hideSheet();
  closeDrawer();
  const page = byId(id);
  if (pages[pages.length - 1] === id) return;
  pages.forEach((p) => { byId(p).hidden = true; });
  if (!pages.includes(id)) pages.push(id);
  page.hidden = false;
  page.scrollTop = 0;
  byId('app').hidden = true;
  if (id === 'decks-page') { renderDecks(); call('study'); }
  if (id === 'planner-page') { renderExams(); call('study'); }
  if (id === 'settings-page') call('catalog');
  if (focus) setTimeout(() => {
    const target = byId(focus);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    target.classList.add('glow');
    setTimeout(() => target.classList.remove('glow'), 3500);
  }, 260);
  else page.querySelector('h2')?.focus({ preventScroll: true });
}
function closePage() {
  const id = pages.pop();
  if (!id) return false;
  byId(id).hidden = true;
  if (id === 'settings-page') { byId('key').value = ''; formError(); }
  const prev = pages[pages.length - 1];
  if (prev) byId(prev).hidden = false;
  else { byId('app').hidden = false; scrollToEnd(); }
  return true;
}
function closeAllPages() { while (pages.length) closePage(); }
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { closePage(); buzz(); }));
byId('hub').addEventListener('click', () => { openPage('hub-page'); buzz(); });
byId('all-tools').addEventListener('click', () => openPage('hub-page'));
document.querySelectorAll('#hub-page [data-tool]').forEach((b) => b.addEventListener('click', () => { closeAllPages(); pickTool(b.dataset.tool); }));
document.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => openPage(b.dataset.page)));
document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => openSettings(b.dataset.goto)));
document.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
  const a = b.dataset.act;
  if (a === 'settings') { openSettings(); return; }
  if (a === 'share-app') { call('shareApp'); return; }
  closeAllPages();
  if (a === 'camera') call('photo', 'camera');
  else if (a === 'gallery') call('photo', 'gallery');
  else if (a === 'file') call('pickFile');
  else if (a === 'talk') startTalk();
  else if (a === 'new') call('newChat');
}));

// ---------------------------------------------------------------- settings
function setRadio(name, value) { const r = connection.querySelector(`[name="${name}"][value="${value}"]`); if (r) r.checked = true; }
function radio(name) { return connection.querySelector(`[name="${name}"]:checked`).value; }
function renderForm() {
  const gemini = radio('provider') === 'gemini';
  byId('gemini-fields').hidden = !gemini;
  byId('pc-fields').hidden = gemini;
  byId('mode-hint').textContent = MODE_HINT[radio('mode')];
  byId('key').placeholder = settings.hasKey ? 'Saved on this phone' : 'Paste your Gemini API key';
  byId('remove-row').hidden = !settings.hasKey;
  formError();
}
function fillModels(which) {
  const box = byId({ gemini: 'gemini-models', pc: 'pc-models', phone: 'phone-models' }[which]);
  const input = byId({ gemini: 'gemini-model', pc: 'pc-model', phone: 'offline-model' }[which]);
  if (!(lists[which] || []).length) { box.replaceChildren(); return; }
  chipList(box, lists[which] || [], '', (name) => { input.value = name; fillModels(which); buzz(); });
  box.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.textContent === input.value));
}
function openSettings(focus) {
  connection.reset();
  setRadio('mode', settings.mode);
  setRadio('provider', settings.provider);
  byId('gemini-model').value = settings.geminiModel;
  byId('pc-server').value = settings.server;
  byId('pc-model').value = settings.ollamaModel;
  byId('offline-model').value = settings.offlineModel;
  byId('offline-server').value = settings.offlineServer;
  clearButton.textContent = 'Clear history';
  confirmingClear = false;
  ['gemini', 'pc', 'phone'].forEach(fillModels);
  renderForm();
  renderModels();
  if (pages.includes('settings-page')) { while (pages[pages.length - 1] !== 'settings-page') closePage(); }
  openPage('settings-page', focus);
}
function loadModels(which, button) {
  if (!native) return;
  if (button) { button.dataset.label = button.dataset.label || button.textContent; button.textContent = 'Loading…'; button.disabled = true; }
  const onPage = !byId('settings-page').hidden;
  const server = which === 'pc' ? (onPage ? byId('pc-server').value : settings.server) : which === 'phone' ? (onPage ? byId('offline-server').value || 'http://127.0.0.1:11434' : settings.offlineServer) : '';
  native.models(JSON.stringify({ which, server, key: onPage ? byId('key').value : '' }));
}
byId('settings').addEventListener('click', () => openSettings());
byId('connect').addEventListener('click', () => openSettings('models-box'));
connection.querySelectorAll('[name="provider"], [name="mode"]').forEach((r) => r.addEventListener('change', renderForm));
['gemini-model', 'pc-model', 'offline-model'].forEach((id) => byId(id).addEventListener('input', () => fillModels({ 'gemini-model': 'gemini', 'pc-model': 'pc', 'offline-model': 'phone' }[id])));
document.querySelectorAll('[data-load]').forEach((b) => b.addEventListener('click', () => loadModels(b.dataset.load, b)));
connection.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!native) { formError('Open the installed Android app to save settings.'); return; }
  byId('save').disabled = true;
  formError();
  native.save(JSON.stringify({
    mode: radio('mode'), provider: radio('provider'), geminiModel: byId('gemini-model').value, key: byId('key').value,
    removeKey: byId('remove-key').checked, server: byId('pc-server').value, ollamaModel: byId('pc-model').value,
    offlineModel: byId('offline-model').value, offlineServer: byId('offline-server').value,
  }));
});
clearButton.addEventListener('click', () => {
  if (waiting) { notice('Wait until the current reply finishes.'); return; }
  if (!confirmingClear) { confirmingClear = true; clearButton.textContent = 'Tap again to clear'; buzz(); return; }
  clearButton.disabled = true;
  call('clear');
});
// You & Vela: saved as soon as you change them.
const profile = (change) => { call('profile', JSON.stringify(change)); buzz(); };
byId('your-name').addEventListener('change', (e) => profile({ name: e.target.value.trim() }));
document.querySelectorAll('#persona button').forEach((b) => b.addEventListener('click', () => { settings.persona = b.dataset.persona; renderState(); profile({ persona: b.dataset.persona }); }));
document.querySelectorAll('#lang button').forEach((b) => b.addEventListener('click', () => { settings.lang = b.dataset.lang; renderState(); profile({ lang: b.dataset.lang }); }));
document.querySelectorAll('#themes button').forEach((b) => b.addEventListener('click', (e) => {
  settings.theme = b.dataset.theme; renderState(); profile({ theme: b.dataset.theme });
  const r = b.getBoundingClientRect(); fx.burst(r.left + r.width / 2, r.top + r.height / 2);
}));
byId('speak-on').addEventListener('change', (e) => call('voice', e.target.checked));
byId('wifi-only').addEventListener('change', (e) => { settings.wifiOnly = e.target.checked; });
byId('share-app').addEventListener('click', () => call('shareApp'));
byId('share-file').addEventListener('click', () => call('shareAppFile'));
byId('check-update').addEventListener('click', () => { call('checkUpdate'); notice('Checking for updates…'); });
byId('save-pass').addEventListener('click', () => { call('savePass', byId('update-pass').value); byId('update-pass').value = ''; buzz(); });
document.querySelectorAll('#threads button').forEach((b) => b.addEventListener('click', () => { call('threads', Number(b.dataset.threads)); buzz(); }));
document.querySelectorAll('#engine-pick button').forEach((b) => b.addEventListener('click', () => { call('offlineEngine', b.dataset.engine); buzz(); }));
byId('import-model').addEventListener('click', () => call('importModel', false));
byId('import-vision').addEventListener('click', () => call('importModel', true));

// ---------------------------------------------------------------- offline models
function modelStatus(m) {
  const pct = m.total ? Math.floor((m.got / m.total) * 100) : 0;
  if (m.state === 'downloading') return `${gb(m.got || 0)} of ${gb(m.total || m.size)} · ${pct}%`;
  if (m.state === 'paused') return `Waiting for Wi‑Fi · ${pct}%`;
  if (m.state === 'queued') return `Starting… ${pct ? pct + '%' : ''}`;
  if (m.state === 'verifying') return 'Checking the download…';
  return '';
}
function modelCard(m, pickable) {
  const card = el('div', `model${m.active && !pickable ? ' active' : ''}${pickable ? ' pick' : ''}`);
  const top = el('div', 'model-top');
  top.append(el('b', null, m.name));
  if (m.tag) top.append(el('span', 'pill', m.tag));
  if (m.recommended) top.append(el('span', 'pill rec', 'Best for your phone'));
  card.append(top);
  if (m.blurb) card.append(el('p', null, m.blurb));
  card.append(el('span', 'model-meta', `${gb(m.size)}${m.photos ? ' · reads photos' : ''}`));
  const busy = ['downloading', 'paused', 'queued', 'verifying'].includes(m.state);
  if (busy) {
    const track = el('span', 'bar-track loading'); const fill = el('i'); fill.style.width = `${m.total ? Math.max(2, (m.got / m.total) * 100) : 2}%`; track.append(fill);
    card.append(track);
  }
  if (pickable) {
    if (busy) card.append(el('span', 'model-meta', modelStatus(m)));
    if (m.state === 'ready') card.append(el('span', 'in-use', '✓ Already on this phone'));
    return card;
  }
  const row = el('div', 'model-row');
  if (m.state === 'error') row.append(el('span', 'hint grow', m.why || 'The download didn’t finish.'));
  if (busy) {
    row.append(el('span', 'hint grow', modelStatus(m)));
    const cancel = el('button', 'button quiet', 'Cancel'); cancel.type = 'button';
    cancel.addEventListener('click', () => call('cancelDownload', m.id));
    row.append(cancel);
  } else if (m.state === 'ready') {
    if (m.active) { const u = el('span', 'in-use grow'); u.append(svg('check'), 'In use'); row.append(u); }
    else { const use = el('button', 'button accent', 'Use'); use.type = 'button'; use.addEventListener('click', () => call('useModel', m.id)); row.append(use); row.append(el('span', 'grow')); }
    const del = el('button', 'button quiet'); del.type = 'button'; del.append(svg('trash'), 'Delete');
    del.addEventListener('click', () => {
      if (!del.dataset.sure) { del.dataset.sure = '1'; del.replaceChildren(svg('trash'), 'Tap again'); del.classList.add('danger-btn'); buzz(); return; }
      call('deleteModel', m.id);
    });
    row.append(del);
  } else {
    if (m.state !== 'error') row.append(el('span', 'grow'));
    const dl = el('button', 'button accent'); dl.type = 'button'; dl.append(svg('download'), m.state === 'error' ? 'Try again' : 'Download');
    dl.addEventListener('click', () => { call('downloadModel', m.id, byId('wifi-only').checked); dl.disabled = true; buzz(); });
    row.append(dl);
  }
  card.append(row);
  return card;
}
function renderModels() {
  const box = byId('model-list');
  box.replaceChildren();
  if (settings.engineKind === 'none') { box.append(el('p', 'hint', 'This phone’s processor is too old for offline AI. Use Online with a Gemini key instead.')); }
  else if (!models.length) box.append(el('p', 'hint', 'Loading the list…'));
  models.forEach((m) => box.append(modelCard(m)));
  // Banner on the chat screen while something downloads.
  const busy = models.find((m) => ['downloading', 'paused', 'queued', 'verifying'].includes(m.state));
  byId('dl-bar').hidden = !busy;
  if (busy) {
    byId('dl-title').textContent = `Downloading ${busy.name}`;
    byId('dl-fill').style.width = `${busy.total ? Math.max(2, (busy.got / busy.total) * 100) : 2}%`;
    byId('dl-note').textContent = modelStatus(busy) + (busy.state === 'downloading' ? ' · keeps going in the background' : '');
  }
  if (!byId('onboard').hidden) renderObModels();
  renderQuick();
}
byId('dl-bar').addEventListener('click', () => openSettings('models-box'));

// ---------------------------------------------------------------- decks and review
function renderDecks() {
  const box = byId('deck-list');
  box.replaceChildren();
  const decks = study.decks || [];
  byId('decks-sub').textContent = study.due ? `${study.due} card${study.due === 1 ? '' : 's'} ready to review` : 'Flashcards that come back when you’re about to forget';
  if (!decks.length) {
    const e = el('div', 'empty');
    const ic = el('span', 'tile-icon t5'); ic.append(svg('layers'));
    e.append(ic, el('b', null, 'No decks yet'), el('span', null, 'Make flashcards with the Flashcards tool, then tap “Save deck”.'));
    box.append(e);
    return;
  }
  decks.forEach((d, i) => {
    const row = el('div', 'list-row'); row.style.setProperty('--n', i);
    const c = el('div', `count${d.due ? '' : ''}`); c.append(el('b', null, String(d.due)), el('small', null, 'due'));
    const text = el('div'); text.append(el('b', null, d.title));
    const sub = el('small'); sub.append(`${d.count} cards`);
    text.append(sub);
    const go = el('button', 'button accent small-btn', d.due ? 'Review' : 'Practice'); go.type = 'button';
    go.addEventListener('click', () => startReview(d));
    const more = el('button', 'icon small'); more.type = 'button'; more.setAttribute('aria-label', `Delete ${d.title}`); more.append(svg('trash'));
    more.addEventListener('click', () => {
      if (!more.dataset.sure) { more.dataset.sure = '1'; more.classList.add('danger-btn'); notice('Tap the bin again to delete this deck.'); buzz(); return; }
      call('deleteDeck', d.id);
    });
    row.append(c, text, go, more);
    box.append(row);
  });
}
let reviewState = null;
function startReview(deck) {
  reviewState = { deck, cards: null, i: 0, total: 0, again: new Set() };
  byId('review-title').textContent = deck.title;
  byId('review-count').textContent = 'Loading…';
  byId('review').hidden = false;
  byId('review-done').hidden = true;
  byId('review-card').hidden = true;
  byId('grades').hidden = true;
  call('review', deck.id);
}
function showCard() {
  const s = reviewState;
  if (!s || !s.cards) return;
  const done = s.i >= s.cards.length;
  byId('review-card').hidden = done;
  byId('review-hint').hidden = done;
  byId('grades').hidden = true;
  byId('review-done').hidden = !done;
  byId('review-fill').style.width = `${Math.min(100, (s.i / Math.max(1, s.cards.length)) * 100)}%`;
  byId('review-count').textContent = done ? 'All done' : `Card ${s.i + 1} of ${s.cards.length}`;
  if (done) { const r = byId('review-done').getBoundingClientRect(); fx.confetti(r.left + r.width / 2, r.top + 40); call('study'); return; }
  const card = s.cards[s.i];
  const face = byId('review-card');
  face.classList.remove('flipped');
  byId('review-front').textContent = card.front;
  byId('review-back').textContent = card.back;
  byId('review-hint').textContent = 'Tap the card to see the answer';
}
byId('review-card').addEventListener('click', () => {
  const face = byId('review-card');
  face.classList.toggle('flipped');
  buzz();
  if (face.classList.contains('flipped')) { byId('grades').hidden = false; byId('review-hint').textContent = 'How well did you know it?'; }
});
document.querySelectorAll('#grades button').forEach((b) => b.addEventListener('click', () => {
  const s = reviewState;
  if (!s) return;
  const card = s.cards[s.i];
  const g = Number(b.dataset.grade);
  call('grade', card.id, g);
  if (g === 0 && !s.again.has(card.id)) { s.again.add(card.id); s.cards.push(card); }
  s.i++;
  buzz();
  showCard();
}));
const endReview = () => { byId('review').hidden = true; reviewState = null; call('study'); };
byId('review-close').addEventListener('click', endReview);
byId('review-finish').addEventListener('click', endReview);
byId('new-deck').addEventListener('click', () => { closeAllPages(); setTool('cards'); });

// ---------------------------------------------------------------- planner
function renderExams() {
  const box = byId('exam-list');
  box.replaceChildren();
  const exams = study.exams || [];
  if (!exams.length) {
    const e = el('div', 'empty');
    const ic = el('span', 'tile-icon t3'); ic.append(svg('calendar'));
    e.append(ic, el('b', null, 'No exams yet'), el('span', null, 'Add one below and Vela counts down the days with you.'));
    box.append(e);
    return;
  }
  exams.forEach((x, i) => {
    const d = daysUntil(x.at);
    const row = el('div', 'list-row'); row.style.setProperty('--n', i);
    const c = el('div', `count${d <= 3 ? ' soon' : ''}`); c.append(el('b', null, d <= 0 ? '!' : String(d)), el('small', null, d <= 0 ? 'today' : d === 1 ? 'day' : 'days'));
    const text = el('div'); text.append(el('b', null, x.title), el('small', null, new Date(x.at).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })));
    const quiz = el('button', 'button quiet small-btn', 'Quiz'); quiz.type = 'button';
    quiz.addEventListener('click', () => { closeAllPages(); setTool('quiz'); draft.value = x.title; draft.focus(); });
    const del = el('button', 'icon small'); del.type = 'button'; del.setAttribute('aria-label', `Delete ${x.title}`); del.append(svg('trash'));
    del.addEventListener('click', () => {
      if (!del.dataset.sure) { del.dataset.sure = '1'; del.classList.add('danger-btn'); notice('Tap the bin again to delete this exam.'); buzz(); return; }
      call('deleteExam', x.id);
    });
    row.append(c, text, quiz, del);
    box.append(row);
  });
}
byId('exam-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const title = byId('exam-title').value.trim(), date = byId('exam-date').value;
  if (!title || !date) { notice('Give the exam a name and a date.'); return; }
  const [y, m, d] = date.split('-').map(Number);
  call('addExam', title, new Date(y, m - 1, d, 9, 0).getTime());
  byId('exam-title').value = '';
  byId('exam-date').value = '';
  buzz();
});
const reminderMinutes = () => { const [h, m] = (byId('remind-time').value || '19:00').split(':').map(Number); return h * 60 + m; };
byId('remind-on').addEventListener('change', (e) => { call('reminder', e.target.checked ? reminderMinutes() : -1); byId('remind-time-row').hidden = !e.target.checked; });
byId('remind-time').addEventListener('change', () => { if (byId('remind-on').checked) call('reminder', reminderMinutes()); });

// ---------------------------------------------------------------- first-time setup
let obStep = 0, obChosen = null;
function showOnboard() {
  byId('onboard').hidden = false;
  call('catalog');
  goStep(0);
}
function goStep(n) {
  obStep = n;
  document.querySelectorAll('.ob-step').forEach((s) => { s.hidden = Number(s.dataset.step) !== n; });
  document.querySelectorAll('.ob-dots i').forEach((d, i) => d.classList.toggle('on', i === n));
  if (n === 2) renderObModels();
  if (n === 3) {
    const name = (settings.name || '').trim();
    byId('ob-done-title').textContent = name ? `You’re all set, ${name}!` : 'You’re all set!';
    const dl = models.find((m) => ['downloading', 'paused', 'queued', 'verifying'].includes(m.state));
    byId('ob-done-text').textContent = dl ? `${dl.name} is downloading${dl.state === 'paused' ? ' (waiting for Wi‑Fi)' : ''}. It keeps going even if you leave Vela, and I’ll tell you when it’s ready.`
      : settings.configured ? 'Everything’s ready. Ask me anything!' : 'You can set up an AI any time in Settings.';
  }
}
function renderObModels() {
  const box = byId('ob-models');
  box.replaceChildren();
  const web = settings.engineKind === 'web', none = settings.engineKind === 'none' || web;
  byId('ob-phone').textContent = web ? 'On the web I think with Google’s Gemini. Get a free key at aistudio.google.com → Get API key, then paste it here.'
    : none ? 'This phone is too old for offline AI, but online works great with a free Gemini key.'
    : `Your phone has ${Math.round(settings.ramGb || 0)} GB of memory. I download my brain once, then I work anywhere, even with no internet.`;
  byId('ob-online').hidden = web;
  document.querySelector('[data-step="2"] h2').textContent = web ? 'Connect my brain' : 'Pick my offline brain';
  byId('ob-download').hidden = none;
  byId('ob-models').hidden = none;
  document.querySelector('.ob-wifi').hidden = none;
  const list = models.filter((m) => !m.custom);
  if (!obChosen) obChosen = (list.find((m) => m.recommended) || list[0] || {}).id;
  list.forEach((m) => {
    const card = modelCard(m, true);
    card.classList.toggle('chosen', m.id === obChosen);
    card.addEventListener('click', () => { obChosen = m.id; renderObModels(); buzz(); });
    box.append(card);
  });
  if (none) byId('ob-key-box').hidden = false;
  if (web) byId('ob-key-save').textContent = 'Connect Gemini';
}
document.querySelectorAll('[data-ob-next]').forEach((b) => b.addEventListener('click', () => {
  if (obStep === 1) { const n = byId('ob-name').value.trim(); if (n) { settings.name = n; profile({ name: n }); } }
  goStep(Math.min(3, obStep + 1));
  buzz();
}));
byId('ob-download').addEventListener('click', () => {
  if (!obChosen) return;
  const m = models.find((x) => x.id === obChosen);
  if (m && m.state !== 'ready') call('downloadModel', obChosen, byId('ob-wifi').checked);
  else if (m) call('useModel', m.id);
  goStep(3);
});
byId('ob-online').addEventListener('click', () => { byId('ob-key-box').hidden = !byId('ob-key-box').hidden; if (!byId('ob-key-box').hidden) byId('ob-key').focus(); });
let obSaving = false;
byId('ob-key-save').addEventListener('click', () => {
  const key = byId('ob-key').value.trim();
  if (!key) { notice('Paste your Gemini key first.'); return; }
  obSaving = true;
  native && native.save(JSON.stringify({ mode: 'auto', provider: 'gemini', geminiModel: settings.geminiModel, key, removeKey: false,
    server: settings.server, ollamaModel: settings.ollamaModel, offlineServer: settings.offlineServer, offlineModel: settings.offlineModel }));
});
byId('ob-finish').addEventListener('click', (e) => {
  profile({ onboarded: true });
  settings.onboarded = true;
  byId('onboard').hidden = true;
  fx.confetti(window.innerWidth / 2, window.innerHeight * 0.4);
  renderState();
});

// ---------------------------------------------------------------- composing
byId('voice').addEventListener('click', () => { call('voice', !settings.speak); buzz(); });
byId('mic').addEventListener('click', () => call('dictate'));
byId('talk').addEventListener('click', startTalk);
byId('stop').addEventListener('click', () => { byId('stop').disabled = true; notice('Stopping…'); call('stop'); });
byId('tool-chip').addEventListener('click', () => setTool(null));
document.querySelectorAll('.dock [data-tool], #cards [data-tool]').forEach((b) => b.addEventListener('click', () => pickTool(b.dataset.tool)));
draft.addEventListener('input', () => { draft.style.height = 'auto'; draft.style.height = Math.min(140, draft.scrollHeight) + 'px'; });
function sendText(text) {
  if (waiting || !native) return;
  setWaiting(true);
  sentTool = null;
  native.send(JSON.stringify({ text, display: text }));
}
composer.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = draft.value.trim();
  if (waiting) return;
  if (!text && !hasPhoto && !(tool && doc)) { if (tool) notice('Type something, add a photo, or add a document first.'); return; }
  if (!settings.configured) { if (settings.downloading) notice('Your offline AI is still downloading. Almost there!'); else openSettings('models-box'); return; }
  if (!native) { notice('Open the installed Android app to chat.'); return; }
  const t = tool ? TOOLS[tool] : null;
  const subject = text || (hasPhoto ? 'the photo' : doc ? `the shared document “${doc.name}”` : '');
  const payload = t
    ? { text: t.ask() + subject, display: text ? `${toolLabel(tool)}: ${text}` : `${toolLabel(tool)}${doc && !hasPhoto ? `: ${doc.name}` : ''}` }
    : { text, display: text };
  sentTool = tool ? { name: tool, topic: text || (doc ? doc.name.replace(/\.[a-z]+$/i, '') : '') } : null;
  setWaiting(true);
  buzz();
  fx.sendFlash();
  native.send(JSON.stringify(payload));
});
draft.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && window.matchMedia('(pointer: fine)').matches) { event.preventDefault(); composer.requestSubmit(); }
});

function showTyping(route) {
  if (typing) return;
  typing = message('', false);
  typing.box.classList.add('typing');
  typing.content.replaceChildren(...[0, 1, 2].map(() => el('i')));
  meta(typing, route || '');
  scrollToEnd();
}
function dropTyping() { clearInterval(photoWait.timer); if (typing) { typing.box.remove(); typing = null; } }
function photoWait(ms) {
  if (!typing) return;
  const box = el('div', 'photo-wait');
  const label = el('span'); const bar = el('b'); const fill = el('i');
  bar.append(fill); box.append(label, bar);
  typing.box.insertBefore(box, typing.box.querySelector('.meta'));
  const start = Date.now();
  const tick = () => {
    const left = Math.max(0, Math.round((ms - (Date.now() - start)) / 1000));
    label.textContent = left > 0 ? `📷 Reading your photo… about ${left}s left` : '📷 Almost there…';
    fill.style.width = `${Math.min(96, ((Date.now() - start) / ms) * 100)}%`;
  };
  tick();
  clearInterval(photoWait.timer);
  photoWait.timer = setInterval(tick, 1000);
}
function renderDoc() {
  byId('doc').hidden = !doc;
  if (!doc) return;
  byId('doc').classList.remove('loading');
  byId('doc-name').textContent = doc.name;
  const bits = [doc.kind, doc.pages ? `${doc.pages} page${doc.pages === 1 ? '' : 's'}` : ''].filter(Boolean);
  byId('doc-note').textContent = `${bits.join(' · ')}${bits.length ? ' · ' : ''}${doc.clipped && settings.activeOffline ? 'long: offline AI reads the first part' : 'Vela uses it in this chat'}`;
}

// ---------------------------------------------------------------- hands-free talk
function startTalk() {
  if (!native) return;
  if (!settings.configured) { openSettings('models-box'); return; }
  hideSheet();
  byId('talk-view').hidden = false;
  requestAnimationFrame(() => byId('talk-view').classList.add('open'));
  setTalk('starting');
  buzz();
  native.talk(true);
}
function setTalk(state) {
  const view = byId('talk-view');
  view.dataset.state = state;
  byId('talk-state').textContent = { starting: 'Starting…', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking' }[state] || '';
  if (state === 'off') { view.classList.remove('open'); setTimeout(() => { if (view.dataset.state === 'off') view.hidden = true; }, 260); }
  if (state === 'listening') byId('talk-caption').textContent = '';
}
function talkCaption(entry, word) {
  const before = entry.shown.slice(0, entry.now + word.length);
  const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'), before.lastIndexOf('? '), before.lastIndexOf('! ')) + 1;
  byId('talk-caption').textContent = before.slice(start).trim();
}
byId('talk-end').addEventListener('click', () => { call('talk', false); setTalk('off'); });

// ---------------------------------------------------------------- updates
byId('update-go').addEventListener('click', () => { if (!native) return; byId('update-go').disabled = true; byId('update-go').textContent = 'Starting…'; buzz(); native.update(); });
byId('update-later').addEventListener('click', () => { byId('update-bar').hidden = true; });

// ---------------------------------------------------------------- chats (the ☰ panel)
function dayGroup(ms) {
  const day = 86400000, start = new Date(); start.setHours(0, 0, 0, 0);
  const t = start.getTime();
  if (ms >= t) return 'Today';
  if (ms >= t - day) return 'Yesterday';
  if (ms >= t - 7 * day) return 'Previous 7 days';
  if (ms >= t - 30 * day) return 'Previous 30 days';
  return 'Older';
}
function when(ms) {
  const d = new Date(ms), today = new Date();
  return d.toDateString() === today.toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function renderChats() {
  const box = byId('chat-list');
  const q = byId('chat-search').value.trim().toLowerCase();
  const shown = chatList.filter((c) => !q || c.title.toLowerCase().includes(q) || (c.preview || '').toLowerCase().includes(q));
  box.replaceChildren();
  if (!shown.length) { box.append(el('p', 'hint empty-chats', q ? 'No chats match that.' : 'Your chats will show up here.')); return; }
  let group = '';
  shown.forEach((c, i) => {
    const g = dayGroup(c.updated);
    if (g !== group) { group = g; box.append(el('p', 'chat-group', g)); }
    const row = el('div', `chat-row${c.id === chatId ? ' on' : ''}`);
    row.style.setProperty('--i', Math.min(i, 12));
    const open = el('button', 'chat-open'); open.type = 'button';
    open.append(el('span', 'chat-title', c.title), el('small', null, `${when(c.updated)}${c.preview ? ' · ' + c.preview : ''}`));
    open.addEventListener('click', () => { if (c.id !== chatId) call('openChat', c.id); else closeDrawer(); buzz(); });
    const more = el('button', 'chat-more'); more.type = 'button'; more.setAttribute('aria-label', `Options for ${c.title}`); more.append(svg('more'));
    more.addEventListener('click', () => chatActions(row, c));
    row.append(open, more);
    box.append(row);
  });
}
function chatActions(row, c) {
  const open = row.nextElementSibling && row.nextElementSibling.classList.contains('chat-actions');
  document.querySelectorAll('.chat-actions').forEach((x) => x.remove());
  if (open) return;
  const bar = el('div', 'chat-actions');
  const rename = el('button', null, '✏️ Rename'); rename.type = 'button';
  const del = el('button', 'danger', '🗑 Delete'); del.type = 'button';
  rename.addEventListener('click', () => {
    bar.replaceChildren();
    const input = el('input', 'chat-rename'); input.value = c.title; input.maxLength = 60;
    const save = el('button', null, 'Save'); save.type = 'button';
    const go = () => { const name = input.value.trim(); if (name) call('renameChat', c.id, name); bar.remove(); };
    save.addEventListener('click', go);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    bar.append(input, save);
    input.focus(); input.select();
  });
  del.addEventListener('click', () => {
    if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Tap again to delete'; buzz(); return; }
    call('deleteChat', c.id);
    bar.remove();
  });
  bar.append(rename, del);
  row.after(bar);
}
function openDrawer() {
  hideSheet();
  call('chats');
  byId('chat-search').value = '';
  renderChats();
  const d = byId('drawer');
  d.hidden = false;
  byId('scrim').hidden = false;
  requestAnimationFrame(() => { d.classList.add('open'); byId('scrim').classList.add('open'); });
  buzz();
}
function closeDrawer() {
  const d = byId('drawer');
  if (d.hidden) return;
  d.classList.remove('open');
  byId('scrim').classList.remove('open');
  setTimeout(() => { d.hidden = true; if (!openSheet) byId('scrim').hidden = true; }, 240);
}
function showTurns(turns) {
  stopReading();
  reply = null;
  asked = null;
  dropTyping();
  messages.textContent = '';
  (turns || []).forEach((turn) => {
    const q = message(turn.prompt, true);
    if (turn.answer) {
      const a = message(turn.answer, false);
      const m = /^(Homework|Quiz me|Flashcards):\s*(.*)$/.exec(turn.prompt);
      enrich(a, m ? { Homework: 'homework', 'Quiz me': 'quiz', Flashcards: 'cards' }[m[1]] : null, m ? m[2] : '');
    } else if (!waiting) notAnswered(q, turn.prompt.startsWith('📷') ? '' : turn.prompt, turn.id);
  });
  renderState();
  scrollToEnd();
}
byId('menu').addEventListener('click', openDrawer);
byId('drawer-close').addEventListener('click', closeDrawer);
byId('new-chat').addEventListener('click', () => { call('newChat'); buzz(); });
byId('chat-search').addEventListener('input', renderChats);
byId('share-chat').addEventListener('click', () => call('shareChat'));

// ---------------------------------------------------------------- back button
window.velaBack = () => {
  if (!byId('onboard').hidden) { if (obStep > 0) { goStep(obStep - 1); return true; } return false; }
  if (!byId('review').hidden) { endReview(); return true; }
  if (!byId('drawer').hidden) { closeDrawer(); return true; }
  if (!byId('talk-view').hidden) { call('talk', false); setTalk('off'); return true; }
  if (openSheet) { hideSheet(); return true; }
  if (closePage()) return true;
  if (tool) { setTool(null); return true; }
  return false;
};

// ---------------------------------------------------------------- events from the phone
window.velaReceive = (event) => {
  if (event.settings) { settings = Object.assign({}, settings, event.settings); window.__velaVersion = settings.version || ''; renderState(); }
  if (event.models) { models = event.models; renderModels(); }
  if (event.study) { study = event.study; renderGlance(); if (!byId('decks-page').hidden) renderDecks(); if (!byId('planner-page').hidden) renderExams(); }
  if (event.doc !== undefined && event.type !== 'notice') { doc = event.doc && event.doc.name ? event.doc : null; renderDoc(); }
  switch (event.type) {
    case 'init':
      chatId = event.chat ?? -1;
      chatList = event.chats || [];
      showTurns(event.turns);
      if (!settings.onboarded) showOnboard();
      break;
    case 'chats':
      chatList = event.chats || [];
      if (event.chat != null) chatId = event.chat;
      renderChats();
      break;
    case 'opened':
      chatId = event.chat;
      chatList = event.chats || chatList;
      showTurns(event.turns);
      renderChats();
      closeDrawer();
      closeAllPages();
      if (tool) setTool(null);
      break;
    case 'catalog':
      break;
    case 'study':
      break;
    case 'review':
      if (!reviewState) break;
      reviewState.cards = event.cards || [];
      reviewState.i = 0;
      showCard();
      break;
    case 'doc':
      if (event.loading) { byId('doc').hidden = false; byId('doc').classList.add('loading'); byId('doc-name').textContent = 'Reading the file…'; byId('doc-note').textContent = ''; break; }
      if (event.fresh && doc) {
        notice(`Added “${doc.name}”. Ask anything about it, or try Summarize, Quiz me or Flashcards.`);
        byId('tools').querySelectorAll('.tool').forEach((t, i) => { t.style.animation = 'none'; void t.offsetWidth; t.style.animation = `pop .5s ${i * 0.06}s`; });
        buzz();
      }
      break;
    case 'shared':
      closeAllPages();
      draft.value = event.text || '';
      draft.dispatchEvent(new Event('input'));
      draft.focus();
      notice('Shared to Vela. Add a question or pick a tool, then send.');
      break;
    case 'open':
      if (event.what === 'study') openPage('decks-page');
      break;
    case 'saved':
      byId('save').disabled = false;
      if (obSaving) { obSaving = false; byId('ob-key').value = ''; goStep(3); break; }
      if (quickSaving) { quickSaving = false; notice(`Now answering with ${settings.active || 'your AI'}.`); break; }
      closePage();
      notice('Settings saved.');
      break;
    case 'formError':
      byId('save').disabled = false;
      if (obSaving) { obSaving = false; notice(event.text); break; }
      if (quickSaving) { quickSaving = false; hideSheet(); notice(event.text); break; }
      formError(event.text);
      break;
    case 'models': {
      document.querySelectorAll('[data-load], [data-quick-load]').forEach((b) => { if (b.dataset.label) { b.textContent = b.dataset.label; b.disabled = false; } });
      if (event.error) { if (byId('settings-page').hidden) notice(event.error); else formError(event.error); break; }
      lists[event.which] = event.list || [];
      keepLists();
      if (!lists[event.which].length) { const why = event.which === 'phone' ? 'No models in Ollama on this phone.' : 'No models found.'; if (byId('settings-page').hidden) notice(why); else formError(why); }
      if (!byId('settings-page').hidden) fillModels(event.which);
      renderQuick();
      break;
    }
    case 'accepted':
      if (draft.value.trim() && event.text.includes(draft.value.trim())) draft.value = '';
      draft.style.height = 'auto';
      if (tool) setTool(null);
      stopReading();
      asked = message(event.text, true);
      replyTool = sentTool;
      sentTool = null;
      reply = null;
      lastFirst = null;
      renderState();
      showTyping(event.offline ? `📴 ${event.route}` : `🌐 ${event.route}`);
      if (event.photoMs > 0) photoWait(event.photoMs);
      pet('thinking');
      notice();
      break;
    case 'first':
      lastFirst = { ms: event.ms, route: event.route, offline: event.offline };
      break;
    case 'fallback':
      notice(event.text);
      if (typing) meta(typing, `📴 ${event.route}`);
      break;
    case 'delta': {
      const follow = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 90;
      if (!reply) {
        dropTyping();
        reply = message('', false);
        reply.box.classList.add('arriving');
        pet('idle');
        if (settings.speak || !byId('talk-view').hidden) startReading(reply);
      }
      reply.text += event.text;
      reply.shown = clean(reply.text);
      render(reply);
      if (follow) scrollToEnd();
      break;
    }
    case 'complete': {
      dropTyping();
      asked = null;
      if (!reply) reply = message(event.text, false);
      else { reply.text = event.text; reply.shown = clean(event.text); render(reply); }
      const first = lastFirst ? `⚡ ${(lastFirst.ms / 1000).toFixed(1)}s` : '';
      const speed = event.tps > 0 ? `${event.tps} tok/s` : '';
      meta(reply, [first, speed, `${event.offline ? '📴' : '🌐'} ${event.route}`].filter(Boolean).join(' · '));
      const done = reply, t = replyTool;
      if (reading === done) {
        const wait = setInterval(() => { if (reading !== done) { clearInterval(wait); enrich(done, t && t.name, t && t.topic); } }, 400);
      } else enrich(done, t && t.name, t && t.topic);
      reply = null;
      setWaiting(false);
      scrollToEnd();
      break;
    }
    case 'failed':
      dropTyping();
      if (reply && !reply.text.trim()) reply.box.remove();
      reply = null;
      setWaiting(false);
      if (asked) notAnswered(asked, event.retry, event.id);
      else if (!draft.value && event.draft) draft.value = event.draft;
      asked = null;
      notice(event.text);
      pet('idle');
      break;
    case 'needVision':
      setWaiting(false);
      notice(event.text);
      showPhotoReader();
      break;
    case 'rejected':
      setWaiting(false);
      if (event.connect) openSettings('models-box');
      notice(event.text);
      break;
    case 'dictation':
      draft.value = [draft.value.trim(), event.text].filter(Boolean).join(' ').slice(0, 8000);
      notice('Voice captured. Send it when you’re ready.');
      break;
    case 'pet': pet(event.mode); break;
    case 'word': spokeWord(event.word); break;
    case 'photo':
      if (event.loading) { byId('attach').hidden = false; byId('attach').classList.add('loading'); byId('attach-note').textContent = 'Preparing photo…'; break; }
      hasPhoto = !!event.thumb;
      byId('attach').hidden = !hasPhoto;
      byId('attach').classList.remove('loading');
      if (hasPhoto) { byId('thumb').src = event.thumb; byId('attach-note').textContent = 'Photo ready. Ask about it, or just send.'; buzz(); }
      break;
    case 'talk':
      if (event.state === 'off') setTalk('off'); else if (!byId('talk-view').hidden) setTalk(event.state);
      break;
    case 'heard':
      byId('talk-caption').textContent = event.text;
      if (event.final) pulse();
      break;
    case 'level':
      micLevel = event.value;
      if (event.value > 0.55) pulse(0.6);
      break;
    case 'update':
      if (window.VelaAccount && VelaAccount.offerUpdate) VelaAccount.offerUpdate(event.version, () => native && native.update());
      byId('update-title').textContent = `Vela ${event.version} is ready`;
      byId('update-note').textContent = (event.notes || '').split('\n').map((l) => l.replace(/^[-*#\s]+/, '').trim()).find(Boolean) || 'New features and fixes';
      byId('update-go').disabled = false;
      byId('update-go').textContent = 'Update';
      byId('update-bar').hidden = false;
      break;
    case 'updateProgress':
      byId('update-bar').hidden = false;
      byId('update-go').disabled = true;
      byId('update-go').textContent = event.ready ? 'Installing…' : `${event.percent}%`;
      if (event.ready) setTimeout(() => { byId('update-go').disabled = false; byId('update-go').textContent = 'Update'; }, 4000);
      break;
    case 'updateError':
      byId('update-go').disabled = false;
      byId('update-go').textContent = 'Try again';
      notice(event.text);
      break;
    case 'importProgress': {
      const bar = byId('import-bar');
      bar.hidden = event.percent < 0 || event.percent >= 100;
      byId('import-fill').style.width = `${Math.max(0, event.percent)}%`;
      if (event.percent >= 0 && event.percent < 100) byId('engine-status').textContent = `Copying ${event.vision ? 'photo reader' : 'model'} into Vela… ${event.percent}%`;
      break;
    }
    case 'engine':
      if (event.state === 'starting' && waiting && typing) meta(typing, '⚡ Waking up the offline AI…');
      break;
    case 'cleared':
      if (event.chat != null) chatId = event.chat;
      chatList = event.chats || [];
      renderChats();
      reading = null;
      messages.textContent = '';
      confirmingClear = false;
      clearButton.disabled = false;
      clearButton.textContent = 'Clear history';
      renderState();
      formError();
      break;
    case 'notice':
      clearButton.disabled = false;
      notice(event.text);
      if (/is ready!/.test(event.text || '')) fx.confetti(window.innerWidth / 2, 80);
      break;
  }
};

// ---------------------------------------------------------------- effects
// The ring of light round Vela, the particles behind everything, tap ripples, confetti. All follow the theme colour
// and stop for reduced motion.
const RING = { speaking: [255, 158, 122], listening: [130, 170, 255], thinking: [176, 140, 255] };
const ripples = [];
let energy = 0, micLevel = 0;
function pulse(strength = 1) {
  energy = Math.max(energy, strength);
  ripples.push(performance.now());
  if (ripples.length > 8) ripples.shift();
}
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fx = (() => {
  let theme = [255, 159, 122];
  const layer = (cls) => { const c = document.createElement('canvas'); c.className = cls; c.setAttribute('aria-hidden', 'true'); document.body.append(c); return c; };
  const back = layer('fx-back'), front = layer('fx-front');
  const bctx = back.getContext('2d'), ctx = front.getContext('2d');
  const motes = [], bits = [];
  let w = 0, h = 0, dpr = 1;
  const size = () => { dpr = Math.min(2, window.devicePixelRatio || 1); w = innerWidth; h = innerHeight; for (const c of [back, front]) { c.width = w * dpr; c.height = h * dpr; } };
  size();
  addEventListener('resize', size);
  for (let i = 0; i < 34; i++) motes.push({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.6, s: 0.004 + Math.random() * 0.012, p: Math.random() * 6.28 });
  function retint() {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--glow').split(',').map((x) => Number(x.trim()));
    if (v.length === 3 && v.every((x) => !Number.isNaN(x))) theme = v;
  }
  function burst(x, y, n = 18, spread = 4) {
    if (still) return;
    for (let i = 0; i < n; i++) { const a = Math.random() * 6.28, v = 1 + Math.random() * spread; bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1, life: 1, r: 1.5 + Math.random() * 2, c: null, spin: 0 }); }
  }
  function confetti(x, y) {
    if (still) return;
    const colors = ['#ffc0a3', '#f59bb4', '#a9dcff', '#b4f5d2', '#dcc2ff', '#ffe08a'];
    for (let i = 0; i < 90; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4, v = 4 + Math.random() * 7;
      bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, r: 3 + Math.random() * 3, c: colors[i % colors.length], spin: Math.random() * 6.28, conf: true });
    }
    buzz();
  }
  function sendFlash() { const r = byId('send').getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2, 14, 3); }
  let busy = false;
  function draw(t) {
    const [r, g, b] = theme;
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bctx.clearRect(0, 0, w, h);
    for (const m of motes) {
      m.y -= m.s / 60; if (m.y < -0.02) { m.y = 1.02; m.x = Math.random(); }
      const tw = 0.35 + 0.35 * Math.sin(t / 900 + m.p);
      bctx.fillStyle = `rgba(${r},${g},${b},${tw * 0.38})`;
      bctx.shadowColor = `rgba(${r},${g},${b},.8)`; bctx.shadowBlur = 6;
      bctx.beginPath(); bctx.arc(m.x * w + Math.sin(t / 3000 + m.p) * 12, m.y * h, m.r, 0, 6.28); bctx.fill();
    }
    if (!bits.length && !busy) return;
    busy = bits.length > 0;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (let i = bits.length - 1; i >= 0; i--) {
      const p = bits[i];
      p.x += p.vx; p.y += p.vy; p.vy += p.conf ? 0.16 : 0.05; p.vx *= 0.99; p.life -= p.conf ? 0.008 : 0.025; p.spin += 0.2;
      if (p.life <= 0 || p.y > h + 20) { bits.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(0, p.life);
      if (p.conf) { ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.spin); ctx.fillStyle = p.c; ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); ctx.restore(); }
      else { ctx.fillStyle = `rgba(${r},${g},${b},1)`; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.28); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
  }
  // Tap ripples on buttons.
  document.addEventListener('pointerdown', (e) => {
    if (still) return;
    const host = e.target.closest('.button, .tile, .card, .tool, .big-choice, .grades button, .model.pick, .swatches button, .glance button');
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const dot = el('span', 'ripple');
    const d = Math.max(rect.width, rect.height) * 2;
    dot.style.width = dot.style.height = `${d}px`;
    dot.style.left = `${e.clientX - rect.left - d / 2}px`;
    dot.style.top = `${e.clientY - rect.top - d / 2}px`;
    host.append(dot);
    setTimeout(() => dot.remove(), 600);
  }, { passive: true });
  return { draw, burst, confetti, sendFlash, retint, theme: () => theme };
})();

const rings = ['ring', 'hero-ring', 'talk-ring', 'ob-ring'].map((id) => byId(id)).filter(Boolean).map((canvas) => ({ canvas, ctx: canvas.getContext('2d') }));
let tint = [255, 178, 145];
function drawRing({ canvas, ctx }, t, mode) {
  const size = canvas.clientWidth;
  if (!size || canvas.offsetParent === null) return;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(size * dpr)) { canvas.width = canvas.height = Math.round(size * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  const big = size > 120, c = size / 2, base = size * 0.36, [r, g, b] = tint.map(Math.round), col = (a) => `rgba(${r},${g},${b},${a})`;
  const talking = mode === 'speaking', hearing = mode === 'listening', thinking = mode === 'thinking';
  const glow = ctx.createRadialGradient(c, c, base * 0.4, c, c, base * 1.5);
  glow.addColorStop(0, col(0.16 + energy * 0.24 + micLevel * 0.2)); glow.addColorStop(1, col(0));
  ctx.fillStyle = glow; ctx.fillRect(0, 0, size, size);
  const dots = big ? 84 : 40;
  for (let i = 0; i < dots; i++) {
    const a = (i / dots) * Math.PI * 2 + t * (talking ? 0.6 : 0.25);
    const wave = talking ? (Math.sin(i * 0.9 + t * 9) * 0.5 + 0.5) * energy : hearing ? (Math.sin(i * 0.5 - t * 4) * 0.5 + 0.5) * (0.35 + micLevel) : 0;
    const rr = base * (1 + 0.03 * Math.sin(t * 2)) + wave * size * 0.07;
    ctx.fillStyle = col(0.35 + Math.min(1, wave) * 0.65);
    ctx.beginPath(); ctx.arc(c + Math.cos(a) * rr, c + Math.sin(a) * rr, big ? 1.8 : 1.1, 0, Math.PI * 2); ctx.fill();
  }
  ctx.lineWidth = big ? 1.5 : 1;
  const now = performance.now();
  for (const at of ripples) {
    const f = (now - at) / 900;
    if (f >= 1) continue;
    ctx.strokeStyle = col((1 - f) * 0.7);
    ctx.beginPath(); ctx.arc(c, c, base * (1.05 + f * 0.34), 0, Math.PI * 2); ctx.stroke();
  }
  if (hearing) for (let k = 0; k < 2; k++) {
    const f = 1 - ((t * 0.8 + k / 2) % 1);
    ctx.strokeStyle = col(f * 0.5);
    ctx.beginPath(); ctx.arc(c, c, base * (1.05 + f * 0.3), 0, Math.PI * 2); ctx.stroke();
  }
  ctx.lineWidth = big ? 2.4 : 1.6; ctx.lineCap = 'round';
  const spin = t * (thinking ? 2.6 : 0.5);
  for (const [radius, dir, span] of [[base * 1.18, 1, 1.3], [base * 1.3, -1, 0.8]]) for (let k = 0; k < 2; k++) {
    const a0 = spin * dir + k * Math.PI;
    ctx.strokeStyle = col(thinking ? 0.85 : 0.45);
    ctx.beginPath(); ctx.arc(c, c, radius, a0, a0 + span); ctx.stroke();
  }
  if (thinking) {
    const a = t * 4.2;
    ctx.fillStyle = col(0.95);
    ctx.beginPath(); ctx.arc(c + Math.cos(a) * base * 1.3, c + Math.sin(a) * base * 1.3, big ? 3.2 : 2, 0, Math.PI * 2); ctx.fill();
  }
}
function frame(ms) {
  const talkState = byId('talk-view').hidden ? null : byId('talk-view').dataset.state;
  const mode = talkState === 'listening' || talkState === 'speaking' || talkState === 'thinking' ? talkState : byId('app').dataset.pet || 'idle';
  const target = RING[mode] || fx.theme();
  tint = tint.map((v, i) => v + (target[i] - v) * 0.08);
  energy *= 0.94;
  micLevel *= 0.9;
  if (!document.hidden) {
    for (const ring of rings) drawRing(ring, still ? 0 : ms / 1000, mode);
    if (!still) fx.draw(ms);
  }
  if (!still) requestAnimationFrame(frame);
}
fx.retint();
requestAnimationFrame(frame);

// ---------------------------------------------------------------- accounts and the admin's Users page
let account = null, users = [], adminTab = 'pending';
document.addEventListener('vela-account', (e) => { account = e.detail; renderAccount(); if (account.admin) loadUsers(true); });
function renderAccount() {
  byId('account-box').hidden = !account;
  if (!account) return;
  byId('account-email').textContent = account.email;
  byId('open-admin').hidden = !account.admin;
  const waitingCount = users.filter((u) => (u.status || 'pending') === 'pending').length;
  byId('admin-waiting').textContent = waitingCount ? ` · ${waitingCount} waiting` : '';
  byId('settings').classList.toggle('has-dot', !!(account.admin && waitingCount));
}
async function loadUsers(quiet) {
  if (!window.VelaAccount || !account || !account.admin) return;
  if (!quiet) { byId('user-list').replaceChildren(el('p', 'hint center', 'Loading…')); }
  try { users = await VelaAccount.listUsers(); }
  catch (e) { if (!quiet) byId('user-list').replaceChildren(el('p', 'error', e.message)); return; }
  renderAccount();
  renderUsers();
}
function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 2 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}
function renderUsers() {
  const counts = { pending: 0, approved: 0, blocked: 0 };
  users.forEach((u) => { counts[u.status || 'pending'] = (counts[u.status || 'pending'] || 0) + 1; });
  document.querySelectorAll('#admin-tabs button').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.tab === adminTab));
    b.textContent = `${{ pending: 'Waiting', approved: 'Approved', blocked: 'Blocked' }[b.dataset.tab]} ${counts[b.dataset.tab] || 0}`;
  });
  byId('admin-sub').textContent = `${users.length} ${users.length === 1 ? 'person' : 'people'} signed up`;
  const box = byId('user-list');
  box.replaceChildren();
  const shown = users.filter((u) => (u.status || 'pending') === adminTab).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  if (!shown.length) {
    const e = el('div', 'empty');
    const ic = el('span', 'tile-icon t2'); ic.append(svg('user'));
    e.append(ic, el('b', null, adminTab === 'pending' ? 'Nobody waiting' : adminTab === 'approved' ? 'Nobody approved yet' : 'Nobody blocked'),
      el('span', null, adminTab === 'pending' ? 'When a friend signs up, they show up here for you to approve.' : ''));
    box.append(e);
    return;
  }
  shown.forEach((u, i) => {
    const row = el('div', 'list-row user-row'); row.style.setProperty('--n', i);
    const face = el('span', `tile-icon t${(u.email || 'x').charCodeAt(0) % 6 + 1} small avatar`, ((u.name || u.email || '?').trim()[0] || '?').toUpperCase());
    const text = el('div');
    text.append(el('b', null, u.name || u.email), el('small', null, u.email), el('small', null, `${u.platform || '—'} · ${u.lastSeen ? ago(u.lastSeen) : 'new'}${u.version ? ' · ' + u.version : ''}`));
    row.append(face, text);
    const mine = account && u.email === account.email;
    if (mine) row.append(el('span', 'pill', 'You'));
    else {
      const busy = (b) => { b.disabled = true; };
      const done = async (f, b) => { busy(b); try { await f(); await loadUsers(true); buzz(); } catch (e) { notice(e.message); b.disabled = false; } };
      if (u.status !== 'approved') { const ok = el('button', 'button accent small-btn', u.status === 'blocked' ? 'Unblock' : 'Approve'); ok.type = 'button'; ok.addEventListener('click', () => done(() => VelaAccount.setStatus(u.uid, 'approved'), ok)); row.append(ok); }
      if (u.status !== 'blocked') { const no = el('button', 'icon small'); no.type = 'button'; no.setAttribute('aria-label', `Block ${u.email}`); no.append(svg('x'));
        no.addEventListener('click', () => { if (!no.dataset.sure) { no.dataset.sure = '1'; no.classList.add('danger-btn'); notice(`Tap ✕ again to block ${u.name || u.email}.`); return; } done(() => VelaAccount.setStatus(u.uid, 'blocked'), no); }); row.append(no); }
      else { const rm = el('button', 'icon small'); rm.type = 'button'; rm.setAttribute('aria-label', `Remove ${u.email}`); rm.append(svg('trash'));
        rm.addEventListener('click', () => { if (!rm.dataset.sure) { rm.dataset.sure = '1'; rm.classList.add('danger-btn'); notice('Tap the bin again to remove them from the list.'); return; } done(() => VelaAccount.removeUser(u.uid), rm); }); row.append(rm); }
    }
    box.append(row);
  });
}
document.querySelectorAll('#admin-tabs button').forEach((b) => b.addEventListener('click', () => { adminTab = b.dataset.tab; renderUsers(); buzz(); }));
byId('open-admin').addEventListener('click', () => { openPage('admin-page'); loadUsers(); });
byId('admin-refresh').addEventListener('click', () => loadUsers());
byId('sign-out').addEventListener('click', (e) => {
  const b = e.currentTarget;
  if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to sign out'; buzz(); return; }
  if (window.VelaAccount) VelaAccount.signOut();
});

renderState();
window.__velaVersion = '';
if (native) {
  if (window.VelaAccount) VelaAccount.gate(() => native.ready());
  else native.ready();
}
