import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHI2_CRITICAL_95,
  CHI2_CRITICAL_99,
  dotProduct,
  mcNemarChiSquare,
  sigmoid,
  softmax,
  timingSafeTokenEqual,
} from '../src/core/utilities/math.ts';

test('softmax returns a normalized probability distribution', () => {
  const p = softmax([1, 2, 3]);
  assert.equal(p.length, 3);
  assert.ok(p.every((v) => Number.isFinite(v) && v > 0 && v < 1));
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-12);
});

test('softmax handles extreme finite logits without underflowing to zero', () => {
  const p = softmax([1000, -1000, 0]);
  assert.ok(p.every((v) => Number.isFinite(v) && v > 0));
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-12);
});

test('softmax rejects non-finite logits', () => {
  assert.throws(() => softmax([0, Number.NaN]), /finite logits/);
  assert.throws(() => softmax([0, Number.POSITIVE_INFINITY]), /finite logits/);
});

test('dotProduct computes equal-dimension vectors', () => {
  assert.equal(dotProduct([1, 2, 3], [4, 5, 6]), 32);
});

test('dotProduct rejects dimension mismatch instead of truncating', () => {
  assert.throws(() => dotProduct([1, 2], [3]), /dimension mismatch/);
});

test('McNemar validates discordant counts', () => {
  for (const [a, b] of [[-1, 2], [1.5, 2], [0, Number.NaN], [0, Number.POSITIVE_INFINITY]]) {
    assert.throws(() => mcNemarChiSquare(a, b), /non-negative integers/);
  }
});

test('McNemar significance thresholds are ordered and applied consistently', () => {
  assert.ok(CHI2_CRITICAL_99 > CHI2_CRITICAL_95);
  assert.ok(mcNemarChiSquare(10, 40) > CHI2_CRITICAL_99);
  assert.ok(mcNemarChiSquare(9, 12) < CHI2_CRITICAL_95);
});

test('sigmoid remains finite and bounded for extreme inputs', () => {
  for (const x of [-1000, -35, 0, 35, 1000]) {
    const value = sigmoid(x);
    assert.ok(Number.isFinite(value));
    assert.ok(value >= 0 && value <= 1);
  }
});

test('timingSafeTokenEqual compares variable-length tokens securely', () => {
  assert.equal(timingSafeTokenEqual('secret-token-123', 'secret-token-123'), true);
  assert.equal(timingSafeTokenEqual('secret-token-123', 'secret-token-124'), false);
  assert.equal(timingSafeTokenEqual('short', 'longer-secret'), false);
  assert.equal(timingSafeTokenEqual('', ''), true);
});
