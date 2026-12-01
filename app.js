/*
 * PDF Merge — application logic
 *
 * ES module importing { t, applyStaticI18n } from ./i18n.js; translates the
 * static markup on boot, then runs inside an IIFE. All user-facing strings
 * go through t().
 *
 * Storage: localStorage key 'pdfmerge:theme' (light/dark theme only).
 * Deps: pdf-lib and pdf.js (pdfjs-dist) — loaded as globals via CDN <script>
 * tags (PDFLib, pdfjsLib).
 */

import { t, applyStaticI18n } from './i18n.js';

applyStaticI18n();

(function () {
  'use strict';
  // Pull pdf-lib's classes out of the global PDFLib object (loaded via CDN).
  // PDFDocument builds the output file; degrees() converts rotation angles.
  const { PDFDocument, degrees } = PDFLib;
  // Tell PDF.js where to find its worker script — required for rendering previews.
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/pdf.worker.min.js';

  // --- Grab references to the page elements we'll need ---
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('fileInput');
  const toolbar = document.getElementById('toolbar');
  const pagesSection = document.getElementById('pagesSection');
  const fileGroups = document.getElementById('fileGroups');
  const pageCount = document.getElementById('pageCount');
  const status = document.getElementById('status');
  const statusText = document.getElementById('statusText');
  const toast = document.getElementById('toast');
  const downloadBtn = document.getElementById('downloadBtn');
  const clearBtn = document.getElementById('clearBtn');

  // Our list of loaded files. Each entry looks like:
  // { id, name, libDoc, pdfDoc, entries: [{pageIdx, rotation, deleted}], version, standard }
  //   libDoc  = pdf-lib document (used to build the merged output)
  //   pdfDoc  = PDF.js document (used to render page thumbnails)
  let files = [];
  let uid = 0; // counter so every uploaded file gets a unique id

  /**
   * Show a small toast notification that auto-hides after ~3.2s.
   * * @param {string} msg - text shown in the toast
   * * Side effect: resets any pending hide timer (toast._t).
   */
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(toast._t); // cancel any toast timer already running
    toast._t = setTimeout(() => toast.classList.remove('show'), 3200);
  }
  /**
   * Toggle the "working…" status pill, optionally updating its label.
   * * @param {boolean} on - whether the pill is visible
   * * @param {string} [text] - new status text; previous text kept when omitted
   */
  function setStatus(on, text) {
    status.classList.toggle('visible', on);
    if (text) statusText.textContent = text;
  }

  /* ---------- Upload ---------- */
  // Clicking the dropzone opens the hidden file picker.
  dropzone.addEventListener('click', () => fileInput.click());
  // Keyboard users can press Enter/Space on the dropzone to open the picker.
  dropzone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  // Clear the input afterwards so choosing the same file twice still fires "change".
  fileInput.addEventListener('change', e => { addFiles(e.target.files); fileInput.value = ''; });

  // Drag-over events: highlight the dropzone. preventDefault is required —
  // without it the browser would open the dropped file instead of letting
  // our code handle it.
  ['dragenter', 'dragover'].forEach(ev => dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach(ev => dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.remove('dragover'); }));
  dropzone.addEventListener('drop', e => { addFiles(e.dataTransfer.files); });

  /**
   * Filter a dropped/picked FileList down to PDFs and load each one.
   * * Files are loaded sequentially so the status message stays accurate.
   * * @param {FileList|File[]} fileList - candidate files
   * * Side effect: pushes onto `files`, shows toast/status, calls renderAll().
   */
  async function addFiles(fileList) {
    const pdfs = [...fileList].filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (!pdfs.length) { showToast(t('toast.noPdfs')); return; }
    // Load them one at a time so the status message stays accurate.
    for (const f of pdfs) await loadFile(f);
    renderAll(); // redraw the page list once everything is loaded
  }

  /**
   * Return the first capture group of a regex match, trimmed, or null.
   * * @param {string} xmp - XMP metadata string to search
   * * @param {RegExp} re - regex containing one capture group
   * * @returns {string|null}
   */
  function xmpGet(xmp, re) {
    const m = String(xmp).match(re);
    return m ? m[1].trim() : null;
  }

  /**
   * Detect declared PDF version (from the "%PDF-x.y" header) and
   * * self-declared standards (PDF/A, PDF/X, PDF/UA, PDF/VT, PDF/E)
   * * parsed out of the XMP metadata stream.
   * * Note: XMP is self-declared — a file claiming PDF/A may not be conformant.
   * * @param {ArrayBuffer} buf - raw PDF bytes
   * * @param {object} pdfDoc - PDF.js document (used for getMetadata)
   * * @returns {Promise<{version: string|null, standard: string|null}>}
   */
  async function detectPdfInfo(buf, pdfDoc) {
    const info = { version: null, standard: null };
    try {
      // PDF files start with a "%PDF-x.y" comment — read the first KB and regex it.
      const head = new TextDecoder('latin1').decode(new Uint8Array(buf.slice(0, 1024)));
      const m = head.match(/%PDF-(\d+\.\d+)/);
      if (m) info.version = 'PDF ' + m[1];
    } catch (_) {}
    try {
      // XMP is XML metadata embedded in the file. pdf.js returns it via getMetadata().
      const meta = await pdfDoc.getMetadata();
      let xmp = meta && meta.metadata && meta.metadata.XMP;
      if (!xmp) return info;
      // Depending on the build, XMP may arrive as bytes — decode if needed.
      if (xmp instanceof Uint8Array) xmp = new TextDecoder().decode(xmp);
      // Look for standard identifiers: PDF/A, PDF/X, PDF/UA, PDF/VT, PDF/E.
      const standards = [];
      const part = xmpGet(xmp, /pdfaid:part[^>]*>(\d+)</) || xmpGet(xmp, /pdfaid:part="(\d+)"/);
      const conf = xmpGet(xmp, /pdfaid:conformance[^>]*>([A-Za-z])</) || xmpGet(xmp, /pdfaid:conformance="([A-Za-z])"/);
      if (part) standards.push(`PDF/A-${part}${conf ? conf.toLowerCase() : ''}`);
      const x = xmpGet(xmp, /pdfxid:GTS_PDFXVersion[^>]*>([^<]+)</) || xmpGet(xmp, /pdfxid:GTS_PDFXVersion="([^"]+)"/);
      if (x) standards.push(x);
      const ua = xmpGet(xmp, /pdfuaid:part[^>]*>(\d+)</) || xmpGet(xmp, /pdfuaid:part="(\d+)"/);
      if (ua) standards.push(`PDF/UA-${ua}`);
      const vt = xmpGet(xmp, /pdfvtid:PDFVTVersion[^>]*>([^<]+)</);
      if (vt) standards.push('PDF/VT ' + vt.trim());
      const e = xmpGet(xmp, /pdfe:ISO_PDFEVersion[^>]*>([^<]+)</) || xmpGet(xmp, /pdfe:ISO_PDFEVersion="([^"]+)"/);
      if (e) standards.push(e.trim());
      if (standards.length) info.standard = standards.join(' · ');
    } catch (_) {}
    return info;
  }

  /**
   * Load one PDF file: parse it with BOTH libraries — pdf-lib for building the
   * * merged output and PDF.js for rendering thumbnails — then detect its
   * * version/standard and store a file record in `files`.
   * * @param {File} file - the PDF File object to load
   * * @returns {Promise<void>} resolves even on failure; shows a toast instead
   * * Side effect: pushes onto `files`, toggles the status pill.
   */
  async function loadFile(file) {
    setStatus(true, t('status.loading', { name: file.name }));
    try {
      const buf = await file.arrayBuffer(); // read the whole file into memory
      const libDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
      const pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
      const info = await detectPdfInfo(buf, pdfDoc);

      // Create one entry per page. rotation tracks user-applied 90° turns;
      // deleted marks pages the user wants excluded from the output.
      // entries order = merge order; 'deleted' only hides a page from output,
      // it does not remove it from the list (so it can be restored).
      const entries = [];
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        entries.push({ pageIdx: i - 1, rotation: 0, deleted: false });
      }
      files.push({ id: ++uid, name: file.name, libDoc, pdfDoc, entries, version: info.version, standard: info.standard });
    } catch (err) {
      console.error(err);
      showToast(t('toast.badPdf', { name: file.name }));
    } finally {
      setStatus(false); // finally{} runs whether load succeeded or failed
    }
  }

  /* ---------- Rendering ---------- */
  // What is currently being dragged: either a whole file or a single page.
  // Shape: { type: 'file'|'page', file, idx? }
  let dragData = null;

  /**
   * Remove every temporary "drop here" slot indicator from the page list.
   * * @returns {void}
   * * Side effect: removes .drop-slot nodes and clears fileGroups._drop.
   */
  function clearDropIndicators() {
    fileGroups.querySelectorAll('.drop-slot').forEach(el => el.remove());
    fileGroups._drop = null;
  }

  /**
   * Move one page entry within/across files' entry lists.
   * * Compensates the target index when removing before it in the same list,
   * * treats same-position drops as a no-op, and drops a file whose last page
   * * was moved away.
   * * @param {object} src - source file record
   * * @param {number} si - index of the entry inside src.entries
   * * @param {object} dst - destination file record
   * * @param {number} di - insertion index inside dst.entries
   * * @returns {void}
   * * Side effect: mutates src.entries/dst.entries; may remove src from `files`.
   */
  function movePageEntry(src, si, dst, di) {
    let idx = di;
    // Removing an item before the target shifts the target index down by one.
    if (src === dst && si < idx) idx--;
    if (src === dst && si === idx) return; // dropped in the same spot — nothing to do
    const [entry] = src.entries.splice(si, 1); // take the page out…
    dst.entries.splice(idx, 0, entry);        // …and insert it at the new spot
    if (src !== dst && src.entries.length === 0) files = files.filter(x => x !== src);
  }

  /**
   * Move a whole file record to a new position in the `files` array.
   * * @param {object} srcFile - file record to move
   * * @param {number} insertIndex - target position in `files`
   * * @returns {void}
   * * Side effect: reorders `files`; no-op when srcFile isn't loaded.
   */
  function applyFileMove(srcFile, insertIndex) {
    const fi = files.indexOf(srcFile);
    if (fi < 0) return;
    const [mv] = files.splice(fi, 1); // remove it…
    let at = insertIndex;
    if (fi < at) at--; // same index-shift rule as above
    files.splice(at, 0, mv); // …and re-insert at the target position
  }

  /**
   * Create the dashed "Drop here" placeholder shown while dragging.
   * * @param {'page'|'file'} kind - what kind of drop this slot accepts
   * * @param {number} index - insertion index the slot represents
   * * @param {string} label - visible text inside the slot
   * * @returns {HTMLElement} the slot element; drop target stored on _dropInfo
   */
  function makeDropSlot(kind, index, label) {
    const slot = document.createElement('div');
    slot.className = 'drop-slot' + (kind === 'file' ? ' drop-slot-file' : '');
    slot.textContent = label;
    slot._dropInfo = { kind, index }; // remember what kind of drop this slot accepts
    return slot;
  }

  /**
   * Rebuild the whole file/page list UI from scratch whenever `files` changes.
   * * Wipe-and-recreate is fine for the small lists this app handles.
   * * @returns {void}
   * * Side effect: rewrites fileGroups/pageCount/toolbar DOM and recomputes
   * * the kept/total merge summary; `seq` numbers kept pages in merge order.
   */
  function renderAll() {
    const hasFiles = files.length > 0;
    toolbar.classList.toggle('visible', hasFiles);
    pagesSection.classList.toggle('visible', hasFiles);
    fileGroups.innerHTML = '';

    let total = 0, kept = 0, seq = 0;
    files.forEach(f => {
      // Each uploaded file becomes a "file-group" block containing its pages.
      const group = document.createElement('div');
      group.className = 'file-group';
      group._f = f; // remember which file this DOM node represents

      // Drop target: a slot marks where the dragged page/document will land.
      group.addEventListener('dragover', e => {
        if (!dragData) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        if (e.target.closest('.drop-slot') && group.contains(e.target.closest('.drop-slot'))) return;
        clearDropIndicators();
        if (dragData.type === 'page') {
          // Page drag: figure out which position in this file's grid the
          // cursor is over (before or after the hovered page card).
          const card = e.target.closest('.page-card');
          const grid = group.querySelector('.page-grid');
          let index = f.entries.length;
          if (card && group.contains(card)) {
            const r = card.getBoundingClientRect();
            index = card._idx + (e.clientX < r.left + r.width / 2 ? 0 : 1);
          }
          const kids = [...grid.children].filter(el => !el.classList.contains('drop-slot'));
          const slot = makeDropSlot('page', index, t('drop.page'));
          if (kids[index]) grid.insertBefore(slot, kids[index]);
          else grid.appendChild(slot);
          group._drop = slot._dropInfo;
        } else {
          // File drag: mark a slot before or after this whole file group.
          const r = group.getBoundingClientRect();
          const index = files.indexOf(f) + (e.clientY < r.top + r.height / 2 ? 0 : 1);
          const slot = makeDropSlot('file', index, t('drop.doc'));
          fileGroups.insertBefore(slot, fileGroups.children[index] || null);
          group._drop = slot._dropInfo;
        }
      });
      group.addEventListener('drop', e => {
        if (!dragData || !group._drop) return;
        e.preventDefault();
        e.stopPropagation();
        const d = group._drop;
        group._drop = null;
        clearDropIndicators();
        // Apply whichever move the slot described, then redraw.
        if (d.kind === 'page') movePageEntry(dragData.file, dragData.idx, f, d.index);
        else applyFileMove(dragData.file, d.index);
        renderAll();
      });
      group.addEventListener('dragleave', e => {
        if (e.relatedTarget && fileGroups.contains(e.relatedTarget)) return;
        clearDropIndicators();
      });

      const fname = document.createElement('div');
      fname.className = 'fname';
      fname.draggable = true; // the whole header row can be dragged to reorder files
      fname.title = t('fname.drag');
      const keptCount = f.entries.filter(e => !e.deleted).length;
      const meta = [f.version, f.standard].filter(Boolean).join(' · ');
      fname.innerHTML = `<span class="fname-label"><span class="drag-handle" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/></svg></span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg><span>${escapeHtml(f.name)}</span></span><span class="pages-n">${t('file.pagesShort', { kept: keptCount, total: f.entries.length })}</span>${meta ? `<span class="ver-badge">${escapeHtml(meta)}</span>` : ''}`;
      fname.addEventListener('dragstart', e => {
        // Don't start a file drag when the user grabbed a button instead.
        if (e.target.closest('button')) { e.preventDefault(); return; }
        dragData = { type: 'file', file: f };
        e.dataTransfer.setData('text/plain', 'file');
        e.dataTransfer.effectAllowed = 'move';
        group.classList.add('dragging');
      });
      fname.addEventListener('dragend', () => {
        dragData = null;
        group.classList.remove('dragging');
        clearDropIndicators();
      });
      // "Remove" button deletes this file from our list and redraws.
      const rm = document.createElement('button');
      rm.className = 'btn btn-danger rm-file';
      rm.type = 'button';
      rm.textContent = t('card.remove');
      rm.setAttribute('aria-label', t('card.removeAria', { name: f.name }));
      rm.onclick = () => { files = files.filter(x => x !== f); renderAll(); };
      fname.appendChild(rm);
      group.appendChild(fname);

      // The grid of page thumbnails for this file.
      const grid = document.createElement('div');
      grid.className = 'page-grid';

      f.entries.forEach((entry, idx) => {
        // seq numbers only the pages that will actually be merged,
        // so "#3" on screen matches position 3 in the output.
        const ord = entry.deleted ? 0 : ++seq;
        grid.appendChild(buildPageCard(f, entry, idx, ord));
      });
      group.appendChild(grid);
      fileGroups.appendChild(group);

      total += f.entries.length;
      kept += keptCount;
    });

    pageCount.textContent = hasFiles ? t('count.mergeSummary', { kept, total }) : '';
    downloadBtn.disabled = kept === 0; // can't export with zero pages
  }

  // The inter-document drop slot lives between file groups, so handle
  // file-type drops here where group-level listeners can't see them.
  fileGroups.addEventListener('dragover', e => {
    if (!dragData || dragData.type !== 'file') return;
    const slot = e.target.closest('.drop-slot');
    if (!slot || !fileGroups.contains(slot)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    fileGroups._drop = slot._dropInfo;
  });
  fileGroups.addEventListener('drop', e => {
    const d = fileGroups._drop;
    if (!d) return;
    e.preventDefault();
    fileGroups._drop = null;
    clearDropIndicators();
    if (d.kind === 'file') applyFileMove(dragData.file, d.index);
    renderAll();
  });

  /**
   * Escape user-controlled text before inserting it into HTML, so a filename
   * * like "<img onerror=…>.pdf" can't inject markup.
   * * @param {string} s - raw text to escape
   * * @returns {string} HTML-safe string
   */
  function escapeHtml(s) { return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

  /**
   * Render a page to a PNG data-URL thumbnail, cached per page+rotation in
   * * entry.thumbs so re-renders (e.g. after rotating) skip unchanged pages.
   * * User rotation is baked into a second canvas, filled with the theme's
   * * thumbnail background so rotated corners aren't black.
   * * @param {object} f - file record (uses f.pdfDoc)
   * * @param {object} entry - page entry ({pageIdx, rotation, thumbs})
   * * @param {number} [px=320] - target longest-side size in px (scale capped at 2×)
   * * @returns {Promise<string|null>} PNG data-URL, or null on render failure
   */
  async function renderThumb(f, entry, px = 320) {
    entry.thumbs = entry.thumbs || {};
    const key = `${px}r${entry.rotation || 0}`;
    if (entry.thumbs[key]) return entry.thumbs[key];
    try {
      const page = await f.pdfDoc.getPage(entry.pageIdx + 1); // PDF.js pages are 1-based
      const base = page.getViewport({ scale: 1 });
      // Pick a scale so the longest side is about px pixels (capped at 2×).
      const scale = Math.min(2, px / Math.max(base.width, base.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;

      // If the user rotated this page, bake that rotation into a second canvas.
      const rot = ((entry.rotation || 0) % 360 + 360) % 360;
      let out = canvas;
      if (rot) {
        const swap = rot === 90 || rot === 270; // 90°/270° swap width and height
        const rc = document.createElement('canvas');
        rc.width = swap ? canvas.height : canvas.width;
        rc.height = swap ? canvas.width : canvas.height;
        const rctx = rc.getContext('2d');
        // Fill with the theme's thumbnail background so rotated corners aren't black.
        rctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--thumb-bg').trim() || '#f1ece4';
        rctx.fillRect(0, 0, rc.width, rc.height);
        rctx.translate(rc.width / 2, rc.height / 2); // move origin to center…
        rctx.rotate(rot * Math.PI / 180);            // …rotate…
        rctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2); // …draw centered
        out = rc;
      }
      entry.thumbs[key] = out.toDataURL('image/png');
      return entry.thumbs[key];
    } catch (e) {
      return null; // preview is best-effort; a failure just shows "preview n/a"
    }
  }

  /**
   * Build one draggable page card: thumbnail, page-number badge, rotation badge.
   * * Clicking opens the detail dialog; dragging moves the page within/across files.
   * * @param {object} f - file record the page belongs to
   * * @param {object} entry - page entry ({pageIdx, rotation, deleted})
   * * @param {number} idx - index of entry inside f.entries
   * * @param {number} ord - 1-based merge-order number (0 when deleted)
   * * @returns {HTMLElement} the card element
   */
  function buildPageCard(f, entry, idx, ord) {
    const card = document.createElement('div');
    card.className = 'page-card' + (entry.deleted ? ' deleted' : '') + (entry.rotation ? ' rotated' : '');
    card.draggable = true;
    card._idx = idx; // remember this card's position inside f.entries

    const wrap = document.createElement('div');
    wrap.className = 'thumb-wrap';
    wrap.innerHTML = '<div class="spinner"></div>'; // placeholder while rendering
    card.appendChild(wrap);

    /**
     * Swap the spinner placeholder for the rendered thumbnail image.
     * * @param {string} src - PNG data-URL
     * * Side effect: rewrites the .thumb-wrap contents.
     */
    const showThumb = (src) => {
      wrap.innerHTML = '';
      const img = document.createElement('img');
      img.src = src;
      img.alt = t('page.alt', { n: entry.pageIdx + 1 });
      img.draggable = false; // don't let the <img> swallow the card's drag
      wrap.appendChild(img);
    };
    renderThumb(f, entry).then(src => {
      if (!wrap.isConnected) return; // card was removed while rendering — bail out
      if (src) showThumb(src);
      else wrap.innerHTML = `<span class="thumb-fallback">${t('thumb.na')}</span>`;
    });

    // Top-left badge: "#3" for kept pages, "✕" for deleted ones.
    const pnum = document.createElement('span');
    pnum.className = 'pnum'; pnum.textContent = entry.deleted ? '✕' : '#' + ord;
    // Top-right badge: shows the rotation angle when non-zero.
    const rotBadge = document.createElement('span');
    rotBadge.className = 'rot-badge'; rotBadge.textContent = entry.rotation ? `${entry.rotation}°` : '';
    card.appendChild(pnum); card.appendChild(rotBadge);

    // Clicking a card opens the detail dialog (rotate/delete controls).
    card.addEventListener('click', () => openPageDialog(f, entry, idx));

    // Dragging a card moves that page within/across files.
    card.addEventListener('dragstart', e => {
      dragData = { type: 'page', file: f, idx };
      e.dataTransfer.setData('text/plain', 'page');
      e.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      dragData = null;
      clearDropIndicators();
    });
    return card;
  }

  /* ---------- Merge ---------- */
  /**
   * Build the final merged PDF: copy every kept page, in `files`/`entries`
   * * order, into one new document, stacking the user's rotation on top of
   * * each page's existing rotation.
   * * @returns {Promise<Uint8Array>} serialized PDF bytes
   * * Side effect: flattens each source doc's form fields (mutates libDoc)
   * * so fields from different files don't collide.
   */
  async function mergePdf() {
    const out = await PDFDocument.create(); // brand-new empty PDF
    out.setProducer('pdf-toolkit (pdf-lib)');
    out.setCreator('pdf-toolkit');

    for (const f of files) {
      // Flatten forms so fields from different files don't collide.
      try { f.libDoc.getForm().flatten(); } catch (_) {}
      // Only pages not marked deleted make it into the output.
      for (const e of f.entries.filter(e => !e.deleted)) {
        const [copied] = await out.copyPages(f.libDoc, [e.pageIdx]);
        // Add the user's rotation on top of whatever rotation the page had.
        const baseRot = copied.getRotation().angle;
        copied.setRotation(degrees((baseRot + e.rotation) % 360));
        out.addPage(copied);
      }
    }
    return out.save({ useObjectStreams: true });
  }

  /* ---------- Page dialog ---------- */
  // The modal that opens when you click a page card.
  const pageDialog = document.getElementById('pageDialog');
  const dlgImg = document.getElementById('dlgImg');
  const dlgKicker = document.getElementById('dlgKicker');
  const dlgTitle = document.getElementById('dlgTitle');
  const dlgMeta = document.getElementById('dlgMeta');
  const dlgRotate = document.getElementById('dlgRotate');
  const dlgDelete = document.getElementById('dlgDelete');
  let dlgCtx = null; // which file+page the dialog is currently editing

  /**
   * Update the dialog's text and button styles to match the page's current state.
   * * Requires dlgCtx set by openPageDialog.
   * * @returns {void}
   */
  function refreshDlg() {
    const { f, entry } = dlgCtx;
    dlgDelete.textContent = t(entry.deleted ? 'dlg.restore' : 'dlg.delete');
    dlgDelete.classList.toggle('btn-danger', !entry.deleted);
    dlgDelete.classList.toggle('btn-ghost', entry.deleted);
    const dims = entry._dims ? ` · ${entry._dims}` : '';
    dlgMeta.textContent = `${f.name}${dims}${entry.deleted ? t('dlg.deletedMark') : ''}`;
  }

  /**
   * Open the page dialog for a page: show a big preview and its metadata.
   * * @param {object} f - file record the page belongs to
   * * @param {object} entry - page entry being edited
   * * @returns {Promise<void>}
   * * Side effect: shows pageDialog and sets dlgCtx; asynchronously fills in
   * * the high-res preview and the page's point dimensions (entry._dims).
   */
  async function openPageDialog(f, entry) {
    dlgCtx = { f, entry };
    dlgKicker.textContent = t('dlg.kicker');
    dlgTitle.textContent = t('dlg.title', { n: entry.pageIdx + 1 });
    dlgMeta.textContent = f.name;
    dlgImg.removeAttribute('src');
    dlgImg.style.transform = 'none';
    pageDialog.hidden = false;
    refreshDlg();
    // Render a high-res thumbnail for the dialog (async — updates when ready).
    renderThumb(f, entry, 2000).then(src => {
      if (dlgCtx && !pageDialog.hidden && src) dlgImg.src = src;
    });
    // Also fetch the page's point dimensions to display in the subtitle.
    try {
      const page = await f.pdfDoc.getPage(entry.pageIdx + 1);
      const vp = page.getViewport({ scale: 1 });
      entry._dims = `${Math.round(vp.width)} × ${Math.round(vp.height)} pt`;
    } catch (_) {}
    if (dlgCtx && !pageDialog.hidden) refreshDlg();
  }

  /**
   * Hide the page dialog and clear the current edit context.
   * * @returns {void}
   * * Side effect: sets pageDialog.hidden and dlgCtx = null.
   */
  function closePageDialog() {
    pageDialog.hidden = true;
    dlgCtx = null;
  }
  // Close the dialog when clicking the backdrop or the ✕ button.
  document.getElementById('dialogBackdrop').addEventListener('click', closePageDialog);
  document.getElementById('dlgCloseX').addEventListener('click', closePageDialog);
  // …or by pressing Escape.
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !pageDialog.hidden) closePageDialog();
  });
  // Rotate button: add 90° (wrapping at 360), then refresh everything.
  dlgRotate.addEventListener('click', () => {
    if (!dlgCtx) return;
    const { f, entry } = dlgCtx;
    entry.rotation = (entry.rotation + 90) % 360;
    refreshDlg();
    renderAll();
    renderThumb(f, entry, 2000).then(src => { if (dlgCtx && src) dlgImg.src = src; });
  });
  // Delete/restore button: toggle the deleted flag, then refresh.
  dlgDelete.addEventListener('click', () => {
    if (!dlgCtx) return;
    dlgCtx.entry.deleted = !dlgCtx.entry.deleted;
    refreshDlg();
    renderAll();
  });

  // Download button: merge everything and save as merged.pdf.
  downloadBtn.addEventListener('click', async () => {
    setStatus(true, t('status.merging'));
    try {
      const bytes = await mergePdf();
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'merged.pdf';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      showToast(t('toast.merged'));
    } catch (err) {
      console.error(err);
      showToast(t('toast.mergeFail'));
    } finally {
      setStatus(false);
    }
  });

  // "Clear" resets everything and scrolls back to the top.
  clearBtn.addEventListener('click', () => {
    files = [];
    renderAll();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // --- Light/dark theme toggle ---
  const themeToggle = document.getElementById('themeToggle');

  /**
   * Keep the theme toggle's aria-label and tooltip in sync with the
   * * current theme (dark → offers "switch to light", and vice versa).
   * * @returns {void}
   */
  function syncThemeLabel() {
    const dark = document.documentElement.dataset.theme === 'dark';
    themeToggle.setAttribute('aria-label', dark ? t('theme.toLight') : t('theme.toDark'));
    themeToggle.setAttribute('title', dark ? t('theme.light') : t('theme.dark'));
  }

  themeToggle.addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    // Flip the theme attribute on <html>; CSS variables do the rest.
    document.documentElement.dataset.theme = dark ? 'light' : 'dark';
    // Remember the choice (try/catch because localStorage can fail in private mode).
    try { localStorage.setItem('pdfmerge:theme', dark ? 'light' : 'dark'); } catch (e) {}
    syncThemeLabel();
  });

  syncThemeLabel();

  /* ---------- Language selector ---------- */
  // Custom dropdown: the button face swaps to a short code on small screens
  // via CSS, while the menu always lists full names. Each language is a
  // separate HTML file, so picking one navigates to it.
  const langSelect = document.getElementById('langSelect');
  if (langSelect) {
    const langBtn = langSelect.querySelector('.lang-btn');
    const langMenu = langSelect.querySelector('.lang-menu');
    const langItems = [...langMenu.querySelectorAll('li')];
    const langFull = langBtn.querySelector('.lang-full');
    const langCode = langBtn.querySelector('.lang-code');
    const curFile = location.pathname.split('/').pop() || 'index.html';
    /**
     * Highlight the menu item matching the current HTML file and update the
     * * button face with its full name and short language code.
     * * @returns {void}
     */
    const markLang = () => {
      langItems.forEach(li => {
        const on = li.dataset.value === curFile;
        li.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) { langFull.textContent = li.dataset.full; langCode.textContent = li.dataset.code; }
      });
    };
    /**
     * Close the language menu and reset the button's aria-expanded state.
     * * @returns {void}
     */
    const closeLang = () => { langMenu.hidden = true; langBtn.setAttribute('aria-expanded', 'false'); };
    markLang();
    langBtn.addEventListener('click', e => {
      e.stopPropagation();
      const open = langMenu.hidden;
      langMenu.hidden = !open;
      langBtn.setAttribute('aria-expanded', String(open));
    });
    langItems.forEach(li => li.addEventListener('click', () => { location.href = li.dataset.value; }));
    document.addEventListener('click', e => { if (!langSelect.contains(e.target)) closeLang(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLang(); });
  }

  /* ---------- Share ---------- */
  // Share the current page via the Web Share API, falling back to copying the URL.
  const shareBtn = document.getElementById('shareBtn');
  if (shareBtn) shareBtn.addEventListener('click', async () => {
    const data = { title: document.title, url: location.href };
    try {
      if (navigator.share) { await navigator.share(data); }
      else {
        await navigator.clipboard.writeText(location.href);
        showToast(t('nav.copied'));
      }
    } catch (e) {}
  });
  // ---------- Footer share + contact dialog ----------
  const footShare = document.getElementById('footShare');
  if (footShare && shareBtn) footShare.addEventListener('click', () => shareBtn.click());

  const contactSheet = document.getElementById('contactSheet');
  const contactBtns = document.querySelectorAll('[data-contact-open]');
  const contactForm = document.getElementById('contactForm');
  const contactStatus = document.getElementById('contactStatus');
  const cfSend = document.getElementById('cfSend');

  /**
   * Hide the contact sheet dialog.
   * @returns {void}
   * Side effect: sets contactSheet.hidden = true (no-op when absent).
   */
  function closeContact(){ if (contactSheet) contactSheet.hidden = true; }
  contactBtns.forEach(btn => btn.addEventListener('click', () => {
    if (!contactSheet) return;
    contactStatus.hidden = true; contactStatus.textContent = '';
    contactStatus.className = 'cStatus';
    contactSheet.hidden = false;
    const n = document.getElementById('cfName'); if (n) n.focus();
  }));
  document.querySelectorAll('[data-close-contact]').forEach(el => el.addEventListener('click', closeContact));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && contactSheet && !contactSheet.hidden) closeContact(); });

  if (contactForm) contactForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    if (cfSend.disabled) return;
    /**
     * Render a status message inside the contact sheet.
     * * @param {string} msg - message text (already localized)
     * * @param {boolean} ok - true for success styling, false for error styling
     * * Side effect: unhides #contactStatus and sets its class.
     */
    const status = (msg, ok) => {
      contactStatus.hidden = false;
      contactStatus.textContent = msg;
      contactStatus.className = 'cStatus ' + (ok ? 'ok' : 'err');
    };
    const name = document.getElementById('cfName').value.trim();
    const email = document.getElementById('cfEmail').value.trim();
    const message = document.getElementById('cfMessage').value.trim();
    if (!name) { status(t('contact.errName'), false); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status(t('contact.errEmail'), false); return; }
    if (message.length < 10) { status(t('contact.errMessage'), false); return; }
    cfSend.disabled = true;
    const sendLabel = cfSend.querySelector('span');
    const oldLabel = sendLabel ? sendLabel.textContent : '';
    if (sendLabel) sendLabel.textContent = t('contact.sending');
    try {
      const body = new URLSearchParams({
        name, email, message,
        // Honeypot: bots fill the hidden "website" field; humans never see it.
        website: document.querySelector('#contactForm [name="website"]').value || ''
      });
      const res = await fetch('https://jctansg.alwaysdata.net/contact/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        contactForm.reset();
        status(t('contact.success'), true);
        setTimeout(closeContact, 2200);
      } else {
        status(t('contact.error'), false);
      }
    } catch (e) {
      status(t('contact.error'), false);
    } finally {
      cfSend.disabled = false;
      if (sendLabel) sendLabel.textContent = oldLabel;
    }
  });

})();
