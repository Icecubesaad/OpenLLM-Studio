import assert from 'node:assert';
import { add, multiply, divide } from './calculator.js';

assert.strictEqual(add(1, 2), 3);
assert.strictEqual(multiply(2, 3), 6);
assert.strictEqual(divide(6, 0), null);

console.log('All calculator tests passed');
