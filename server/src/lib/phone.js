/** Digits with the country code, no plus. Ten digits are taken as an Indian mobile number. Null when unclear. */
export function toWhatsAppNumber(phone) {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (phone.trim().startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? digits : null;
  if (/^0?[6-9]\d{9}$/.test(digits)) return `91${digits.slice(-10)}`;
  return /^91[6-9]\d{9}$/.test(digits) ? digits : null;
}
/** The ways a user may have typed the number WhatsApp reports, to find them again */
export const spellings = (wa) => [`+${wa}`, wa, ...(/^91\d{10}$/.test(wa) ? [wa.slice(2), `0${wa.slice(2)}`] : [])];
