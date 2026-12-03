// Feedback survey: pops up a few seconds after someone's first soundscape is ready.
// Questions come from /api/survey (edit them in src/survey.js).
window.LittleEchoesSurvey = (() => {
  const DONE = 'le-survey-done';
  const seen = () => { try { return localStorage.getItem(DONE) === '1'; } catch { return false; } };
  const mark = () => { try { localStorage.setItem(DONE, '1'); } catch {} };
  let questions = null;
  let dialog = null;
  let soundscape = null;
  let dismissed = false; // 'Maybe later' stops it popping up again until the page is reloaded

  async function load() {
    if (!questions) questions = (await (await fetch('/api/survey')).json()).questions;
    return questions;
  }

  function el(tag, attrs = {}, text) {
    const e = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
    if (text != null) e.textContent = text;
    return e;
  }

  function build(qs) {
    dialog = el('dialog', { class: 'survey', 'aria-labelledby': 'surveyTitle' });
    const form = el('form', { novalidate: '' });
    const head = el('div', { class: 'survey-head' });
    head.append(el('h2', { id: 'surveyTitle', tabindex: '-1', autofocus: '' }, 'Got a minute?'), el('p', { class: 'muted small' }, 'Little Echoes is brand new, and your answers decide what we build next. It’s all tap to answer.'));
    form.append(head);

    qs.forEach((q, i) => {
      const fs = el('fieldset', { class: 'sq' });
      const lg = el('legend');
      lg.append(el('span', { class: 'sq-num' }, String(i + 1)), document.createTextNode(q.q));
      if (q.hint) lg.append(el('span', { class: 'sq-hint' }, q.hint));
      fs.append(lg);
      const wrap = el('div', { class: q.type === 'stars' ? 'stars' : 'chips' });
      if (q.type === 'stars') {
        for (let s = 1; s <= 5; s++) {
          const l = el('label', { class: 'star', title: `${s} out of 5` });
          const inp = el('input', { type: 'radio', name: q.id, value: String(s), 'aria-label': `${s} out of 5` });
          l.append(inp, el('span', { 'aria-hidden': 'true' }, '★'));
          wrap.append(l);
        }
        wrap.addEventListener('change', () => {
          const v = Number(new FormData(form).get(q.id));
          wrap.querySelectorAll('.star').forEach((l, k) => l.classList.toggle('on', k < v));
        });
      } else if (q.type === 'one' || q.type === 'many') {
        q.options.forEach((o) => {
          const l = el('label', { class: 'chip' });
          l.append(el('input', { type: q.type === 'one' ? 'radio' : 'checkbox', name: q.id, value: o }), el('span', {}, o));
          wrap.append(l);
        });
      } else if (q.type === 'text') {
        wrap.append(el('textarea', { name: q.id, class: 'text', rows: '2', maxlength: '1000', placeholder: 'Anything you loved, or anything that bugged you' }));
      } else if (q.type === 'email') {
        wrap.append(el('input', { name: q.id, type: 'email', class: 'text', autocomplete: 'email', placeholder: 'you@example.com' }));
      }
      fs.append(wrap);
      form.append(fs);
    });

    const err = el('p', { class: 'error', role: 'alert' });
    const actions = el('div', { class: 'actions survey-actions' });
    const send = el('button', { class: 'btn primary', type: 'submit' }, 'Send answers');
    const later = el('button', { class: 'btn ghost', type: 'button' }, 'Maybe later');
    actions.append(send, later);
    form.append(err, actions);
    dialog.append(form);
    document.body.append(dialog);

    later.addEventListener('click', () => { dismissed = true; dialog.close(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const fd = new FormData(form);
      const body = { soundscape };
      qs.forEach((q) => {
        if (q.type === 'many') body[q.id] = fd.getAll(q.id);
        else if (fd.get(q.id)) body[q.id] = fd.get(q.id);
      });
      send.disabled = true;
      send.textContent = 'Sending…';
      try {
        const res = await fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'That didn’t send. Please try again.');
        mark();
        form.replaceChildren(el('h2', {}, 'Thank you!'), el('p', { class: 'muted' }, 'That really helps. Enjoy your soundscape.'));
        const close = el('button', { class: 'btn primary', type: 'button' }, 'Close');
        close.addEventListener('click', () => dialog.close());
        form.append(close);
        document.querySelectorAll('.survey-link').forEach((b) => (b.hidden = true));
      } catch (e2) {
        err.textContent = e2.message;
        send.disabled = false;
        send.textContent = 'Send answers';
      }
    });
  }

  async function open(id) {
    if (id) soundscape = id;
    try {
      const qs = await load();
      if (!dialog) build(qs);
      if (!dialog.open) dialog.showModal();
    } catch {}
  }

  // After a soundscape is made: show once per device, after they've had a moment to hear it.
  function afterCreate(id) {
    soundscape = id;
    document.querySelectorAll('.survey-link').forEach((b) => (b.hidden = seen()));
    if (seen() || dismissed) return;
    setTimeout(() => open(id), 4000);
  }

  return { afterCreate, open };
})();
