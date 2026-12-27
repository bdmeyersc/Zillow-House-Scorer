(function (root) {
  const S = typeof module !== 'undefined' && module.exports ? require('./scorer.js') : root.HouseScorer;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (n) => (n == null ? '?' : '$' + Math.round(n).toLocaleString('en-US'));
  const STATE_LABEL = { yes: 'Yes', partial: 'Partly', unknown: '?', no: 'No' };
  const TOWNS = ['Manning', 'Santee', 'Sumter', 'Dalzell', 'Conway', 'Longs', 'Loris', 'Little River'];
  const NO_TOWN = 'Town not listed';
  const townName = (r) => {
    const t = r.town || S.townOf(r.address);
    return t ? (TOWNS.find((x) => x.toLowerCase() === t.toLowerCase()) || t) : NO_TOWN;
  };

  // [{ name, count }]: the usual towns first (even with no houses yet), then any others found, then houses with no town.
  function townList(results) {
    const counts = new Map(TOWNS.map((t) => [t, 0]));
    results.forEach((r) => { const t = townName(r); counts.set(t, (counts.get(t) || 0) + 1); });
    const rank = (t) => (t === NO_TOWN ? 2 : TOWNS.includes(t) ? 0 : 1);
    return [...counts].map(([name, count]) => ({ name, count }))
      .sort((a, b) => rank(a.name) - rank(b.name) || (rank(a.name) ? a.name.localeCompare(b.name) : TOWNS.indexOf(a.name) - TOWNS.indexOf(b.name)));
  }

  const STYLE = `
  body{font-family:Segoe UI,Arial,sans-serif;font-size:17px;margin:20px;color:#1d2433;background:#f6f7fb}
  h1{font-size:28px;margin:0 0 4px} h2{font-size:22px;margin:28px 0 8px} h3{font-size:20px;margin:22px 0 8px}
  h2.town{font-size:26px;background:#2a3f6b;color:#fff;padding:8px 14px;border-radius:8px;margin-top:36px}
  .towns{margin:0 0 14px;font-size:16px} .towns a{margin-right:14px}
  .sub{color:#555;margin-bottom:14px}
  table{border-collapse:collapse;width:100%;background:#fff;box-shadow:0 1px 3px #0002}
  th,td{border-bottom:1px solid #e3e6ee;padding:10px 8px;text-align:left;vertical-align:top}
  th{background:#2a3f6b;color:#fff;font-weight:600;position:sticky;top:0}
  th small{display:block;font-weight:400;opacity:.8}
  td.score{font-size:26px;font-weight:700;text-align:center}
  a{color:#0b5ad6;font-weight:600;text-decoration:none} a:hover{text-decoration:underline}
  .tag{display:inline-block;padding:3px 10px;border-radius:12px;font-weight:700;font-size:15px}
  .Match{background:#d8f5dd;color:#13692a}.Check{background:#fff1c9;color:#7a5600}.Rejected{background:#fde0e0;color:#a11}
  .st{font-weight:700} .yes{color:#13692a}.partial{color:#9a6a00}.unknown{color:#777}.no{color:#c02020}
  .fee{display:block;font-weight:700}
  .why{display:block;font-size:13px;color:#666;max-width:220px}
  .notes{font-size:14px;color:#7a5600}.fail{color:#a11}
  .legend{font-size:15px;color:#444;margin:10px 0 18px}
  tr.kept td{background:#eefaf0}
  tr.excluded td{background:#f3f3f3;color:#666}
  td.mine{width:210px} td.house{min-width:210px}
  .mk{font:700 15px Segoe UI,Arial,sans-serif;padding:5px 12px;border-radius:6px;cursor:pointer;border:2px solid #999;background:#fff;color:#555;margin:0 4px 6px 0}
  .mk.keep.on{background:#13692a;border-color:#13692a;color:#fff}
  .mk.no.on{background:#a11;border-color:#a11;color:#fff}
  .mk.keep:hover{border-color:#13692a}.mk.no:hover{border-color:#a11}
  textarea.cmt{width:100%;box-sizing:border-box;min-height:58px;font:14px Segoe UI,Arial,sans-serif;padding:5px;border:1px solid #c5cad6;border-radius:5px;resize:vertical}
  .cmtbar{margin-top:4px;display:flex;align-items:center;gap:8px}
  .savecmt{white-space:nowrap;font:600 14px Segoe UI,Arial,sans-serif;padding:4px 12px;border-radius:5px;cursor:pointer;border:2px solid #0b5ad6;background:#0b5ad6;color:#fff}
  .savecmt:disabled{cursor:default;border-color:#c5cad6;background:#f3f3f3;color:#888}
  .cmtmsg{font-size:13px;line-height:1.2;font-weight:600;color:#13692a}.cmtmsg.unsaved{color:#a15c00}
  .markbadge{display:inline-block;font-weight:700;font-size:14px;padding:2px 8px;border-radius:5px;color:#fff}
  .markbadge.keep{background:#13692a}.markbadge.no{background:#a11}
  .cmttext{font-size:14px;white-space:pre-wrap;margin-top:4px}
  .old{font-size:13px;color:#a11}
  .pc{font-size:14px;font-weight:700;color:#0b5ad6}.pc.none{font-weight:400;color:#666}
  .scanned{font-size:13px;color:#666;margin-top:2px}
  .gone{font-size:14px;font-weight:700;color:#a11}
  .missing{font-size:13px;font-weight:600;color:#9a6a00}
  `;

  function wantCell(r, key) {
    const w = r.wants.find((x) => x.key === key);
    if (!w) return '<td></td>';
    const pts = w.points > 0 ? `+${w.points}` : `${w.points}`;
    const fee = S.feeText(w);
    return `<td><span class="st ${w.state}">${STATE_LABEL[w.state]} (${pts})</span>${fee ? `<span class="fee">${esc(fee)}</span>` : ''}<span class="why">${esc(w.why)}</span></td>`;
  }

  function mineCell(r, m, interactive) {
    if (interactive) {
      return `<td class="mine" data-zpid="${esc(r.zpid)}">
        <button class="mk keep${m.mark === 'keep' ? ' on' : ''}" data-act="keep" title="Mark as a house to keep">KEEP</button><button class="mk no${m.mark === 'no' ? ' on' : ''}" data-act="no" title="Move to Manually Excluded">NO</button>
        <textarea class="cmt" placeholder="Your notes: why keep it or rule it out">${esc(m.comment)}</textarea>
        <div class="cmtbar"><button class="savecmt" data-save disabled title="Save this note">Save note</button><span class="cmtmsg"></span></div></td>`;
    }
    const badge = m.mark ? `<span class="markbadge ${m.mark}">${m.mark === 'keep' ? 'KEEP' : 'NO'}</span>` : '';
    return `<td class="mine">${badge}${m.comment ? `<div class="cmttext">${esc(m.comment)}</div>` : ''}</td>`;
  }

  function pcLine(r) {
    const t = S.priceChangeText(r);
    return t ? `<div class="pc${/^No /.test(t) ? ' none' : ''}">${esc(t)}</div>` : '';
  }

  const day = (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  function statusLines(r, ctx) {
    const st = S.goneStatus(r);
    if (st) return `<div class="gone">${esc(st.label)}: no longer for sale</div>`;
    const miss = S.missingFromSearch(r, ctx.searches, ctx.seenIn);
    if (!miss) return '';
    return `<div class="missing">Not in your latest ${esc(miss.label)} search (${day(miss.at)}). ${miss.checked
      ? 'Zillow still lists it for sale, so it may no longer match your Zillow filters.'
      : 'It may be under contract or sold. Open it and click "Score this house" to check.'}</div>`;
  }

  function row(r, rank, ctx) {
    const m = ctx.marks[r.zpid] || {};
    const notes = r.musts.filter((x) => x.status !== 'pass')
      .map((x) => `<div class="${x.status === 'fail' ? 'fail' : ''}">${x.status === 'fail' ? 'No: ' : 'Check: '}${esc(x.name)}: ${esc(x.detail)}</div>`).join('');
    const up = r.upstairs.value === 'yes' ? 'Yes' : r.upstairs.value === 'no' ? 'No' : '?';
    const yr = S.houseInfo(r).yearBuilt;
    const built = yr != null ? ` · Built ${yr}` : '';
    const cls = m.mark === 'keep' ? 'kept' : m.mark === 'no' ? 'excluded' : '';
    return `<tr class="${cls}">
      <td>${rank}</td>
      <td class="score">${r.score}</td>
      <td><span class="tag ${r.verdict}">${r.verdict}</span></td>
      ${mineCell(r, m, ctx.interactive)}
      <td class="house"><a href="${esc(r.url)}" target="_blank">${esc(r.address || r.url)}</a><div>${money(r.price)} · ${r.beds ?? '?'} bd / ${r.baths ?? '?'} ba · ${r.sqft ? r.sqft.toLocaleString() : '?'} sq ft${built} · upstairs room: ${up}</div>${statusLines(r, ctx)}${pcLine(r)}<div class="notes">${notes}</div>${r.scoredAt ? `<div class="scanned">${esc(S.scanDateText(r))}</div>` : ''}${r.legacy ? '<div class="old">Scored by the old version with the original filter. Rescan to apply your current filter.</div>' : ''}</td>
      ${ctx.wantCols.map((w) => wantCell(r, w.key)).join('')}
    </tr>`;
  }

  function table(rows, ctx) {
    return `<table><thead><tr><th>#</th><th>Score<small>max ${ctx.max}</small></th><th>Status</th><th>Keep / No<small>and your notes</small></th><th>House</th>
      ${ctx.wantCols.map((w) => `<th>${w.short}<small>${ctx.cfg.wants[w.key].yes} pts</small></th>`).join('')}</tr></thead>
      <tbody>${rows.map((r, i) => row(r, i + 1, ctx)).join('')}</tbody></table>`;
  }

  function sortResults(results) {
    return results.slice().sort((a, b) => b.score - a.score || a.unknowns - b.unknowns || (a.price || 0) - (b.price || 0));
  }

  // results must already be scored with opts.cfg (see HouseScorer.rescore).
  function renderBody(results, generatedAt, opts = {}) {
    const cfg = S.normalizeConfig(opts.cfg);
    const marks = opts.marks || {};
    const ctx = { cfg, marks, searches: opts.searches, seenIn: opts.seenIn, interactive: !!opts.interactive, max: S.maxScore(cfg), wantCols: S.WANTS.filter((w) => cfg.wants[w.key].on) };
    const isNo = (r) => (marks[r.zpid] || {}).mark === 'no';
    const town = opts.town && opts.town !== 'all' ? opts.town : null;
    const shown = town ? results.filter((r) => townName(r) === town) : results;
    const gone = (r) => !!S.goneStatus(r);
    const split = (rs) => ({
      keep: sortResults(rs.filter((r) => r.verdict !== 'Rejected' && !isNo(r) && !gone(r))),
      rejected: sortResults(rs.filter((r) => r.verdict === 'Rejected' && !isNo(r) && !gone(r))),
      excluded: sortResults(rs.filter((r) => isNo(r) && !gone(r))),
      gone: sortResults(rs.filter(gone)),
    });
    const counts = (g) => `${g.keep.length} possible, ${g.rejected.length} ruled out, ${g.excluded.length} manually excluded${g.gone.length ? `, ${g.gone.length} no longer for sale` : ''}`;
    const sections = (g, H) => `${g.keep.length ? table(g.keep, ctx) : '<p>No houses passed yet.</p>'}
      ${g.rejected.length ? `<${H}>Ruled out (${g.rejected.length})</${H}>${table(g.rejected, ctx)}` : ''}
      ${g.excluded.length ? `<${H}>Manually Excluded (${g.excluded.length})</${H}>${table(g.excluded, ctx)}` : ''}
      ${g.gone.length ? `<${H}>No longer for sale (${g.gone.length})</${H}><div class="sub">Pending, under contract, sold or off market when last scanned.</div>${table(g.gone, ctx)}` : ''}`;
    const all = split(shown);
    const musts = S.describeMusts(cfg);
    let body;
    if (opts.groupByTown && !town) {
      const towns = townList(shown).filter((t) => t.count);
      const id = (i) => `town-${i}`;
      body = `<div class="towns">Jump to: ${towns.map((t, i) => `<a href="#${id(i)}">${esc(t.name)} (${t.count})</a>`).join('')}</div>` +
        towns.map((t, i) => {
          const g = split(shown.filter((r) => townName(r) === t.name));
          return `<h2 class="town" id="${id(i)}">${esc(t.name)}: ${counts(g)}</h2>${sections(g, 'h3')}`;
        }).join('');
    } else body = sections(all, 'h2');
    return `<h1>House Scores${town ? ` (${esc(town)})` : ''}: ${counts(all)}</h1>
      <div class="sub">${shown.length} listings${town ? ` in ${esc(town)} (${results.length} in all towns)` : ' scored'}${opts.filterName ? ` · filter: <b>${esc(opts.filterName)}</b>` : ''}${generatedAt ? ' · ' + esc(generatedAt) : ''}</div>
      <div class="legend"><span class="tag Match">Match</span> meets every must-have &nbsp; <span class="tag Check">Check</span> a must-have isn't in the listing (call the agent or look at photos) &nbsp; <span class="tag Rejected">Rejected</span> fails a must-have<br>
      "?" means the listing doesn't say, which is worth 0 points. Must-haves: ${musts.length ? esc(musts.join(', ')) : 'none'}.${ctx.interactive ? '<br>Click <b>NO</b> to move a house to Manually Excluded (click it again to undo). Type a note, then click <b>Save note</b> under it.'
        + '<br>The report only changes when you click <b>Score all houses in this search</b> on Zillow; each house shows the day it was scanned. Rescan your searches every few days (all pages) to pick up new houses and find ones that went under contract or sold.' : ''}</div>
      ${body}`;
  }

  function renderPage(results, generatedAt, opts) {
    return `<!doctype html><html><head><meta charset="utf-8"><title>House Scorer report</title><style>${STYLE}</style></head><body>${renderBody(results, generatedAt, opts)}</body></html>`;
  }

  const api = { STYLE, TOWNS, townList, townName, renderBody, renderPage, sortResults };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HouseReport = api;
})(typeof self !== 'undefined' ? self : this);
