/**
 * Capitalize the first character of a string.
 * @param {string} str
 * @returns {string}
 */
export function capitalize(str) {
  if (typeof str !== 'string' || str.length === 0) return str ?? '';
  return str[0].toUpperCase() + str.slice(1);
}

/**
 * Reverse a string.
 * @param {string} str
 * @returns {string}
 */
export function reverse(str) {
  if (typeof str !== 'string') return '';
  return [...str].reverse().join('');
}

/**
 * Check whether a string is a palindrome, ignoring case and
 * non-alphanumeric characters.
 * @param {string} str
 * @returns {boolean}
 */
export function isPalindrome(str) {
  if (typeof str !== 'string') return false;
  const cleaned = str.toLowerCase().replace(/[^a-z0-9]/g, '');
  const reversed = [...cleaned].reverse().join('');
  return cleaned === reversed;
}
