// YouTube Transcript Downloader — content script (körs i sidans MAIN-värld
// så att den når ytcfg och spelarens API). Ingen innerHTML används, eftersom
// YouTube kräver Trusted Types.
(() => {
  if (window.__yttDlLoaded) return;
  window.__yttDlLoaded = true;

  const BOX_ID = 'ytt-dl-box';
  let current = { videoId: null, token: 0, sources: [] };

  // ---------- hjälpfunktioner ----------
  const cfg = (k) => window.ytcfg?.get?.(k) ?? window.ytcfg?.data_?.[k];
  const getVideoId = () =>
    location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function findAll(obj, key, out = []) {
    if (obj && typeof obj === 'object') {
      for (const k in obj) {
        const v = obj[k];
        if (k === key) out.push(v);
        if (v && typeof v === 'object') findAll(v, key, out);
      }
    }
    return out;
  }

  const textOf = (t) =>
    !t ? '' : t.simpleText ?? (t.runs ? t.runs.map((r) => r.text).join('') : '');

  function fmtTime(ms) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }

  function parseTime(str) {
    const parts = str.trim().split(':').map(Number);
    if (parts.some(isNaN)) return 0;
    return parts.reduce((acc, p) => acc * 60 + p, 0) * 1000;
  }

  async function innertube(endpoint, body) {
    const key = cfg('INNERTUBE_API_KEY');
    const headers = { 'Content-Type': 'application/json' };
    const cn = cfg('INNERTUBE_CONTEXT_CLIENT_NAME');
    const cv = cfg('INNERTUBE_CONTEXT_CLIENT_VERSION');
    if (cn) headers['X-Youtube-Client-Name'] = String(cn);
    if (cv) headers['X-Youtube-Client-Version'] = String(cv);
    const res = await fetch(
      `/youtubei/v1/${endpoint}?prettyPrint=false${key ? '&key=' + key : ''}`,
      {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        body: JSON.stringify({ context: cfg('INNERTUBE_CONTEXT'), ...body }),
      }
    );
    if (!res.ok) throw new Error(`${endpoint}: HTTP ${res.status}`);
    return res.json();
  }

  // ---------- källa 1: YouTubes transkriptpanel via get_panel ----------
  // params är en liten protobuf: { 1205: { 1: videoId, 3: 1, 6: vssId } }
  function panelParams(videoId, vssId) {
    const te = new TextEncoder();
    const v = te.encode(videoId);
    const inner = [0x0a, v.length, ...v, 0x18, 1];
    if (vssId) {
      const l = te.encode(vssId);
      inner.push(0x32, l.length, ...l);
    }
    return btoa(String.fromCharCode(0xaa, 0x09, inner.length, ...inner));
  }

  async function panelTranscript(videoId, vssId) {
    const data = await innertube('get_panel', {
      panelId: 'PAmodern_transcript_view',
      params: panelParams(videoId, vssId),
    });
    return findAll(data, 'transcriptSegmentViewModel')
      .map((s) => ({
        startMs: parseTime(s.timestamp || '0'),
        text: (s.simpleText ?? textOf(s.text) ?? '').replace(/\s+/g, ' ').trim(),
      }))
      .filter((s) => s.text);
  }

  function playerResponse(videoId) {
    const pr = document.querySelector('#movie_player')?.getPlayerResponse?.();
    return pr?.videoDetails?.videoId === videoId ? pr : null;
  }

  // ---------- källa 2: läs transkriptpanelen i sidan ----------
  const SEG_SEL = 'transcript-segment-view-model, ytd-transcript-segment-renderer';

  async function domTranscript() {
    const btn = document.querySelector(
      'ytd-video-description-transcript-section-renderer button'
    );
    const openPanel = () =>
      document.querySelector(
        'ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]'
      );
    const already = document.querySelector(SEG_SEL);
    if (!btn && !already) throw new Error('ingen transkriptknapp på sidan');
    if (!already) btn.click();
    let segs = [];
    for (let i = 0; i < 40 && !segs.length; i++) {
      await sleep(250);
      segs = [...document.querySelectorAll(SEG_SEL)];
    }
    const out = segs
      .map((el) => {
        const ts = el.querySelector(
          '.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp'
        );
        const tx = el.querySelector('.ytAttributedStringHost, .segment-text');
        return {
          startMs: parseTime(ts?.textContent || '0'),
          text: (tx?.textContent || '').replace(/\s+/g, ' ').trim(),
        };
      })
      .filter((s) => s.text);
    if (!already) openPanel()?.querySelector('#visibility-button button')?.click();
    if (!out.length) throw new Error('transkriptpanelen var tom');
    return out;
  }

  // ---------- samla källor ----------
  async function collectSources(videoId) {
    // Vänta på att spelaren laddat rätt video
    for (let i = 0; i < 40 && !playerResponse(videoId); i++) await sleep(250);
    const tracks =
      playerResponse(videoId)?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

    const withFallback = (fn) => async () => {
      try {
        const r = await fn();
        if (r.length) return r;
      } catch (e) {
        console.warn('[Transcript DL] get_panel misslyckades:', e);
      }
      return domTranscript();
    };

    if (tracks.length) {
      // Förval: webbläsarens språk → videons originalspråk → engelska → första
      const base = (c) => (c || '').split('-')[0].toLowerCase();
      const asr = tracks.find((t) => t.kind === 'asr');
      const manual = tracks.filter((t) => t.kind !== 'asr');
      const pick =
        manual.find((t) => base(t.languageCode) === base(navigator.language)) ||
        (asr && manual.find((t) => base(t.languageCode) === base(asr.languageCode))) ||
        asr ||
        manual.find((t) => base(t.languageCode) === 'en') ||
        tracks[0];
      return tracks.map((t) => ({
        label: textOf(t.name) + (t.kind === 'asr' && !/auto/i.test(textOf(t.name)) ? ' (auto)' : ''),
        selected: t === pick,
        load: withFallback(() => panelTranscript(videoId, t.vssId)),
      }));
    }
    // Inga spår i spelardata: prova standardtranskriptet ändå
    try {
      const segs = await panelTranscript(videoId);
      if (segs.length) return [{ label: 'Standard', load: async () => segs }];
    } catch (e) {
      console.warn('[Transcript DL]', e);
    }
    if (document.querySelector('ytd-video-description-transcript-section-renderer button')) {
      return [{ label: 'Standard', load: domTranscript }];
    }
    return [];
  }

  // ---------- fil ----------
  function buildText(segments, lang) {
    const title =
      playerResponse(current.videoId)?.videoDetails?.title ||
      document.title.replace(/ - YouTube$/, '');
    const head = [
      title,
      `https://www.youtube.com/watch?v=${current.videoId}`,
      `Språk: ${lang}`,
      '',
      '',
    ].join('\n');
    const body = segments.map((s) => `[${fmtTime(s.startMs)}] ${s.text}`).join('\n');
    return { title, text: head + body + '\n' };
  }

  function download(filename, text) {
    const blob = new Blob(['﻿' + text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const safeName = (s) =>
    s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) ||
    'transkript';

  // ---------- UI ----------
  function el(tag, props = {}, style = {}, children = []) {
    const e = document.createElement(tag);
    Object.assign(e, props);
    Object.assign(e.style, style);
    children.forEach((c) => e.appendChild(c));
    return e;
  }

  const btnStyle = {
    background: 'var(--yt-spec-badge-chip-background, rgba(255,255,255,0.1))',
    color: 'var(--yt-spec-text-primary, #f1f1f1)',
    border: 'none',
    borderRadius: '18px',
    padding: '0 16px',
    height: '36px',
    font: '500 14px Roboto, Arial, sans-serif',
    cursor: 'pointer',
  };

  function buildBox() {
    const select = el('select', { id: 'ytt-lang' }, {
      ...btnStyle, padding: '0 12px', maxWidth: '260px',
      background: 'var(--yt-spec-base-background, #0f0f0f)',
      border: '1px solid var(--yt-spec-10-percent-layer, rgba(255,255,255,0.2))',
    });
    const dl = el('button', { id: 'ytt-dl', textContent: '⬇ Ladda ned .txt' }, btnStyle);
    const copy = el('button', { id: 'ytt-copy', textContent: 'Kopiera' }, btnStyle);
    const status = el('span', { id: 'ytt-status' }, {
      color: 'var(--yt-spec-text-secondary, #aaa)', fontSize: '13px',
    });
    const title = el('span', { textContent: 'Transkript' }, {
      fontWeight: '500', fontSize: '16px', marginRight: '4px',
    });

    const box = el('div', { id: BOX_ID }, {
      display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px',
      margin: '12px 0', padding: '12px 16px', borderRadius: '12px',
      background: 'var(--yt-spec-badge-chip-background, rgba(255,255,255,0.1))',
      color: 'var(--yt-spec-text-primary, #f1f1f1)',
      font: '400 14px Roboto, Arial, sans-serif',
    }, [title, select, dl, copy, status]);

    dl.addEventListener('click', () => run('download'));
    copy.addEventListener('click', () => run('copy'));
    return box;
  }

  const $ = (id) => document.getElementById(id);
  const setStatus = (t) => { const s = $('ytt-status'); if (s) s.textContent = t; };
  const setEnabled = (on) =>
    ['ytt-lang', 'ytt-dl', 'ytt-copy'].forEach((id) => {
      const e = $(id);
      if (e) { e.disabled = !on; e.style.opacity = on ? '1' : '0.5'; }
    });

  async function run(mode) {
    const src = current.sources[Number($('ytt-lang').value)];
    if (!src) return;
    setEnabled(false);
    setStatus('Hämtar transkript…');
    try {
      const segments = await src.load();
      if (!segments.length) throw new Error('transkriptet var tomt');
      const { title, text } = buildText(segments, src.label);
      if (mode === 'copy') {
        await navigator.clipboard.writeText(text);
        setStatus(`Kopierat (${segments.length} rader)`);
      } else {
        download(`${safeName(title)} - transkript.txt`, text);
        setStatus(`Nedladdat (${segments.length} rader)`);
      }
    } catch (e) {
      console.error('[Transcript DL]', e);
      setStatus('Kunde inte hämta: ' + e.message);
    }
    setEnabled(true);
  }

  async function waitFor(selector, timeout = 15000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const e = document.querySelector(selector);
      if (e) return e;
      await sleep(300);
    }
    return null;
  }

  async function onPage() {
    const videoId = getVideoId();
    if (!videoId) return;
    const token = ++current.token;
    current = { videoId, token, sources: [] };

    const below = await waitFor('ytd-watch-flexy #below');
    if (!below || token !== current.token) return;
    let box = $(BOX_ID);
    if (!box) {
      box = buildBox();
      below.prepend(box);
    }
    const select = $('ytt-lang');
    select.replaceChildren(el('option', { textContent: 'Laddar…' }));
    setEnabled(false);
    setStatus('');

    const sources = await collectSources(videoId).catch(() => []);
    if (token !== current.token) return;
    current.sources = sources;
    if (!sources.length) {
      select.replaceChildren(el('option', { textContent: '—' }));
      setStatus('Den här videon har inget transkript.');
      return;
    }
    select.replaceChildren(
      ...sources.map((s, i) => el('option', { value: String(i), textContent: s.label }))
    );
    const sel = sources.findIndex((s) => s.selected);
    select.value = String(sel >= 0 ? sel : 0);
    setEnabled(true);
  }

  window.addEventListener('yt-navigate-finish', onPage);
  onPage();
})();
