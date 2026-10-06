// Keep local Algerian mobile validation; international numbers require a country code.
function normalizePhoneNumber(value) {
  return String(value || '').trim().replace(/[\s().-]/g, '').replace(/^00/, '+');
}

function isValidPhoneNumber(value) {
  const phone = normalizePhoneNumber(value);
  if (/^0[567]\d{8}$/.test(phone)) return true;
  if (phone.startsWith('+213')) return /^\+213[567]\d{8}$/.test(phone);
  return /^\+[1-9]\d{6,14}$/.test(phone);
}

module.exports = { normalizePhoneNumber, isValidPhoneNumber };
