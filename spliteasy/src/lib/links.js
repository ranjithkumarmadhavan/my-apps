// Splits note text into plain strings and { href, text } links. Only http(s) addresses become links.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;

export function linkify(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    let url = m[0].replace(/[.,;:!?'*_]+$/, '');
    // "(see https://x.com/a)": the closing bracket isn't part of the address unless it was opened in it.
    while (/[)\]]$/.test(url) && !(url.endsWith(')') ? url.includes('(') : url.includes('['))) {
      url = url.slice(0, -1).replace(/[.,;:!?'*_]+$/, '');
    }
    let href;
    try {
      const u = new URL(/^www\./i.test(url) ? `https://${url}` : url);
      if (u.protocol === 'https:' || u.protocol === 'http:') href = u.href;
    } catch {
      // not a usable address: leave it as text
    }
    if (!href) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ href, text: url });
    last = m.index + url.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
