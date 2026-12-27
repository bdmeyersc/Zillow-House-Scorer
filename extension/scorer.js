(function (root) {
  const DEFAULT_CONFIG = {
    price: { on: true, min: 250000, max: 360000 },
    beds: { on: true, min: 3, max: 3 },
    baths: { on: true, minFull: 2 },
    sqft: { on: true, min: 1600, maxNoUpstairs: 2000, maxUpstairs: 2350 },
    garage: { on: true, min: 2 },
    leased: { on: true },
    age: { on: true, min: 0, max: 5 },
    wants: {
      screened: { on: true, yes: 30, partial: 15, no: -30 },
      fence: { on: true, yes: 25, partial: 10, no: -25 },
      patio: { on: true, yes: 20, partial: 10, no: -20 },
      shed: { on: true, yes: 15, partial: 0, no: 0 },
      sprinkler: { on: true, yes: 10, partial: 0, no: 0 },
      well: { on: true, yes: 5, partial: 0, no: 0 },
      dock: { on: true, yes: 10, partial: 5, no: 0 },
      slip: { on: true, yes: 10, partial: 0, no: 0 },
      hoa: { on: true, yes: 0, partial: 0, no: 0 },
      pool: { on: true, yes: 10, partial: 0, no: 0 },
      communityPool: { on: true, yes: 5, partial: 0, no: 0 },
      clubhouse: { on: true, yes: 5, partial: 0, no: 0 },
    },
  };

  // states: which outcomes the scorer can produce for each want; hint explains them on the Filters page.
  const WANTS = [
    { key: 'screened', name: 'Screened porch on back', short: 'Screened back porch', states: ['yes', 'partial', 'no'] },
    { key: 'fence', name: 'Fenced backyard', short: 'Fenced backyard', states: ['yes', 'partial', 'no'] },
    { key: 'patio', name: 'Patio for grilling', short: 'Patio for grill', states: ['yes', 'partial', 'no'] },
    { key: 'shed', name: 'Shed / workshop', short: 'Shed / workshop', states: ['yes'] },
    { key: 'sprinkler', name: 'Sprinkler system', short: 'Sprinklers', states: ['yes'] },
    { key: 'well', name: 'Well', short: 'Well', states: ['yes', 'no'], hint: 'Has it = well water or an irrigation well; Clearly missing = city water only' },
    { key: 'dock', name: 'Dock', short: 'Dock', states: ['yes', 'partial'], hint: 'Partly = a shared or community dock' },
    { key: 'slip', name: 'Boat slip', short: 'Boat slip', states: ['yes'] },
    { key: 'hoa', name: 'HOA', short: 'HOA', states: ['yes', 'no'], hint: 'Has it = there is an HOA (its fee is shown next to it); Clearly missing = no HOA. Use a negative number to count against it.' },
    { key: 'pool', name: 'Pool (at the house)', short: 'Pool', states: ['yes'], hint: 'The house has its own pool' },
    { key: 'communityPool', name: 'Community pool', short: 'Community pool', states: ['yes'], hint: 'A neighborhood, HOA or community pool' },
    { key: 'clubhouse', name: 'Clubhouse', short: 'Clubhouse', states: ['yes'] },
  ];

  // Fills in anything missing or invalid from DEFAULT_CONFIG.
  function normalizeConfig(c) {
    const fix = (def, v) => {
      if (typeof def === 'boolean') return typeof v === 'boolean' ? v : def;
      if (typeof def === 'number') { const n = Number(v); return v !== '' && v != null && Number.isFinite(n) ? n : def; }
      const out = {};
      for (const k in def) out[k] = fix(def[k], v && typeof v === 'object' ? v[k] : undefined);
      return out;
    };
    return fix(DEFAULT_CONFIG, c);
  }

  const maxScore = (cfg) => WANTS.reduce((s, w) => s + (cfg.wants[w.key].on ? Math.max(0, ...w.states.map((st) => cfg.wants[w.key][st])) : 0), 0);

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'SVG', 'NOSCRIPT', 'TEMPLATE']);

  // Visible text of a DOM node as lines; adjacent text nodes in one element are joined
  // (React server HTML splits "Bedrooms: <!-- -->3").
  function textLines(node) {
    const out = [];
    const walk = (n) => {
      let buf = '';
      const flush = () => {
        const t = buf.replace(/\s+/g, ' ').trim();
        if (t) out.push(t);
        buf = '';
      };
      for (let c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) buf += c.nodeValue;
        else if (c.nodeType === 8) continue;
        else if (c.nodeType === 1) {
          flush();
          if (!SKIP_TAGS.has(c.tagName.toUpperCase())) walk(c);
        }
      }
      flush();
    };
    if (node) walk(node);
    return out;
  }

  function findObjects(value, pred, found = [], depth = 0) {
    if (depth > 40 || value == null) return found;
    if (typeof value === 'string') {
      if (value.length > 50 && (value[0] === '{' || value[0] === '[') && /resoFacts|detailUrl/.test(value)) {
        try { findObjects(JSON.parse(value), pred, found, depth + 1); } catch (e) { /* not JSON */ }
      }
      return found;
    }
    if (typeof value !== 'object') return found;
    if (!Array.isArray(value) && pred(value)) found.push(value);
    for (const k in value) findObjects(value[k], pred, found, depth + 1);
    return found;
  }

  function pageJson(doc) {
    const out = [];
    doc.querySelectorAll('script').forEach((s) => {
      const t = s.textContent || '';
      if (!/resoFacts|detailUrl/.test(t)) return;
      const start = t.indexOf('{');
      if (start < 0) return;
      try { out.push(JSON.parse(t.slice(start, t.lastIndexOf('}') + 1))); } catch (e) { /* ignore */ }
    });
    return out;
  }

  // Best-effort fallback from Zillow's embedded page data, when present.
  function jsonExtras(doc) {
    const props = findObjects(pageJson(doc), (o) => o.resoFacts && typeof o.resoFacts === 'object');
    if (!props.length) return null;
    const p = props[0];
    const f = p.resoFacts;
    const j = (v) => (Array.isArray(v) ? v.join(', ') : v);
    const yn = (v) => (v === true ? 'Yes' : v === false ? 'No' : v);
    const pairs = [
      ['Bedrooms', f.bedrooms ?? p.bedrooms], ['Bathrooms', f.bathrooms ?? p.bathrooms],
      ['Full bathrooms', f.bathroomsFull], ['1/2 bathrooms', f.bathroomsHalf],
      ['3/4 bathrooms', f.bathroomsThreeQuarter],
      ['Total interior livable area', p.livingArea ?? f.livingArea],
      ['Garage spaces', f.garageParkingCapacity], ['Parking features', j(f.parkingFeatures)],
      ['Levels', f.levels], ['Stories', f.stories],
      ['Patio & porch', j(f.patioAndPorchFeatures)], ['Fencing', f.fencing],
      ['Exterior features', j(f.exteriorFeatures)], ['Additional structures', j(f.otherStructures)],
      ['Lot features', j(f.lotFeatures)],
      ['Land lease', yn(f.hasLandLease)], ['Land lease amount', f.landLeaseAmount], ['Ownership', f.ownership],
      ['Water source', j(f.waterSource)], ['Has HOA', yn(f.hasAssociation)], ['HOA fee', f.associationFee],
      ['Amenities included', j(f.associationAmenities)], ['Community features', j(f.communityFeatures)],
      ['Pool features', j(f.poolFeatures)], ['Private pool', yn(f.hasPrivatePool)], ['Waterfront features', j(f.waterfrontFeatures)],
      ['Year built', f.yearBuilt ?? p.yearBuilt],
      ['New construction', yn(f.isNewConstruction ?? p.isNewConstruction ?? (p.listingSubType && p.listingSubType.is_newHome))],
    ];
    const coord = (v) => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : null);
    return {
      lines: pairs.filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${v}`),
      description: p.description || '',
      price: typeof p.price === 'number' ? p.price : null,
      lat: coord(p.latitude), lng: coord(p.longitude),
      homeStatus: typeof p.homeStatus === 'string' ? p.homeStatus : null,
      contingent: typeof p.contingentListingType === 'string' ? p.contingentListingType : null,
      priceHistory: Array.isArray(p.priceHistory) && p.priceHistory.length
        ? p.priceHistory.filter((h) => h && /^\d{4}-\d{2}-\d{2}/.test(h.date || '')).map((h) => ({ date: h.date.slice(0, 10), event: h.event || '', price: typeof h.price === 'number' ? h.price : null }))
        : null,
    };
  }

  const num = (s) => {
    if (s == null) return null;
    const m = String(s).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  };

  const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

  // Zillow's "Price history" table as [{ date: 'YYYY-MM-DD', event, price }]; null when the page has none.
  function priceHistory(lines, extras) {
    if (extras && extras.priceHistory && extras.priceHistory.length) return extras.priceHistory;
    const start = lines.lastIndexOf('Price history');
    if (start < 0) return null;
    const out = [];
    const end = Math.min(lines.length, start + 300);
    for (let i = start + 1; i < end; i++) {
      if (/^(Public tax history|Tax history|Neighborhood:|Nearby schools|Monthly payment)/i.test(lines[i])) break;
      const d = lines[i].match(US_DATE);
      if (!d) continue;
      let event = '', price = null;
      for (let j = i + 1; j < Math.min(end, i + 6) && !US_DATE.test(lines[j]); j++) {
        const pm = lines[j].match(/^\$\s?([\d,]+)/);
        if (pm) { if (price == null) price = num(pm[1]); } else if (!event && /^[A-Za-z]/.test(lines[j])) event = lines[j];
      }
      out.push({ date: `${d[3]}-${d[1].padStart(2, '0')}-${d[2].padStart(2, '0')}`, event, price });
    }
    return out.length ? out : null;
  }

  const pretty = (s) => s.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const STATUS_JSON = { FOR_SALE: 'active', COMING_SOON: 'active', PRE_FORECLOSURE: 'active', FORECLOSED: 'active', AUCTION: 'active', NEW_CONSTRUCTION: 'active',
    PENDING: 'pending', RECENTLY_SOLD: 'sold', SOLD: 'sold', OFF_MARKET: 'off', OTHER: 'off', FOR_RENT: 'off' };
  // A status line is just the status, optionally followed by a date or price ("Sold on 10/1/2026", "Pending: $300,000").
  const END = '(?:\\s*(?:on\\b|:|·|\\$|\\d).*)?$';
  const STATUS_TEXT = [[new RegExp('^(?:pending|contingent|under contract|active under contract|accepting backup offers)' + END, 'i'), 'pending'],
    [new RegExp('^sold' + END, 'i'), 'sold'], [new RegExp('^off market' + END, 'i'), 'off'],
    [new RegExp('^(?:for sale|for sale by owner|coming soon|new construction|auction|foreclosure|pre-foreclosure)' + END, 'i'), 'active']];

  // { kind: 'active' | 'pending' | 'sold' | 'off', label } from Zillow's page data or the status line above the price; null when neither is found.
  function listingStatus(head, extras) {
    const hs = extras && extras.homeStatus;
    if (hs && STATUS_JSON[hs]) {
      const c = extras.contingent && extras.contingent !== 'NONE' ? extras.contingent : null;
      if (STATUS_JSON[hs] === 'active' && c) return { kind: 'pending', label: pretty(c) };
      return { kind: STATUS_JSON[hs], label: hs === 'OTHER' ? 'Off market' : pretty(hs) };
    }
    const special = head.findIndex((l) => /^what's special$/i.test(l));
    for (const l of special >= 0 ? head.slice(0, special) : head) {
      if (l.length > 40) continue;
      const hit = STATUS_TEXT.find(([re]) => re.test(l));
      if (hit) return { kind: hit[1], label: l.replace(/[:.]?\s*$/, '') };
    }
    return null;
  }

  function parseListing(rawLines, meta = {}, extras = null) {
    const L = [];
    for (let i = 0; i < rawLines.length; i++) {
      let l = rawLines[i];
      if (/:$/.test(l) && l.length < 60 && i + 1 < rawLines.length && !/:$/.test(rawLines[i + 1])) {
        l = l + ' ' + rawLines[++i];
      }
      L.push(l);
    }

    let fStart = -1;
    for (let i = 0; i < L.length - 1; i++) {
      if (L[i] === 'Facts & features' && L[i + 1] === 'Interior') { fStart = i; break; }
    }
    let fEnd = L.length;
    if (fStart >= 0) {
      for (let i = fStart; i < L.length; i++) {
        if (/^(Price per square foot|Services availability)\b/.test(L[i])) { fEnd = i + 1; break; }
      }
    }
    const factLines = fStart >= 0 ? L.slice(fStart, fEnd) : L;

    const kv = {};
    const addKv = (line) => {
      const m = line.match(/^([A-Za-z0-9/&'(). -]{2,50}):\s*(.+)$/);
      if (!m) return;
      const k = m[1].trim().toLowerCase();
      (kv[k] = kv[k] || []).push(m[2].trim());
    };
    factLines.forEach(addKv);
    if (extras) extras.lines.forEach((l) => { const k = l.split(':')[0].toLowerCase(); if (!kv[k]) addKv(l); });
    const get = (...keys) => {
      const v = keys.flatMap((k) => kv[k] || []);
      return v.length ? v.join(', ') : null;
    };

    const address = (meta.title || '').split('|')[0].trim() || meta.address || '';
    let head = fStart >= 0 ? L.slice(0, fStart) : L;
    // When a listing opens over the search page, the page text also has search cards; anchor on the address line.
    const addrIdx = address ? head.lastIndexOf(address) : -1;
    if (addrIdx >= 0) head = head.slice(Math.max(0, addrIdx - 12));
    let price = null;
    const pl = head.find((l) => /^\$\d{1,3}(,\d{3})+$/.test(l));
    if (pl) price = num(pl);
    if (price == null && extras && extras.price) price = extras.price;
    if (price == null) {
      const lp = get('list price');
      if (lp) price = num(lp) * (/k/i.test(lp) ? 1000 : /m/i.test(lp) ? 1e6 : 1);
    }

    let description = '';
    const ws = L.indexOf("What's special", Math.max(0, addrIdx));
    const pool = ws >= 0 ? L.slice(ws) : head;
    description = pool.find((l) => l.length >= 200) || '';
    if (!description && extras) description = extras.description;

    const headerNum = (label) => {
      const i = head.findIndex((l, idx) => idx > 0 && new RegExp('^' + label + '$', 'i').test(l) && /^[\d,.]+$/.test(head[idx - 1]));
      return i > 0 ? num(head[i - 1]) : null;
    };

    const sqft = num(get('total interior livable area')) ?? headerNum('sqft');
    const beds = num(get('bedrooms')) ?? headerNum('beds?');
    const bathsTotal = num(get('bathrooms')) ?? headerNum('baths?');
    const fullBaths = num(get('full bathrooms'));
    const halfBaths = num(get('1/2 bathrooms')) || 0;
    const threeQBaths = num(get('3/4 bathrooms')) || 0;

    const zpid = ((meta.url || '').match(/(\d+)_zpid/) || [])[1] || address;
    const builtLine = head.find((l) => /^Built in \d{4}$/i.test(l));
    const yearBuilt = num(get('year built')) ?? (builtLine ? num(builtLine) : null);
    const cut = head.map((l) => l.match(/^Price cut:\s*\$([\d,]+)\s*\((\d{1,2})\/(\d{1,2})\)/i)).find(Boolean);
    const wsHead = head.findIndex((l) => /^what's special$/i.test(l));
    const newConstruction = (wsHead >= 0 ? head.slice(0, wsHead) : head).some((l) => l.length <= 40 && new RegExp('^new construction' + END, 'i').test(l));

    return {
      zpid, address, url: meta.url || '', price, beds, bathsTotal, fullBaths, halfBaths, threeQBaths, sqft,
      description, yearBuilt, newConstruction,
      priceHistory: priceHistory(rawLines, extras),
      priceCut: cut ? { amount: num(cut[1]), month: +cut[2], day: +cut[3] } : null,
      listingStatus: listingStatus(head, extras),
      lat: extras ? extras.lat : null, lng: extras ? extras.lng : null,
      levels: get('levels'), stories: get('stories'),
      roomLevels: get('level'),
      garageSpaces: get('garage spaces'),
      attachedGarage: get('attached garage spaces'), detachedGarage: get('detached garage spaces'),
      parking: get('parking features'),
      patio: get('patio & porch'),
      fencing: get('fencing'),
      structures: get('additional structures', 'other structures'),
      exterior: get('exterior features'),
      allFacts: factLines.concat(extras ? extras.lines : []).join('\n'),
    };
  }

  const has = (s, re) => !!s && re.test(s);

  function detectUpstairs(f) {
    const d = f.description;
    const m = d.match(/\b(upstairs|bonus room|loft|second floor|2nd floor|upper level|second story|frog|room over (the )?garage)\b/i);
    if (m) return { value: 'yes', why: `description mentions "${m[0]}"` };
    if (has(f.roomLevels, /upper|second|2nd/i)) return { value: 'yes', why: 'a room is listed on the upper level' };
    if (f.levels) {
      if (/half|two|three|multi|split|tri|[23]|1\.5/i.test(f.levels)) return { value: 'yes', why: `Levels: ${f.levels}` };
      if (/one|single|\b1\b/i.test(f.levels)) return { value: 'no', why: `Levels: ${f.levels}` };
    }
    const st = num(f.stories);
    if (st != null) return st > 1 ? { value: 'yes', why: `Stories: ${f.stories}` } : { value: 'no', why: `Stories: ${f.stories}` };
    return { value: 'unknown', why: 'number of floors not listed' };
  }

  const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
  const n = (x) => Number(x).toLocaleString('en-US');
  const range = (a, b) => (a === b ? `${a}` : `${a}–${b}`);
  const GARAGE_WORDS = { one: 1, single: 1, two: 2, double: 2, three: 3, triple: 3, four: 4 };

  // Plain-language summary of the must-haves in a config, for the report legend.
  function describeMusts(cfg) {
    const out = [];
    if (cfg.price.on) out.push(`${money(cfg.price.min)}–${money(cfg.price.max)}`);
    if (cfg.beds.on) out.push(`${range(cfg.beds.min, cfg.beds.max)} bedrooms`);
    if (cfg.baths.on) out.push(`${cfg.baths.minFull}+ full baths`);
    if (cfg.sqft.on) out.push(`${n(cfg.sqft.min)}–${n(cfg.sqft.maxNoUpstairs)} sq ft (up to ${n(cfg.sqft.maxUpstairs)} with an upstairs room)`);
    if (cfg.garage.on) out.push(`${cfg.garage.min}-car garage`);
    if (cfg.leased.on) out.push('land not leased');
    if (cfg.age.on) out.push(`${range(cfg.age.min, cfg.age.max)} ${cfg.age.min === 1 && cfg.age.max === 1 ? 'year' : 'years'} old`);
    return out;
  }

  const LEASE_RE = /\b(land|ground|lot) leases?\b|\bleased (land|lot|ground)\b|\b(land|lot|ground) (is )?leased\b|\bleasehold\b|\blot rent\b/gi;
  const NEGATED = /\b(no|not|non|without|never)\b[^.,;]{0,15}$/i;
  const notNegated = (text, m) => !NEGATED.test(text.slice(Math.max(0, m.index - 20), m.index));

  // Whether the house sits on leased land (land lease, ground lease, lot rent, leasehold).
  function landLease(f) {
    let saysNo = null;
    for (const l of (f.allFacts || '').split('\n')) {
      const i = l.indexOf(':');
      if (i <= 0) continue;
      const k = l.slice(0, i), v = l.slice(i + 1).trim();
      if (/land lease|ground lease|lot lease|lot rent/i.test(k)) {
        if (/^(no|none|n\/a|false|\$?0(\.0+)?)\b/i.test(v)) saysNo = saysNo || l;
        else return { value: 'yes', why: l };
        continue;
      }
      if ([...v.matchAll(LEASE_RE)].some((m) => notNegated(v, m))) return { value: 'yes', why: l };
    }
    const d = f.description || '';
    const hit = [...d.matchAll(LEASE_RE)].find((m) => notNegated(d, m));
    if (hit) return { value: 'yes', why: `description: "${d.slice(Math.max(0, hit.index - 30), hit.index + hit[0].length + 30).trim()}"` };
    return { value: 'no', why: saysNo || 'no land lease mentioned' };
  }

  function yearOf(f) {
    const y = f && (f.yearBuilt ?? num(((f.allFacts || '').match(/^Year built:\s*(\d{4})/im) || [])[1]));
    return y != null && y >= 1700 ? Math.round(y) : null;
  }

  // Property age in years from yearBuilt; a house built last year counts as 0 if Zillow tags it
  // New construction or its Price history has no Sold entry in yearBuilt or later (ignoring earlier lot sales).
  function propertyAge(f, now = Date.now()) {
    const yearBuilt = yearOf(f);
    if (yearBuilt == null) return null;
    const raw = new Date(now).getFullYear() - yearBuilt;
    if (raw <= 0) return { age: 0, yearBuilt, note: null };
    if (raw === 1) {
      const isNew = !!f.newConstruction
        || (f.listingStatus && /new construction/i.test(f.listingStatus.label || ''))
        || /^New construction:\s*yes\b/im.test(f.allFacts || '')
        || /^Condition:\s*[^\n]*\bnew construction\b/im.test(f.allFacts || '');
      if (isNew) return { age: 0, yearBuilt, note: 'new construction' };
      const hist = Array.isArray(f.priceHistory) && f.priceHistory.length ? f.priceHistory : null;
      if (hist && !hist.some((h) => /\bsold\b/i.test(h.event || '') && Number((h.date || '').slice(0, 4)) >= yearBuilt)) {
        return { age: 0, yearBuilt, note: 'no prior sale since built' };
      }
    }
    return { age: raw, yearBuilt, note: null };
  }

  function mustHaves(f, upstairs, cfg) {
    const out = [];
    const add = (name, status, detail) => out.push({ name, status, detail });

    if (cfg.price.on) {
      const C = cfg.price;
      if (f.price == null) add('Price', 'verify', 'price not found');
      else if (f.price < C.min || f.price > C.max) add('Price', 'fail', `${money(f.price)} is outside ${money(C.min)}–${money(C.max)}`);
      else add('Price', 'pass', money(f.price));
    }

    if (cfg.beds.on) {
      const C = cfg.beds;
      if (f.beds == null) add('Bedrooms', 'verify', 'bedrooms not found');
      else if (f.beds < C.min || f.beds > C.max) add('Bedrooms', 'fail', `${f.beds} bedrooms (need ${range(C.min, C.max)})`);
      else add('Bedrooms', 'pass', `${f.beds} bedrooms`);
    }

    if (cfg.baths.on) {
      const min = cfg.baths.minFull;
      const realBaths = f.fullBaths != null ? f.fullBaths + f.threeQBaths : null;
      const bathText = f.fullBaths != null
        ? `${f.fullBaths} full` + (f.threeQBaths ? ` + ${f.threeQBaths} three-quarter` : '') + (f.halfBaths ? ` + ${f.halfBaths} half` : '')
        : `${f.bathsTotal} baths`;
      if (realBaths != null && realBaths >= min) add('Bathrooms', 'pass', bathText);
      else if (realBaths != null && f.bathsTotal != null && f.bathsTotal >= min && f.bathsTotal > realBaths + f.halfBaths) add('Bathrooms', 'verify', `${bathText} (total says ${f.bathsTotal}; check bath types)`);
      else if (realBaths != null) add('Bathrooms', 'fail', `${bathText} (need ${min} full)`);
      else if (f.bathsTotal == null) add('Bathrooms', 'verify', 'bathrooms not found');
      else if (f.bathsTotal >= min) add('Bathrooms', 'pass', bathText);
      else add('Bathrooms', 'fail', `${bathText} (need ${min})`);
    }

    if (cfg.sqft.on) {
      const C = cfg.sqft;
      const lo = Math.min(C.maxNoUpstairs, C.maxUpstairs), hi = Math.max(C.maxNoUpstairs, C.maxUpstairs);
      if (f.sqft == null) add('Square feet', 'verify', 'square feet not found');
      else if (f.sqft < C.min) add('Square feet', 'fail', `${n(f.sqft)} sq ft is under ${n(C.min)}`);
      else if (f.sqft > hi) add('Square feet', 'fail', `${n(f.sqft)} sq ft is over ${n(hi)}`);
      else if (f.sqft > lo) {
        const needUp = C.maxUpstairs > C.maxNoUpstairs;
        if (upstairs.value === (needUp ? 'yes' : 'no')) add('Square feet', 'pass', `${n(f.sqft)} sq ft (OK, ${needUp ? 'has' : 'no'} upstairs room)`);
        else if (upstairs.value !== 'unknown') add('Square feet', 'fail', `${n(f.sqft)} sq ft is over ${n(lo)} ${needUp ? 'with no' : 'with an'} upstairs room`);
        else add('Square feet', 'verify', `${n(f.sqft)} sq ft: OK only if there's ${needUp ? 'an' : 'no'} upstairs room`);
      } else add('Square feet', 'pass', `${n(f.sqft)} sq ft`);
    }

    if (cfg.garage.on) {
      const min = cfg.garage.min;
      const label = `${min}-car garage`;
      const att = num(f.attachedGarage), det = num(f.detachedGarage), gs = num(f.garageSpaces);
      const spaces = gs != null ? gs : (att != null || det != null ? (att || 0) + (det || 0) : null);
      const dm = f.description.match(/\b(\d|one|single|two|double|three|triple|four)[- ]car garage|\b(double|two|2) garage/i);
      const dSpaces = dm ? (dm[1] ? (GARAGE_WORDS[dm[1].toLowerCase()] || Number(dm[1])) : 2) : null;
      if (spaces != null && spaces >= min) add(label, 'pass', `${spaces}-car garage`);
      else if (spaces != null && spaces > 0) add(label, 'fail', `${spaces}-car garage`);
      else if (dSpaces != null && dSpaces >= min) add(label, 'pass', `description mentions "${dm[0]}"`);
      else if (dSpaces != null) add(label, 'fail', `description says "${dm[0]}"`);
      else if (f.parking && !/garage/i.test(f.parking) && /carport/i.test(f.parking)) add(label, 'fail', `carport, no garage (${f.parking})`);
      else add(label, 'verify', f.parking ? `garage size not listed (Parking: ${f.parking})` : 'garage not listed');
    }

    if (cfg.leased.on) {
      const lease = landLease(f);
      if (lease.value === 'yes') add('Land lease', 'fail', `the land is leased (${lease.why})`);
      else add('Land lease', 'pass', lease.why);
    }

    if (cfg.age.on) {
      const C = cfg.age;
      const a = propertyAge(f);
      const yrs = (x) => `${x} ${x === 1 ? 'year' : 'years'} old`;
      const need = `${range(C.min, C.max)} ${C.min === 1 && C.max === 1 ? 'year' : 'years'} old`;
      if (!a) add('Property age', 'verify', 'year built not found');
      else {
        const desc = `Built ${a.yearBuilt} (${yrs(a.age)}${a.note ? ', ' + a.note : ''})`;
        if (a.age < C.min || a.age > C.max) add('Property age', 'fail', `${desc}; need ${need}`);
        else add('Property age', 'pass', desc);
      }
    }
    return out;
  }

  const FEE_PERIODS = [[/^mo|^month/i, 'month'], [/^semi|^bi-?annual/i, '6 months'], [/^quarter/i, 'quarter'], [/^ann|^year|^yr/i, 'year']];

  // "HOA fee: $1,200 annually" -> "$1,200/year"; "dues are $40 a month" -> "$40/month".
  function hoaFee(text) {
    const m = String(text || '').match(/\$\s*(\d[\d,]*(?:\.\d\d)?)\s*(?:(?:per|an?|each|every)\s+|\/\s*)?(month(?:ly)?|mo\b|semi-?annual(?:ly)?|bi-?annual(?:ly)?|quarter(?:ly)?|annual(?:ly)?|year(?:ly)?|yr\b)?/i);
    if (!m || !(num(m[1]) > 0)) return null;
    const period = m[2] && (FEE_PERIODS.find(([re]) => re.test(m[2])) || [])[1];
    return '$' + m[1].replace(/\.00$/, '') + (period ? '/' + period : '');
  }

  function wants(f, cfg) {
    const d = f.description;
    const P = f.patio;
    const out = [];
    const add = (key, name, state, why, extra) => { if (cfg.wants[key].on) out.push({ key, name, state, points: state === 'unknown' ? 0 : cfg.wants[key][state], why, ...extra }); };

    {
      const backInDesc = d.match(/screen(ed)?[- ]?(in )?(back|rear) (porch|patio|room)|(back|rear) screen(ed)?[- ]?(in )?(porch|patio|room)|screen(ed)?[- ]?(in )?(porch|patio|room|lanai)[^.]{0,60}\b(back ?yard|rear|back)\b/i);
      const anyInDesc = d.match(/screen(ed)?[- ]?(in )?(porch|patio|room|lanai|sun ?room)/i);
      const inField = has(P, /screen/i);
      if (backInDesc) add('screened', 'Screened porch on back', 'yes', `description: "${backInDesc[0]}"`);
      else if (inField && has(P, /rear|back/i)) add('screened', 'Screened porch on back', 'yes', `Patio & porch: ${P}`);
      else if (inField || anyInDesc) add('screened', 'Screened porch on back', 'partial', inField ? `Patio & porch: ${P} (location not stated)` : `description: "${anyInDesc[0]}" (location not stated)`);
      else if (P) add('screened', 'Screened porch on back', 'no', `Patio & porch: ${P}`);
      else add('screened', 'Screened porch on back', 'unknown', 'porch details not listed');
    }

    {
      const F = f.fencing;
      const fullDesc = d.match(/(fully |privacy |completely )?fenced[- ]?(in )?(back ?yard|rear yard|yard|back)|(back ?yard|yard) (is )?(fully )?fenced/i);
      const partDesc = d.match(/partial(ly)? fenced/i);
      if (fullDesc && !partDesc) add('fence', 'Fenced backyard', 'yes', `description: "${fullDesc[0]}"`);
      else if (F && /^(none|no)\b/i.test(F)) add('fence', 'Fenced backyard', partDesc ? 'partial' : 'no', `Fencing: ${F}`);
      else if (F && /partial|front/i.test(F)) add('fence', 'Fenced backyard', 'partial', `Fencing: ${F}`);
      else if (F) add('fence', 'Fenced backyard', 'yes', `Fencing: ${F}`);
      else if (partDesc) add('fence', 'Fenced backyard', 'partial', `description: "${partDesc[0]}"`);
      else add('fence', 'Fenced backyard', 'unknown', 'fencing not listed');
    }

    {
      const pDesc = d.match(/[^.]{0,30}\bpatio\b[^.]{0,30}/i);
      const deckDesc = d.match(/[^.]{0,30}\bdeck\b[^.]{0,30}/i);
      if (has(P, /patio/i)) add('patio', 'Patio for grilling', 'yes', `Patio & porch: ${P}`);
      else if (pDesc) add('patio', 'Patio for grilling', 'yes', `description: "${pDesc[0].trim()}"`);
      else if (has(P, /deck/i) || deckDesc) add('patio', 'Patio for grilling', 'partial', P && /deck/i.test(P) ? `deck only (Patio & porch: ${P})` : `deck only: "${deckDesc[0].trim()}"`);
      else if (P) add('patio', 'Patio for grilling', 'no', `Patio & porch: ${P}`);
      else add('patio', 'Patio for grilling', 'unknown', 'patio not listed');
    }

    {
      const S = [f.structures, f.exterior].filter(Boolean).join(', ');
      const sm = S.match(/shed|workshop|storage|outbuilding|barn|work ?shop/i);
      const dm = d.match(/\b(shed|workshop|work shop|storage building|outbuilding|barn)\b/i);
      if (sm) add('shed', 'Shed / workshop', 'yes', f.structures && /shed|workshop|outbuilding|barn/i.test(f.structures) ? `Additional structures: ${f.structures}` : `${S} (check it's a shed)`);
      else if (dm) add('shed', 'Shed / workshop', 'yes', `description mentions "${dm[0]}"`);
      else add('shed', 'Shed / workshop', 'unknown', 'none listed');
    }

    {
      const all = (f.allFacts + '\n' + d).replace(/fire sprinkler\w*/gi, '');
      const m = all.match(/[^\n,.]*\b(sprinkler|irrigation)[^\n,.]*/i);
      if (m) add('sprinkler', 'Sprinkler system', 'yes', m[0].trim());
      else add('sprinkler', 'Sprinkler system', 'unknown', 'none listed');
    }

    // Fact lines whose label matches keyRe and whose value matches valRe.
    const facts = (f.allFacts || '').split('\n');
    const fact = (keyRe, valRe = /./) => facts.find((l) => { const i = l.indexOf(':'); return i > 0 && keyRe.test(l.slice(0, i)) && valRe.test(l.slice(i + 1)); });
    const quote = (m) => `description: "${m[0].trim()}"`;

    {
      const w = fact(/^(water|water source|water information|irrigation|irrigation water)$/i, /\bwells?\b/i);
      const pub = fact(/^(water|water source|water information)$/i, /public|city|municipal|county|community|utility/i);
      const dm = d.match(/[^.]{0,25}\b(private well|well water|irrigation well|wells? for irrigation|on a well|deep well|shallow well)\b[^.]{0,20}/i);
      if (w) add('well', 'Well', 'yes', w);
      else if (dm) add('well', 'Well', 'yes', quote(dm));
      else if (pub) add('well', 'Well', 'no', pub);
      else add('well', 'Well', 'unknown', 'water source not listed');
    }

    {
      const dockRe = /\bdocks?\b(?!ing)/i;
      const shared = /community|shared|neighborhood|association|amenit/i;
      const fl = fact(/./, dockRe);
      const dm = d.match(/[^.]{0,30}\bdocks?\b(?!ing)[^.]{0,30}/i);
      if (fl && !shared.test(fl)) add('dock', 'Dock', 'yes', fl);
      else if (dm && !shared.test(dm[0])) add('dock', 'Dock', 'yes', quote(dm));
      else if (fl || dm) add('dock', 'Dock', 'partial', fl || quote(dm));
      else add('dock', 'Dock', 'unknown', 'none listed');
    }

    {
      const slipRe = /(?<!non[- ])\bslips?\b(?![- ]?resist)/i;
      const fl = fact(/./, slipRe);
      const dm = d.match(/[^.]{0,30}\b(boat|deeded|private|marina|wet|dry) slips?\b[^.]{0,30}/i);
      if (fl) add('slip', 'Boat slip', 'yes', fl);
      else if (dm) add('slip', 'Boat slip', 'yes', quote(dm));
      else add('slip', 'Boat slip', 'unknown', 'none listed');
    }

    {
      const fee = fact(/^(hoa fee|hoa|association fee|association fees?)$/i, /\$\s*[1-9]/);
      const has = fact(/^(has hoa|has association|association|hoa)$/i);
      const noDesc = d.match(/\bno (hoa|homeowners?'? association)\b/i);
      const dm = d.match(/[^.]{0,25}\b(hoa|homeowners?'? association)\b[^.]{0,25}/i);
      const feeDesc = d.match(/[^.]{0,40}\b(hoa|homeowners?'? association|association|regime)\b[^.]{0,60}/i);
      const yes = (why) => add('hoa', 'HOA', 'yes', why, { fee: hoaFee(fee) || hoaFee(feeDesc && feeDesc[0]) });
      if (fee) yes(fee);
      else if (has && /^[^:]*:\s*(no|none)\b/i.test(has)) add('hoa', 'HOA', 'no', has);
      else if (has && /^[^:]*:\s*yes\b/i.test(has)) yes(has);
      else if (noDesc) add('hoa', 'HOA', 'no', quote(noDesc));
      else if (dm) yes(quote(dm));
      else add('hoa', 'HOA', 'unknown', 'HOA not listed');
    }

    {
      const poolRe = /(?<!car ?)\bpools?\b(?! table)/i;
      const shared = /community|neighborhood|association|amenit|shared|subdivision|resort|hoa/i;
      const own = fact(/^(private pool|has private pool|pool features|pool)$/i, /^(?!\s*(no|none)\b)(?!.*(community|association|neighborhood|shared))/i);
      const commFact = fact(/amenit|community|association|hoa/i, poolRe) || fact(/pool/i, shared);
      const dms = [...d.matchAll(/[^.]{0,30}(?<!car ?)\bpools?\b(?! table)[^.]{0,30}/gi)].map((m) => m[0].trim());
      const ownDesc = dms.find((t) => !shared.test(t) && /in-?ground|above-?ground|private|own|backyard|heated|saltwater|salt water|screened/i.test(t));
      const commDesc = dms.find((t) => shared.test(t));
      const vague = dms.find((t) => t !== ownDesc && t !== commDesc);
      if (own) add('pool', 'Pool (at the house)', 'yes', own);
      else if (ownDesc) add('pool', 'Pool (at the house)', 'yes', `description: "${ownDesc}"`);
      else add('pool', 'Pool (at the house)', 'unknown', vague && !commFact && !commDesc ? `description: "${vague}" (check whether it is private)` : 'none listed');
      if (commFact) add('communityPool', 'Community pool', 'yes', commFact);
      else if (commDesc) add('communityPool', 'Community pool', 'yes', `description: "${commDesc}"`);
      else if (vague && !own && !ownDesc) add('communityPool', 'Community pool', 'yes', `description: "${vague}" (check whether it is shared)`);
      else add('communityPool', 'Community pool', 'unknown', 'none listed');
    }

    {
      const re = /\bclub ?houses?\b/i;
      const fl = fact(/./, re);
      const dm = d.match(/[^.]{0,30}\bclub ?houses?\b[^.]{0,30}/i);
      if (fl) add('clubhouse', 'Clubhouse', 'yes', fl);
      else if (dm) add('clubhouse', 'Clubhouse', 'yes', quote(dm));
      else add('clubhouse', 'Clubhouse', 'unknown', 'none listed');
    }
    return out;
  }

  // "123 Main St, Little River, SC 29566" -> "Little River"
  function townOf(address) {
    const parts = String(address || '').split(',').map((x) => x.trim()).filter(Boolean);
    return parts.length >= 3 ? parts[parts.length - 2] : '';
  }

  function scoreListing(f, config) {
    const cfg = normalizeConfig(config);
    const upstairs = detectUpstairs(f);
    const musts = mustHaves(f, upstairs, cfg);
    const ws = wants(f, cfg);
    const score = ws.reduce((s, w) => s + w.points, 0);
    const unknowns = ws.filter((w) => w.state === 'unknown' && cfg.wants[w.key].no !== 0).length + musts.filter((m) => m.status === 'verify').length;
    const verdict = musts.some((m) => m.status === 'fail') ? 'Rejected' : musts.some((m) => m.status === 'verify') ? 'Check' : 'Match';
    return {
      zpid: f.zpid, address: f.address, town: townOf(f.address), url: f.url, price: f.price, beds: f.beds,
      baths: f.fullBaths != null ? f.fullBaths + f.threeQBaths + 0.5 * f.halfBaths : f.bathsTotal,
      sqft: f.sqft, upstairs, musts, wants: ws, score, unknowns, verdict,
      description: f.description,
    };
  }

  function scoreDocument(doc, url, config) {
    const extras = jsonExtras(doc);
    const facts = parseListing(textLines(doc.body), { title: doc.title, url }, extras);
    return { ...scoreListing(facts, config), facts };
  }

  // Re-scores a saved result with another filter. Results saved before v1.1 have no facts and are returned as-is.
  function rescore(saved, config) {
    if (!saved.facts) return { ...saved, town: townOf(saved.address), legacy: true };
    const r = scoreListing(saved.facts, config);
    const address = saved.address || r.address;
    return { ...saved, ...r, zpid: saved.zpid, address, town: townOf(address), url: saved.url || r.url };
  }

  // Header facts for the panel and the printed list. Works on houses saved before year built was read.
  function houseInfo(r) {
    const f = r.facts || {};
    const all = f.allFacts || '';
    const yearBuilt = yearOf(f);
    const listed = num((all.match(/^Price per square foot:\s*\$\s*([\d,]+)/im) || [])[1]);
    const perSqft = listed ?? (r.price && r.sqft ? Math.round(r.price / r.sqft) : null);
    return {
      street: String(r.address || '').split(',')[0].trim(), price: r.price ?? null, sqft: r.sqft ?? null,
      beds: r.beds ?? null, baths: r.baths ?? null, perSqft, yearBuilt: yearBuilt ?? null, lat: f.lat ?? null, lng: f.lng ?? null,
    };
  }

  // Wants worth showing: the listing says something about them and they count for or against the house.
  // An HOA is always shown with its fee, even when it is worth 0 points.
  const statedWants = (r) => r.wants.filter((w) => w.state !== 'unknown' && (w.points !== 0 || feeText(w)));

  // "$85/month" next to an HOA that has one, "fee not listed" when the listing doesn't give it.
  const feeText = (w) => (w.key === 'hoa' && w.state === 'yes' ? w.fee || 'fee not listed' : '');

  const DAY = 864e5;
  const ymd = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  // Latest price change in the 14 days before `now`: { recent: true, date, price, from } or { recent: false }.
  // null when the scan didn't read a price history (houses scanned before v1.5, or a page without one).
  function priceChange(r, now = Date.now()) {
    const f = r.facts || {};
    const since = ymd(now - 14 * DAY);
    if (f.priceHistory) {
      const hist = f.priceHistory.slice().sort((a, b) => b.date.localeCompare(a.date));
      const i = hist.findIndex((h) => /price change/i.test(h.event) && h.date >= since);
      if (i < 0) return { recent: false };
      const prev = hist.slice(i + 1).find((h) => h.price != null && /listed|price change/i.test(h.event));
      return { recent: true, date: hist[i].date, price: hist[i].price ?? null, from: prev ? prev.price : null };
    }
    if (f.priceCut) {
      const seen = new Date(r.scoredAt || now);
      let y = seen.getFullYear();
      if (new Date(y, f.priceCut.month - 1, f.priceCut.day) > seen) y--;
      const date = `${y}-${String(f.priceCut.month).padStart(2, '0')}-${String(f.priceCut.day).padStart(2, '0')}`;
      if (date < since) return { recent: false };
      const price = r.price ?? null;
      return { recent: true, date, price, from: price != null && f.priceCut.amount ? price + f.priceCut.amount : null };
    }
    return null;
  }

  const shortDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
  const usd = (n) => '$' + Math.round(n).toLocaleString('en-US');

  // "Price cut Oct 28: $310,000 → $299,000 (−$11,000)"; '' when the price history wasn't read.
  function priceChangeText(r, now) {
    const pc = priceChange(r, now);
    if (!pc) return '';
    if (!pc.recent) return 'No price change in the last 2 weeks';
    if (pc.price != null && pc.from != null && pc.price !== pc.from) {
      const diff = pc.price - pc.from;
      return `Price ${diff < 0 ? 'cut' : 'raised'} ${shortDate(pc.date)}: ${usd(pc.from)} → ${usd(pc.price)} (${diff < 0 ? '−' : '+'}${usd(Math.abs(diff))})`;
    }
    return `Price changed ${shortDate(pc.date)}${pc.price != null ? ` to ${usd(pc.price)}` : ''}`;
  }

  // "Scanned Nov 2, 2026" from when the house was last read.
  const scanDateText = (r) => (r.scoredAt ? 'Scanned ' + new Date(r.scoredAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');

  // The status read at the last scan when it isn't for sale (pending, under contract, sold, off market); null otherwise.
  const goneStatus = (r) => { const st = (r.facts || {}).listingStatus; return st && st.kind !== 'active' ? st : null; };

  // Houses found by an earlier scan of a search that a later full pass (every page) didn't find:
  // { label, at, checked } where checked means the house was re-read after that pass and is still listed for sale.
  function missingFromSearch(r, searches, seenIn) {
    const seen = (seenIn || {})[r.zpid] || {};
    const houseTown = (r.town || townOf(r.address) || '').toLowerCase();
    for (const [key, at] of Object.entries(seen)) {
      const s = (searches || {})[key];
      if (!s || !s.fullAt || !(at < s.fullAt)) continue;
      // Ignore stale single-town search tags from when Zillow switched searches without reloading (e.g. Sumter house tagged under "Manning, SC").
      const label = s.label || '';
      const townMatch = label.match(/^([^,]+),\s*[A-Z]{2}\s*$/);
      const labelTown = townMatch ? townMatch[1].trim().toLowerCase() : '';
      if (houseTown && labelTown && labelTown !== houseTown && !/\b(county|parish|borough|area|metro|region)\b/i.test(labelTown) && !/^\d{5}/.test(labelTown)) continue;
      return { label: label || key, at: s.fullAt, checked: (r.scoredAt || 0) >= s.fullAt };
    }
    return null;
  }

  function searchListingUrls(doc, includeJson = true) {
    const urls = new Map();
    const add = (href) => {
      const m = href && href.match(/\/homedetails\/[^?#]*?(\d+)_zpid/);
      if (m) urls.set(m[1], new URL(href, 'https://www.zillow.com').href.split(/[?#]/)[0]);
    };
    doc.querySelectorAll('a[href*="/homedetails/"]').forEach((a) => add(a.getAttribute('href')));
    if (includeJson) findObjects(pageJson(doc), (o) => typeof o.detailUrl === 'string').forEach((o) => add(o.detailUrl));
    return [...urls.values()];
  }

  const api = { DEFAULT_CONFIG, WANTS, normalizeConfig, townOf, maxScore, describeMusts, propertyAge, rescore, textLines, parseListing, scoreListing, scoreDocument, searchListingUrls, jsonExtras, houseInfo, statedWants, feeText, priceChange, priceChangeText, scanDateText, goneStatus, missingFromSearch };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HouseScorer = api;
})(typeof self !== 'undefined' ? self : this);
