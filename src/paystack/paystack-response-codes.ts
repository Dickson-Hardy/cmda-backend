/**
 * Human-readable mapping for Paystack ISO 8583 gateway response codes (June 2026+)
 * and common Paystack bank transfer / card decline messages.
 */
const ISO_8583_MESSAGES: Record<string, string> = {
  '00': 'Transaction approved.',
  '01': 'Please contact your bank to authorize this transaction.',
  '05': 'Your bank declined this transaction. Try Bank Transfer or another card.',
  '12': 'Invalid transaction. Please try again or choose Bank Transfer.',
  '13': 'Invalid payment amount.',
  '14': 'Invalid card number. Please check your card details and try again.',
  '15': 'Card issuer could not be reached. Please try Bank Transfer or another card.',
  '30': 'Transaction format error. Please retry your payment.',
  '41': 'Card reported lost. Please use another card or Bank Transfer.',
  '43': 'Card reported stolen. Please use another card or Bank Transfer.',
  '51': 'Insufficient funds in your account. Please fund your account or use another channel.',
  '54': 'This card has expired. Please use a valid card or Bank Transfer.',
  '55': 'Incorrect card PIN entered. Please try again.',
  '57': 'Online transactions are not enabled on this card. Try Bank Transfer or enable web payments with your bank.',
  '58': 'Transaction not permitted on this channel. Try Bank Transfer.',
  '59': 'Transaction flagged by your bank. Please contact your bank or use Bank Transfer.',
  '61': 'Amount exceeds your card withdrawal/spending limit. Try Bank Transfer.',
  '62': 'Restricted card. Please use another card or Bank Transfer.',
  '65': 'Daily card transaction limit exceeded. Try Bank Transfer.',
  '75': 'Maximum PIN attempts exceeded. Please use Bank Transfer or another card.',
  '91': 'Your bank is temporarily unavailable. Please try Bank Transfer or retry shortly.',
  '96': 'Temporary banking network error. Please try again in a few moments.',
};

export function formatPaystackGatewayMessage(txData?: Record<string, any> | null): string {
  if (!txData) return '';

  const code = String(txData.gateway_response_code || txData.response_code || '').trim();
  if (code && ISO_8583_MESSAGES[code]) {
    return ISO_8583_MESSAGES[code];
  }

  const raw = String(txData.gateway_response || txData.message || '').trim();
  if (!raw) return '';

  const lower = raw.toLowerCase();
  if (lower.includes('insufficient')) {
    return 'Insufficient funds in your account. Please fund your account or use Bank Transfer.';
  }
  if (lower.includes('expired')) {
    return 'This card has expired. Please use a valid card or Bank Transfer.';
  }
  if (lower.includes('pin')) {
    return 'Incorrect card PIN entered. Please try again.';
  }
  if (lower.includes('limit')) {
    return 'Transaction exceeds your card limit. Try paying via Bank Transfer.';
  }
  if (lower.includes('rejected') || lower.includes('mismatch') || lower.includes('amount')) {
    return 'Bank transfer was rejected (often due to a mismatched transfer amount). Please verify the exact amount and try again.';
  }
  if (lower.includes('abandoned') || lower.includes('not completed')) {
    return 'Checkout was closed before payment was completed.';
  }
  if (lower.includes('do not honor') || lower.includes('declined')) {
    return 'Your bank declined this payment. Try Bank Transfer or contact your bank.';
  }

  return raw;
}
