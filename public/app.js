(() => {
  const $ = (s) => document.querySelector(s);
  const PLAY = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>';
  const PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
  const LENGTHS = ['auto', 1, 2, 3]; // 'auto' = as long as the recordings
  const LEVELS = [0.25, 0.5, 0.75, 1];
  const CLIP_COLORS = ['#D63A32', '#293E93', '#FBE44F', '#408D6F', '#E8A5B8', '#852D2B']; // the app palette
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const curve = (level) => Math.pow(level, 1.6); // so each volume step is clearly audible, and 25% is really soft

  let config;
  const state = { ambience: [], music: null, bgLevel: 0.5, musicLevel: 0.5, voiceLevel: 1, vol: {}, moments: [], photo: null, minutes: 'auto', clips: [], plus: false };
  // Plus is locked until a tester code is entered (checked by the server)
  let plusCode = '';
  try { plusCode = localStorage.getItem('le-plus-code') || ''; } catch {}
  const tier = () => config.tiers[state.plus ? 'plus' : 'free'];
  const themeById = (id) => config.themes.find((t) => t.id === id);
  // the sound limit counts background sounds only; one piece of music is always allowed on top
  const layerCount = () => state.ambience.length;
  const noiseTrim = (id) => ((config.themes.find((t) => t.id === id) || {}).noise ? 0.55 : 1); // steady noise sits lower, as in the mix
  // simple line lock icon; takes the text colour (white on dark tiles, charcoal on mustard)
  const LOCK = '<svg class="lock-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="3" y="7" width="10" height="7.5" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.3 7V5a2.7 2.7 0 0 1 5.4 0v2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const { flatColor, textOn } = window.LE_PALETTE;
  const LEVEL_NAMES = { 0.25: 'Very soft', 0.5: 'Soft', 0.75: 'Medium', 1: 'Full' };

  // ---------- listening to sounds (the ▶ on each card, and volume changes) ----------
  // Everything plays through Web Audio gain so volume changes are instant
  // (an <audio> element's volume can't be changed on iPhones).
  let actx;
  function audioCtx() {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  // key: which volume choice controls this sound ('bgLevel' / 'musicLevel'), or null for a fixed level
  function makeSound(src, { key = null, level = 1, scale = 1, loop = true } = {}) {
    const c = audioCtx();
    const el = new Audio(src);
    el.loop = loop;
    el.crossOrigin = 'anonymous';
    const g = c.createGain();
    g.gain.value = curve(key ? state[key] : level) * scale;
    c.createMediaElementSource(el).connect(g).connect(c.destination);
    el.play().catch(() => {});
    return { el, g, key, scale };
  }
  let audition = null; // { sounds, btn, timer }
  function stopAudition() {
    if (!audition) return;
    const { sounds, btn, timer } = audition;
    clearTimeout(timer);
    const c = audioCtx();
    sounds.forEach((x) => { x.g.gain.setTargetAtTime(0, c.currentTime, 0.05); setTimeout(() => x.el.pause(), 300); });
    if (btn) btn.innerHTML = PLAY;
    audition = null;
  }
  function startAudition(btn, sounds, { stopAfter = 0 } = {}) {
    stopClipPreview();
    audition = { sounds, btn, timer: stopAfter ? setTimeout(stopAudition, stopAfter) : null };
    if (btn) btn.innerHTML = PAUSE;
    sounds.forEach((x) => x.el.addEventListener('ended', () => { if (audition && audition.sounds === sounds && !x.el.loop) stopAudition(); }));
  }
  function playAudition(btn, src, { loop = true, key = null, scale = 1 } = {}) {
    const same = audition && audition.btn === btn;
    stopAudition();
    if (same) return;
    startAudition(btn, [makeSound(src, { loop, key, scale })]);
  }
  // A volume choice changes what's playing straight away. If nothing of that
  // kind is playing, play the chosen sounds for a few seconds at the new level.
  function levelChanged(key) {
    const c = audioCtx();
    const matching = audition ? audition.sounds.filter((x) => x.key === key) : [];
    if (matching.length) {
      matching.forEach((x) => x.g.gain.setTargetAtTime(curve(state[key]) * x.scale, c.currentTime, 0.03));
      return;
    }
    const ids = key === 'bgLevel' ? state.ambience : key === 'musicLevel' && state.music ? [state.music] : [];
    if (!ids.length) return;
    stopAudition();
    const scale = 1 / Math.sqrt(ids.length);
    startAudition(null, ids.map((id) => makeSound(`/beds/${id}.mp3`, { key, scale: scale * noiseTrim(id) })), { stopAfter: 12000 });
  }

  // ---------- favourite combinations ----------
  function comboLocked(c) {
    if (state.plus) return false;
    return [...c.ambience, c.music].some((id) => !themeById(id).free) || c.ambience.length > config.tiers.free.maxLayers;
  }
  function renderCombos() {
    const list = $('#comboList');
    list.innerHTML = '';
    const C = window.LE_PALETTE.colors;
    const COMBO_COLORS = [C.sky, C.butter, C.sage, C.lavender, C.mint, C.terracotta, C.rose, C.stone];
    config.combos.forEach((c, i) => {
      const m = themeById(c.music);
      const locked = comboLocked(c);
      const el = document.createElement('article');
      el.className = 'card combo';
      el.style.background = COMBO_COLORS[i % COMBO_COLORS.length];
      el.innerHTML = `<p class="mono">Mix ${String(i + 1).padStart(2, '0')}${locked ? ' · Plus' : ''}</p>
        <h3></h3><p class="parts"></p>
        <div class="card-actions"><button class="sq-btn" type="button" aria-label="Hear ${c.name}">${PLAY}</button>
        <button class="use mono" type="button">${locked ? LOCK + ' Unlock' : 'Use this mix'} <span aria-hidden="true">＋</span></button></div>`;
      el.querySelector('h3').textContent = c.name;
      el.querySelector('.parts').textContent = [...c.ambience.map((id) => themeById(id).name), m.name].join(' + ');
      const play = el.querySelector('.sq-btn');
      play.addEventListener('click', () => playCombo(play, c));
      el.querySelector('.use').addEventListener('click', () => {
        if (locked) return openPlus();
        state.ambience = [...c.ambience];
        state.music = c.music;
        state.bgLevel = c.bgLevel;
        state.musicLevel = c.musicLevel;
        state.vol = {};
        stopAudition();
        renderAll();
        showError('');
        openFlow(1);
      });
      list.appendChild(el);
    });
  }
  // a combo preview plays its sounds together at the combo's levels
  function playCombo(btn, c) {
    const same = audition && audition.btn === btn;
    stopAudition();
    if (same) return;
    const scale = 1.2 / Math.sqrt(c.ambience.length + 1);
    startAudition(btn, [
      ...c.ambience.map((id) => makeSound(`/beds/${id}.mp3`, { level: c.bgLevel, scale: scale * noiseTrim(id) })),
      makeSound(`/beds/${c.music}.mp3`, { level: c.musicLevel, scale }),
    ]);
  }

  // ---------- sound cards ----------
  function soundCard(t, on, onToggle) {
    const locked = !t.free && !state.plus;
    const el = document.createElement('div');
    el.className = 'tile' + (locked ? ' locked' : '') + (on ? ' on' : '');
    el.style.setProperty('--c', flatColor(t.id));
    el.innerHTML = `<button class="tile-hit" type="button" aria-pressed="${on}"></button>
      <span class="tile-name"></span><span class="mono tile-tag">${t.tagText || (locked ? 'Plus' : t.kind === 'music' ? 'Music' : 'Sound')}</span>
      <span class="tile-box" aria-hidden="true">${on ? '✓' : locked ? LOCK : '＋'}</span>
      <button class="sq-btn sm" type="button" aria-label="Hear ${t.name} on its own">${PLAY}</button>`;
    const hit = el.querySelector('.tile-hit');
    hit.setAttribute('aria-label', `${t.name}${locked ? ' (Plus)' : ''}`);
    hit.title = t.blurb || '';
    el.querySelector('.tile-name').textContent = t.name;
    const btn = el.querySelector('.sq-btn');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (t.variants) return playAudition(btn, `/moments/${t.id}-${1 + Math.floor(Math.random() * t.variants)}.mp3`, { loop: false, key: 'bgLevel', scale: 0.6 });
      playAudition(btn, `/beds/${t.id}.mp3`, { key: t.kind === 'music' ? 'musicLevel' : 'bgLevel', scale: noiseTrim(t.id) });
    });
    hit.addEventListener('click', () => (locked ? openPlus() : onToggle()));
    return el;
  }
  function limitMessage() {
    const max = tier().maxLayers;
    return state.plus
      ? `You can use up to ${max} background sounds, plus one piece of music. Tap one to remove it first.`
      : 'Unlock Plus to add multiple sounds.';
  }
  // on the free plan, the unlocked sounds come first
  const freeFirst = (x, y) => (state.plus ? 0 : (y.free ? 1 : 0) - (x.free ? 1 : 0));
  // The palette colours take turns down the list, in an order that keeps blue and
  // maroon (too alike when they touch) apart.
  const TILE_COLOURS = ['c-pink', 'c-blue', 'c-yellow', 'c-red', 'c-green', 'c-maroon'];
  function colourTiles(wrap) {
    [...wrap.children].forEach((el, i) => {
      el.classList.remove(...TILE_COLOURS);
      el.classList.add(TILE_COLOURS[i % TILE_COLOURS.length]);
    });
  }
  function renderBackground() {
    const max = tier().maxLayers;
    $('#soundTitle').innerHTML = state.plus ? 'Add some <span>sounds</span>' : 'Add a <span>sound</span>';
    const hint = $('#bgHint');
    hint.innerHTML = state.plus
      ? 'Optional. Tap sounds to add them, and ▶ to hear them. "Comes and goes" sounds drift in softly every few seconds. You can skip this step. '
      : 'Optional. Tap a sound to add it, and ▶ to hear it, or skip this step. ';
    if (!state.plus) {
      const up = document.createElement('button');
      up.type = 'button'; up.className = 'upsell'; up.textContent = 'Unlock Plus to add multiple sounds';
      up.addEventListener('click', openPlus);
      hint.appendChild(up);
    }
    const wrap = $('#bgList');
    wrap.innerHTML = '';
    config.themes.filter((t) => t.kind !== 'music').sort(freeFirst).forEach((t) => {
      const on = state.ambience.includes(t.id);
      wrap.appendChild(soundCard(t, on, () => {
        if (on) state.ambience = state.ambience.filter((x) => x !== t.id);
        else if (max === 1) state.ambience = [t.id]; // one sound: tapping another swaps it
        else if (layerCount() >= max) return showError(limitMessage());
        else state.ambience.push(t.id);
        showError('');
        renderBackground();
        renderMixer();
        setNextLabel();
      }));
    });
    // little moments sit in the same list; they come and go, and don't count towards the sound limit
    config.moments.forEach((m) => {
      const on = state.moments.includes(m.id);
      wrap.appendChild(soundCard({ ...m, free: false, tagText: state.plus ? 'comes and goes' : '' }, on, () => {
        state.moments = on ? state.moments.filter((x) => x !== m.id) : [...state.moments, m.id];
        renderBackground();
        renderMixer();
        setNextLabel();
      }));
    });
    colourTiles(wrap);
  }
  function renderMusic() {
    $('#musicHint').textContent = 'Choose one piece of music. Tap a different one to swap.';
    const wrap = $('#musicList');
    wrap.innerHTML = '';
    config.themes.filter((t) => t.kind === 'music').sort(freeFirst).forEach((t) => {
      const on = state.music === t.id;
      wrap.appendChild(soundCard(t, on, () => {
        state.music = t.id; // music is required, so tapping the chosen piece keeps it
        showError('');
        renderMusic();
        renderMixer();
      }));
    });
    colourTiles(wrap);
  }

  // ---------- volume choices ----------
  // Volume: four steps (25 / 50 / 75 / 100%), each with a little level meter.
  // Volume: a flat pill slider with a round knob, snapping to 25 / 50 / 75 / 100%.
  function renderLevel(el, key) {
    // four joined colour squares, one per volume step
    const wrap = $(el);
    wrap.setAttribute('role', 'radiogroup');
    wrap.classList.add('segs');
    const pctEl = wrap.previousElementSibling && wrap.previousElementSibling.querySelector('.vol-pct');
    if (pctEl) pctEl.remove();
    const cur = Math.max(0, LEVELS.indexOf(state[key]));
    wrap.innerHTML = '';
    LEVELS.forEach((v, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'seg';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(i === cur));
      b.setAttribute('aria-label', `${v * 100}%`);
      b.innerHTML = `<span class="seg-tick" aria-hidden="true">${i === cur ? '✓' : ''}</span><b>${v * 100}%</b>`;
      b.addEventListener('click', () => {
        state[key] = v;
        // a group volume resets any fine-tuning of the sounds in that group
        Object.keys(state.vol).forEach((id) => { if (groupOf(id) === key) delete state.vol[id]; });
        renderLevel(el, key);
        levelChanged(key);
        renderMixer();
      });
      wrap.appendChild(b);
    });
  }


  // ---------- fine-tune each sound (step 8, next to Preview) ----------
  const groupOf = (id) => ((config.themes.find((t) => t.id === id) || {}).kind === 'music' ? 'musicLevel' : 'bgLevel');
  const soundName = (id) => (config.themes.find((t) => t.id === id) || config.moments.find((m) => m.id === id) || { name: id }).name;
  const levelOf = (id) => (state.vol[id] != null ? state.vol[id] : state[groupOf(id)]);
  function renderMixer() {
    const wrap = $('#mixer');
    const rows = [];
    if (state.clips.length) rows.push({ id: 'voice', name: 'Audio', kind: 'audio', get: () => state.voiceLevel, set: (v) => { state.voiceLevel = v; renderLevel('#voiceLevel', 'voiceLevel'); } });
    [...state.ambience, ...state.moments, ...(state.music ? [state.music] : [])].forEach((id) => rows.push({
      id, name: id === state.music ? 'Music' : 'Sound', kind: id === state.music ? 'music' : 'sound', title: soundName(id), get: () => levelOf(id), set: (v) => { state.vol[id] = v; },
    }));
    wrap.hidden = !rows.length;
    wrap.closest('.finetune').hidden = !rows.length;
    wrap.innerHTML = '';
    rows.forEach((row) => {
      const r = document.createElement('label');
      r.className = 'mix-row';
      const pct = Math.round(row.get() * 100);
      r.classList.add(`mix-${row.kind}`);
      r.innerHTML = `<span class="mix-name"></span><input type="range" class="pill mix" min="5" max="100" step="5" value="${pct}">`;
      r.querySelector('.mix-name').textContent = row.name;
      if (row.title) r.title = row.title;
      const input = r.querySelector('input');
      input.setAttribute('aria-label', `${row.title || 'Your recordings'} volume`);
      input.setAttribute('aria-valuetext', `${pct}%`);
      input.addEventListener('input', () => { input.setAttribute('aria-valuetext', `${input.value}%`); row.set(Number(input.value) / 100); });
      input.addEventListener('change', updatePreviewNote);
      wrap.appendChild(r);
    });
  }

  // ---------- duration ----------
  function renderLengths() {
    const wrap = $('#lengths');
    wrap.innerHTML = '';
    LENGTHS.forEach((m) => {
      const locked = m !== 'auto' && m > tier().maxMinutes;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'len' + (locked ? ' locked' : '');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(state.minutes === m));
      b.innerHTML = m === 'auto'
        ? `<b>Auto</b><span class="lock mono">${autoSeconds() ? `≈ ${fmt(autoSeconds())}` : 'fits clips'}</span>`
        : `<b>${m}:00</b><span class="lock mono">${locked ? LOCK + ' Plus' : m === 1 ? 'minute' : 'minutes'}</span>`;
      b.addEventListener('click', () => {
        if (locked) return openPlus();
        state.minutes = m;
        renderLengths();
      });
      wrap.appendChild(b);
    });
    renderLengthHint();
  }
  // matches the server: 2 s before, 3 s between recordings, 2.5 s after (plus room for a moment)
  function autoSeconds() {
    const ready = state.clips.filter((c) => c.duration);
    if (!ready.length) return 0;
    return Math.ceil(2 + ready.reduce((a, c) => a + (c.to - c.from), 0) + 3 * (ready.length - 1) + 2.5);
  }
  function renderLengthHint() {
    if (state.minutes === 'auto') {
      $('#lengthHint').textContent = 'Just as long as your recordings, with a few seconds of sound fading in before and out after. It loops, so it can play all afternoon.';
      return;
    }
    const used = state.clips.reduce((a, c) => a + (c.duration ? c.to - c.from : 0), 0);
    const room = state.minutes * 60 - 16 - Math.max(0, state.clips.length - 1) * 4;
    const hint = $('#lengthHint');
    if (state.clips.length > 1 && used > room) {
      hint.innerHTML = '<span class="warn">Your recordings add up to more than fits in this length, so some may be left out. Choose a longer duration or shorten a recording.</span>';
    } else {
      hint.textContent = state.minutes >= 3 ? 'Each recording plays clearly once, and may come back once as a softer echo.' : 'Each recording plays once, with quiet music in between. Players can loop it.';
    }
  }

  // ---------- recordings ----------
  let clipPreview = null;
  function stopClipPreview() {
    if (!clipPreview) return;
    const { audio, btn, done } = clipPreview;
    clipPreview = null;
    audio.pause(); btn.textContent = '▶ Play'; done();
  }

  // ---------- trimming a recording ----------
  // The waveform with a handle at each end: drag a handle to cut, or drag the
  // middle to slide the kept part along. Only c.from and c.to change, so the
  // whole recording stays here and the cut can always be undone.
  const MIN_PART = 1; // seconds; the mixer turns away anything much shorter
  const canTrim = (c) => c.duration > MIN_PART * 1.5 && !c.guessed;
  const fmtPart = (s) => { const t = Math.round(s * 10); return `${Math.floor(t / 600)}:${String(Math.floor(t / 10) % 60).padStart(2, '0')}.${t % 10}`; };
  const WAVE_BARS = 90;
  function wavePath(c) {
    if (!c.wave) {
      const peaks = Array(WAVE_BARS).fill(0);
      if (c.pcm) {
        for (let b = 0; b < WAVE_BARS; b++) {
          const end = Math.floor(((b + 1) * c.pcm.length) / WAVE_BARS);
          for (let i = Math.floor((b * c.pcm.length) / WAVE_BARS); i < end; i += 4) { const v = Math.abs(c.pcm[i]); if (v > peaks[b]) peaks[b] = v; }
        }
      }
      const top = Math.max(...peaks) || 1;
      c.wave = peaks.map((v, b) => { const h = 2 + 40 * Math.sqrt(v / top); return `M${b + 0.5} ${(50 - h).toFixed(1)}V${(50 + h).toFixed(1)}`; }).join('');
    }
    return `<svg viewBox="0 0 ${WAVE_BARS} 100" preserveAspectRatio="none" aria-hidden="true"><path d="${c.wave}"/></svg>`;
  }
  function makeTrimmer(c) {
    const el = document.createElement('div');
    el.className = 'trim';
    el.innerHTML = `<p class="small trim-help">${c.duration > config.maxClipSeconds ? 'Drag the ends to keep the part you want, or slide the middle along.' : 'Drag the ends to keep just the part you want.'}</p>
      <div class="trim-track"><div class="trim-wave">${wavePath(c)}</div><div class="trim-wave on">${wavePath(c)}</div>
        <div class="trim-keep"></div><div class="trim-head" hidden></div>
        <button type="button" class="trim-end from" role="slider" aria-label="Start of the part to keep"></button><button type="button" class="trim-end to" role="slider" aria-label="End of the part to keep"></button></div>
      <p class="small trim-note"></p>`;
    const q = (sel) => el.querySelector(sel);
    const track = q('.trim-track'), head = q('.trim-head');
    const max = Math.min(config.maxClipSeconds, c.duration);
    const show = () => {
      el.style.setProperty('--from', c.from / c.duration);
      el.style.setProperty('--to', c.to / c.duration);
      const all = c.to - c.from >= c.duration - 0.05;
      const len = Math.round((c.to - c.from) * 10) / 10;
      q('.trim-note').textContent = all ? 'Using all of it' : `Using ${fmtPart(c.from)} to ${fmtPart(c.to)} (${len} second${len === 1 ? '' : 's'}${len >= config.maxClipSeconds ? ', the most we can use' : ''})`;
      [['.from', c.from], ['.to', c.to]].forEach(([sel, v]) => {
        const h = q(sel);
        h.setAttribute('aria-valuemin', 0); h.setAttribute('aria-valuemax', c.duration.toFixed(1));
        h.setAttribute('aria-valuenow', v.toFixed(1)); h.setAttribute('aria-valuetext', fmtPart(v));
      });
    };
    // Moving one end past the shortest or longest part pushes the other end along.
    const move = (which, t) => {
      const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      if (which === 'from') {
        c.from = clamp(t, 0, c.duration - MIN_PART);
        c.to = clamp(c.to, c.from + MIN_PART, Math.min(c.duration, c.from + max));
      } else if (which === 'to') {
        c.to = clamp(t, MIN_PART, c.duration);
        c.from = clamp(c.from, Math.max(0, c.to - max), c.to - MIN_PART);
      } else {
        const len = c.to - c.from;
        c.from = clamp(t, 0, c.duration - len);
        c.to = c.from + len;
      }
      show();
    };
    [['from', q('.from')], ['to', q('.to')], ['keep', q('.trim-keep')]].forEach(([which, h]) => {
      let grab = null; // { id, x, t }
      h.addEventListener('pointerdown', (e) => {
        if (grab || e.button) return;
        stopClipPreview();
        h.setPointerCapture(e.pointerId);
        grab = { id: e.pointerId, x: e.clientX, t: which === 'to' ? c.to : c.from };
      });
      h.addEventListener('pointermove', (e) => {
        if (grab && e.pointerId === grab.id) move(which, grab.t + ((e.clientX - grab.x) / track.clientWidth) * c.duration);
      });
      const drop = (e) => { if (grab && e.pointerId === grab.id) { grab = null; renderLengths(); recleanIfMoved(c); } };
      h.addEventListener('pointerup', drop);
      h.addEventListener('pointercancel', drop);
      if (which === 'keep') return;
      h.addEventListener('keydown', (e) => {
        const dir = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
        if (!dir) return;
        e.preventDefault();
        stopClipPreview();
        move(which, (which === 'to' ? c.to : c.from) + dir * (e.shiftKey ? 1 : 0.1));
        renderLengths();
      });
    });
    show();
    return { el, playhead: (t) => { head.hidden = t == null; if (t != null) el.style.setProperty('--at', Math.min(c.to, t) / c.duration); } };
  }

  function renderClips() {
    const max = tier().maxClips;
    const full = state.clips.length >= max;
    $('#clipWord').textContent = max === 1 ? 'recording' : 'recordings';
    // the upsell sits outside the upload box, so tapping it doesn't open the file picker
    const ups = $('#clipUpsell');
    ups.innerHTML = '';
    if (!state.plus) {
      const up = document.createElement('button');
      up.type = 'button'; up.className = 'upsell'; up.textContent = 'Unlock Plus and upload more than one recording.';
      up.addEventListener('click', openPlus);
      ups.appendChild(up);
    }
    $('#drop').classList.toggle('disabled', full);
    $('#fileInput').disabled = full;
    $('#recordBtn').disabled = full && !recorder;

    const list = $('#clipList');
    list.innerHTML = '';
    state.clips.forEach((c, i) => {
      const li = document.createElement('li');
      li.className = 'clip';
      li.style.borderLeft = `5px solid ${CLIP_COLORS[i % CLIP_COLORS.length]}`;
      li.innerHTML = `<span class="name"></span><button type="button" class="remove">Remove</button>`;
      li.querySelector('.name').textContent = c.name;
      li.querySelector('.remove').addEventListener('click', () => {
        stopClipPreview();
        if (c.url) URL.revokeObjectURL(c.url);
        state.clips.splice(i, 1);
        renderClips();
      });
      if (c.status === 'working') {
        li.insertAdjacentHTML('beforeend', `<span class="busy">${c.isVideo ? 'Taking the sound from your video…' : 'Reading the recording…'}</span>`);
      } else if (c.duration) {
        const meta = document.createElement('span');
        meta.className = 'meta';
        meta.textContent = `${c.isVideo ? 'Sound from video · ' : ''}${fmt(c.duration)} long`;
        li.appendChild(meta);
        const trimmer = canTrim(c) ? makeTrimmer(c) : null;
        if (trimmer) li.appendChild(trimmer.el);
        const part = document.createElement('div');
        part.className = 'part';
        part.innerHTML = '<button type="button" class="btn ghost">▶ Play</button><button type="button" class="btn ghost clean"></button>';
        const cb = part.querySelector('.clean');
        cb.hidden = !c.pcm; // recordings only the server can read aren't cleaned
        cb.disabled = !!c.cleaning;
        cb.textContent = c.cleaning ? 'Cleaning up…' : c.clean ? '✓ Noise reduced' : 'Reduce noise';
        cb.setAttribute('aria-pressed', String(!!c.clean));
        cb.addEventListener('click', () => toggleClean(c));
        const pb = part.querySelector('button');
        pb.addEventListener('click', () => {
          if (clipPreview && clipPreview.btn === pb) return stopClipPreview();
          stopClipPreview(); stopAudition();
          if (recleanIfMoved(c)) return;
          // A decoded recording plays as just the kept part, so it stops exactly where the cut is.
          const url = c.pcm ? URL.createObjectURL(clipWav(c)) : c.url;
          const offset = c.pcm ? c.from : 0;
          const audio = new Audio(url);
          let raf = 0;
          const tick = () => {
            const t = offset + audio.currentTime;
            if (!c.pcm && t >= c.to) return stopClipPreview();
            if (trimmer && !audio.paused && t >= c.from) trimmer.playhead(t);
            raf = requestAnimationFrame(tick);
          };
          clipPreview = { audio, btn: pb, done: () => { cancelAnimationFrame(raf); if (trimmer) trimmer.playhead(null); if (c.pcm) URL.revokeObjectURL(url); } };
          pb.textContent = '■ Stop';
          const start = () => audio.play().catch((err) => { if (clipPreview && clipPreview.audio === audio) report('clip-play', err && err.message, c); });
          if (c.pcm) start();
          else audio.addEventListener('loadedmetadata', () => { audio.currentTime = c.from; start(); }, { once: true });
          audio.addEventListener('error', () => { if (clipPreview && clipPreview.audio === audio) report('clip-load', audio.error && audio.error.code, c); });
          audio.addEventListener('ended', () => { if (clipPreview && clipPreview.audio === audio) stopClipPreview(); });
          raf = requestAnimationFrame(tick);
        });
        li.appendChild(part);
        if (c.note) li.insertAdjacentHTML('beforeend', `<span class="meta">${c.note}</span>`);
      }
      list.appendChild(li);
    });
    renderLengths();
    renderMixer();
  }

  // ---------- reducing background noise ----------
  // Done on this device (clean.js), for the part of the recording we use. The
  // original is kept, so it can be switched off again or compared by ear.
  const cleanFits = (c) => !!c.cleaned && c.from >= c.cleaned.from && c.to <= c.cleaned.to;
  // The kept part of a recording as a WAV, with the noise reduced if that's on.
  function clipWav(c) {
    const copy = c.clean && cleanFits(c) ? c.cleaned : { pcm: c.pcm, from: 0 };
    return wavBlob(copy.pcm, c.rate, c.from - copy.from, c.to - copy.from);
  }
  async function makeClean(c) {
    while (!cleanFits(c)) { // again if the handles moved meanwhile
      // all of it, so it can be trimmed freely afterwards, unless it's a long one
      const whole = c.duration <= 180;
      const from = whole ? 0 : c.from, to = whole ? c.duration : c.to;
      const { cleanVoice } = await import('/clean.js');
      const { pcm, lostDb } = await cleanVoice(c.pcm.slice(Math.floor(from * c.rate), Math.ceil(to * c.rate)), c.rate);
      if (lostDb > 12) throw Object.assign(new Error('too much lost'), { lost: true });
      c.cleaned = { from, to, pcm };
    }
  }
  async function toggleClean(c) {
    if (c.cleaning) return;
    stopClipPreview();
    c.note = '';
    if (c.clean) { c.clean = false; return renderClips(); }
    c.cleaning = true;
    renderClips();
    try {
      await makeClean(c);
      c.clean = true;
      c.note = 'Have a listen. To go back to the original, tap “Noise reduced”.';
    } catch (err) {
      if (!err.lost) report('clean', err && err.message, c);
      c.note = err.lost ? 'That took away too much of the voice, so we kept the original.' : 'We couldn\'t reduce the noise in this one, so we kept the original.';
    }
    c.cleaning = false;
    renderClips();
  }
  // In a long recording, the chosen part can move to somewhere not cleaned yet.
  function recleanIfMoved(c) {
    if (!c.clean || c.cleaning || cleanFits(c)) return false;
    c.clean = false;
    toggleClean(c);
    return true;
  }
  // The same, just before the soundscape is made.
  async function refreshClean() {
    for (const c of state.clips) {
      if (!c.clean || cleanFits(c)) continue;
      try { await makeClean(c); } catch { c.clean = false; c.note = 'We couldn\'t reduce the noise in this part, so we used the original.'; renderClips(); }
    }
  }

  // Decode in the browser where we can: it lets us play the recording in the
  // recording in the browser, and for videos we only upload the few seconds of sound needed.
  let decodeCtx;
  async function decodeToMono(file) {
    decodeCtx = decodeCtx || new (window.AudioContext || window.webkitAudioContext)();
    const buf = await file.arrayBuffer();
    const decoded = await new Promise((res, rej) => {
      const p = decodeCtx.decodeAudioData(buf, res, rej);
      if (p && p.then) p.then(res, rej);
    });
    const rate = 22050;
    const len = Math.ceil(decoded.duration * rate);
    const off = new OfflineAudioContext(1, len, rate);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    return { pcm: rendered.getChannelData(0), rate };
  }
  function wavBlob(pcm, rate, from = 0, to = pcm.length / rate) {
    const a = Math.floor(from * rate);
    const b = Math.min(pcm.length, Math.ceil(to * rate));
    const n = Math.max(0, b - a);
    const view = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o, s) => [...s].forEach((ch, i) => view.setUint8(o + i, ch.charCodeAt(0)));
    w(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    w(36, 'data'); view.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[a + i])) * 32767, true);
    return new Blob([view], { type: 'audio/wav' });
  }
  function mediaDuration(url) {
    return new Promise((res) => {
      const a = new Audio();
      a.preload = 'metadata';
      a.onloadedmetadata = () => res(isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => res(0);
      a.src = url;
    });
  }

  async function prepareClip(c) {
    try {
      if (c.file.size > 600 * 1024 * 1024) throw new Error('too big');
      const { pcm, rate } = await decodeToMono(c.file);
      // Some phones decode certain videos to silence; then let the server read the original instead.
      let peak = 0;
      for (let i = 0; i < pcm.length; i += 7) { const v = Math.abs(pcm[i]); if (v > peak) peak = v; }
      if (pcm.length < rate * 0.5 || peak < 0.0002) { report('decoded-silent', `peak ${peak.toFixed(6)} len ${(pcm.length / rate).toFixed(1)}`, c); throw new Error('silent decode'); }
      c.pcm = pcm; c.rate = rate;
      c.duration = pcm.length / rate;
    } catch {
      // Fall back to uploading the original file; the server pulls out the sound.
      if (c.file.size > 250 * 1024 * 1024) {
        state.clips.splice(state.clips.indexOf(c), 1);
        showError(`"${c.name}" is too large to use. Trim the video on your phone first, then add it again.`);
        return renderClips();
      }
      if (!c.url) c.url = URL.createObjectURL(c.file);
      c.duration = c.duration || (await mediaDuration(c.url));
      if (!c.duration) { c.duration = 30; c.guessed = true; } // can't be read here, so there is nothing to trim against
    }
    c.from = 0;
    c.to = Math.min(c.duration, config.maxClipSeconds);
    c.status = 'ready';
    renderClips();
    // the trimmer lands below the fold on phones, so bring it into view
    const card = $('#clipList').children[state.clips.indexOf(c)];
    if (card && flowStep === 1 && !$('#create').hidden) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function addFiles(files) {
    const max = tier().maxClips;
    let skipped = 0;
    for (const f of files) {
      if (state.clips.length >= max) { skipped++; continue; }
      const isVideo = f.type.startsWith('video/') || (/\.(mp4|mov|m4v|3gp|webm)$/i.test(f.name) && !f.type.startsWith('audio/'));
      const c = { file: f, name: f.name.replace(/\.[a-z0-9]{2,4}$/i, ''), isVideo, status: 'working' };
      state.clips.push(c);
      prepareClip(c);
    }
    if (skipped) showError(state.plus ? `You can add up to ${max} recordings.` : `The free plan includes ${max} recording${max === 1 ? "" : "s"}. Unlock Plus to add more.`);
    renderClips();
  }

  const drop = $('#drop');
  $('#fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

  // ---------- in-browser recording ----------
  let recorder = null;
  let recordTimer = null;
  $('#recordBtn').addEventListener('click', async () => {
    const btn = $('#recordBtn');
    const status = $('#recordStatus');
    if (recorder) { recorder.stop(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) { status.textContent = 'Recording isn\'t supported in this browser. Upload a file instead.'; return; }
    try {
      try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch {}
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      const chunks = [];
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        clearInterval(recordTimer);
        // iPhone keeps the page in "call" audio mode after the mic, which makes playback quiet
        try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
        const type = recorder.mimeType || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const n = state.clips.filter((c) => c.name.startsWith('Recording')).length + 1;
        addFiles([new File(chunks, `Recording ${n}.${ext}`, { type: type.replace('video/', 'audio/') })]);
        recorder = null;
        btn.textContent = 'Record an audio clip now';
        btn.classList.remove('recording');
        status.textContent = '';
      };
      recorder.start();
      const t0 = Date.now();
      btn.textContent = 'Stop recording';
      btn.classList.add('recording');
      recordTimer = setInterval(() => {
        const s = Math.floor((Date.now() - t0) / 1000);
        status.textContent = `Recording… ${s}s`;
        if (s >= config.maxClipSeconds) recorder && recorder.stop();
      }, 250);
    } catch {
      status.textContent = 'Microphone access was blocked.';
    }
  });

  // ---------- plus (placeholder) ----------
  const dialog = $('#plusDialog');
  function openPlus() {
    if (state.plus) return;
    $('#plusCodeError').textContent = '';
    dialog.showModal();
  }
  // clicking the pill while on Plus switches back to free (and forgets the code)
  $('#plusPill').addEventListener('click', () => (state.plus ? (savePlusCode(''), setPlus(false)) : openPlus()));
  const checkCode = (code) => fetch('/api/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })
    .then((r) => r.ok).catch(() => false);
  function savePlusCode(code) {
    plusCode = code;
    try { code ? localStorage.setItem('le-plus-code', code) : localStorage.removeItem('le-plus-code'); } catch {}
  }
  async function tryUnlock() {
    const code = $('#plusCodeInput').value.trim();
    if (!code) { $('#plusCodeError').textContent = 'Enter your tester code.'; return; }
    $('#unlockBtn').disabled = true;
    const ok = await checkCode(code);
    $('#unlockBtn').disabled = false;
    if (!ok) { $('#plusCodeError').textContent = 'That code didn\'t work. Check it and try again.'; return; }
    savePlusCode(code);
    $('#plusCodeInput').value = '';
    dialog.close();
    setPlus(true);
  }
  $('#unlockBtn').addEventListener('click', tryUnlock);
  $('#plusCodeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); tryUnlock(); } });
  function setPlus(on) {
    state.plus = on;
    const pill = $('#plusPill');
    pill.classList.toggle('on', on);
    pill.innerHTML = on ? 'Plus<span class="pp-long"> (tester) · <u>switch to free</u></span>' : '<span class="pp-long">Free plan · </span><u><span class="pp-mid">Unlock </span>Plus</u>';
    // keep choices valid for the tier
    if (!on) {
      state.ambience = state.ambience.filter((id) => themeById(id).free);
      if (state.music && !themeById(state.music).free) state.music = null;
      state.moments = [];
    }
    while (layerCount() > tier().maxLayers) state.ambience.pop();
    if (state.minutes > tier().maxMinutes) state.minutes = tier().maxMinutes;
    while (state.clips.length > tier().maxClips) { const c = state.clips.pop(); if (c.url) URL.revokeObjectURL(c.url); }
    renderAll();
  }

  function renderAll() {
    renderCombos();
    renderClips();
    renderBackground();
    renderLevel('#voiceLevel', 'voiceLevel');
    renderLevel('#bgLevel', 'bgLevel');
    renderMusic();
    renderLevel('#musicLevel', 'musicLevel');
    renderLengths();
    renderMixer();
  }

  // ---------- photo for the share page ----------
  // Added on the finished screen. state.photo keeps it for "Change something",
  // so a remade soundscape has the same photo or video.
  let made = null; // the soundscape on the finished screen
  let madeHere = false; // made just now, rather than opened again from the saved list
  // Crop: the photo sits in a phone-shaped frame; pinch (or scroll) to zoom and
  // drag to move it, and exactly what's inside the frame is saved.
  const OUT_W = 900, OUT_H = 1950; // a phone screen's shape
  const crop = { img: null, url: null, s: 1, x: 0, y: 0, min: 1, pointers: new Map(), last: null };
  const frame = $('#cropFrame'), cropImg = $('#cropImg'), cropDialog = $('#cropDialog');
  // Remember the frame size: once the dialog closes the frame measures 0x0,
  // and cropping with a 0 size drew nothing (saved as a black photo).
  let lastFrame = { width: 0, height: 0 };
  const fsize = () => {
    const r = frame.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) lastFrame = { width: r.width, height: r.height };
    return lastFrame;
  };
  function clampCrop() {
    const { width: fw, height: fh } = fsize();
    crop.s = Math.max(crop.min, Math.min(crop.min * 6, crop.s));
    const w = crop.img.naturalWidth * crop.s, h = crop.img.naturalHeight * crop.s;
    crop.x = Math.min(0, Math.max(fw - w, crop.x)); // the photo always fills the frame
    crop.y = Math.min(0, Math.max(fh - h, crop.y));
    cropImg.style.transform = `translate(${crop.x}px, ${crop.y}px) scale(${crop.s})`;
  }
  function zoomAt(factor, cx, cy) {
    const s0 = crop.s;
    crop.s = Math.max(crop.min, Math.min(crop.min * 6, crop.s * factor));
    const k = crop.s / s0;
    crop.x = cx - (cx - crop.x) * k;
    crop.y = cy - (cy - crop.y) * k;
    clampCrop();
  }
  function openCrop(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = async () => {
        if (img.decode) await img.decode().catch(() => {});
        crop.img = img; crop.url = url;
        cropImg.src = url;
        cropDialog.showModal();
        requestAnimationFrame(() => {
          const { width: fw, height: fh } = fsize();
          crop.min = Math.max(fw / img.naturalWidth, fh / img.naturalHeight);
          crop.s = crop.min;
          crop.x = (fw - img.naturalWidth * crop.s) / 2;
          crop.y = (fh - img.naturalHeight * crop.s) / 2;
          clampCrop();
        });
        cropDialog.onclose = () => resolve(cropDialog.returnValue === 'use');
      };
      img.onerror = reject;
      img.src = url;
    });
  }
  const local = (e) => { const r = fsize(); return [e.clientX - r.left, e.clientY - r.top]; };
  frame.addEventListener('pointerdown', (e) => { frame.setPointerCapture(e.pointerId); crop.pointers.set(e.pointerId, local(e)); crop.last = null; });
  frame.addEventListener('pointermove', (e) => {
    if (!crop.pointers.has(e.pointerId)) return;
    const prev = crop.pointers.get(e.pointerId);
    const now = local(e);
    crop.pointers.set(e.pointerId, now);
    const pts = [...crop.pointers.values()];
    if (pts.length === 1) { crop.x += now[0] - prev[0]; crop.y += now[1] - prev[1]; clampCrop(); return; }
    const [a, b] = pts;
    const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (crop.last) {
      crop.x += mid[0] - crop.last.mid[0]; crop.y += mid[1] - crop.last.mid[1];
      zoomAt(dist / crop.last.dist, mid[0], mid[1]);
    }
    crop.last = { dist, mid };
  });
  const lift = (e) => { crop.pointers.delete(e.pointerId); crop.last = null; };
  frame.addEventListener('pointerup', lift);
  frame.addEventListener('pointercancel', lift);
  frame.addEventListener('wheel', (e) => { e.preventDefault(); const [cx, cy] = local(e); zoomAt(Math.exp(-e.deltaY * 0.0015), cx, cy); }, { passive: false });
  $('#cropZoomIn').addEventListener('click', () => { const { width, height } = fsize(); zoomAt(1.2, width / 2, height / 2); });
  $('#cropZoomOut').addEventListener('click', () => { const { width, height } = fsize(); zoomAt(1 / 1.2, width / 2, height / 2); });
  async function cropToBlob() {
    const { width: fw, height: fh } = fsize();
    if (!fw || !fh) throw new Error('no frame');
    const c = document.createElement('canvas');
    c.width = OUT_W; c.height = OUT_H;
    const g = c.getContext('2d');
    // Copy just the part of the photo inside the frame (source rectangle ->
    // whole canvas). Drawing the whole zoomed photo far outside the canvas
    // made some phones (Safari) draw nothing, which saved as black.
    const sx = Math.max(0, -crop.x / crop.s), sy = Math.max(0, -crop.y / crop.s);
    const sw = Math.min(crop.img.naturalWidth - sx, fw / crop.s), sh = Math.min(crop.img.naturalHeight - sy, fh / crop.s);
    g.drawImage(crop.img, sx, sy, sw, sh, 0, 0, OUT_W, OUT_H);
    if (isBlank(g)) throw new Error('blank');
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.86));
    if (!blob) throw new Error('no blob');
    return blob;
  }
  // true if nothing was drawn (every sampled pixel fully transparent)
  const isBlank = (g) => isBlankAny(g, OUT_W, OUT_H);
  // Phone photos can be 12-48 megapixels; shrink to a working copy first so
  // phones have the memory to crop it (and EXIF rotation is applied).
  async function workingCopy(file) {
    const MAX = 2400;
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {
      const url = URL.createObjectURL(file);
      src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      if (src.decode) await src.decode().catch(() => {});
    }
    const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
    const k = Math.min(1, MAX / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0, c.width, c.height);
    if (src.close) src.close();
    if (isBlankAny(g, c.width, c.height)) throw new Error('blank');
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9));
    if (!blob) throw new Error('no blob');
    return URL.createObjectURL(blob);
  }
  function isBlankAny(g, w, h) {
    const { data } = g.getImageData(0, 0, w, h);
    for (let i = 3; i < data.length; i += 4 * 997) if (data[i] !== 0) return false;
    return true;
  }
  const CANT_OPEN = 'That photo couldn\'t be opened. Try a JPEG or PNG, or a smaller photo.';
  const lookDialog = $('#lookDialog');
  let trying = null; // chosen but not saved yet: { blob, url, src, video, size }
  const freeLook = (p) => { if (p) [p.url, p.src].forEach((u) => u && URL.revokeObjectURL(u)); };
  function lookError(msg) {
    $('#lookError').textContent = $('#lookDlgError').textContent = msg || '';
    if (msg) report('look-error', msg);
  }
  function renderLook() {
    const mine = !!(made && made.editKey);
    $('#photoPick').hidden = !mine;
    $('#photoLabel').textContent = made.photo ? 'Change photo or video' : '＋ Add a photo or video';
    setCardMedia(made.photoUrl || artUrl(made.art), !made.photoUrl);
  }
  const pickPhoto = () => { lookError(''); $('#photoInput').click(); };
  $('#photoPick').addEventListener('click', pickPhoto);
  $('#lookChange').addEventListener('click', pickPhoto);
  $('#lookBtn').addEventListener('click', () => { lookError(''); openLook(); });
  $('#photoInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (/^video\//.test(file.type) || /\.(mov|mp4|m4v|webm)$/i.test(file.name)) {
      if (file.size > MAX_BG_VIDEO) return lookError('That video is too big. Try a shorter clip (a few seconds is plenty).');
      return tryLook({ video: true, blob: file, url: URL.createObjectURL(file), size: file.size });
    }
    let src = null;
    try {
      src = await workingCopy(file);
      if (!(await openCrop(src))) return URL.revokeObjectURL(src);
      const blob = await cropToBlob();
      tryLook({ blob, url: URL.createObjectURL(blob), size: blob.size, src });
    } catch {
      if (src) URL.revokeObjectURL(src);
      lookError(CANT_OPEN);
    }
  });
  const MAX_BG_VIDEO = 200 * 1024 * 1024;
  function tryLook(p) {
    freeLook(trying);
    trying = p;
    openLook();
  }

  // Preview: the real listening page in a small phone, or the video as it's
  // shared. A new photo is only tried on here; nothing changes until "Use this".
  let lookTab = 'link';
  function openLook() {
    $('#resultAudio').pause();
    $('#lookTitle').textContent = trying ? 'How it will look' : 'Preview';
    $('#lookUse').hidden = !trying;
    $('#lookUse').textContent = trying && trying.video ? 'Use this video' : 'Use this photo';
    $('#lookChange').textContent = trying ? 'Choose another' : 'Change';
    $('#lookRemove').hidden = !!trying;
    $('#lookActions').hidden = !trying && !(made.editKey && made.photo);
    if (!lookDialog.open) lookDialog.showModal();
    showLook('link');
  }
  function showLook(tab) {
    lookTab = tab;
    const box = $('#lookFrame'), note = $('#lookNote'), look = trying;
    [['#lookTabLink', 'link'], ['#lookTabVideo', 'video']].forEach(([sel, t]) => {
      $(sel).classList.toggle('on', t === tab);
      $(sel).setAttribute('aria-pressed', String(t === tab));
    });
    box.innerHTML = '';
    box.classList.toggle('video', tab === 'video');
    const cantShow = () => { note.textContent = 'This video can\'t be shown here before it\'s added, but you can still use it.'; };
    if (tab === 'link') {
      note.textContent = 'What family see when they open your link. Tap play to try it.';
      const page = document.createElement('iframe');
      page.title = 'Preview of the listening page';
      page.style.transform = `scale(${box.clientWidth / 390})`;
      page.addEventListener('load', () => {
        if (!look || !page.contentWindow.tryLook) return;
        page.contentWindow.tryLook(look);
        const v = page.contentDocument.querySelector('.bgvid');
        if (v) v.addEventListener('error', cantShow);
      });
      page.src = `/s/${encodeURIComponent(made.id)}${made.editKey ? `?k=${encodeURIComponent(made.editKey)}` : ''}`;
      box.append(page);
      return;
    }
    note.textContent = 'The video you can send or post.';
    if (look && !look.video) {
      const img = document.createElement('img');
      img.alt = 'Your photo, as the picture in the video';
      img.src = look.url;
      box.append(img);
      return;
    }
    const v = document.createElement('video');
    v.playsInline = v.loop = true;
    if (look) {
      v.muted = v.autoplay = true;
      v.onerror = cantShow;
    } else {
      v.controls = true;
      note.textContent = 'Getting the video ready…';
      v.onloadeddata = () => { note.textContent = 'The video you can send or post. Tap play to try it.'; };
      v.onerror = () => { note.textContent = 'The video couldn\'t be made just now. Close this and try again.'; };
    }
    v.src = `${look ? look.url : made.videoUrl}#t=0.1`;
    box.append(v);
  }
  $('#lookTabLink').addEventListener('click', () => showLook('link'));
  $('#lookTabVideo').addEventListener('click', () => showLook('video'));
  window.addEventListener('resize', () => {
    const page = $('#lookFrame iframe');
    if (page) page.style.transform = `scale(${$('#lookFrame').clientWidth / 390})`;
  });
  let savingLook = false;
  $('#lookClose').addEventListener('click', () => { if (!savingLook) lookDialog.close(); });
  lookDialog.addEventListener('cancel', (e) => { if (savingLook && e.target === lookDialog) e.preventDefault(); });
  lookDialog.addEventListener('close', () => {
    $('#lookFrame').innerHTML = ''; // stops anything playing
    freeLook(trying);
    trying = null;
  });

  // Save (or remove) the photo or video on the finished soundscape. Its link stays the same.
  async function saveLook(look, btn) {
    const fd = new FormData();
    if (!look) fd.append('remove', '1');
    else if (look.video) fd.append('bgvideo', look.blob, look.blob.name || 'video.mp4');
    else fd.append('photo', look.blob, 'photo.jpg');
    const buttons = ['#lookUse', '#lookChange', '#lookRemove', '#lookClose'].map($);
    const label = btn.textContent;
    savingLook = true;
    lookError('');
    buttons.forEach((b) => (b.disabled = true));
    btn.textContent = look ? 'Adding…' : 'Removing…';
    try {
      const res = await fetch(`/api/soundscapes/${encodeURIComponent(made.id)}/look`, { method: 'POST', headers: { 'X-Edit-Key': made.editKey }, body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'That didn\'t save. Please try again.');
      Object.assign(made, data);
      if (madeHere) { freeLook(state.photo); state.photo = look; if (look) trying = null; } // kept for "Change something"
      remember(made);
      renderLook();
      prepareVideo(made);
      prepareAudio(made);
      return true;
    } catch (err) {
      lookError(err instanceof TypeError ? 'That didn\'t save. Check your connection and try again.' : err.message);
      return false;
    } finally {
      savingLook = false;
      buttons.forEach((b) => (b.disabled = false));
      btn.textContent = label;
    }
  }
  $('#lookUse').addEventListener('click', async () => { if (await saveLook(trying, $('#lookUse'))) lookDialog.close(); });
  $('#lookRemove').addEventListener('click', async () => { if (await saveLook(null, $('#lookRemove'))) lookDialog.close(); });

  // ---------- submit ----------
  // A tiny silent WAV, played inside a tap to unlock an <audio> element for later.
  const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
  function primeAudio(a) {
    try {
      if (a.dataset.primed) return;
      a.dataset.primed = '1';
      if (!a.getAttribute('src')) { a.src = SILENCE; const p = a.play(); if (p) p.then(() => a.pause()).catch(() => {}); }
    } catch {}
  }
  function showError(msg) { $('#formError').textContent = msg || ''; if (msg) report('error-shown', msg); }
  // Tell the server about problems testers hit (no recordings or personal details, just what went wrong).
  function report(where, msg, c) {
    try {
      const clip = c || state.clips[0];
      const body = JSON.stringify({ where, msg: String(msg).slice(0, 400), clip: clip ? { type: clip.file && clip.file.type, size: clip.file && clip.file.size, dur: clip.duration, how: clip.pcm ? 'decoded' : 'original' } : undefined });
      navigator.sendBeacon ? navigator.sendBeacon('/api/problem', new Blob([body], { type: 'application/json' })) : fetch('/api/problem', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    } catch {}
  }
  window.addEventListener('error', (e) => report('js-error', `${e.message} @${(e.filename || '').split('/').pop()}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => report('js-rejection', (e.reason && (e.reason.message || e.reason)) || 'unknown'));

  // What the soundscape is made from (not the title), so we know if a preview is still current.
  function fingerprint() {
    return JSON.stringify([state.ambience, state.music, state.bgLevel, state.musicLevel, state.voiceLevel, state.vol, state.moments, state.minutes, state.photo && state.photo.size,
      state.clips.map((c) => [c.name, c.from, c.to, c.file.size, !!c.clean])]);
  }
  let preview = null; // { id, fp, data }

  // returns [message, step to show] or ''
  function checkReady(forPreview) {
    if (!state.clips.length) return ['Add at least one recording first.', 1];
    if (state.clips.some((c) => c.status !== 'ready')) return ['Hang on, still reading a recording…', 0];
    if (state.clips.some((c) => c.cleaning)) return ['Hang on, still reducing the noise…', 0];
    if (!state.music) return ['Pick a piece of music to carry on.', 2];
    if (!forPreview && !$('#consent').checked) return ['Please tick the permission box.', 4];
    return '';
  }
  function problemShown(problem) {
    if (!problem) return false;
    if (problem[1] && problem[1] !== flowStep) showStep(problem[1]);
    showError(problem[0]);
    return true;
  }

  function buildForm(isPreview) {
    const layers = [
      ...state.ambience.map((id) => ({ id, volume: curve(levelOf(id)) })),
      ...(state.music ? [{ id: state.music, volume: curve(levelOf(state.music)) }] : []),
    ];
    const fd = new FormData();
    fd.append('layers', JSON.stringify(layers));
    fd.append('bedLevel', '1'); // volumes are already in each layer
    fd.append('voiceLevel', String(state.voiceLevel));
    fd.append('moments', JSON.stringify(state.moments.map((id) => ({ id, volume: curve(levelOf(id)) }))));
    fd.append('minutes', String(state.minutes));
    fd.append('title', $('#title').value.trim());
    fd.append('consent', '1');
    fd.append('plusCode', state.plus ? plusCode : '');
    if (isPreview) fd.append('preview', '1');
    if (state.photo && state.photo.video) fd.append('bgvideo', state.photo.blob, state.photo.blob.name || 'video.mp4');
    else if (state.photo) fd.append('photo', state.photo.blob, 'photo.jpg');
    if (preview) fd.append('replaces', preview.id);
    const info = [];
    state.clips.forEach((c) => {
      if (c.pcm) {
        // already decoded: send just the chosen part as a small WAV
        fd.append('clips', new File([clipWav(c)], `${c.name}.wav`, { type: 'audio/wav' }));
        info.push({ name: c.name });
      } else {
        fd.append('clips', c.file, c.file.name);
        info.push({ name: c.name, from: c.from, to: c.to });
      }
    });
    fd.append('clipInfo', JSON.stringify(info));
    return fd;
  }

  async function send(url, opts, workingText) {
    stopAudition(); stopClipPreview();
    $('#previewAudio').pause();
    $('#workingText').textContent = workingText;
    $('#working').hidden = false;
    $('#submitBtn').disabled = $('#previewBtn').disabled = true;
    try {
      const res = await fetch(url, opts);
      const data = await res.json().catch(() => ({ error: res.status === 413 ? 'That upload is too large.' : 'Something went wrong. Please try again.' }));
      if (!res.ok) throw new Error(data.error || 'Something went wrong.');
      return data;
    } finally {
      $('#working').hidden = true;
      $('#submitBtn').disabled = $('#previewBtn').disabled = false;
    }
  }

  $('#previewBtn').addEventListener('click', async () => {
    showError('');
    if (problemShown(checkReady(true))) return;
    const fp = fingerprint();
    if (preview && preview.fp === fp) { $('#previewAudio').play().catch(() => {}); return; }
    // Phones (iPhone especially) only let sound start straight after a tap. Making
    // the preview takes a while, so start the player now on a moment of silence;
    // then it's allowed to play the preview when it arrives.
    primeAudio($('#previewAudio'));
    try {
      await refreshClean();
      const data = await send('/api/soundscapes', { method: 'POST', body: buildForm(true) }, 'Making your preview…');
      preview = { id: data.id, fp, data };
      $('#previewBox').hidden = false;
      $('#previewAudio').src = data.audioUrl;
      $('#previewAudio').play().catch((err) => {
        report('preview-play', err && err.message);
        $('#previewNote').textContent = 'Your preview is ready. Tap play above to listen.';
      });
      $('#previewNote').textContent = 'This is exactly how it will sound. Change anything and tap ▶ again to hear the new version.';
    } catch (err) {
      showError(err.message);
    }
  });

  // if anything changes after a preview, say so
  document.addEventListener('click', () => setTimeout(updatePreviewNote, 0));
  function updatePreviewNote() {
    if (preview && !$('#previewBox').hidden) {
      const stale = preview.fp !== fingerprint();
      $('#previewNote').textContent = stale
        ? 'You\'ve changed something since this preview. Tap ▶ to hear the new version.'
        : 'This is exactly how it will sound. Change anything and tap ▶ again to hear the new version.';
    }
  }

  $('#create').addEventListener('submit', async (e) => {
    e.preventDefault();
    showError('');
    if (problemShown(checkReady(false))) return;
    if (saveTo && saveTo.fresh && !chosenName()) { $('#saveToNew').focus(); return showError('Give the new folder a name, like "Grandparents", or tap Create new again to skip it.'); }
    try {
      let data;
      if (preview && preview.fp === fingerprint()) {
        // nothing changed since the preview, so keep it as it is
        const { editKey } = preview.data;
        data = await send(`/api/soundscapes/${preview.id}/keep`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: $('#title').value.trim() }) }, 'Saving your soundscape…');
        data.editKey = editKey;
      } else {
        await refreshClean();
        data = await send('/api/soundscapes', { method: 'POST', body: buildForm(false) }, 'Weaving your soundscape…');
      }
      preview = null;
      $('#previewBox').hidden = true;
      $('#previewAudio').removeAttribute('src');
      remember(data);
      showResult(data);
    } catch (err) {
      showError(err.message);
    }
  });

  // ---------- timeline ----------
  function renderTimeline(d) {
    const tl = d.timeline;
    const box = $('#timeline');
    box.innerHTML = '';
    if (!tl) { box.hidden = true; return; }
    box.hidden = false;
    const pct = (s) => `${(s / tl.total) * 100}%`;
    const row = (label, fill) => {
      const r = document.createElement('div');
      r.className = 'tl-row';
      r.innerHTML = '<span class="tl-label"></span><div class="tl-track"></div>';
      r.querySelector('.tl-label').textContent = label;
      r.querySelector('.tl-label').title = label;
      fill(r.querySelector('.tl-track'));
      box.appendChild(r);
    };
    const names = [...new Set(tl.voices.map((v) => v.clip))].sort((a, b) => a - b);
    names.forEach((ci) => {
      const voices = tl.voices.filter((v) => v.clip === ci);
      row(voices[0].name, (track) => voices.forEach((v) => {
        const b = document.createElement('div');
        b.className = 'tl-block';
        b.style.left = pct(v.start);
        b.style.width = pct(v.dur);
        b.style.background = CLIP_COLORS[ci % CLIP_COLORS.length];
        if (v.echo) b.style.opacity = '0.45';
        b.title = `${v.name} at ${fmt(v.start)}${v.echo ? ' (soft echo)' : ''}`;
        track.appendChild(b);
      }));
    });
    (d.layers || []).forEach((l, k) => {
      const t = themeById(l.id);
      const info = tl.layers[k] || { fadeStart: 0, fadeLen: 4 };
      row(t.name, (track) => {
        const b = document.createElement('div');
        b.className = 'tl-block';
        b.style.left = pct(info.fadeStart);
        b.style.right = '0';
        b.style.background = `linear-gradient(90deg, transparent, ${flatColor(l.id)} ${(info.fadeLen / (tl.total - info.fadeStart)) * 100}%, ${flatColor(l.id)} 96%, transparent)`;
        b.style.opacity = String(0.35 + 0.65 * Math.min(1, l.volume));
        track.appendChild(b);
      });
    });
    if (tl.moments.length) {
      const ids = Array.isArray(d.moments) ? d.moments : [d.moments];
      const label = ids.map((id) => (config.moments.find((x) => x.id === id) || {}).name).filter(Boolean).join(', ');
      row(label || 'Moments', (track) => tl.moments.forEach((mo) => {
        const dot = document.createElement('div');
        dot.className = 'tl-dot';
        dot.style.left = pct(mo.start);
        dot.title = fmt(mo.start);
        track.appendChild(dot);
      }));
    }
    const axis = document.createElement('div');
    axis.className = 'tl-row';
    axis.innerHTML = '<span></span><div class="tl-axis"></div>';
    const step = tl.total <= 180 ? 30 : tl.total <= 600 ? 60 : 180;
    for (let s = 0; s <= tl.total; s += step) axis.querySelector('.tl-axis').insertAdjacentHTML('beforeend', `<span style="left:${pct(s)}">${fmt(s)}</span>`);
    box.appendChild(axis);
    if (tl.unused > 0) box.insertAdjacentHTML('beforeend', `<p class="warn small" style="margin:4px 0 0">${tl.unused} recording${tl.unused > 1 ? 's' : ''} didn't fit in this length. Make a longer one to include ${tl.unused > 1 ? 'them' : 'it'}.</p>`);

    const tracks = [...box.querySelectorAll('.tl-track')];
    const heads = tracks.map((t) => { const h = document.createElement('div'); h.className = 'tl-head'; h.style.left = '0'; t.appendChild(h); return h; });
    const audio = $('#resultAudio');
    audio.ontimeupdate = () => heads.forEach((h) => (h.style.left = pct(audio.currentTime)));
  }

  let foldersOn = false; // the server can offer folders (they need sign-in by email)
  // ---------- your saved soundscapes (kept on this device, no account needed) ----------
  const MINE_KEY = 'le-mine';
  const loadMine = () => { try { const v = JSON.parse(localStorage.getItem(MINE_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const saveMine = (list) => { try { localStorage.setItem(MINE_KEY, JSON.stringify(list.slice(0, 100))); } catch {} };
  function remember(d) {
    if (!d || !d.id || d.preview) return;
    const list = loadMine().filter((m) => m.id !== d.id);
    list.unshift({ id: d.id, title: d.title || 'Soundscape', url: d.listenUrl || `/s/${d.id}`, photo: !!d.photo, art: d.art || null, look: d.look || 0, key: d.editKey, seconds: d.seconds || 0, at: d.createdAt || new Date().toISOString() });
    saveMine(list);
    renderMine();
  }
  function renderMine() {
    const list = loadMine();
    $('#mine').hidden = !list.length;
    const ul = $('#mineList');
    ul.innerHTML = '';
    list.forEach((m) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'mine-item';
      a.href = m.url;
      a.target = '_blank';
      a.rel = 'noopener';
      // closing the player lands on this soundscape's share/save screen
      a.addEventListener('click', () => { setMadeUrl(m.id); showSaved(); });
      const pic = document.createElement('span');
      pic.className = 'mine-pic';
      if (m.photo) pic.style.backgroundImage = `url(/photo/${encodeURIComponent(m.id)}.jpg${m.look ? `?v=${m.look}` : ''})`;
      else if (m.art) pic.style.backgroundImage = `url(${artUrl(m.art)})`;
      else pic.textContent = '♪';
      const txt = document.createElement('span');
      txt.className = 'mine-txt';
      const t = document.createElement('strong');
      t.textContent = m.title;
      const sub = document.createElement('span');
      sub.className = 'muted small';
      const when = new Date(m.at);
      sub.textContent = `${isNaN(when) ? '' : when.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}${m.seconds ? ` · ${Math.floor(m.seconds / 60)}:${String(Math.round(m.seconds % 60)).padStart(2, '0')}` : ''}`;
      txt.append(t, sub);
      a.append(pic, txt);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'mine-rm';
      rm.setAttribute('aria-label', `Remove ${m.title} from this list`);
      rm.textContent = '×';
      rm.addEventListener('click', () => askDelete(m));
      const put = document.createElement('button');
      put.type = 'button';
      put.className = 'mine-put folder-gate';
      put.hidden = !foldersOn;
      put.setAttribute('aria-label', `Add ${m.title} to a folder`);
      put.textContent = '＋ Folder';
      put.addEventListener('click', () => openPicker(m));
      li.append(a, put, rm);
      ul.appendChild(li);
    });
    showFolders();
  }

  // Deleting asks first, and offers to save the MP3 before it goes from the list.
  const delDlg = $('#deleteDialog');
  let delTarget = null;
  function askDelete(m) {
    delTarget = m;
    $('#deleteName').textContent = m.title;
    delDlg.returnValue = '';
    delDlg.showModal();
  }
  delDlg.addEventListener('close', () => {
    if (delDlg.returnValue === 'yes' && delTarget) { saveMine(loadMine().filter((x) => x.id !== delTarget.id)); renderMine(); }
    delTarget = null;
  });
  $('#deleteDownload').addEventListener('click', async () => {
    if (!delTarget) return;
    const url = `/media/${encodeURIComponent(delTarget.id)}.mp3?v=${delTarget.look || 0}`;
    const name = `${(delTarget.title || 'little-humbubs').replace(/[^\w -]+/g, '').trim() || 'little-humbubs'}.mp3`;
    const btn = $('#deleteDownload');
    btn.disabled = true;
    try {
      const blob = await (await fetch(url)).blob();
      const file = new File([blob], name, { type: 'audio/mpeg' });
      // phones: the share sheet (Save to Files...); computers: a normal download
      if (matchMedia('(pointer: coarse)').matches && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] }).catch(() => {});
      } else {
        const a = document.createElement('a');
        a.href = `${url}&download=1`; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      }
    } catch {
      location.href = `${url}&download=1`;
    } finally { btn.disabled = false; }
  });

  let currentResult = null;
  // The share/save screen has its own address (/?made=<id>), so coming back from
  // the player, or refreshing, shows it again instead of the opening screen.
  const madeId = () => new URLSearchParams(location.search).get('made');
  function setMadeUrl(id) {
    try { history.replaceState(null, '', id ? `/?made=${encodeURIComponent(id)}` : '/'); } catch {}
  }
  // Show the share/save screen for the soundscape in the address.
  async function showSaved() {
    const id = madeId();
    if (!id) return;
    let d = null;
    try {
      const r = await fetch(`/api/soundscapes/${encodeURIComponent(id)}`);
      if (r.ok) d = await r.json();
    } catch {}
    if (madeId() !== id) return; // they've moved on while it loaded
    if (d) showResult(d, true); else goHome();
  }
  // saved: opened again from the server, so its recordings aren't here to change
  function showResult(d, saved = false) {
    currentResult = d;
    loadFolders();
    closeFlowUi();
    setMadeUrl(d.id);
    $('#tweakBtn').parentElement.hidden = saved;
    document.body.classList.remove('at-home');
    $('#home').hidden = true;
    $('#result').hidden = false;
    $('#closeFlow').hidden = true;
    const ids = [...(d.layers || []).map((l) => l.id)];
    const main = ids.find((id) => (themeById(id) || {}).kind !== 'music') || ids[0] || d.theme;
    $('#resultCard').style.background = flatColor(main);
    $('#resultCard').style.setProperty('--card-text', textOn(flatColor(main)));
    $('#resultBadge').textContent = new Date(d.createdAt || Date.now()).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const words = (d.title || '').trim().split(/\s+/);
    const cut = Math.max(1, Math.ceil(words.length / 2));
    const h = $('#resultTitle');
    h.textContent = words.slice(0, cut).join(' ') + ' ';
    const rest = document.createElement('span');
    rest.textContent = words.slice(cut).join(' ');
    if (rest.textContent) h.appendChild(rest); // one-word names have nothing to highlight
    const momentNames = (Array.isArray(d.moments) ? d.moments : d.moments ? [d.moments] : []).map((m) => (config.moments.find((x) => x.id === (m.id || m)) || {}).name);
    $('#resultParts').textContent = [...ids.map((id) => (themeById(id) || {}).name), ...momentNames].filter(Boolean).join(' · ');
    const secs = Number(d.seconds) || 0;
    $('#resultLength').textContent = fmt(secs);
    const audio = $('#resultAudio');
    audio.src = d.audioUrl;
    $('#resultPlay').innerHTML = PLAY;
    $('#openLink').href = d.listenUrl;
    $('#playerLink').href = d.listenUrl;
    $('#shareUrl').value = d.listenUrl;
    // Share: the phone's share sheet (Messages, WhatsApp, Instagram, TikTok... whatever
    // they have). Sends the video file with the listen link when the phone allows it.
    $('#shareBtn').onclick = async () => {
      askAfterShare();
      const text = `A little soundscape for you: ${d.listenUrl}`;
      if (canShareFile()) { try { await navigator.share({ files: [video.file], title: d.title, text }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
      if (navigator.share) { try { await navigator.share({ title: d.title, text: 'A little soundscape for you', url: d.listenUrl }); } catch {} return; }
      try { await navigator.clipboard.writeText(d.listenUrl); } catch { const i = $('#shareUrl'); i.select(); document.execCommand('copy'); }
      $('#shareLabel').textContent = 'Link copied';
      setTimeout(() => ($('#shareLabel').textContent = 'Share with loved ones or upload'), 1800);
    };
    made = d;
    madeHere = !saved;
    if (!d.editKey) d.editKey = (loadMine().find((m) => m.id === d.id) || {}).key;
    lookError('');
    renderLook();
    $('#social').hidden = true;
    $('#videoToggle').setAttribute('aria-expanded', 'false');
    renderTimeline(d);
    prepareVideo(d);
    prepareAudio(d);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  $('#resultPlay').addEventListener('click', () => {
    const a = $('#resultAudio');
    if (a.paused) { stopAudition(); a.play().catch((err) => report('result-play', err && err.message)); } else a.pause();
  });
  $('#resultAudio').addEventListener('play', () => { $('#resultPlay').innerHTML = PAUSE; $('#resultPlay').setAttribute('aria-label', 'Pause'); });
  $('#resultAudio').addEventListener('pause', () => { $('#resultPlay').innerHTML = PLAY; $('#resultPlay').setAttribute('aria-label', 'Play'); });
  $('#videoToggle').addEventListener('click', () => {
    const open = $('#social').hidden;
    $('#social').hidden = !open;
    $('#videoToggle').setAttribute('aria-expanded', String(open));
    if (open) $('#social').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  // ---------- the 4-step flow ----------
  let flowStep = 1;
  const NEXT_LABEL = { 1: 'Next: Music', 2: 'Next: Sounds', 3: 'Next: Finish' };
  // sounds are optional, so with none chosen the button offers to skip them
  function setNextLabel() {
    const skip = flowStep === 3 && !state.ambience.length && !state.moments.length;
    $('#nextLabel').textContent = skip ? 'Skip to finish' : NEXT_LABEL[flowStep] || 'Next';
  }
  function showStep(n) {
    flowStep = n;
    document.querySelectorAll('#create .step').forEach((sec) => { sec.hidden = Number(sec.dataset.step) !== n; });
    if (n === 2) colourTiles($('#musicList'));
    if (n === 3) colourTiles($('#bgList'));
    document.querySelectorAll('#progress i').forEach((bar, i) => bar.classList.toggle('on', i < n));
    $('#nextBtn').hidden = n === 4;
    $('#submitBtn').hidden = n !== 4;
    setNextLabel();
    $('#closeFlow').hidden = true;
    showError('');
    window.scrollTo({ top: 0, behavior: 'instant' });
    $('#page').scrollTo({ top: 0, behavior: 'instant' });
  }
  // iPhones slide the whole window up for the keyboard and don't always slide it back
  document.addEventListener('focusout', () => setTimeout(() => {
    const el = document.activeElement;
    const typing = el && el.matches('input.text, textarea');
    if (!typing && document.body.classList.contains('in-flow')) window.scrollTo({ top: 0, behavior: 'instant' });
  }, 100));
  function openFlow(n) {
    setMadeUrl(null);
    $('#home').hidden = true;
    $('#result').hidden = true;
    $('#create').hidden = false;
    document.body.classList.remove('at-home');
    document.body.classList.add('in-flow');
    showStep(n || 1);
  }
  function closeFlowUi() {
    stopAudition(); stopClipPreview();
    $('#previewAudio').pause();
    $('#create').hidden = true;
    document.body.classList.remove('in-flow');
  }
  // back to the opening screen, keeping whatever has been added so far
  function goHome() {
    setMadeUrl(null);
    closeFlowUi();
    $('#resultAudio').pause();
    $('#result').hidden = true;
    $('#home').hidden = false;
    document.body.classList.add('at-home');
    window.scrollTo({ top: 0 });
  }
  $('#startBtn').addEventListener('click', () => openFlow(1));
  $('#consent').addEventListener('change', () => showError(''));
  $('#closeFlow').addEventListener('click', goHome);
  $('#backBtn').addEventListener('click', () => (flowStep > 1 ? showStep(flowStep - 1) : goHome()));
  $('#nextBtn').addEventListener('click', () => {
    if (flowStep === 1) {
      if (!state.clips.length) return showError('Add at least one recording to carry on.');
      if (state.clips.some((c) => c.status !== 'ready')) return showError('Hang on, still reading a recording…');
      if (state.clips.some((c) => c.cleaning)) return showError('Hang on, still reducing the noise…');
    }
    if (flowStep === 2 && !state.music) return showError('Pick a piece of music to carry on.');
    stopAudition(); stopClipPreview();
    showStep(flowStep + 1);
  });

  // ---------- share as a video (Instagram Reels / TikTok) ----------
  // The video is fetched as soon as the result shows, so tapping a button can
  // open the phone's share sheet straight away (phones only allow that right
  // after a tap).
  const video = { id: null, file: null, loading: null };
  function prepareVideo(d) {
    const url = d.videoUrl;
    $('#videoLink').href = d.videoDownloadUrl;
    $('#saveVideo').href = d.videoDownloadUrl;
    $('#videoStatus').textContent = '';
    if (video.id === url) return;
    video.id = url; video.file = null; // the address changes with the photo
    const name = `${(d.title || 'little-humbubs').replace(/[^\w -]+/g, '').trim() || 'little-humbubs'}.mp4`;
    video.loading = fetch(url).then((r) => { if (!r.ok) throw new Error(); return r.blob(); })
      .then((b) => { if (video.id === url) video.file = new File([b], name, { type: 'video/mp4' }); return video.file; })
      .catch(() => null);
  }
  async function shareVideo(app) {
    const status = $('#videoStatus');
    if (!video.file) {
      status.textContent = 'Getting your video ready…';
      await video.loading;
      if (!video.file) { status.textContent = 'The video couldn\'t be made just now. Try Save video instead.'; return; }
      status.textContent = 'Your video is ready. Tap ' + app + ' again to share it.';
      if (canShareFile()) return; // the tap has expired while waiting; phones need a fresh one
    }
    if (canShareFile()) {
      try {
        await navigator.share({ files: [video.file] });
        status.textContent = '';
      } catch (e) {
        if (e && e.name === 'AbortError') return; // they closed the share menu
        status.textContent = 'Sharing didn\'t open. Tap again, or use Save video.';
      }
      return;
    }
    // computers and browsers that can't share files: save it instead
    $('#videoLink').click();
    status.textContent = 'Video saved. Move it to your phone, then open ' + app + ' and add it from your gallery.';
    $('#videoHowto').open = true;
  }
  function canShareFile() {
    try { return !!(navigator.canShare && video.file && navigator.canShare({ files: [video.file] })); } catch { return false; }
  }
  $('#igBtn').addEventListener('click', () => shareVideo('Instagram'));
  $('#ttBtn').addEventListener('click', () => shareVideo('TikTok'));
  $('#videoLink').addEventListener('click', (e) => { shareInstead(e, video.file); askAfterShare(); });
  $('#saveVideo').addEventListener('click', (e) => { shareInstead(e, video.file); askAfterShare(); });

  // The result card shows their photo, or a still of their video, behind the title.
  // Without one, it's the picture drawn for their music.
  function artUrl(id) { return id ? `/music-art/${encodeURIComponent(id)}-square.svg` : null; } // hoisted: the saved list is drawn first
  function setCardMedia(url, isArt) {
    const card = $('#resultCard');
    card.querySelectorAll('.rc-media').forEach((n) => n.remove());
    card.classList.toggle('has-media', !!url);
    card.classList.toggle('has-art', !!url && isArt);
    if (!url) return;
    const m = document.createElement('img');
    m.alt = ''; m.src = url; m.className = 'rc-media';
    card.prepend(m);
  }

  // Download: on phones open the share sheet with the file (Save to Files,
  // Save Video, AirDrop... and it has its own close), instead of sending the
  // phone to a full-screen file preview with no way back.
  const audioFile = { id: null, file: null };
  function prepareAudio(d) {
    const url = d.audioUrl;
    $('#downloadLink').href = d.downloadUrl;
    if (audioFile.id === url) return;
    audioFile.id = url; audioFile.file = null;
    const name = `${(d.title || 'little-humbubs').replace(/[^\w -]+/g, '').trim() || 'little-humbubs'}.mp3`;
    fetch(url).then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b && audioFile.id === url) audioFile.file = new File([b], name, { type: 'audio/mpeg' }); }).catch(() => {});
  }
  const isPhone = () => matchMedia('(pointer: coarse)').matches;
  function shareInstead(e, file) {
    if (!file || !isPhone()) return; // computers: a normal download
    try { if (!navigator.canShare || !navigator.canShare({ files: [file] })) return; } catch { return; }
    e.preventDefault();
    navigator.share({ files: [file] }).catch(() => {});
  }
  $('#downloadLink').addEventListener('click', (e) => shareInstead(e, audioFile.file));

  $('#copyBtn').addEventListener('click', async () => {
    const input = $('#shareUrl');
    try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
    $('#copyBtn').textContent = 'Copied';
    setTimeout(() => ($('#copyBtn').textContent = 'Copy link'), 1500);
  });

  // back to the form with everything kept, to adjust and make it again
  $('#tweakBtn').addEventListener('click', () => {
    $('#resultAudio').pause();
    openFlow(1);
  });

  $('#againBtn').addEventListener('click', () => {
    $('#resultAudio').pause();
    state.clips.forEach((c) => { if (c.url) URL.revokeObjectURL(c.url); });
    state.clips = [];
    $('#title').value = '';
    freeLook(state.photo);
    state.photo = null;
    renderClips();
    openFlow(1);
  });

  // ---------- sign in (only to download or share; making and listening stay free) ----------
  let user = null;
  let googleId = null;
  let afterSignIn = null; // the button they tapped, tapped again once they're in
  const siDlg = $('#signinDialog');
  const acDlg = $('#accountDialog');
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
    return j;
  };
  const claimIds = () => [...new Set([currentResult && currentResult.id, ...loadMine().map((m) => m.id)].filter(Boolean))];
  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }
  function setUser(u) {
    user = u || null;
    $('#loginTop').textContent = user ? 'Account' : 'Log in';
    $('#loginTop').setAttribute('aria-label', user ? `Account (${user.email})` : 'Log in');
    document.querySelectorAll('.acct-line').forEach((el) => {
      // the home line shows only the Privacy link until they sign in (Log in is in the top bar)
      const homeLine = el.hasAttribute('data-signed-in-only');
      el.hidden = false;
      el.innerHTML = '';
      if (user || !homeLine) {
        if (user) el.append(`Signed in as ${user.email} · `);
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'link-btn'; b.textContent = user ? 'Account' : 'Sign in';
        b.addEventListener('click', openAccount);
        el.append(b);
        el.append(user ? ' · ' : ' to download and share · ');
      }
      const priv = document.createElement('a');
      priv.href = '/privacy'; priv.textContent = 'Privacy';
      el.append(priv);
    });
    loadFolders();
  }
  function siStep(name) {
    ['siEmailStep', 'siCodeStep', 'siDoneStep'].forEach((id) => ($('#' + id).hidden = id !== name));
  }
  let pollTimer = null;
  function stopPoll() { clearInterval(pollTimer); pollTimer = null; }
  function signedIn(u) {
    stopPoll();
    setUser(u);
    $('#siDoneEmail').textContent = u.email;
    $('#signinTitle').textContent = "You're in";
    $('#siContinue').textContent = afterSignIn ? 'Continue' : 'Done';
    siStep('siDoneStep');
  }
  function openSignIn(target) {
    afterSignIn = target || null;
    $('#signinTitle').textContent = target ? 'Save and share' : 'Log in';
    $('#signinIntro').textContent = target
      ? "Making and listening is free. To download, share or use folders, pop in your email. No password: we'll send you a code."
      : "Pop in your email and we'll send you a code. No password needed.";
    ['#siError', '#siCodeError'].forEach((s) => ($(s).textContent = ''));
    siStep('siEmailStep');
    if (!siDlg.open) siDlg.showModal();
    renderGoogle();
  }
  async function startSignIn() {
    const email = $('#siEmail').value.trim();
    $('#siError').textContent = '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { $('#siError').textContent = 'Please check your email address.'; return; }
    const btn = $('#siSend');
    btn.disabled = true;
    try {
      const j = await post('/api/signin/start', { email, marketing: $('#siMarketing').checked, privacy: true, claim: claimIds() });
      if (j.user) return signedIn(j.user); // email service not set up yet: straight in
      $('#siSentTo').textContent = email;
      $('#siCode').value = '';
      siStep('siCodeStep');
      setTimeout(() => $('#siCode').focus(), 50);
      // if they tap the link in the email on this device, notice it here too
      stopPoll();
      pollTimer = setInterval(async () => {
        if (!siDlg.open) return stopPoll();
        try { const m = await (await fetch('/api/me')).json(); if (m.user) { await post('/api/claim', { ids: claimIds() }).catch(() => {}); signedIn(m.user); } } catch {}
      }, 3000);
    } catch (e) { $('#siError').textContent = e.message; } finally { btn.disabled = false; }
  }
  async function verifyCode() {
    $('#siCodeError').textContent = '';
    const btn = $('#siVerify');
    btn.disabled = true;
    try {
      const j = await post('/api/signin/code', { email: $('#siEmail').value.trim(), code: $('#siCode').value, claim: claimIds() });
      signedIn(j.user);
    } catch (e) { $('#siCodeError').textContent = e.message; } finally { btn.disabled = false; }
  }
  $('#signinForm').addEventListener('submit', (e) => { e.preventDefault(); if (!$('#siEmailStep').hidden) startSignIn(); else if (!$('#siCodeStep').hidden) verifyCode(); });
  $('#siCode').addEventListener('input', () => { if ($('#siCode').value.replace(/\D/g, '').length === 6) verifyCode(); });
  $('#siResend').addEventListener('click', () => { siStep('siEmailStep'); startSignIn(); });
  $('#siBack').addEventListener('click', () => { stopPoll(); siStep('siEmailStep'); $('#siEmail').focus(); });
  siDlg.querySelector('[data-close]').addEventListener('click', () => siDlg.close());
  siDlg.addEventListener('close', () => { stopPoll(); });
  // "Continue" is a fresh tap, so phones still allow the share sheet / download
  $('#siContinue').addEventListener('click', () => {
    const t = afterSignIn;
    afterSignIn = null;
    siDlg.close();
    if (t && document.contains(t)) t.click();
  });

  // Google button, only when the server has a Google client set up
  let googleLoading = null;
  function renderGoogle() {
    if (!googleId) return;
    $('#googleBox').hidden = false;
    googleLoading = googleLoading || new Promise((resolve) => {
      const sc = document.createElement('script');
      sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true; sc.onload = resolve; sc.onerror = () => { $('#googleBox').hidden = true; };
      document.head.appendChild(sc);
    });
    googleLoading.then(() => {
      if (!window.google || !google.accounts) return;
      google.accounts.id.initialize({
        client_id: googleId,
        callback: async (r) => {
          $('#siError').textContent = '';
          try { const j = await post('/api/signin/google', { credential: r.credential, marketing: $('#siMarketing').checked, privacy: true, claim: claimIds() }); signedIn(j.user); } catch (e) { $('#siError').textContent = e.message; }
        },
      });
      const box = $('#googleBtn');
      box.innerHTML = '';
      google.accounts.id.renderButton(box, { theme: 'outline', size: 'large', shape: 'pill', text: 'continue_with', width: Math.min(340, box.clientWidth || 300) });
    });
  }

  // Anything that downloads or shares asks for an email first.
  const GATED = ['#shareBtn', '#downloadLink', '#copyBtn', '#openLink', '#playerLink', '#saveVideo', '#videoLink', '#igBtn', '#ttBtn', '#deleteDownload', '.mine-item', '.folder-gate'];
  document.addEventListener('click', (e) => {
    const el = e.target.closest && e.target.closest(GATED.join(','));
    if (!el || (user && !(proveEmail && el.matches('.folder-gate')))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (el.id === 'deleteDownload') delDlg.close('no');
    openSignIn(el);
  }, true);

  // ---------- folders: one link that plays several recordings like an album ----------
  let lib = { folders: [], soundscapes: [] }; // from the server, so it's the same on every device
  let proveEmail = false; // signed in before email codes existed: folders need a proper sign-in
  let openFolderId = null, picking = null;
  const pickDlg = $('#pickDialog'), folderDlg = $('#folderDialog');
  const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const count = (n) => `${n} recording${n === 1 ? '' : 's'}`;
  function showFolders() {
    $('#folders').hidden = !foldersOn || (!lib.folders.length && !lib.soundscapes.length && !loadMine().length);
    $('#resultFolder').hidden = !foldersOn;
    drawSaveTo();
    const ul = $('#folderList');
    ul.innerHTML = '';
    lib.folders.forEach((f) => {
      const li = make('li');
      const b = make('button', 'mine-item');
      b.type = 'button';
      const pic = make('span', 'mine-pic');
      const cover = f.items.find((i) => i.photo) || f.items.find((i) => i.art);
      if (cover) pic.style.backgroundImage = `url(${cover.photo ? `/photo/${encodeURIComponent(cover.id)}.jpg${cover.look ? `?v=${cover.look}` : ''}` : artUrl(cover.art)})`; else pic.textContent = f.items.length || '＋';
      const txt = make('span', 'mine-txt');
      txt.append(make('strong', '', f.name), make('span', 'muted small', count(f.items.length)));
      b.append(pic, txt);
      b.addEventListener('click', () => openFolder(f.id));
      li.append(b);
      ul.append(li);
    });
  }
  async function loadFolders() {
    lib = { folders: [], soundscapes: [] };
    proveEmail = false;
    if (user && foldersOn) { try { const r = await fetch('/api/folders'); proveEmail = r.status === 401; if (r.ok) lib = await r.json(); } catch {} }
    showFolders();
    if (pickDlg.open) drawPicker();
    await saveToChosen();
  }
  // every change answers with the whole up-to-date list
  async function saveFolder(url, body, errorBox) {
    $(errorBox).textContent = '';
    try { lib = await post(url, body); showFolders(); return lib; } catch (e) { $(errorBox).textContent = e.message; return null; }
  }
  [pickDlg, folderDlg].forEach((dlg) => dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dlg.close())));

  function openPicker(m) {
    picking = { id: m.id, title: m.title || 'this recording' };
    $('#pickName').textContent = picking.title;
    $('#pickNew').value = '';
    $('#pickError').textContent = '';
    drawPicker();
    pickDlg.showModal();
  }
  function drawPicker() {
    const box = $('#pickList');
    box.innerHTML = '';
    lib.folders.forEach((f) => {
      const label = make('label', 'check');
      const c = make('input');
      c.type = 'checkbox';
      c.checked = f.items.some((i) => i.id === picking.id);
      c.addEventListener('change', async () => {
        c.disabled = true;
        await saveFolder(`/api/folders/${f.id}`, c.checked ? { add: picking.id } : { remove: picking.id }, '#pickError');
        drawPicker();
      });
      label.append(c, make('span', '', f.name));
      box.append(label);
    });
  }
  $('#pickForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await saveFolder('/api/folders', { name: $('#pickNew').value, add: picking.id }, '#pickError')) { $('#pickNew').value = ''; drawPicker(); }
  });
  $('#resultFolderBtn').addEventListener('click', () => { if (currentResult) openPicker(currentResult); });
  $('#newFolderBtn').addEventListener('click', () => openFolder(null));

  // Last step of making one: choose an existing folder, or name a new one. The
  // choice waits until the soundscape is made and, if needed, they've signed in.
  let saveTo = null; // null, { id } or { fresh: true }
  let savedIn = null; // { sound, folder } once done, so it's saved only once
  function chosenName() {
    if (!saveTo) return '';
    if (saveTo.fresh) return $('#saveToNew').value.replace(/\s+/g, ' ').trim();
    return (lib.folders.find((f) => f.id === saveTo.id) || {}).name || '';
  }
  function drawSaveTo() {
    $('#saveTo').hidden = !foldersOn;
    $('#saveToLogin').hidden = !!user && !proveEmail;
    if (saveTo && saveTo.id && !lib.folders.some((f) => f.id === saveTo.id)) saveTo = null;
    const box = $('#saveToList');
    box.innerHTML = '';
    const chip = (text, on, pick) => {
      const b = make('button', 'chip', text);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => { saveTo = on ? null : pick; drawSaveTo(); if (saveTo && saveTo.fresh) $('#saveToNew').focus(); });
      box.append(b);
    };
    lib.folders.forEach((f) => chip(f.name, !!saveTo && saveTo.id === f.id, { id: f.id }));
    chip('＋ Create new', !!saveTo && !!saveTo.fresh, { fresh: true });
    $('#saveToNew').hidden = !(saveTo && saveTo.fresh);
    drawResultFolder();
  }
  function drawResultFolder() {
    const done = currentResult && lib.folders.filter((f) => f.items.some((i) => i.id === currentResult.id)).map((f) => f.name);
    const name = chosenName();
    $('#resultFolderLabel').textContent = done && done.length ? `Saved to ${done.join(', ')}` : name ? `Log in to save to ${name}` : 'Add to a folder';
  }
  let savingTo = false;
  async function saveToChosen() {
    const sound = currentResult && currentResult.id, name = chosenName();
    if (!sound || !name || !user || proveEmail || savingTo || savedIn === sound) return;
    savingTo = true;
    const same = lib.folders.find((f) => f.name.toLowerCase() === name.toLowerCase());
    const target = saveTo.id || (same && same.id);
    try {
      lib = await post(target ? `/api/folders/${target}` : '/api/folders', target ? { add: sound } : { name, add: sound });
      savedIn = sound;
      saveTo = { id: target || lib.id };
      $('#saveToNew').value = '';
      toast(`Saved to ${name}`);
    } catch (e) { toast(`Couldn't save to ${name}. ${e.message}`); } finally { savingTo = false; }
    showFolders();
    if (pickDlg.open) drawPicker();
  }
  $('#saveToNew').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } }); // Enter shouldn't create the soundscape yet
  $('#saveToLogin').addEventListener('click', () => openSignIn(null));
  $('#againBtn').addEventListener('click', () => { saveTo = null; $('#saveToNew').value = ''; drawSaveTo(); });

  const theFolder = () => lib.folders.find((f) => f.id === openFolderId);
  function openFolder(id) {
    openFolderId = id;
    $('#folderError').textContent = '';
    $('#folderName').value = id ? theFolder().name : '';
    drawFolder();
    folderDlg.showModal();
    folderDlg.scrollTop = 0;
  }
  function drawFolder() {
    const f = theFolder();
    $('#folderHeading').textContent = f ? f.name : 'New folder';
    $('#folderSave').textContent = f ? 'Rename' : 'Create';
    $('#folderBody').hidden = !f;
    $('#folderDeleteNote').hidden = true;
    $('#folderDelete').textContent = 'Delete folder';
    if (!f) return;
    $('#folderOpen').href = f.url;
    $('#folderShare').disabled = $('#folderCopy').disabled = !f.items.length;
    $('#folderEmpty').hidden = !!f.items.length;
    const change = async (body) => { if (await saveFolder(`/api/folders/${f.id}`, body, '#folderError')) drawFolder(); };
    const btn = (text, label, body) => { const b = make('button', 'icon-btn', text); b.type = 'button'; b.setAttribute('aria-label', label); b.addEventListener('click', () => { b.disabled = true; change(body).finally(() => (b.disabled = false)); }); return b; };
    const fill = (ul, list, buttons) => { ul.innerHTML = ''; list.forEach((m, i) => { const li = make('li'); li.append(make('span', 'fi-name', m.title), ...buttons(m, i)); ul.append(li); }); };
    fill($('#folderItems'), f.items, (m, i) => [...(i ? [btn('↑', `Move ${m.title} up`, { up: m.id })] : []), btn('×', `Take ${m.title} out of this folder`, { remove: m.id })]);
    const rest = lib.soundscapes.filter((m) => !f.items.some((i) => i.id === m.id));
    $('#folderMore').hidden = !rest.length;
    fill($('#folderAdd'), rest, (m) => [btn('＋', `Add ${m.title}`, { add: m.id })]);
  }
  $('#folderForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#folderName').value;
    const done = await saveFolder(openFolderId ? `/api/folders/${openFolderId}` : '/api/folders', { name }, '#folderError');
    if (!done) return;
    if (done.id) openFolderId = done.id;
    $('#folderName').blur();
    drawFolder();
  });
  async function copyFolderLink(btn) {
    const was = btn.textContent;
    try { await navigator.clipboard.writeText(theFolder().url); btn.textContent = 'Link copied'; } catch { $('#folderError').textContent = `Copy this link: ${theFolder().url}`; return; }
    setTimeout(() => (btn.textContent = was), 1800);
  }
  $('#folderCopy').addEventListener('click', () => copyFolderLink($('#folderCopy')));
  $('#folderShare').addEventListener('click', async () => {
    const f = theFolder();
    if (!navigator.share) return copyFolderLink($('#folderShare'));
    try { await navigator.share({ title: f.name, text: 'Some little soundscapes for you', url: f.url }); } catch {}
  });
  $('#folderDelete').addEventListener('click', async () => {
    if ($('#folderDeleteNote').hidden) { $('#folderDeleteNote').hidden = false; $('#folderDelete').textContent = 'Yes, delete this folder'; return; }
    if (await saveFolder(`/api/folders/${openFolderId}/delete`, {}, '#folderError')) folderDlg.close();
  });
  renderMine();

  // account
  function openAccount() {
    if (!user) return openSignIn(null);
    $('#acEmail').textContent = user.email;
    $('#acMarketing').checked = !!user.marketing;
    $('#acDelete').hidden = !user.verified;
    $('#acDeleteNote').hidden = true;
    $('#acError').textContent = '';
    acDlg.showModal();
  }
  $('#loginTop').addEventListener('click', openAccount);
  $('#acMarketing').addEventListener('change', async () => {
    try { setUser((await post('/api/account', { marketing: $('#acMarketing').checked })).user); } catch (e) { $('#acError').textContent = e.message; }
  });
  $('#acSignOut').addEventListener('click', async () => { await post('/api/signout').catch(() => {}); setUser(null); acDlg.close(); toast('Signed out'); });
  $('#acDelete').addEventListener('click', async () => {
    if ($('#acDeleteNote').hidden) { $('#acDeleteNote').hidden = false; $('#acDelete').textContent = 'Yes, delete everything'; return; }
    try {
      await post('/api/account/delete');
      saveMine([]); renderMine(); setUser(null); acDlg.close(); toast('Your account has been deleted');
    } catch (e) { $('#acError').textContent = e.message; }
  });
  acDlg.addEventListener('close', () => { $('#acDelete').textContent = 'Delete my account'; });

  fetch('/api/me').then((r) => r.json()).then(async (m) => {
    googleId = m.google || null;
    foldersOn = !!m.folders;
    renderMine();
    // claim first, so folders can offer everything made on this device
    if (m.user) await post('/api/claim', { ids: claimIds() }).catch(() => {});
    setUser(m.user);
  }).catch(() => {});
  // back from the link in the email
  const sp = new URLSearchParams(location.search);
  if (sp.has('signin')) {
    toast(sp.get('signin') === 'ok' ? "You're signed in. You can download and share now." : 'That sign-in link has expired. Please ask for a new code.');
    history.replaceState(null, '', location.pathname);
  }

  // ---------- boot ----------
  // ---------- feedback survey ----------
  const sDialog = $('#surveyDialog');
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  let surveyQs = null;
  const answers = {};
  async function openSurvey(afterShare) {
    $('#surveyTitle').textContent = afterShare ? 'Got a minute?' : 'Quick feedback';
    $('#surveyIntro').textContent = afterShare
      ? 'Thanks for trying Little HumBub’s! A few taps tell us what to build next. Skip anything you like.'
      : 'Tap whatever fits. Skip anything you like.';
    $('#surveyForm').hidden = false;
    $('#surveyThanks').hidden = true;
    $('#surveyError').textContent = '';
    if (!surveyQs) {
      try { surveyQs = (await (await fetch('/api/survey')).json()).questions; } catch { return; }
      renderSurvey();
    }
    if (!sDialog.open) sDialog.showModal();
  }
  function renderSurvey() {
    const box = $('#surveyQs');
    box.innerHTML = '';
    surveyQs.forEach((q) => {
      const fs = document.createElement('fieldset');
      fs.className = 'sq';
      const lg = document.createElement('legend');
      lg.textContent = q.text;
      fs.appendChild(lg);
      if (q.type === 'name') {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.maxLength = 60;
        inp.autocomplete = 'name';
        inp.placeholder = 'So we know who it\'s from';
        inp.value = answers.name = store.get('le-name') || '';
        inp.addEventListener('input', () => { answers.name = inp.value; store.set('le-name', inp.value.trim()); });
        fs.appendChild(inp);
      } else if (q.type === 'text') {
        const ta = document.createElement('textarea');
        ta.maxLength = 1000;
        ta.placeholder = 'Anything you loved, or anything that got in the way';
        ta.addEventListener('input', () => { answers[q.id] = ta.value; });
        fs.appendChild(ta);
      } else {
        const chips = document.createElement('div');
        chips.className = 'chips';
        q.options.forEach((o) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'chip';
          b.textContent = o;
          b.setAttribute('aria-pressed', 'false');
          b.addEventListener('click', () => {
            if (q.type === 'one') {
              const on = answers[q.id] !== o;
              answers[q.id] = on ? o : undefined;
              chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(on && c === b)));
            } else {
              const set = new Set(answers[q.id] || []);
              set.has(o) ? set.delete(o) : set.add(o);
              answers[q.id] = [...set];
              b.setAttribute('aria-pressed', String(set.has(o)));
            }
          });
          chips.appendChild(b);
        });
        fs.appendChild(chips);
      }
      box.appendChild(fs);
    });
  }
  $('#surveyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const any = Object.entries(answers).filter(([k]) => k !== 'name').map(([, v]) => v).some((v) => (Array.isArray(v) ? v.length : v && String(v).trim()));
    if (!any) { $('#surveyError').textContent = 'Tap at least one answer first.'; return; }
    $('#surveySend').disabled = true;
    try {
      const r = await fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answers) });
      if (!r.ok) throw new Error();
      store.set('le-survey-done', '1');
      Object.keys(answers).forEach((k) => delete answers[k]);
      renderSurvey(); // fresh form if they open it again
      $('#surveyForm').hidden = true;
      $('#surveyThanks').hidden = false;
      sDialog.scrollTop = 0;
    } catch {
      $('#surveyError').textContent = 'That didn\'t send. Check your connection and try again.';
    } finally { $('#surveySend').disabled = false; }
  });
  $('#surveyClose').addEventListener('click', () => sDialog.close());
  $('#surveyCancel').addEventListener('click', () => sDialog.close());
  $('#surveyDone').addEventListener('click', () => sDialog.close());
  $('#feedbackNudge').addEventListener('click', () => openSurvey(false));
  $('#feedbackTop').addEventListener('click', () => openSurvey(false));
  // After someone downloads or shares their first soundscape, ask once.
  function askAfterShare() {
    if (store.get('le-survey-done') || store.get('le-survey-asked')) return;
    store.set('le-survey-asked', '1');
    setTimeout(() => openSurvey(true), 1500);
  }
  ['#downloadLink', '#copyBtn', '#openLink', '#playerLink'].forEach((sel) => $(sel).addEventListener('click', askAfterShare));

  if (madeId()) $('#home').hidden = true; // no flash of the opening screen first
  // back from the player to a page the browser kept as it was
  window.addEventListener('pageshow', (e) => { if (e.persisted && $('#result').hidden) showSaved(); });
  fetch('/api/config').then((r) => r.json()).then((c) => {
    config = c;
    setPlus(false);
    showSaved();
    // a tester code saved on this device unlocks Plus again, if it still works
    if (plusCode) checkCode(plusCode).then((ok) => (ok ? setPlus(true) : savePlusCode('')));
  });
})();
