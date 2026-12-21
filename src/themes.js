// Sound catalogue. Each sound is a loop in public/beds/<id>.mp3.
// People layer up to `maxLayers` background sounds, plus at most one of kind 'music'.
// `free: false` sounds need Plus. `gen: 'music'` ones come from scripts/make-music.js, `gen: 'recorded'` ones from
// scripts/make-recorded-music.js (real instruments, see assets/MUSIC-CREDITS.md).
const THEMES = [
  // ---- music (only one piece at a time, so keys and tempos never clash) ----
  { id: 'classical-piano', kind: 'music', gen: 'recorded', name: 'Classical Piano', blurb: 'A slow, simple melody on a grand piano.', free: true, colors: ['#5d5a7a', '#d9d2e9'] },
  { id: 'window-seat', kind: 'music', gen: 'recorded', name: 'Window Seat', blurb: 'Soft felt piano, slow and warm.', free: false, colors: ['#556b7d', '#d6dfe6'] },
  { id: 'acoustic-porch', kind: 'music', gen: 'recorded', name: 'Porch Guitar', blurb: 'Folk-style fingerpicking on a nylon guitar.', free: true, colors: ['#8a6a48', '#ecd9bd'] },
  { id: 'guitar-lullaby', kind: 'music', gen: 'recorded', name: 'Guitar Lullaby', blurb: 'Free-flowing guitar notes with no beat, dreamy and still.', free: false, colors: ['#6f6a8a', '#e1def0'] },
  { id: 'nylon-evening', kind: 'music', gen: 'recorded', name: 'Nylon Evening', blurb: 'Gentle bossa nova on nylon strings.', free: false, colors: ['#9a7556', '#f0dcc4'] },
  { id: 'morning-fingerpick', kind: 'music', gen: 'recorded', name: 'Morning Waltz', blurb: 'Soft strummed guitar in a swaying three-time.', free: false, colors: ['#7f8a5e', '#e3e8cf'] },
  { id: 'violin-piano', kind: 'music', gen: 'recorded', name: 'Violin & Piano', blurb: 'A quiet violin melody over felt piano.', free: false, colors: ['#8a4f3d', '#efcdb8'] },
  { id: 'evening-strings', kind: 'music', gen: 'recorded', name: 'Evening Strings', blurb: 'Violins and cellos in long, slow breaths.', free: false, colors: ['#5c4a6e', '#ddd0e6'] },
  { id: 'ukulele-morning', kind: 'music', gen: 'recorded', name: 'Ukulele Morning', blurb: 'Easy, sunny ukulele picking.', free: false, colors: ['#b0843a', '#f6e2ae'] },
  { id: 'ukulele-lullaby', kind: 'music', gen: 'recorded', name: 'Ukulele Lullaby', blurb: 'Ukulele and soft piano, slow enough to fall asleep to.', free: false, colors: ['#5f8a8b', '#d3e8e4'] },
  { id: 'lullaby-glow', kind: 'music', gen: 'recorded', name: 'Lullaby Glow', blurb: 'A warm glow with soft hand chimes, like a nightlight.', free: false, colors: ['#8a6fa8', '#e8c9e0'] },
  { id: 'music-box', kind: 'music', gen: 'recorded', name: 'Music Box', blurb: 'A few slow, twinkling bells and nothing else.', free: false, colors: ['#b0697f', '#f4cdd4'] },
  { id: 'lofi-jazz-house', kind: 'music', gen: 'recorded', name: 'Lo-fi Jazz House', blurb: 'Warm electric piano over the faintest pulse.', free: false, colors: ['#3e6e75', '#e3c9a1'] },
  { id: 'sunset-house', kind: 'music', gen: 'recorded', name: 'Sunset Keys', blurb: 'Slow, warm keys with a soft vibraphone answer.', free: false, colors: ['#b5654f', '#f3c9a0'] },
  { id: 'midnight-house', kind: 'music', gen: 'recorded', name: 'Midnight Keys', blurb: 'Dark, slow chords and a little felt piano.', free: false, colors: ['#2b2f55', '#8f86c4'] },
  { id: 'golden-hour', kind: 'music', gen: 'recorded', name: 'Golden Hour', blurb: 'Warm keys with a little plucked guitar.', free: false, colors: ['#a7743a', '#f2d49b'] },
  { id: 'lofi-electronic', kind: 'music', gen: 'recorded', name: 'Lo-fi Haze', blurb: 'Hazy chords and a gentle, drifting melody.', free: false, colors: ['#4a4f8c', '#e7a7c8'] },
  { id: 'late-night-jazz', kind: 'music', gen: 'recorded', name: 'Late-Night Jazz', blurb: 'Upright bass, soft electric piano and vibraphone.', free: false, colors: ['#2e3b4e', '#d8b26e'] },
  { id: 'slow-blues', kind: 'music', gen: 'recorded', name: 'Slow Blues', blurb: 'Easy, unhurried blues with a little guitar.', free: false, colors: ['#2c4a7a', '#9cc0e8'] },

  // ---- background sounds (mix freely) ----
  { id: 'gentle-rain', kind: 'ambience', noise: true, name: 'Gentle Rain', blurb: 'Soft rain on the window with a warm hum underneath.', free: false, colors: ['#5b7a99', '#a9c1d9'] },
  { id: 'ocean-waves', kind: 'ambience', noise: true, name: 'Ocean Waves', blurb: 'Slow waves rolling in and drawing back.', free: false, colors: ['#2f6f7e', '#9fd3d6'] },
  { id: 'distant-birds', kind: 'ambience', gen: 'music', name: 'Distant Birds', blurb: 'Birds faintly calling somewhere outside.', free: true, colors: ['#6f8f5e', '#dfe8c4'] },
  { id: 'fan-hum', kind: 'ambience', noise: true, gen: 'music', name: 'Fan', blurb: 'The steady whoosh of a fan in the corner.', free: false, colors: ['#6d7a84', '#cfd8de'] },
  { id: 'forest-morning', kind: 'ambience', name: 'Forest Morning', blurb: 'A light breeze and birds waking up.', free: false, colors: ['#4f7a4a', '#c8dca4'] },
  { id: 'cosy-fireplace', kind: 'ambience', name: 'Cosy Fireplace', blurb: 'A low crackling fire on a winter evening.', free: true, colors: ['#9a4f2c', '#f0c48a'] },
  { id: 'starry-night', kind: 'ambience', name: 'Starry Night', blurb: 'Crickets and a slow, starlit hum.', free: false, colors: ['#26305c', '#8d93c9'] },
];

