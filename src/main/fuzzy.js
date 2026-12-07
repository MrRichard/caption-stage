// Small, dependency-free string similarity helpers for matching misheard names.

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

const ratio = (a, b) => 1 - levenshtein(a, b) / Math.max(a.length, b.length, 1);

const normalize = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// A rough "sounds like" key: English-ish spelling rules collapsed so that
// "Phobos"/"fobos", "Kael"/"kale", "Marz"/"Mars" end up close together.
function phoneticKey(s) {
  let w = normalize(s).replace(/ /g, '');
  if (!w) return '';
  w = w
    .replace(/^kn/, 'n').replace(/^wr/, 'r').replace(/^ps/, 's').replace(/^x/, 's')
    .replace(/ph/g, 'f').replace(/gh/g, 'g').replace(/ck/g, 'k').replace(/q/g, 'k')
    .replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/x/g, 'ks')
    .replace(/z/g, 's').replace(/dg/g, 'j').replace(/th/g, '0').replace(/sh/g, 'x')
    .replace(/v/g, 'f').replace(/w(?![aeiou])/g, '').replace(/h(?![aeiou])/g, '');
  const first = w[0];
  const rest = w.slice(1).replace(/[aeiouy]/g, '');
  const key = (/[aeiouy]/.test(first) ? 'A' : first) + rest;
  return key.replace(/(.)\1+/g, '$1');
}

/** Combined score 0..1: spelling similarity blended with sound-alike similarity. */
function similarity(heard, target) {
  const a = normalize(heard);
  const b = normalize(target);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const spell = ratio(a, b);
  const sound = ratio(phoneticKey(a), phoneticKey(b));
  return 0.55 * spell + 0.45 * sound;
}

module.exports = { levenshtein, ratio, normalize, phoneticKey, similarity };
