// The feedback survey shown after someone makes their first soundscape.
// Edit questions here: the popup and the results page both read this list.
// type: 'stars' (1-5), 'one' (pick one), 'many' (tick any), 'text' (optional box), 'email'
const QUESTIONS = [
  { id: 'ease', type: 'stars', q: 'How easy was it to use?' },
  { id: 'did_what_wanted', type: 'one', q: 'Did it do what you wanted?', options: ['Yes', 'Mostly', 'No'] },
  { id: 'use_again', type: 'one', q: 'Would you use it again?', options: ['Yes', 'Maybe', 'No'] },
  { id: 'send_family', type: 'one', q: 'Would you send tracks to family?', options: ['Yes', 'Maybe', 'No'] },
  {
    id: 'occasions', type: 'many', q: 'When would you send one?', hint: 'Tick any',
    options: ['Grandparents or family far away', 'Birthdays', 'Bedtime or sleep', 'Milestones like first words', 'Holidays like Christmas or Mother’s Day', 'Just because'],
  },
  {
    id: 'wants', type: 'many', q: 'What would you like to see added?', hint: 'Tick any',
    options: ['More sounds and music', 'Add photos to make a video', 'Share straight to WhatsApp or Messages', 'A collection or memory book of recordings', 'Add a personal message or voice note from me', 'Gift cards or keepsake versions'],
  },
  {
    id: 'pay_model', type: 'one', q: 'How would you prefer to pay?',
    options: ['First track free, then about $5 a month', 'Free basic version, pay to unlock all sounds', 'Pay per track, around $1 to $2', 'One-off payment to unlock everything', 'I’d only use it free'],
  },
  { id: 'fair_price', type: 'one', q: 'What feels like a fair price?', options: ['Under $2', '$2 to $5', '$5 to $10', 'Over $10'] },
  { id: 'comments', type: 'text', q: 'Anything else?', hint: 'Optional' },
  { id: 'email', type: 'email', q: 'Happy for us to follow up?', hint: 'Optional. Leave your email' },
];

// Keep only answers that match the questions above, so nothing odd is stored.
function clean(body) {
  const out = {};
  for (const q of QUESTIONS) {
    const v = body && body[q.id];
    if (v == null || v === '') continue;
    if (q.type === 'stars') { const n = Number(v); if (Number.isInteger(n) && n >= 1 && n <= 5) out[q.id] = n; }
    else if (q.type === 'one') { if (q.options.includes(v)) out[q.id] = v; }
    else if (q.type === 'many') { if (Array.isArray(v)) { const picked = q.options.filter((o) => v.includes(o)); if (picked.length) out[q.id] = picked; } }
    else if (q.type === 'text') out[q.id] = String(v).trim().slice(0, 1000);
    else if (q.type === 'email') { const e = String(v).trim().slice(0, 200); if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) out[q.id] = e; }
  }
  return out;
}

module.exports = { QUESTIONS, clean };
