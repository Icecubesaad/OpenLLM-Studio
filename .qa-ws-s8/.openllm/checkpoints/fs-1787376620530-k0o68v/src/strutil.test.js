import assert from 'node:assert/strict';
import { capitalize, reverse, isPalindrome } from './strutil.js';

// capitalize
assert.strictEqual(capitalize('hello'), 'Hello', 'capitalize: basic word');
assert.strictEqual(capitalize(''), '', 'capitalize: empty string');
assert.strictEqual(capitalize('hELLO'), 'HELLO', 'capitalize: only first char uppercased');

// reverse
assert.strictEqual(reverse('abc'), 'cba', 'reverse: basic string');
assert.strictEqual(reverse(''), '', 'reverse: empty string');
assert.strictEqual(reverse('a'), 'a', 'reverse: single char');

// isPalindrome
assert.strictEqual(isPalindrome('RaceCar'), true, 'isPalindrome: mixed-case palindrome');
assert.strictEqual(isPalindrome('A man, a plan, a canal: Panama!'), true, 'isPalindrome: ignores punctuation/spacing');
assert.strictEqual(isPalindrome('hello'), false, 'isPalindrome: non-palindrome');
assert.strictEqual(isPalindrome(''), true, 'isPalindrome: empty string counts as palindrome');
assert.strictEqual(isPalindrome('x'), true, 'isPalindrome: single char');

console.log('All strutil tests passed ✔');
