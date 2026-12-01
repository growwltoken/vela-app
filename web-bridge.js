'use strict';

// Vela on the web (iPhone, laptops, any browser). It stands in for the Android side of Vela (window.VelaAndroid):
// the same screens (app.js) talk to it and get the same events back. Answers come from Gemini with the visitor's own
// key; chats, decks and exams stay in this browser (IndexedDB); photos and documents are read right here.
(() => {
  document.documentElement.classList.add('web'); // before anything draws, so the sign-in screen fits the iPhone too
  const VERSION = 'web 3.1.0';
  const WEB_URL = location.origin + location.pathname.replace(/[^/]*$/, '');
  const GEMINI_DEFAULT = 'gemini-3.5-flash-lite';
  const API = 'https://generativelanguage.googleapis.com/v1beta/';
  const emit = (type, data = {}) => setTimeout(() => { if (window.velaReceive) window.velaReceive(Object.assign({ type }, data)); }, 0);
  const notice = (text) => emit('notice', { text });

  // ---------------------------------------------------------------- preferences (this browser only)
  const prefs = (() => { try { return JSON.parse(localStorage.getItem('vela-prefs') || '{}'); } catch (e) { return {}; } })();
  const keep = () => { try { localStorage.setItem('vela-prefs', JSON.stringify(prefs)); } catch (e) { /* private mode */ } };
  const settings = () => ({
    platform: 'web', mode: 'online', provider: 'gemini', geminiModel: prefs.geminiModel || GEMINI_DEFAULT, hasKey: !!prefs.key,
    speak: !!prefs.speak, configured: !!prefs.key, active: prefs.key ? `Gemini · ${prefs.geminiModel || GEMINI_DEFAULT}` : '',
    activeOffline: false, internet: navigator.onLine, version: VERSION, theme: prefs.theme || 'peach', persona: prefs.persona || 'balanced',
    lang: prefs.lang || 'auto', name: prefs.name || '', onboarded: !!prefs.onboarded || !!prefs.key, engineKind: 'web', ramGb: 0,
    downloading: false, remindAt: -1, wifiOnly: true, offlineEngine: 'builtin', threads: 6, ollamaModel: '', server: '', offlineModel: '',
    offlineServer: '', hasPass: false, onlineReady: !!prefs.key, offlineReady: false,
  });

  // ---------------------------------------------------------------- storage (IndexedDB)
  const db = new Promise((resolve, reject) => {
    const open = indexedDB.open('vela-web', 1);
    open.onupgradeneeded = () => {
      const d = open.result;
      d.createObjectStore('chats', { keyPath: 'id', autoIncrement: true });
      d.createObjectStore('turns', { keyPath: 'id', autoIncrement: true }).createIndex('chat', 'chat');
      d.createObjectStore('decks', { keyPath: 'id', autoIncrement: true });
      d.createObjectStore('cards', { keyPath: 'id', autoIncrement: true }).createIndex('deck', 'deck');
      d.createObjectStore('exams', { keyPath: 'id', autoIncrement: true });
      d.createObjectStore('docs', { keyPath: 'chat' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  async function store(name, mode = 'readonly') { return (await db).transaction(name, mode).objectStore(name); }
  const all = async (name) => req((await store(name)).getAll());
  const get = async (name, key) => req((await store(name)).get(key));
  const put = async (name, value) => req((await store(name, 'readwrite')).put(value));
  const del = async (name, key) => req((await store(name, 'readwrite')).delete(key));
  const byIndex = async (name, index, key) => req((await store(name)).index(index).getAll(key));

  const UNTITLED = 'New chat';
  const titleOf = (prompt) => { const l = prompt.replace(/^📷\s*/, '').replace(/\s+/g, ' ').trim(); return !l ? 'Photo' : l.length > 48 ? l.slice(0, 47).trim() + '…' : l; };
  async function newChat() { const now = Date.now(); return put('chats', { title: UNTITLED, created: now, updated: now }); }
  async function turnsOf(chat) { return (await byIndex('turns', 'chat', chat)).sort((a, b) => a.id - b.id); }
  async function chatList() {
    const chats = await all('chats'), turns = await all('turns');
    const out = [];
    for (const c of chats) {
      const mine = turns.filter((t) => t.chat === c.id);
      if (!mine.length) continue;
      const last = mine.filter((t) => t.answer).sort((a, b) => b.id - a.id)[0];
      const preview = last ? last.answer.replace(/\s+/g, ' ').trim() : '';
      out.push({ id: c.id, title: c.title, updated: c.updated, count: mine.length, preview: preview.length > 90 ? preview.slice(0, 90) + '…' : preview });
    }
    return out.sort((a, b) => b.updated - a.updated);
  }
  const shape = (t) => ({ id: t.id, prompt: t.prompt, answer: t.answer == null ? null : t.answer });
  async function docInfo(chat) {
    const d = chat >= 0 ? await get('docs', chat) : null;
    return d ? { name: d.name, pages: d.pages, kind: d.kind, chars: d.text.length, clipped: false } : {};
  }

  // ---------------------------------------------------------------- study (same schedule as the Android app)
  async function study() {
    const now = Date.now(), cards = await all('cards'), decks = (await all('decks')).sort((a, b) => b.created - a.created);
    const dayAgo = now - 86400000;
    return {
      decks: decks.map((d) => { const mine = cards.filter((c) => c.deck === d.id); return { id: d.id, title: d.title, created: d.created, count: mine.length, due: mine.filter((c) => c.due <= now).length }; }),
      exams: (await all('exams')).filter((x) => x.at >= dayAgo).sort((a, b) => a.at - b.at),
      due: cards.filter((c) => c.due <= now).length, remindAt: -1,
    };
  }
  async function grade(id, g) {
    const c = await get('cards', id);
    if (!c) return;
    const minute = 60000, day = 86400000;
    if (g <= 0) { c.reps = 0; c.interval = 0; c.ease = Math.max(1.3, c.ease - 0.2); c.due = Date.now() + 10 * minute; }
    else {
      if (g === 1) c.ease = Math.max(1.3, c.ease - 0.15); else if (g >= 3) c.ease += 0.15;
      c.interval = c.reps === 0 ? (g >= 3 ? 3 : 1) : c.reps === 1 ? (g === 1 ? 2 : g >= 3 ? 6 : 4) : c.interval * (g === 1 ? 1.2 : g >= 3 ? c.ease * 1.3 : c.ease);
      c.reps++;
      c.due = Date.now() + c.interval * day;
    }
    await put('cards', c);
  }

  // ---------------------------------------------------------------- how Vela talks (same words as the Android app)
  const INSTRUCTION = 'You are Vela, a friendly AI companion. Answer clearly and concisely. Only refer to information the user shares and features available in this chat.';
  function style() {
    let s = '';
    s += { tutor: ' Act as a patient tutor: explain step by step, check understanding, and for homework give a hint first, then the full solution when asked.',
      friend: ' Be warm, casual and encouraging, like a supportive friend. A little humor and emoji are welcome.',
      short: ' Keep every answer very short: one or two sentences, unless asked for more.' }[prefs.persona] || '';
    s += { en: ' Always reply in English.', tl: ' Always reply in Filipino (Tagalog).', taglish: ' Reply in natural Taglish, mixing Tagalog and English the way Filipino students talk.' }[prefs.lang] || ' Reply in the language the user writes in.';
    if ((prefs.name || '').trim()) s += ` The user's name is ${prefs.name.trim()}.`;
    return s;
  }

  // ---------------------------------------------------------------- state
  let chatId = -1, pendingImage = null, current = null, talking = false;

  async function geminiFetch(path, init = {}) {
    return fetch(API + path, Object.assign({}, init, { headers: Object.assign({ 'x-goog-api-key': prefs.key || '' }, init.headers || {}) }));
  }
  function geminiError(status, body) {
    const m = (() => { try { return JSON.parse(body).error.message || ''; } catch (e) { return ''; } })();
    if (status === 400 && /API key/i.test(m)) return 'Gemini didn’t accept the key. Copy it again from aistudio.google.com and paste it in Settings.';
    if (status === 403) return 'This Gemini key isn’t allowed to use that model. Pick another model in Settings.';
    if (status === 404) return 'That Gemini model wasn’t found. Pick another one in Settings.';
    if (status === 429) return 'Gemini’s free limit is used up for now. Wait a minute and try again.';
    if (status >= 500) return 'Gemini is busy right now. Try again in a moment.';
    return m ? `Gemini: ${m}` : `Gemini couldn’t answer (${status}).`;
  }

  async function ask(text, display, retryOf) {
    if (current) return;
    if (!prefs.key) { emit('rejected', { text: 'Add your free Gemini key first (Settings → Online AI).', connect: true }); return; }
    if (!navigator.onLine) { emit('rejected', { text: 'You’re offline. The web version of Vela needs internet.' }); return; }
    const image = pendingImage;
    if (!text && image) { text = 'What’s in this photo? Describe it briefly and help me with it.'; display = 'What’s in this photo?'; }
    if (!text) return;
    pendingImage = null;
    if (image) emit('photo', { thumb: '' });
    if (retryOf) { const t = await get('turns', retryOf); if (t && t.answer == null) await del('turns', retryOf); }
    const shown = (image ? '📷 ' : '') + (display || text);
    const chat = chatId;
    const history = (await turnsOf(chat)).filter((t) => t.answer);
    const id = await put('turns', { chat, prompt: shown, answer: null, created: Date.now() });
    const c = await get('chats', chat);
    if (c) { c.updated = Date.now(); if (c.title === UNTITLED) c.title = titleOf(shown); await put('chats', c); }
    const model = prefs.geminiModel || GEMINI_DEFAULT;
    const route = `Gemini · ${model}`;
    emit('accepted', { id, text: shown, route, offline: false, photoMs: 0 });
    // History: as much as fits in about 22,000 characters, newest first.
    let budget = 22000 - text.length, from = history.length;
    while (from > 0) { const t = history[from - 1]; const n = t.prompt.length + t.answer.length; if (budget - n < 0) break; budget -= n; from--; }
    const contents = [];
    history.slice(from).forEach((t) => { contents.push({ role: 'user', parts: [{ text: t.prompt }] }); contents.push({ role: 'model', parts: [{ text: t.answer }] }); });
    const parts = [];
    if (image) parts.push({ inline_data: { mime_type: 'image/jpeg', data: image } });
    parts.push({ text });
    contents.push({ role: 'user', parts });
    const d = await get('docs', chat);
    let system = INSTRUCTION + style();
    if (d) system += `\n\nThe user shared a document named "${d.name}". Use it to answer their questions about it:\n<<<\n${d.text.slice(0, 120000)}\n>>>`;
    const abort = new AbortController();
    current = abort;
    const started = performance.now();
    let answer = '', first = false, speech = '';
    try {
      const r = await geminiFetch(`models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: 'POST', signal: abort.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents }),
      });
      if (!r.ok) throw new Error(geminiError(r.status, await r.text()));
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '', tokens = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          let item; try { item = JSON.parse(line.slice(5)); } catch (e) { continue; }
          if (item.usageMetadata && item.usageMetadata.candidatesTokenCount) tokens = item.usageMetadata.candidatesTokenCount;
          const piece = ((((item.candidates || [])[0] || {}).content || {}).parts || []).map((p) => p.text || '').join('');
          if (!piece) continue;
          if (!first) { first = true; emit('first', { ms: Math.round(performance.now() - started), route, offline: false }); }
          answer += piece;
          emit('delta', { text: piece });
          if (prefs.speak || talking) { speech += piece; speech = drainSpeech(speech, false); }
        }
      }
      if (!answer.trim()) throw new Error('Gemini sent an empty answer. Try asking another way.');
      const t = await get('turns', id); t.answer = answer; await put('turns', t);
      const secs = (performance.now() - started) / 1000;
      current = null;
      if (prefs.speak || talking) drainSpeech(speech, true);
      emit('complete', { text: answer, ms: Math.round(secs * 1000), route, offline: false, tps: tokens ? Math.round((tokens / secs) * 10) / 10 : 0 });
      emit('chats', { chats: await chatList(), chat: chatId });
      if (talking && !speaking()) listenSoon(400);
    } catch (e) {
      current = null;
      const why = abort.signal.aborted ? 'Stopped.' : e instanceof TypeError ? 'Couldn’t reach Gemini. Check your internet and try again.' : e.message;
      emit('failed', { text: why, draft: '', id, retry: image ? '' : text });
      if (talking) endTalk();
    }
  }

  // ---------------------------------------------------------------- the voice (speech synthesis, word by word)
  const synth = window.speechSynthesis;
  let utterances = 0;
  const speaking = () => utterances > 0;
  function say(text) {
    if (!synth) { notice('This browser can’t read aloud.'); return; }
    const plain = text.replace(/https?:\/\/\S+|[`*_#>|$\\]/g, '').replace(/^\s*[-•]\s+/gm, '').trim();
    if (!plain) return;
    const u = new SpeechSynthesisUtterance(plain);
    u.rate = 1.05;
    utterances++;
    u.onstart = () => { emit('pet', { mode: 'speaking' }); if (talking) emit('talk', { state: 'speaking' }); };
    u.onboundary = (e) => { if (e.name === 'word' || e.charLength) { const w = plain.slice(e.charIndex, e.charIndex + (e.charLength || (plain.slice(e.charIndex).search(/\s|$/)))); if (w) emit('word', { word: w }); } };
    const done = () => { utterances = Math.max(0, utterances - 1); if (!utterances && !current) { emit('pet', { mode: 'idle' }); if (talking) listenSoon(300); } };
    u.onend = done; u.onerror = done;
    synth.speak(u);
  }
  function drainSpeech(buf, done) {
    for (;;) {
      const m = /[.!?…]+(?=\s|$)|\n/g; let cut = 0, x;
      while ((x = m.exec(buf))) { if (x.index + x[0].length >= 24) { cut = x.index + x[0].length; break; } }
      if (!cut && buf.length >= 150) cut = buf.lastIndexOf(' ', 145);
      if (cut <= 0 && done) cut = buf.length;
      if (cut <= 0) return buf;
      say(buf.slice(0, cut));
      buf = buf.slice(cut);
      if (!buf) return '';
    }
  }
  function stopSpeech() { if (synth) synth.cancel(); utterances = 0; emit('pet', { mode: 'idle' }); }

  // ---------------------------------------------------------------- listening (dictation and hands-free talk)
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognizer = null, misses = 0, listenTimer = 0;
  function recognize(onText, onEnd) {
    if (!Recognition) { notice('This browser can’t listen. Try Safari on iPhone or Chrome.'); return null; }
    const r = new Recognition();
    r.lang = navigator.language || 'en-US';
    r.interimResults = true;
    r.continuous = false;
    let final = '';
    r.onresult = (e) => {
      let text = '';
      for (let i = 0; i < e.results.length; i++) { text += e.results[i][0].transcript; if (e.results[i].isFinal) final = text; }
      onText(text, false);
    };
    r.onerror = (e) => { if (e.error === 'not-allowed') notice('Allow the microphone for this site to talk to Vela.'); };
    r.onend = () => onEnd(final.trim());
    try { r.start(); } catch (e) { return null; }
    return r;
  }
  function listenSoon(ms) { clearTimeout(listenTimer); listenTimer = setTimeout(() => { if (talking && !current && !speaking()) listen(); }, ms); }
  function listen() {
    emit('talk', { state: 'listening' }); emit('pet', { mode: 'listening' });
    recognizer = recognize((text) => emit('heard', { text, final: false }), (text) => {
      recognizer = null;
      if (!talking) return;
      if (!text) { if (++misses >= 3) endTalk('I didn’t hear anything, so talk mode ended.'); else listenSoon(250); return; }
      misses = 0;
      emit('heard', { text, final: true });
      if (/^(stop|stop talking|end|exit|goodbye|bye|bye vela|that's all|thats all)[.!]*$/i.test(text)) { endTalk(); return; }
      emit('talk', { state: 'thinking' });
      ask(text, text);
    });
    if (!recognizer) endTalk();
  }
  function endTalk(note) { talking = false; clearTimeout(listenTimer); if (recognizer) try { recognizer.abort(); } catch (e) { /* done */ } emit('talk', { state: 'off' }); emit('pet', { mode: 'idle' }); if (note) notice(note); }

  // ---------------------------------------------------------------- picking photos and files
  function pick(accept, capture, onFile) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    if (capture) input.setAttribute('capture', 'environment');
    input.style.position = 'fixed'; input.style.left = '-9999px';
    document.body.append(input);
    input.addEventListener('change', () => { const f = input.files && input.files[0]; input.remove(); if (f) onFile(f); });
    input.click();
  }
  async function loadPhoto(file) {
    emit('photo', { loading: true });
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
      const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      pendingImage = canvas.toDataURL('image/jpeg', 0.82).split(',')[1];
      const t = document.createElement('canvas'); const ts = 240 / Math.max(canvas.width, canvas.height);
      t.width = Math.round(canvas.width * ts); t.height = Math.round(canvas.height * ts);
      t.getContext('2d').drawImage(canvas, 0, 0, t.width, t.height);
      emit('photo', { thumb: t.toDataURL('image/jpeg', 0.7) });
    } catch (e) { pendingImage = null; emit('photo', { thumb: '' }); notice('Vela couldn’t open that photo. Try another one.'); }
  }
  async function attachDoc(file) {
    emit('doc', { loading: true });
    const chat = chatId;
    try {
      if (file.size > 40 * 1024 * 1024) throw new Error('That file is too big (over 40 MB).');
      const r = await window.VelaDocs.read(new Uint8Array(await file.arrayBuffer()), file.name, file.type);
      await put('docs', { chat, name: file.name, text: r.text, pages: r.pages, kind: r.kind });
      emit('doc', { doc: await docInfo(chat), fresh: true });
    } catch (e) { emit('doc', { doc: await docInfo(chat) }); notice(e.message || 'Vela couldn’t read that file.'); }
  }

  async function shareText(text, url) {
    try { if (navigator.share) { await navigator.share(url ? { title: 'Vela', text, url } : { text }); return; } } catch (e) { if (e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url ? `${text}\n${url}` : text); notice('Copied. Paste it anywhere to share.'); } catch (e) { notice('Couldn’t share from this browser.'); }
  }

  // ---------------------------------------------------------------- the bridge the screens call
  const opened = async (id) => emit('opened', { chat: id, turns: (await turnsOf(id)).map(shape), chats: await chatList(), doc: await docInfo(id) });
  window.VelaAndroid = {
    isWeb: true,
    async ready() {
      chatId = Number(prefs.chat || -1);
      if (chatId < 0 || !(await get('chats', chatId))) {
        const list = await chatList();
        chatId = list.length ? list[0].id : await newChat();
        prefs.chat = chatId; keep();
      }
      emit('init', { settings: settings(), turns: (await turnsOf(chatId)).map(shape), chat: chatId, chats: await chatList(), doc: await docInfo(chatId), models: [], study: await study() });
    },
    async save(value) {
      const f = JSON.parse(value);
      if (f.removeKey) delete prefs.key;
      const key = (f.key || '').replace(/[\s"'`]/g, '');
      if (key) {
        if (!/^[A-Za-z0-9_.-]{12,256}$/.test(key)) { emit('formError', { text: 'That doesn’t look like a Gemini API key. Copy it again from aistudio.google.com.' }); return; }
        const r = await fetch(API + 'models?pageSize=1', { headers: { 'x-goog-api-key': key } }).catch(() => null);
        if (r && (r.status === 400 || r.status === 403)) { emit('formError', { text: 'Gemini didn’t accept that key. Copy it again from aistudio.google.com → Get API key.' }); return; }
        prefs.key = key;
      }
      if (f.geminiModel && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(f.geminiModel.trim())) prefs.geminiModel = f.geminiModel.trim();
      if (!prefs.key) { emit('formError', { text: 'Add your Gemini API key: it’s free at aistudio.google.com → Get API key.' }); return; }
      keep();
      emit('saved', { settings: settings() });
    },
    send(value) { let p; try { p = JSON.parse(value); } catch (e) { p = { text: value }; } ask((p.text || '').trim(), (p.display || p.text || '').trim(), p.retryOf); },
    stop() { if (current) current.abort(); stopSpeech(); },
    dictate() {
      stopSpeech();
      emit('pet', { mode: 'listening' });
      const r = recognize(() => {}, (text) => { emit('pet', { mode: 'idle' }); if (text) emit('dictation', { text }); });
      if (!r) emit('pet', { mode: 'idle' });
    },
    voice(on) { prefs.speak = !!on; keep(); if (!on) stopSpeech(); emit('settings', { settings: settings() }); },
    read(text) { stopSpeech(); say(text); },
    talk(on) { if (on) { if (!prefs.key) { emit('rejected', { text: 'Add your free Gemini key first.', connect: true }); emit('talk', { state: 'off' }); return; } talking = true; misses = 0; stopSpeech(); listen(); } else endTalk(); },
    async clear() {
      for (const name of ['chats', 'turns', 'docs']) await req((await store(name, 'readwrite')).clear());
      chatId = await newChat(); prefs.chat = chatId; keep();
      emit('cleared', { chat: chatId, chats: [] });
    },
    async chats() { emit('chats', { chats: await chatList(), chat: chatId }); },
    async openChat(id) { if (current) { notice('Wait for this reply to finish first.'); return; } stopSpeech(); chatId = id; prefs.chat = id; keep(); opened(id); },
    async newChat() {
      if (current) { notice('Wait for this reply to finish first.'); return; }
      stopSpeech();
      if (chatId < 0 || !(await get('chats', chatId)) || (await turnsOf(chatId)).length) chatId = await newChat();
      prefs.chat = chatId; keep(); opened(chatId);
    },
    async renameChat(id, title) { const c = await get('chats', id); if (c && title.trim()) { c.title = title.trim().slice(0, 60); await put('chats', c); } emit('chats', { chats: await chatList(), chat: chatId }); },
    async deleteChat(id) {
      for (const t of await turnsOf(id)) await del('turns', t.id);
      await del('chats', id); await del('docs', id);
      if (id === chatId) { const list = await chatList(); chatId = list.length ? list[0].id : await newChat(); prefs.chat = chatId; keep(); opened(chatId); }
      else emit('chats', { chats: await chatList(), chat: chatId });
    },
    async models(value) {
      const q = JSON.parse(value);
      const key = (q.key || '').replace(/[\s"'`]/g, '') || prefs.key;
      if (!key) { emit('models', { which: q.which, error: 'Add your Gemini API key first.' }); return; }
      try {
        const r = await fetch(API + 'models?pageSize=200', { headers: { 'x-goog-api-key': key } });
        if (!r.ok) throw new Error(geminiError(r.status, await r.text()));
        const list = ((await r.json()).models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name))
          .map((m) => m.name.replace(/^models\//, '')).sort();
        emit('models', { which: q.which, list });
      } catch (e) { emit('models', { which: q.which, error: e instanceof TypeError ? 'No internet connection.' : e.message }); }
    },
    photo(source) { pick('image/*', source === 'camera', loadPhoto); },
    dropPhoto() { pendingImage = null; emit('photo', { thumb: '' }); },
    pickFile() { pick('.pdf,.docx,.pptx,.txt,.md,.csv,application/pdf,text/*,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation', false, attachDoc); },
    async dropDoc() { await del('docs', chatId); emit('doc', { doc: {} }); },
    copy(text) { navigator.clipboard.writeText(text).then(() => notice('Copied.'), () => notice('Couldn’t copy in this browser.')); },
    haptic() { try { navigator.vibrate && navigator.vibrate(8); } catch (e) { /* none */ } },
    shareApp() { shareText('Here’s Vela, my AI study buddy 📚✨\niPhone or laptop: open the link, then Share → Add to Home Screen.\nAndroid app: https://github.com/growwltoken/vela-app/releases/latest/download/Vela.apk', WEB_URL); },
    shareAppFile() { this.shareApp(); },
    async shareChat() {
      const c = await get('chats', chatId); const turns = await turnsOf(chatId);
      const text = [c ? c.title : 'Vela chat', ...turns.map((t) => `You: ${t.prompt}${t.answer ? `\n\nVela: ${t.answer}` : ''}`)].join('\n\n');
      shareText(turns.length ? text + '\n\n— shared from Vela' : 'Nothing in this chat yet.');
    },
    shareText(text) { shareText(text); },
    profile(value) {
      const p = JSON.parse(value);
      if ('name' in p) prefs.name = String(p.name || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 40);
      if (/^(balanced|tutor|friend|short)$/.test(p.persona || '')) prefs.persona = p.persona;
      if (/^(auto|en|tl|taglish)$/.test(p.lang || '')) prefs.lang = p.lang;
      if (/^(peach|ocean|mint|grape|rose)$/.test(p.theme || '')) prefs.theme = p.theme;
      if ('onboarded' in p) prefs.onboarded = !!p.onboarded;
      if ('speak' in p) prefs.speak = !!p.speak;
      keep();
      emit('settings', { settings: settings() });
    },
    async study() { emit('study', { study: await study() }); },
    async saveDeck(title, cards) {
      const deck = await put('decks', { title: (title || 'Flashcards').slice(0, 60), created: Date.now() });
      for (const c of JSON.parse(cards)) await put('cards', { deck, front: c.front, back: c.back, due: Date.now(), interval: 0, ease: 2.5, reps: 0 });
      emit('study', { study: await study() });
      notice(`Saved “${title}” to your decks. Review it in Tools → My decks.`);
    },
    async review(deck) {
      const now = Date.now(); const cards = (await byIndex('cards', 'deck', deck)).sort((a, b) => a.due - b.due);
      const due = cards.filter((c) => c.due <= now);
      emit('review', { deck, cards: (due.length ? due : cards).slice(0, 60).map((c) => ({ id: c.id, front: c.front, back: c.back })) });
    },
    grade(card, g) { grade(card, g); },
    async deleteDeck(deck) { for (const c of await byIndex('cards', 'deck', deck)) await del('cards', c.id); await del('decks', deck); emit('study', { study: await study() }); },
    async addExam(title, at) { if (!String(title).trim() || !at) { notice('Give the exam a name and a date.'); return; } await put('exams', { title: String(title).trim().slice(0, 60), at }); emit('study', { study: await study() }); },
    async deleteExam(id) { await del('exams', id); emit('study', { study: await study() }); },
    reminder() { notice('Study reminders work in the Android app. On the web, check your Planner.'); },
    catalog() { emit('catalog', { models: [], settings: settings() }); },
    checkUpdate() { notice('The web version updates itself whenever you open it.'); },
    savePass() {}, threads() {}, offlineEngine() {}, importModel() {}, removeModel() {}, update() {},
    downloadModel() { notice('Offline AI needs the Android app.'); }, cancelDownload() {}, useModel() {}, deleteModel() {},
  };
  addEventListener('online', () => emit('settings', { settings: settings() }));
  addEventListener('offline', () => emit('settings', { settings: settings() }));
  // The app shell is kept for opening without internet (the answers themselves still need it).
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
