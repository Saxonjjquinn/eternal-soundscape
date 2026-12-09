// Feedback survey for test users. Mostly tap-to-pick so it takes about a minute.
// Answers are saved one per line in DATA_DIR/feedback.jsonl and collated at
// /feedback/results?key=... (key = FEEDBACK_KEY env var, or the passcode whose
// sha256 is below).
const QUESTIONS = [
  { id: 'name', type: 'name', text: 'Your name' },
  { id: 'ease', type: 'one', text: 'How easy was it to make your soundscape?',
    options: ['Very easy', 'Easy', 'Okay', 'A bit fiddly', 'Hard'] },
  { id: 'needs', type: 'one', text: 'Did it do what you wanted?',
    options: ['Yes, everything', 'Mostly', 'Not really'] },
  { id: 'missing', type: 'many', text: 'What would make it better? Pick any.',
    options: ['More music styles', 'More background sounds', 'Record straight in the app', 'Easier editing of my clips', 'Longer soundscapes', 'Play on smart speakers', 'Photo slideshow on the player', 'Send as a gift or card', 'Nothing, it\'s great'] },
  { id: 'send', type: 'one', text: 'Would you send one to family?',
    options: ['Definitely', 'Probably', 'Maybe', 'Unlikely'] },
  { id: 'when', type: 'many', text: 'When would you send one? Pick any.',
    options: ['Grandparents far away', 'Birthdays and holidays', 'Bedtime or naps', 'While I\'m travelling', 'Keepsake of a little stage', 'Gift for new parents', 'Calm background at home', 'Remembering someone'] },
  { id: 'pay', type: 'one', text: 'Which way of paying suits you best?',
    options: ['About $10 per soundscape', 'Free basic, then a one-off unlock for everything', 'First one free, then about $5 a month', 'Some sounds free, subscribe for the rest', 'I\'d only use a free version'] },
  { id: 'comment', type: 'text', text: 'Anything else? (optional)' },
];

const PASS_SHA256 = 'b159f29b2a771ac666d04e6f480b41787378b9a8eb9c9d0a15cbef5bd5979ad5';

function clean(body) {
  const out = {};
  for (const q of QUESTIONS) {
    const v = body && body[q.id];
    if (q.type === 'one' && q.options.includes(v)) out[q.id] = v;
    if (q.type === 'many' && Array.isArray(v)) {
      const picked = q.options.filter((o) => v.includes(o));
      if (picked.length) out[q.id] = picked;
    }
    if ((q.type === 'text' || q.type === 'name') && typeof v === 'string' && v.trim()) out[q.id] = v.trim().slice(0, q.type === 'name' ? 60 : 1000);
  }
  return out;
}

module.exports = { QUESTIONS, PASS_SHA256, clean };
