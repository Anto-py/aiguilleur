// Rendu Markdown sans innerHTML : le texte des modèles ne peut pas injecter de HTML.
// Exposé sous Markdown (webview) ou module.exports (tests). Le DOM n'entre que par render(src, doc).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Markdown = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const el = (doc, tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.append(text); return e; };
  const inline = (doc, parent, s) => {
    const re = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
    let i = 0, m;
    while ((m = re.exec(s))) {
      parent.append(s.slice(i, m.index));
      if (m[1]) parent.append(el(doc, 'code', '', m[1]));
      else if (m[2]) parent.append(el(doc, 'strong', '', m[2]));
      else { const a = el(doc, 'a', '', m[3]); a.href = m[4]; a.title = m[4]; parent.append(a); }
      i = re.lastIndex;
    }
    parent.append(s.slice(i));
  };
  // Une ligne de tableau découpée en cellules : les pipes échappés (\|) et ceux des fragments de code ne comptent pas.
  const cells = (line) => {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const out = []; let cur = '', inCode = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
      if (c === '`') inCode = !inCode;
      if (c === '|' && !inCode) { out.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    out.push(cur.trim());
    return out;
  };
  const isDelim = (line) => cells(line).every((c) => /^:?-+:?$/.test(c));
  // Un tableau commence par une ligne avec des pipes, suivie d'une ligne de délimitation du même nombre de colonnes.
  const table = (doc, lines, i) => {
    const head = cells(lines[i]);
    const align = cells(lines[i + 1]);
    if (head.length !== align.length || !align.every((c) => /^:?-+:?$/.test(c))) return null;
    const rule = align.map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.startsWith(':') ? 'left' : c.endsWith(':') ? 'right' : ''));
    const wrap = el(doc, 'div', 'table-wrap'), t = el(doc, 'table'), thead = el(doc, 'thead'), htr = el(doc, 'tr');
    head.forEach((c, k) => { const th = el(doc, 'th'); if (rule[k]) th.style.textAlign = rule[k]; inline(doc, th, c); htr.append(th); });
    thead.append(htr); t.append(thead);
    const tbody = el(doc, 'tbody');
    let j = i + 2;
    while (j < lines.length && lines[j].trim() && lines[j].includes('|')) {
      const cols = cells(lines[j]), tr = el(doc, 'tr');
      for (let k = 0; k < head.length; k++) { const td = el(doc, 'td'); if (rule[k]) td.style.textAlign = rule[k]; inline(doc, td, cols[k] || ''); tr.append(td); }
      tbody.append(tr); j++;
    }
    t.append(tbody); wrap.append(t);
    return { node: wrap, next: j - 1 };
  };
  function render(src, doc) {
    doc = doc || (typeof document !== 'undefined' ? document : undefined);
    const root = doc.createDocumentFragment();
    const lines = String(src).split('\n');
    let list, para = [];
    const flush = () => { if (para.length) { const p = el(doc, 'p'); para.forEach((l, i) => { if (i) p.append(el(doc, 'br')); inline(doc, p, l); }); root.append(p); para = []; } };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]; let m;
      const tbl = l.includes('|') && i + 1 < lines.length && isDelim(lines[i + 1]) ? table(doc, lines, i) : null;
      if (tbl) { flush(); list = null; root.append(tbl.node); i = tbl.next; continue; }
      if ((m = l.match(/^\s*(`{3,})/))) {
        flush(); list = null;
        const fence = m[1], body = [];
        while (++i < lines.length && lines[i].trim() !== fence) body.push(lines[i]);
        const box = el(doc, 'div', 'code'), pre = el(doc, 'pre'), b = el(doc, 'button', 'ghost', 'Copier'), text = body.join('\n');
        b.type = 'button';
        b.setAttribute('data-copy', '1');
        pre.append(el(doc, 'code', '', text)); box.append(pre, b); root.append(box);
      } else if ((m = l.match(/^#{1,6}\s+(.*)/))) { flush(); list = null; const h = el(doc, 'h4'); inline(doc, h, m[1]); root.append(h); }
      else if ((m = l.match(/^\s*([-*]|\d+[.)])\s+(.*)/))) {
        flush();
        const tag = /\d/.test(m[1]) ? 'OL' : 'UL';
        if (!list || list.tagName !== tag) { list = el(doc, tag); if (tag === 'OL') list.start = parseInt(m[1], 10); root.append(list); }
        const li = el(doc, 'li'); inline(doc, li, m[2]); list.append(li);
      } else if (!l.trim()) flush();
      else { list = null; para.push(l); }
    }
    flush();
    return root;
  }
  return { render, cells, isDelim };
});
