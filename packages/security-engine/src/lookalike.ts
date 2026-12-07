/**
 * Heuristic detection of deceptive host names. This is a warning aid for a
 * small set of high-value brands, not a general phishing detector.
 */
const PROTECTED: Record<string, string[]> = {
  paypal: ['paypal.com', 'paypal.me'],
  google: ['google.com', 'google.de', 'google.ch', 'google.at', 'googleusercontent.com', 'googleapis.com'],
  microsoft: ['microsoft.com', 'microsoftonline.com', 'live.com', 'office.com'],
  apple: ['apple.com', 'icloud.com'],
  amazon: ['amazon.com', 'amazon.de', 'amazon.co.uk', 'amazon.fr', 'amazon.it', 'amazon.es', 'amazonaws.com'],
  facebook: ['facebook.com', 'fb.com'],
  instagram: ['instagram.com'],
  netflix: ['netflix.com'],
  github: ['github.com', 'githubusercontent.com', 'github.io'],
  twitter: ['twitter.com'],
  youtube: ['youtube.com'],
  whatsapp: ['whatsapp.com'],
  linkedin: ['linkedin.com'],
  dropbox: ['dropbox.com'],
  steam: ['steampowered.com', 'steamcommunity.com'],
  postfinance: ['postfinance.ch'],
  sparkasse: ['sparkasse.de'],
  twint: ['twint.ch'],
};

const CONFUSABLES: Record<string, string> = {
  '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '$': 's', '@': 'a',
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ѕ': 's', 'ԁ': 'd', 'ɡ': 'g', 'ı': 'i', 'ł': 'l',
};

function skeleton(label: string): string {
  let out = '';
  for (const ch of label.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')) out += CONFUSABLES[ch] ?? ch;
  return out.replace(/rn/g, 'm').replace(/vv/g, 'w');
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length]!;
}

export interface LookalikeResult {
  brand: string;
  legitimateDomain: string;
  reason: 'confusable-characters' | 'typo' | 'punycode';
}

/**
 * @param hostname  host being visited
 * @param domain    its registrable domain (eTLD+1)
 */
export function detectLookalike(hostname: string, domain: string): LookalikeResult | null {
  void hostname;
  const reg = domain.toLowerCase();
  for (const legit of Object.values(PROTECTED)) if (legit.includes(reg)) return null;
  const label = reg.split('.')[0] ?? '';
  if (label.length < 4) return null;

  let unicodeLabel = label;
  const isPunycode = label.startsWith('xn--');
  if (isPunycode) {
    try {
      unicodeLabel = decodePunycodeLabel(label);
    } catch {
      unicodeLabel = label;
    }
  }
  const skel = skeleton(unicodeLabel);
  for (const [brand, legit] of Object.entries(PROTECTED)) {
    if (skel === brand && unicodeLabel !== brand) return { brand, legitimateDomain: legit[0]!, reason: isPunycode ? 'punycode' : 'confusable-characters' };
    if (brand.length >= 6 && unicodeLabel !== brand && editDistance(skel, brand) === 1) return { brand, legitimateDomain: legit[0]!, reason: 'typo' };
  }
  return null;
}

/** Minimal RFC 3492 decoder for a single xn-- label. */
function decodePunycodeLabel(label: string): string {
  const input = label.slice(4);
  const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
  let n = 128, i = 0, bias = 72;
  const output: number[] = [];
  const delim = input.lastIndexOf('-');
  if (delim > 0) for (const ch of input.slice(0, delim)) output.push(ch.charCodeAt(0));
  let pos = delim > 0 ? delim + 1 : 0;
  while (pos < input.length) {
    const oldI = i;
    let w = 1;
    for (let k = base; ; k += base) {
      if (pos >= input.length) throw new Error('bad punycode');
      const c = input.charCodeAt(pos++);
      const digit = c - 48 < 10 ? c - 22 : c - 65 < 26 ? c - 65 : c - 97 < 26 ? c - 97 : base;
      if (digit >= base) throw new Error('bad punycode');
      i += digit * w;
      const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
      if (digit < t) break;
      w *= base - t;
    }
    const len = output.length + 1;
    let delta = oldI === 0 ? Math.floor((i - oldI) / damp) : (i - oldI) >> 1;
    delta += Math.floor(delta / len);
    let k = 0;
    while (delta > ((base - tMin) * tMax) >> 1) {
      delta = Math.floor(delta / (base - tMin));
      k += base;
    }
    bias = k + Math.floor(((base - tMin + 1) * delta) / (delta + skew));
    n += Math.floor(i / len);
    i %= len;
    output.splice(i++, 0, n);
  }
  return String.fromCodePoint(...output);
}