// Small sounds that come and go softly all the way through ("little moments").
// Each has several variations in public/moments/<id>-<n>.mp3.
const MOMENTS = [
  { id: 'chimes', name: 'Wind Chimes', blurb: 'A few soft chimes on a light breeze.', variants: 3, colors: ['#5f8a8b', '#d7ece6'] },
  { id: 'whistle', name: 'Whistling', blurb: 'Someone whistling a little tune.', variants: 3, colors: ['#8b6f5f', '#efdcc9'] },
  { id: 'footsteps', name: 'Footsteps', blurb: 'Footsteps passing by.', variants: 3, colors: ['#a0745a', '#f1d7c0'] },
  { id: 'bikebell', name: 'Bike Bell', blurb: 'A bicycle bell out on the street.', variants: 3, colors: ['#6a7fa0', '#d9e2f0'] },
  { id: 'musicbox', name: 'Piano Phrase', blurb: 'A few soft piano notes.', variants: 4, colors: ['#7a6a8f', '#e6dcf0'] },
  { id: 'bowl', name: 'Singing Bowl', blurb: 'A warm, ringing bowl.', variants: 3, colors: ['#9a7b3c', '#f0e0b8'] },
];

// Ready-made combinations shown at the top of the page. Levels are 0.25–1.
const COMBOS = [
  { id: 'rainy-afternoon', name: 'Rainy Afternoon', blurb: 'Soft rain with warm lo-fi keys.', ambience: ['gentle-rain'], music: 'lofi-jazz-house', bgLevel: 0.5, musicLevel: 0.5 },
  { id: 'golden-afternoon', name: 'Golden Afternoon', blurb: 'Birds outside and slow, warm keys.', ambience: ['distant-birds'], music: 'sunset-house', bgLevel: 0.5, musicLevel: 0.5 },
  { id: 'sunday-morning', name: 'Sunday Morning', blurb: 'Birds outside and a slow piano.', ambience: ['distant-birds'], music: 'classical-piano', bgLevel: 0.5, musicLevel: 0.5 },
  { id: 'sleepy-time', name: 'Sleepy Time', blurb: 'A gentle fan and a lullaby glow.', ambience: ['fan-hum'], music: 'lullaby-glow', bgLevel: 0.5, musicLevel: 0.25 },
  { id: 'by-the-sea', name: 'By the Sea', blurb: 'Waves rolling in, a few music-box notes.', ambience: ['ocean-waves'], music: 'music-box', bgLevel: 0.5, musicLevel: 0.5 },
  { id: 'late-night', name: 'Late Night', blurb: 'A crackling fire and quiet jazz.', ambience: ['cosy-fireplace'], music: 'late-night-jazz', bgLevel: 0.5, musicLevel: 0.5 },
  { id: 'starlight', name: 'Starlight', blurb: 'Crickets, stars and hazy chords.', ambience: ['starry-night'], music: 'lofi-electronic', bgLevel: 0.5, musicLevel: 0.5 },
];

// Limits for each tier. Plus is a placeholder until payments exist.
const TIERS = {
  free: { maxClips: 1, minMinutes: 1, maxMinutes: 3, maxLayers: 1 },
  plus: { maxClips: 8, minMinutes: 1, maxMinutes: 3, maxLayers: 99 }, // Plus: no limit on sounds
};

const MAX_CLIP_SECONDS = 60; // longest stretch of a single recording we use

module.exports = { THEMES, MOMENTS, COMBOS, TIERS, MAX_CLIP_SECONDS };
