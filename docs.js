'use strict';

// Text from the files you give Vela on the web: text and Markdown, Word (.docx), PowerPoint (.pptx) and PDF, read in the
// browser (the same reader as the Android app's DocText.java). Uses the browser's own decompression.
window.VelaDocs = (() => {
  const MAX_CHARS = 400000;
  const latin1 = (b) => new TextDecoder('latin1').decode(b);
  const clip = (s) => { s = s.replace(/[ \t\v\f]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); return s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) : s; };
  const startsWith = (b, head) => [...head].every((c, i) => b[i] === c.charCodeAt(0));

  async function inflate(data, format) {
    try {
      const out = new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream(format)));
      return new Uint8Array(await out.arrayBuffer());
    } catch (e) {
      // A stream with junk after its end: read what decompresses, chunk by chunk.
      try {
        const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream(format)).getReader();
        const parts = []; let n = 0;
        for (;;) { let r; try { r = await reader.read(); } catch (x) { break; } if (r.done) break; parts.push(r.value); n += r.value.length; }
        if (!n) return null;
        const all = new Uint8Array(n); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; }
        return all;
      } catch (x) { return null; }
    }
  }

  // ---------------------------------------------------------------- Office files (zip + XML)
  async function unzip(bytes, wanted) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error('That file looks damaged.');
    const count = dv.getUint16(end + 10, true);
    let p = dv.getUint32(end + 16, true);
    const out = {};
    for (let k = 0; k < count && p + 46 <= bytes.length; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (!wanted.test(name)) continue;
      const lName = dv.getUint16(local + 26, true), lExtra = dv.getUint16(local + 28, true);
      const data = bytes.subarray(local + 30 + lName + lExtra, local + 30 + lName + lExtra + size);
      out[name] = method === 0 ? data : await inflate(data, 'deflate-raw');
    }
    return out;
  }
  function xmlText(xml, textTag, paraTag) {
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), 'application/xml');
    let out = '';
    const walk = (node) => {
      for (const n of node.childNodes) {
        if (n.nodeType !== 1) continue;
        const tag = n.tagName;
        if (tag === textTag) out += n.textContent;
        else if (tag === 'w:tab' || tag === 'a:tab') out += '\t';
        else if (tag === 'w:br' || tag === 'w:cr' || tag === 'a:br') out += '\n';
        else walk(n);
        if (tag === paraTag) out += '\n';
        else if (tag === 'w:tc') out += '\t';
      }
    };
    walk(doc);
    return out;
  }
  async function docx(bytes) {
    const parts = await unzip(bytes, /^word\/document\.xml$/);
    if (!parts['word/document.xml']) throw new Error('That Word file looks damaged.');
    return xmlText(parts['word/document.xml'], 'w:t', 'w:p');
  }
  async function pptx(bytes) {
    const parts = await unzip(bytes, /^ppt\/slides\/slide\d+\.xml$/);
    const slides = Object.keys(parts).map((k) => [Number(/slide(\d+)\.xml/.exec(k)[1]), parts[k]]).sort((a, b) => a[0] - b[0]);
    if (!slides.length) throw new Error('That PowerPoint file has no slides Vela can read.');
    return slides.map(([n, x]) => `Slide ${n}:\n${xmlText(x, 'a:t', 'a:p').trim()}`);
  }

  // ---------------------------------------------------------------- PDF
  function parseCMap(s) {
    const c = { map: new Map(), bytes: 1 };
    const space = /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(s);
    if (space) c.bytes = Math.max(1, space[1].length / 2);
    const hexText = (h) => { let o = ''; for (let i = 0; i + 4 <= h.length; i += 4) o += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); if (h.length === 2) o += String.fromCharCode(parseInt(h, 16)); return o; };
    for (const block of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) c.map.set(parseInt(m[1], 16), hexText(m[2]));
    for (const block of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]*)>|\[([^\]]*)\])/g)) {
        const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
        if (hi < lo || hi - lo > 65535) continue;
        if (m[3] != null) {
          if (!m[3]) continue;
          const base = parseInt(m[3].slice(-4), 16), prefix = m[3].length > 4 ? hexText(m[3].slice(0, -4)) : '';
          for (let k = lo; k <= hi; k++) c.map.set(k, prefix + String.fromCodePoint(Math.min(base + (k - lo), 0x10ffff)));
        } else { let k = lo; for (const it of m[4].matchAll(/<([0-9A-Fa-f]*)>/g)) { if (k > hi) break; c.map.set(k++, hexText(it[1])); } }
      }
    }
    if (c.bytes === 1) for (const k of c.map.keys()) if (k > 0xff) { c.bytes = 2; break; }
    return c;
  }
  const decodeWith = (c, b) => { let o = ''; for (let i = 0; i + c.bytes <= b.length; i += c.bytes) { let code = 0; for (let k = 0; k < c.bytes; k++) code = (code << 8) | b[i + k]; const t = c.map.get(code); if (t != null) o += t; } return o; };
  const WIN = { 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x85: '…', 0x80: '€' };
  function showText(b, font, cmaps) {
    if (font) return decodeWith(font, b);
    if (cmaps.size === 1 && b.length % 2 === 0) { const only = [...cmaps.values()][0]; if (only.bytes === 2) return decodeWith(only, b); }
    let o = '';
    for (const c of b) { if (c >= 32 && c !== 127) o += WIN[c] || String.fromCharCode(c); else if (c === 9) o += ' '; }
    return o;
  }
  function content(data, fonts, cmaps) {
    let out = '', font = null, lineY = 0, size = 10, lastY = null, forceBreak = false;
    const ops = [];
    const num = (k, fb) => { const v = Number(ops[ops.length - k]); return Number.isFinite(v) ? v : fb; };
    let i = 0; const n = data.length;
    while (i < n) {
      const ch = data[i];
      if (ch === 37) { while (i < n && data[i] !== 10 && data[i] !== 13) i++; continue; }
      if (ch <= 32) { i++; continue; }
      if (ch === 40) { // ( literal )
        const s = []; let depth = 1; i++;
        while (i < n && depth > 0) {
          const c = data[i];
          if (c === 92 && i + 1 < n) {
            const e = data[++i];
            if (e === 110) s.push(10); else if (e === 114) s.push(13); else if (e === 116) s.push(9);
            else if (e === 98 || e === 102) { /* skip */ }
            else if (e >= 48 && e <= 55) { let v = e - 48, k = 0; while (k < 2 && i + 1 < n && data[i + 1] >= 48 && data[i + 1] <= 55) { v = v * 8 + (data[++i] - 48); k++; } s.push(v & 255); }
            else if (e === 13 || e === 10) { if (e === 13 && data[i + 1] === 10) i++; }
            else s.push(e);
            i++; continue;
          }
          if (c === 40) depth++;
          else if (c === 41 && --depth === 0) { i++; break; }
          s.push(c); i++;
        }
        ops.push(Uint8Array.from(s)); continue;
      }
      if (ch === 60 && data[i + 1] === 60) { i += 2; ops.push('<<'); continue; }
      if (ch === 62 && data[i + 1] === 62) { i += 2; continue; }
      if (ch === 60) {
        let h = ''; i++;
        while (i < n && data[i] !== 62) { const c = String.fromCharCode(data[i]); if (/[0-9A-Fa-f]/.test(c)) h += c; i++; }
        i++;
        if (h.length % 2) h += '0';
        const b = new Uint8Array(h.length / 2); for (let k = 0; k < b.length; k++) b[k] = parseInt(h.substr(k * 2, 2), 16);
        ops.push(b); continue;
      }
      if (ch === 91) { ops.push('['); i++; continue; }
      if (ch === 93) { const at = ops.lastIndexOf('['); const arr = at >= 0 ? ops.splice(at).slice(1) : []; ops.push(arr); i++; continue; }
      const start = i;
      while (i < n) { const c = data[i]; if (c <= 32 || c === 40 || c === 60 || c === 91 || c === 93 || (c === 47 && i > start) || c === 62 || c === 37) break; i++; }
      if (i === start) { i++; continue; }
      const tok = latin1(data.subarray(start, i));
      if (/^[/\-+.\d]/.test(tok)) { ops.push(tok); continue; }
      switch (tok) {
        case 'Tf': { for (let k = ops.length - 1; k >= 0; k--) if (typeof ops[k] === 'string' && ops[k][0] === '/') { font = fonts.get(ops[k].slice(1)) || null; break; } size = Math.max(1, Math.abs(num(1, size))); break; }
        case 'Tj': case "'": case '"': case 'TJ': {
          if (tok === "'" || tok === '"') forceBreak = true;
          const last = ops[ops.length - 1];
          let shown = '';
          if (last instanceof Uint8Array) shown = showText(last, font, cmaps);
          else if (Array.isArray(last)) for (const o of last) { if (o instanceof Uint8Array) shown += showText(o, font, cmaps); else if (typeof o === 'string' && Number(o) < -180) shown += ' '; }
          if (!shown) break;
          if (forceBreak || (lastY !== null && Math.abs(lineY - lastY) > Math.max(1, size * 0.45))) { if (out && !out.endsWith('\n')) out += '\n'; }
          forceBreak = false; lastY = lineY; out += shown;
          break;
        }
        case 'Td': case 'TD': lineY += num(1, 0); break;
        case 'Tm': lineY = num(1, lineY); break;
        case 'T*': forceBreak = true; break;
        case 'BI': while (i + 2 < n && !(data[i] === 69 && data[i + 1] === 73 && data[i + 2] <= 32)) i++; i += 2; break;
        default: break;
      }
      ops.length = 0;
    }
    return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ {2,}/g, ' ');
  }
  async function pdf(bytes) {
    const raw = latin1(bytes);
    if (/trailer[\s\S]{0,400}\/Encrypt|\/Encrypt\s+\d+\s+\d+\s+R/.test(raw)) throw new Error('That PDF is password-protected, so Vela can’t read it.');
    const objects = new Map(), streams = new Map();
    const starts = [...raw.matchAll(/(\d+)\s+\d+\s+obj\b/g)].map((m) => [Number(m[1]), m.index + m[0].length]);
    for (let k = 0; k < starts.length; k++) {
      const [num, from] = starts[k];
      const to = k + 1 < starts.length ? starts[k + 1][1] : raw.length;
      let endobj = raw.indexOf('endobj', from); if (endobj < 0 || endobj > to) endobj = to;
      const body = raw.slice(from, endobj);
      const st = /stream\r?\n/.exec(body);
      if (!st) { objects.set(num, body); continue; }
      const dict = body.slice(0, st.index);
      const dataStart = from + st.index + st[0].length, dataEnd = raw.indexOf('endstream', dataStart);
      if (dataEnd < 0) continue;
      objects.set(num, dict);
      if (/\/(DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode)|\/Subtype\s*\/Image/.test(dict)) continue;
      let data = bytes.subarray(dataStart, dataEnd);
      if (/\/FlateDecode|\/Fl[\s\]/]/.test(dict)) data = await inflate(data, 'deflate');
      else if (/\/Filter/.test(dict)) data = null;
      if (!data) continue;
      streams.set(num, data);
      if (/\/ObjStm/.test(dict)) {
        const N = Number((/\/N\s+(\d+)/.exec(dict) || [])[1]), first = Number((/\/First\s+(\d+)/.exec(dict) || [])[1]);
        if (N > 0 && first > 0) {
          const all = latin1(data), nums = all.slice(0, first).trim().split(/\s+/).map(Number);
          for (let q = 0; q + 1 < nums.length && q / 2 < N; q += 2) {
            const off = first + nums[q + 1], end = q + 3 < nums.length ? first + nums[q + 3] : all.length;
            if (!objects.has(nums[q]) && off < end) objects.set(nums[q], all.slice(off, end));
          }
        }
      }
    }
    const cmaps = new Map();
    for (const [k, v] of streams) { const s = latin1(v); if (s.includes('begincmap') && /bfchar|bfrange/.test(s)) cmaps.set(k, parseCMap(s)); }
    const fonts = new Map();
    for (const dict of objects.values()) {
      for (const fd of dict.matchAll(/\/Font\s*(<<(?:[^<>]|<<[^<>]*>>)*>>|(\d+)\s+\d+\s+R)/g)) {
        const inner = fd[2] ? objects.get(Number(fd[2])) || '' : fd[1];
        for (const fr of inner.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
          const fontObj = objects.get(Number(fr[2])) || '';
          const tu = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(fontObj);
          const map = tu ? cmaps.get(Number(tu[1])) : null;
          if (map && !fonts.has(fr[1])) fonts.set(fr[1], map);
        }
      }
    }
    let text = '', pages = 0;
    for (const num of [...objects.keys()].sort((a, b) => a - b)) {
      const dict = objects.get(num);
      if (!/\/Type\s*\/Page(?![s\w])/.test(dict)) continue;
      pages++;
      const c = /\/Contents\s*(\[([^\]]*)\]|(\d+)\s+\d+\s+R)/.exec(dict);
      if (!c) continue;
      const refs = [...(c[2] != null ? c[2] : `${c[3]} 0 R`).matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]));
      let page = '';
      for (const r of refs) {
        if (streams.has(r)) page += content(streams.get(r), fonts, cmaps);
        else { const arr = objects.get(r) || ''; for (const m of arr.matchAll(/(\d+)\s+\d+\s+R/g)) if (streams.has(Number(m[1]))) page += content(streams.get(Number(m[1])), fonts, cmaps); }
      }
      page = page.trim();
      if (page) text += `[Page ${pages}]\n${page}\n\n`;
    }
    if (!text) for (const [, v] of [...streams].sort((a, b) => a[0] - b[0])) { const s = latin1(v); if (s.includes('BT') && /Tj|TJ/.test(s)) text += content(v, fonts, cmaps) + '\n\n'; }
    const out = clip(text);
    if ((out.match(/\p{L}/gu) || []).length < 40) throw new Error(pages ? 'That PDF has no text inside (it may be scanned pictures). Take photos of the pages instead.' : 'Vela couldn’t read that PDF.');
    return { text: out, pages, kind: 'PDF' };
  }

  async function read(bytes, name, type) {
    const lower = (name || '').toLowerCase();
    type = type || '';
    if (lower.endsWith('.pdf') || type === 'application/pdf' || startsWith(bytes, '%PDF')) return pdf(bytes);
    if (lower.endsWith('.docx') || type.includes('wordprocessingml')) return { text: clip(await docx(bytes)), pages: 0, kind: 'Word' };
    if (lower.endsWith('.pptx') || type.includes('presentationml')) { const s = await pptx(bytes); return { text: clip(s.join('\n\n')), pages: s.length, kind: 'PowerPoint' }; }
    if (type.startsWith('text/') || /\.(txt|md|markdown|csv|tsv|json|html?|xml|log)$/.test(lower)) return { text: clip(new TextDecoder().decode(bytes).replace(/\r/g, '')), pages: 0, kind: 'text' };
    if (startsWith(bytes, 'PK')) { const d = await docx(bytes).catch(() => ''); if (d.trim()) return { text: clip(d), pages: 0, kind: 'Word' }; }
    throw new Error('Vela can read PDF, Word (.docx), PowerPoint (.pptx) and text files.');
  }
  return { read };
})();
