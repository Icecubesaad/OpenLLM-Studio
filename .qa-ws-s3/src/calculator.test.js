import assert from 'node:assert';
import { add, subtract } from './calculator.js';

assert.strictEqual(add(1, 2), 3);
assert.strictEqual(subtract(5, 3), 2);

console.log('All calculator tests passed');
