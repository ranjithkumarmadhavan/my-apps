// Phone numbers: tap-to-call links, WhatsApp links and spotting numbers inside note text.

export const CONTACT_KINDS = [
  { id: 'driver', label: 'Driver', emoji: '🚕' },
  { id: 'hotel', label: 'Hotel', emoji: '🏨' },
  { id: 'guide', label: 'Guide', emoji: '🧭' },
  { id: 'food', label: 'Restaurant', emoji: '🍽️' },
  { id: 'emergency', label: 'Emergency', emoji: '🚑' },
  { id: 'other', label: 'Other', emoji: '👤' },
];
export const contactKind = (id) => CONTACT_KINDS.find((k) => k.id === id) ?? CONTACT_KINDS.at(-1);

/** Same rule as the server: digits with spaces, dashes, dots or brackets, 6–15 digits. */
export function validPhone(s) {
  const t = s.trim();
  const digits = t.replace(/\D/g, '').length;
  return /^\+?[\d\s().-]{6,23}$/.test(t) && digits >= 6 && digits <= 15;
}

export const telHref = (phone) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/**
 * wa.me needs the country code. Numbers typed with "+" have it; a plain 10-digit number in an INR group
 * is taken to be an Indian mobile. Anything else gets no WhatsApp button rather than a wrong one.
 */
export function whatsappHref(phone, groupCurrency) {
  const digits = phone.replace(/\D/g, '');
  if (phone.trim().startsWith('+')) return `https://wa.me/${digits}`;
  if (groupCurrency === 'INR' && /^[6-9]\d{9}$/.test(digits)) return `https://wa.me/91${digits}`;
  return null;
}

/** Same rule as the server's clean_whatsapp: '' (empty), '+<digits>', or null when it doesn't look right. */
export function cleanWhatsapp(value) {
  const v = String(value ?? '').trim().replace(/[\s().-]/g, '');
  if (!v) return '';
  const m = /^0?([6-9]\d{9})$/.exec(v);
  if (m) return `+91${m[1]}`;
  return /^\+[1-9]\d{7,14}$/.test(v) ? v : null;
}
export const WHATSAPP_HELP = 'A 10-digit Indian mobile, or + and the country code for other countries.';

// 10–15 digits, optionally starting with +country code, with single spaces or dashes between digits.
const PHONE_IN_TEXT = /(?<![\w+])\+?\d(?:[ -]?\d){9,14}(?!\w)/g;

/** Splits text into strings and { phone, href } pieces. */
export function splitPhones(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(PHONE_IN_TEXT)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ phone: m[0], href: telHref(m[0]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
