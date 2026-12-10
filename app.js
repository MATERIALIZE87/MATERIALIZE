/* Borderline — alternate-history map editor. Original code, runs entirely in the browser. */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  // ---------- projection (Equal Earth, same as the QGIS exports) ----------
  const W0 = 2000;
  const proj = d3.geoEqualEarth().fitWidth(W0, { type: 'Sphere' });
  const [[, by0], [, by1]] = d3.geoPath(proj).bounds({ type: 'Sphere' });
  const WORLD_H = by1 - by0;
  const PS = proj.scale(), PT = proj.translate();

  // ---------- state ----------
  const PALETTE = ['#c0392b','#e74c3c','#e67e22','#f1c40f','#d4ac0d','#a3c14a','#27ae60','#1e8449',
                   '#16a085','#1abc9c','#3498db','#2e6da4','#1f3a93','#5b4bc4','#8e44ad','#c2559a',
                   '#e8a0bf','#8d6e63','#5d4037','#7f8c8d','#34495e','#2c3e50','#f5f5f0','#111111'];
  const S = {
    era: '1938',
    territories: [],
    nextId: 1,
    style: { fillOp: 1, bw: 0.8, bc: '#3a3a3a', land: '#efe8d8', sea: '#a8c7dc', seaOn: true },
    ref: null,
  };
  let color = '#c0392b';
  let recent = [];
  let tool = 'paint';
  const selected = new Set();
  let hoverId = null;
  let candidate = null; // borrow preview {name, geom}
  let undoStack = [], redoStack = [];
  let version = 0;
  let dirty_ = false; // unsaved edits exist (survives restore, unlike the undo stack)

  // ---------- geometry helpers ----------
  const pathCache = new WeakMap();
  const bboxCache = new WeakMap();
  const ringArea = (r) => { let a = 0; for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return a / 2; };
  // d3 wants exterior rings clockwise and holes counter-clockwise (opposite of RFC 7946)
  const fixPoly = (p) => p.map((r, i) => { const a = ringArea(r); return (i === 0 ? a > 0 : a < 0) ? r.slice().reverse() : r; });
  function d3Geom(g) {
    return g.type === 'Polygon' ? { type: 'Polygon', coordinates: fixPoly(g.coordinates) }
                                : { type: 'MultiPolygon', coordinates: g.coordinates.map(fixPoly) };
  }
  function pathFor(g) {
    let p = pathCache.get(g);
    if (!p) { p = new Path2D(); d3.geoPath(proj, p)(d3Geom(g)); pathCache.set(g, p); }
    return p;
  }
  function bboxOf(g) {
    let b = bboxCache.get(g);
    if (!b) {
      b = [Infinity, Infinity, -Infinity, -Infinity];
      const walk = (c) => { if (typeof c[0] === 'number') { if (c[0] < b[0]) b[0] = c[0]; if (c[1] < b[1]) b[1] = c[1]; if (c[0] > b[2]) b[2] = c[0]; if (c[1] > b[3]) b[3] = c[1]; } else c.forEach(walk); };
      walk(g.coordinates); bboxCache.set(g, b);
    }
    return b;
  }
  const overlap = (a, b) => !(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]);
  const mp = (coords) => ({ type: 'MultiPolygon', coordinates: coords });
  const spherePath = (() => { const p = new Path2D(); d3.geoPath(proj, p)({ type: 'Sphere' }); return p; })();

  // ---------- batching for fast drawing ----------
  let batchVersion = -1, fillBatches = new Map(), strokeAll = null, hasOverlay = false;
  function rebuildBatches() {
    fillBatches = new Map(); strokeAll = new Path2D(); hasOverlay = S.territories.some((t) => t.overlay);
    for (const t of S.territories) {
      const key = t.color || '';
      if (!fillBatches.has(key)) fillBatches.set(key, new Path2D());
      const p = pathFor(t.geom);
      fillBatches.get(key).addPath(p);
      strokeAll.addPath(p);
    }
    batchVersion = version;
  }

  // ---------- rendering ----------
  const cv = $('#cv');
  const ctx = cv.getContext('2d');
  let cw = 800, ch = 600, dpr = 1, T = d3.zoomIdentity;
  let dirty = true;
  const requestDraw = () => { dirty = true; };

  function drawRef(c) {
    const r = S.ref; if (!r || !r.show) return;
    const w = W0 * r.scale, h = (r.img.naturalHeight / r.img.naturalWidth) * w;
    c.save(); c.globalAlpha = r.opacity; c.drawImage(r.img, r.x, r.y, w, h); c.restore();
  }

  function drawWorld(c, t, opt) {
    const st = S.style;
    if (batchVersion !== version) rebuildBatches();
    c.save();
    c.translate(t.x, t.y); c.scale(t.k, t.k);
    if (st.seaOn) { c.fillStyle = st.sea; c.fill(spherePath); }
    if (S.ref && !S.ref.above && opt.showRef) drawRef(c);
    c.lineWidth = st.bw / t.k * (opt.lineScale || 1); c.strokeStyle = st.bc; c.lineJoin = 'round';
    if (!hasOverlay) {
      // fast path: one fill per colour, one stroke for everything
      c.globalAlpha = st.fillOp;
      for (const [key, p] of fillBatches) { c.fillStyle = key || st.land; c.fill(p); }
      c.globalAlpha = 1;
      if (st.bw > 0) c.stroke(strokeAll);
    } else {
      // overlays (shapes added without cutting) must hide what is underneath, so draw in stacking order
      for (const tr of S.territories) {
        const p = pathFor(tr.geom);
        c.globalAlpha = st.fillOp; c.fillStyle = tr.color || st.land; c.fill(p); c.globalAlpha = 1;
        if (st.bw > 0) c.stroke(p);
      }
    }
    if (S.ref && S.ref.above && opt.showRef) drawRef(c);
    if (opt.ui) {
      c.lineJoin = 'round';
      if (hoverId != null) {
        const h = S.territories.find((x) => x.id === hoverId);
        if (h) { c.lineWidth = 1.6 / t.k; c.strokeStyle = '#ffffffcc'; c.stroke(pathFor(h.geom)); }
      }
      c.lineWidth = 2.4 / t.k; c.strokeStyle = '#e0a93b';
      for (const id of selected) { const s = S.territories.find((x) => x.id === id); if (s) c.stroke(pathFor(s.geom)); }
      if (candidate) {
        const p = pathFor(candidate.geom);
        c.fillStyle = '#e0a93b66'; c.fill(p);
        c.setLineDash([6 / t.k, 4 / t.k]); c.lineWidth = 2 / t.k; c.strokeStyle = '#ffd98a'; c.stroke(p); c.setLineDash([]);
      }
      c.lineWidth = 1 / t.k; c.strokeStyle = '#ffffff22'; c.stroke(spherePath);
    }
    c.restore();
  }

  function frame() {
    if (dirty) {
      dirty = false;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      drawWorld(ctx, T, { ui: true, showRef: true });
    }
    requestAnimationFrame(frame);
  }

  function resize() {
    const r = $('#stage').getBoundingClientRect();
    cw = Math.max(200, r.width); ch = Math.max(200, r.height); dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
    requestDraw();
  }

  // ---------- zoom / pan ----------
  const zoom = d3.zoom().scaleExtent([0.2, 4000])
    .filter((e) => (e.type === 'wheel' || !(tool === 'ref' && S.ref)) && (!e.ctrlKey || e.type === 'wheel') && !e.button)
    .on('zoom', (e) => { T = e.transform; requestDraw(); });
  const sel = d3.select(cv);
  sel.call(zoom).on('dblclick.zoom', null);
  function fitWorld(animate) {
    const k = Math.min(cw / W0, ch / WORLD_H) * 0.96;
    const t = d3.zoomIdentity.translate((cw - W0 * k) / 2, (ch - WORLD_H * k) / 2).scale(k);
    (animate ? sel.transition().duration(600) : sel).call(zoom.transform, t);
  }
  function gotoView(v) {
    const k = cw / (v.wfrac * W0);
    const X = PT[0] + PS * v.cx, Y = PT[1] - PS * v.cy;
    sel.transition().duration(800).call(zoom.transform, d3.zoomIdentity.translate(cw / 2 - X * k, ch / 2 - Y * k).scale(k));
  }

  // ---------- hit testing ----------
  const hitCtx = document.createElement('canvas').getContext('2d');
  function hit(x, y) {
    const wx = (x - T.x) / T.k, wy = (y - T.y) / T.k;
    for (let i = S.territories.length - 1; i >= 0; i--) {
      if (hitCtx.isPointInPath(pathFor(S.territories[i].geom), wx, wy)) return S.territories[i];
    }
    return null;
  }

  // ---------- history ----------
  const snap = () => ({ t: S.territories.map((t) => ({ ...t })), n: S.nextId });
  function pushHistory() { undoStack.push(snap()); if (undoStack.length > 100) undoStack.shift(); redoStack = []; updateHistoryButtons(); }
  function restore(s) { S.territories = s.t.map((t) => ({ ...t })); S.nextId = s.n; touched(); selected.clear(); refreshInspector(); }
  function undo() { if (!undoStack.length) return; redoStack.push(snap()); restore(undoStack.pop()); updateHistoryButtons(); }
  function redo() { if (!redoStack.length) return; undoStack.push(snap()); restore(redoStack.pop()); updateHistoryButtons(); }
  function updateHistoryButtons() { $('#undo').disabled = !undoStack.length; $('#redo').disabled = !redoStack.length; }
  let saveTimer = null;
  function touched() { dirty_ = true; version++; requestDraw(); clearTimeout(saveTimer); saveTimer = setTimeout(autosave, 1200); }

  // ---------- toast ----------
  let toastTimer;
  function toast(msg, ms = 2400) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); if (ms) toastTimer = setTimeout(() => (t.hidden = true), ms); }

  // ---------- colours ----------
  function setColor(c) {
    color = c; $('#color').value = c;
    $$('#palette .sw').forEach((b) => b.classList.toggle('on', b.dataset.c.toLowerCase() === c.toLowerCase()));
  }
  function useColor(c) {
    setColor(c); recent = [c, ...recent.filter((x) => x.toLowerCase() !== c.toLowerCase())].slice(0, 10); renderRecent();
  }
  function renderRecent() {
    const el = $('#recent'); el.innerHTML = '';
    recent.forEach((c) => { const b = document.createElement('button'); b.className = 'sw'; b.style.background = c; b.dataset.c = c; b.onclick = () => setColor(c); el.appendChild(b); });
  }
  function buildPalette() {
    const el = $('#palette');
    PALETTE.forEach((c) => { const b = document.createElement('button'); b.className = 'sw'; b.style.background = c; b.dataset.c = c; b.title = c; b.onclick = () => setColor(c); el.appendChild(b); });
    setColor(color);
  }

  // ---------- pointer interaction ----------
  let down = null;
  cv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    down = { x: e.offsetX, y: e.offsetY, moved: false, refPrev: [e.clientX, e.clientY] };
    if (tool === 'ref' && S.ref) cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    const x = e.offsetX, y = e.offsetY;
    if (down) {
      if (Math.hypot(x - down.x, y - down.y) > 4) down.moved = true;
      if (tool === 'ref' && S.ref && down.moved) {
        S.ref.x += (e.clientX - down.refPrev[0]) / T.k; S.ref.y += (e.clientY - down.refPrev[1]) / T.k;
        down.refPrev = [e.clientX, e.clientY]; requestDraw();
      }
    }
    const t = hit(x, y);
    const id = t ? t.id : null;
    if (id !== hoverId) { hoverId = id; requestDraw(); }
    const wx = (x - T.x) / T.k, wy = (y - T.y) / T.k;
    const ll = proj.invert([wx, wy]);
    $('#hover').textContent = (t ? t.name : '—') + (ll && isFinite(ll[0]) ? `   ·   ${ll[1].toFixed(1)}°, ${ll[0].toFixed(1)}°` : '');
  });
  cv.addEventListener('pointerup', (e) => {
    if (!down) return;
    const wasClick = !down.moved; down = null;
    if (!wasClick || e.button !== 0 || tool === 'ref') return;
    const t = hit(e.offsetX, e.offsetY);
    if (tool === 'paint') {
      if (!t) return;
      if (e.altKey) { setColor(t.color || S.style.land); return; }
      if (t.color === color) return;
      pushHistory(); t.color = color; useColor(color); touched();
    } else if (tool === 'select') {
      if (!t) { if (!e.shiftKey) selected.clear(); }
      else if (e.shiftKey) { selected.has(t.id) ? selected.delete(t.id) : selected.add(t.id); }
      else { selected.clear(); selected.add(t.id); }
      refreshInspector(); requestDraw();
    }
  });
  cv.addEventListener('pointerleave', () => { hoverId = null; requestDraw(); });
  cv.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const t = hit(e.offsetX, e.offsetY);
    if (t && t.color) { pushHistory(); t.color = null; touched(); }
  });

  // ---------- tools ----------
  function setTool(name) {
    tool = name;
    $$('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === name));
    cv.style.cursor = name === 'paint' ? 'crosshair' : name === 'ref' ? 'move' : 'default';
  }
  $$('.tool').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  $$('.tab').forEach((b) => (b.onclick = () => {
    $$('.tab').forEach((x) => x.classList.toggle('active', x === b));
    $$('.tabpane').forEach((p) => p.classList.toggle('active', p.id === 'pane-' + b.dataset.tab));
  }));

  // ---------- inspector ----------
  const selList = () => S.territories.filter((t) => selected.has(t.id));
  function refreshInspector() {
    const list = selList();
    $('#borrowSelRow').hidden = list.length === 0;
    $('#borrowSelName').textContent = list.length === 1 ? list[0].name : list.length + ' territories';
    if (!list.length) $('#borrowOnlySel').checked = false;
    $('#inspEmpty').hidden = list.length > 0; $('#inspBody').hidden = list.length === 0;
    if (!list.length) return;
    const one = list.length === 1;
    $('#inspName').parentElement.hidden = !one;
    if (one) $('#inspName').value = list[0].name;
    $('#inspCount').textContent = one ? '' : `${list.length} territories selected`;
    $('#inspMerge').disabled = one;
  }
  $('#inspName').onchange = (e) => { const t = selList()[0]; if (!t) return; pushHistory(); t.name = e.target.value; touched(); };
  $('#inspFill').onclick = () => { const l = selList(); if (!l.length) return; pushHistory(); l.forEach((t) => (t.color = color)); useColor(color); touched(); };
  $('#inspClear').onclick = () => { const l = selList(); if (!l.length) return; pushHistory(); l.forEach((t) => (t.color = null)); touched(); };
  $('#inspDelete').onclick = () => deleteSelected();
  function deleteSelected() {
    if (!selected.size) return; pushHistory();
    S.territories = S.territories.filter((t) => !selected.has(t.id)); selected.clear(); touched(); refreshInspector();
  }
  $('#inspMerge').onclick = () => {
    const l = selList(); if (l.length < 2) return;
    toast('Merging…', 0);
    setTimeout(() => {
      try {
        const u = polygonClipping.union(...l.map((t) => t.geom.coordinates));
        pushHistory();
        const first = l[0], idx = S.territories.indexOf(l[l.length - 1]);
        const merged = { id: S.nextId++, name: first.name, color: first.color, geom: mp(u) };
        S.territories = S.territories.filter((t) => !selected.has(t.id));
        S.territories.splice(Math.min(idx, S.territories.length), 0, merged);
        selected.clear(); selected.add(merged.id); touched(); refreshInspector(); toast('Merged');
      } catch (err) { console.error(err); toast('Could not merge those shapes'); }
    }, 30);
  };

  // ---------- map style controls ----------
  function bindStyle() {
    const st = S.style;
    $('#fillOp').oninput = (e) => { st.fillOp = e.target.value / 100; $('#oFill').textContent = e.target.value + '%'; requestDraw(); };
    $('#bw').oninput = (e) => { st.bw = e.target.value / 10; $('#oBw').textContent = st.bw.toFixed(1) + 'px'; requestDraw(); };
    $('#bc').oninput = (e) => { st.bc = e.target.value; requestDraw(); };
    $('#landColor').oninput = (e) => { st.land = e.target.value; requestDraw(); };
    $('#seaColor').oninput = (e) => { st.sea = e.target.value; requestDraw(); };
    $('#seaOn').onchange = (e) => { st.seaOn = e.target.checked; requestDraw(); };
    $('#color').oninput = (e) => setColor(e.target.value);
    $('#color').onchange = (e) => useColor(e.target.value);
  }
  function syncStyleUi() {
    const st = S.style;
    $('#fillOp').value = st.fillOp * 100; $('#oFill').textContent = Math.round(st.fillOp * 100) + '%';
    $('#bw').value = st.bw * 10; $('#oBw').textContent = st.bw.toFixed(1) + 'px';
    $('#bc').value = st.bc; $('#landColor').value = st.land; $('#seaColor').value = st.sea; $('#seaOn').checked = st.seaOn;
  }

  // ---------- in-page confirm (window.confirm is blocked in some browsers/frames) ----------
  function confirmBox(msg) {
    return new Promise((resolve) => {
      const d = $('#confirmDlg'); $('#confirmMsg').textContent = msg;
      const done = (v) => { d.close(); resolve(v); };
      $('#confirmYes').onclick = (e) => { e.preventDefault(); done(true); };
      d.oncancel = () => resolve(false);
      d.onclose = () => resolve(false);
      d.querySelector('button[value=no]').onclick = (e) => { e.preventDefault(); done(false); };
      d.showModal();
    });
  }

  // ---------- eras / base map ----------
  const eraKeys = () => Object.keys(window.ERAS);
  function fillEraSelect(sel_) { sel_.innerHTML = ''; eraKeys().forEach((k) => { const o = document.createElement('option'); o.value = k; o.textContent = window.ERAS[k].label; sel_.appendChild(o); }); }
  function loadBase(key) {
    S.era = key;
    S.territories = window.ERAS[key].features.map((f) => ({ id: S.nextId++, name: f.n, color: null, geom: f.g }));
    selected.clear(); undoStack = []; redoStack = []; updateHistoryButtons(); touched(); dirty_ = false; refreshInspector();
  }
  $('#baseEra').onchange = async (e) => {
    const want = e.target.value;
    if (dirty_ && !(await confirmBox('Switching the base map discards your edits (Save first if you want to keep them). Continue?'))) { e.target.value = S.era; return; }
    candidate = null; borrowPick = -1; $('#borrowAdd').disabled = true;
    loadBase(want); renderBorrowList();
  };

  // ---------- borrow borders ----------
  let borrowPick = -1;
  function renderBorrowList() {
    const era = window.ERAS[$('#borrowEra').value];
    const q = $('#borrowSearch').value.trim().toLowerCase();
    const el = $('#borrowList'); el.innerHTML = '';
    era.features.map((f, i) => [f, i]).filter(([f]) => !q || f.n.toLowerCase().includes(q))
      .sort((a, b) => a[0].n.localeCompare(b[0].n)).slice(0, 400).forEach(([f, i]) => {
        const d = document.createElement('div'); d.textContent = f.n; d.dataset.i = i; if (i === borrowPick) d.className = 'on';
        d.onclick = () => pickBorrow(i); el.appendChild(d);
      });
  }
  function pickBorrow(i) {
    const era = window.ERAS[$('#borrowEra').value]; const f = era.features[i];
    borrowPick = i; candidate = { name: f.n, geom: f.g };
    $('#borrowAdd').disabled = false;
    $('#borrowHint').textContent = `${f.n} — ${era.label}`;
    renderBorrowList(); requestDraw();
    const b = bboxOf(f.g), c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    const p = proj(c); if (p) {
      const pw = d3.geoPath(proj).bounds(d3Geom(f.g)); const bw = Math.max(40, pw[1][0] - pw[0][0]), bh = Math.max(30, pw[1][1] - pw[0][1]);
      const k = Math.min(cw / bw, ch / bh) * 0.5;
      const cx = (pw[0][0] + pw[1][0]) / 2, cy = (pw[0][1] + pw[1][1]) / 2;
      sel.transition().duration(700).call(zoom.transform, d3.zoomIdentity.translate(cw / 2 - cx * k, ch / 2 - cy * k).scale(Math.max(0.2, Math.min(k, 60))));
    }
  }
  $('#borrowEra').onchange = () => { borrowPick = -1; candidate = null; $('#borrowAdd').disabled = true; $('#borrowHint').textContent = ''; renderBorrowList(); requestDraw(); };
  $('#borrowSearch').oninput = renderBorrowList;
  $('#borrowAdd').onclick = () => {
    if (!candidate) return;
    const cand = candidate, cut = $('#borrowCut').checked;
    const col = $('#borrowCurrent').checked ? color : PALETTE[(S.nextId * 5) % PALETTE.length];
    toast('Adding…', 0);
    setTimeout(() => {
      try {
        pushHistory();
        if (cut) {
          const cb = bboxOf(cand.geom); const out = [];
          const onlySel = $('#borrowOnlySel').checked && selected.size > 0;
          for (const t of S.territories) {
            if ((onlySel && !selected.has(t.id)) || !overlap(bboxOf(t.geom), cb)) { out.push(t); continue; }
            const d = polygonClipping.difference(t.geom.coordinates, cand.geom.coordinates);
            if (d.length) out.push({ ...t, geom: mp(d) });
          }
          S.territories = out;
        }
        const era = window.ERAS[$('#borrowEra').value].label;
        const nt = { id: S.nextId++, name: `${cand.name} (${era})`, color: col, geom: cand.geom, overlay: !cut || ($('#borrowOnlySel').checked && selected.size > 0) };
        S.territories.push(nt);
        candidate = null; borrowPick = -1; $('#borrowAdd').disabled = true; $('#borrowHint').textContent = '';
        selected.clear(); selected.add(nt.id); touched(); refreshInspector(); renderBorrowList(); toast('Added ' + cand.name);
      } catch (err) { console.error(err); undo(); toast('That shape could not be cut — try without "Cut the shape out"'); }
    }, 30);
  };

  // ---------- reference image ----------
  function loadRefFile(file) {
    if (!file) return;
    const img = new Image();
    img.onload = () => { S.ref = { img, x: 0, y: 0, scale: 1, opacity: 0.5, above: true, show: true }; syncRefUi(); requestDraw(); setTool('ref'); toast('Reference loaded — drag to align, or use the scale slider'); };
    img.src = URL.createObjectURL(file);
  }
  function syncRefUi() {
    const r = S.ref; if (!r) return;
    $('#refOp').value = r.opacity * 100; $('#oRef').textContent = Math.round(r.opacity * 100) + '%';
    $('#refScale').value = r.scale * 100; $('#oRefS').textContent = Math.round(r.scale * 100) + '%';
    $('#refAbove').checked = r.above; $('#refShow').checked = r.show;
  }
  $('#refFile').onchange = (e) => loadRefFile(e.target.files[0]);
  $('#refOp').oninput = (e) => { if (!S.ref) return; S.ref.opacity = e.target.value / 100; $('#oRef').textContent = e.target.value + '%'; requestDraw(); };
  $('#refScale').oninput = (e) => { if (!S.ref) return; S.ref.scale = e.target.value / 100; $('#oRefS').textContent = e.target.value + '%'; requestDraw(); };
  $('#refAbove').onchange = (e) => { if (S.ref) { S.ref.above = e.target.checked; requestDraw(); } };
  $('#refShow').onchange = (e) => { if (S.ref) { S.ref.show = e.target.checked; requestDraw(); } };
  $('#refRemove').onclick = () => { S.ref = null; requestDraw(); };
  $('#stage').addEventListener('dragover', (e) => e.preventDefault());
  $('#stage').addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f && f.type.startsWith('image/')) loadRefFile(f); });

  // ---------- views ----------
  function buildViews() {
    const el = $('#viewList');
    const w = document.createElement('button'); w.textContent = 'Whole world'; w.onclick = () => fitWorld(true); el.appendChild(w);
    (window.VIEWS || []).forEach((v) => { const b = document.createElement('button'); b.textContent = v.name; b.onclick = () => gotoView(v); el.appendChild(b); });
  }

  // ---------- save / open / autosave ----------
  function serialize() { return { v: 1, era: S.era, nextId: S.nextId, style: S.style, color, territories: S.territories.map((t) => ({ id: t.id, name: t.name, color: t.color, geom: t.geom, overlay: !!t.overlay })) }; }
  function applyProject(d) {
    S.era = d.era; S.nextId = d.nextId; Object.assign(S.style, d.style);
    S.territories = d.territories.map((t) => ({ id: t.id, name: t.name, color: t.color, geom: t.geom, overlay: !!t.overlay }));
    if (d.color) setColor(d.color);
    selected.clear(); undoStack = []; redoStack = []; updateHistoryButtons(); syncStyleUi(); $('#baseEra').value = S.era; touched();
    dirty_ = S.territories.some((t) => t.color || t.overlay) || S.territories.length !== window.ERAS[S.era].features.length;
    refreshInspector();
  }
  function autosave() {
    try { localStorage.setItem('borderline-autosave', JSON.stringify(serialize())); }
    catch (e) { try { localStorage.removeItem('borderline-autosave'); } catch (e2) { /* blocked */ } } // never leave an older save behind that would restore stale state
  }
  $('#save').onclick = () => {
    dirty_ = false;
    const blob = new Blob([JSON.stringify(serialize())], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'borderline-project.json'; a.click();
  };
  $('#load').onclick = () => $('#loadFile').click();
  $('#loadFile').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { applyProject(JSON.parse(await f.text())); toast('Project opened'); } catch (err) { toast('That file is not a Borderline project'); }
    e.target.value = '';
  };

  // ---------- export ----------
  $('#exportBtn').onclick = () => $('#exportDlg').showModal();
  $('#exGo').onclick = (e) => { e.preventDefault(); $('#exportDlg').close(); setTimeout(doExport, 60); };
  function doExport() {
    const frame_ = $('#exFrame').value, aspectSel = $('#exAspect').value;
    const outW = Math.min(10000, Math.max(400, +$('#exWidth').value || 4724));
    const transparent = $('#exTransparent').checked, showRef = $('#exRef').checked;
    const lineScale = Math.max(0, +$('#exLine').value || 0);
    let outH, t;
    const natural = frame_ === 'view' ? cw / ch : W0 / WORLD_H;
    const aspect = aspectSel === 'keep' ? natural : +aspectSel;
    outH = Math.round(outW / aspect);
    const c = document.createElement('canvas'); c.width = outW; c.height = outH;
    const x = c.getContext('2d');
    if (!transparent) { x.fillStyle = '#ffffff'; x.fillRect(0, 0, outW, outH); }
    if (frame_ === 'view') {
      const s = outW / cw;
      x.translate(outW / 2, outH / 2); x.scale(s, s); x.translate(-cw / 2, -ch / 2);
      drawWorld(x, T, { ui: false, showRef, lineScale });
    } else {
      const k = Math.min(outW / W0, outH / WORLD_H);
      t = { x: (outW - W0 * k) / 2, y: (outH - WORLD_H * k) / 2, k };
      drawWorld(x, t, { ui: false, showRef, lineScale });
    }
    c.toBlob((b) => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `borderline-${outW}x${outH}.png`; a.click();
      toast(`Exported ${outW} × ${outH}px`);
    }, 'image/png');
  }

  // ---------- keyboard ----------
  window.addEventListener('keydown', (e) => {
    if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.type !== 'range') return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); }
    else if (k === 'b') setTool('paint');
    else if (k === 'v') setTool('select');
    else if (k === 'r') setTool('ref');
    else if (k === 'delete') deleteSelected();
    else if (k === 'escape') { selected.clear(); candidate = null; refreshInspector(); requestDraw(); }
  });
  $('#undo').onclick = undo; $('#redo').onclick = redo;

  // ---------- init ----------
  fillEraSelect($('#baseEra')); fillEraSelect($('#borrowEra'));
  $('#borrowEra').value = 'today';
  buildPalette(); bindStyle(); buildViews(); setTool('paint');
  window.addEventListener('resize', resize);
  resize(); fitWorld(false);
  let restored = false;
  try {
    const raw = localStorage.getItem('borderline-autosave');
    if (raw) { applyProject(JSON.parse(raw)); restored = true; }
  } catch (e) { /* ignore */ }
  if (!restored) { $('#baseEra').value = '1938'; loadBase('1938'); }
  renderBorrowList(); updateHistoryButtons();
  if (restored) toast('Restored your last session');
  requestAnimationFrame(frame);
  window.__borderline = { S, proj, get T() { return T; }, gotoView, fitWorld, setColor, hit, doExport };
})();
