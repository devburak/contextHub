// MongoDB's case-insensitive matching pairs i with I only, so the Turkish pairs
// i/İ and ı/I never meet. Each letter is spelled out here instead:
//   i, İ  match  i, I, İ
//   ı     matches  ı, I (never i: "sık" and "sik" are different words)
//   I     matches  every form, because it is ı in Turkish and i elsewhere
// U+0307 is the dot that lowercasing "İ" leaves behind in many languages.
const DOT = '\u0307'
const DOTTED = `[iİ]${DOT}?`
const LETTER_PATTERNS = {
  i: DOTTED,
  İ: DOTTED,
  ı: '(?-i:[ıI])',
  I: `[iıİ]${DOT}?`,
}

/**
 * MongoDB condition for a literal, case-insensitive substring match.
 *
 * The pattern is sent as text: it is written for the database's regex engine,
 * not for JavaScript's.
 */
function containsText(value) {
  const pattern = String(value ?? '')
    .replaceAll(new RegExp(`[iI]${DOT}`, 'g'), 'İ')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[iİıI]/g, (letter) => LETTER_PATTERNS[letter])
  return { $regex: pattern, $options: 'i' }
}

module.exports = { containsText }
