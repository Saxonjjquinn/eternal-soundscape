// Little Echoes flat colour palette: one solid colour per sound.
// Shared by the app (app.js) and the listen page (player.html).
(function () {
  // soft tints of the Ocean Sunset primaries: dusk blue, dusty lavender, rosewood, light coral, peach
  const D = '#A4B0BF', V = '#BDB4C3', R = '#DEBAC1', C = '#F3BCBE', E = '#F6DACB';
  const P = {
    lavender: V, stone: E, terracotta: C, butter: E,
    sage: D, rose: R, lilac: V, ochre: C, sky: D, mint: R,
  };
  const BY_ID = {
    // music
    'classical-piano': 'lilac', 'lofi-jazz-house': 'sage', 'sunset-house': 'terracotta', 'lullaby-glow': 'lavender',
    'music-box': 'rose', 'midnight-house': 'sky', 'window-seat': 'stone', 'golden-hour': 'ochre', 'acoustic-porch': 'stone', 'nylon-evening': 'terracotta', 'morning-fingerpick': 'sage', 'guitar-lullaby': 'lavender',
    'lofi-electronic': 'lavender', 'late-night-jazz': 'ochre', 'slow-blues': 'sky',
    // background sounds
    'gentle-rain': 'sky', 'ocean-waves': 'mint', 'distant-birds': 'butter', 'fan-hum': 'stone',
    'forest-morning': 'sage', 'cosy-fireplace': 'terracotta', 'starry-night': 'lavender',
    // little moments
    chimes: 'mint', whistle: 'stone', footsteps: 'rose', bikebell: 'sky', musicbox: 'lilac', bowl: 'ochre',
  };
  const ORDER = Object.keys(P);
  function flatColor(id) {
    if (BY_ID[id]) return P[BY_ID[id]];
    let h = 0;
    for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return P[ORDER[h % ORDER.length]];
  }
  // Monogram for a sound's circle: first and last word initials ("Gentle Rain" -> GR, "Fan" -> F)
  function soundLetter(name) {
    const words = String(name || '?').replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/);
    const first = (words[0] || '?')[0], last = words.length > 1 ? words[words.length - 1][0] : '';
    return (first + last).toUpperCase();
  }
  window.LE_PALETTE = { colors: P, flatColor, soundLetter };
})();
