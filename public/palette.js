// Little HumBub’s flat colour palette: one solid colour per sound.
// Shared by the app (app.js) and the listen page (player.html).
(function () {
  // Saxon's palette, from their stacked-shapes picture. Red is left out here: it is
  // the Share button's colour, right under the finished card.
  const Y = '#FBE44F', K = '#E8A5B8', B = '#293E93';
  const P = {
    lavender: K, stone: Y, terracotta: K, butter: Y,
    sage: Y, rose: K, lilac: K, ochre: Y, sky: B, mint: B,
  };
  // Text that reads well on each colour
  const textOn = (c) => (c === B ? '#FFFFFF' : '#852D2B');
  const BY_ID = {
    // music
    'classical-piano': 'lilac', 'lofi-jazz-house': 'sage', 'sunset-house': 'terracotta', 'lullaby-glow': 'lavender',
    'music-box': 'rose', 'midnight-house': 'sky', 'window-seat': 'stone', 'golden-hour': 'ochre', 'acoustic-porch': 'stone', 'nylon-evening': 'terracotta', 'morning-fingerpick': 'sage', 'guitar-lullaby': 'lavender',
    'lofi-electronic': 'lavender', 'late-night-jazz': 'ochre', 'slow-blues': 'sky',
    'violin-piano': 'rose', 'evening-strings': 'sky', 'ukulele-morning': 'ochre', 'ukulele-lullaby': 'sage',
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
  window.LE_PALETTE = { colors: P, flatColor, textOn, soundLetter };
})();
