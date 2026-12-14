import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error módulo JS do worklet, sem tipos
import { PitchShifter } from "../public/worklets/pitch-core.js";

const SR = 44100;

function run(semitones: number, freq: number, seconds = 1): Float32Array {
  const ps = new PitchShifter(1);
  ps.setSemitones(semitones);
  const total = Math.floor(SR * seconds / 128) * 128;
  const out = new Float32Array(total);
  for (let i = 0; i < total; i += 128) {
    const inp = new Float32Array(128);
    for (let j = 0; j < 128; j++) inp[j] = 0.5 * Math.sin((2 * Math.PI * freq * (i + j)) / SR);
    const o = new Float32Array(128);
    ps.process([inp], [o]);
    out.set(o, i);
  }
  return out;
}

/** Frequência dominante por DFT simples numa janela do meio. */
function dominant(x: Float32Array): number {
  const n = 8192;
  const start = Math.floor(x.length / 2) - n / 2;
  let best = 0;
  let bestF = 0;
  for (let f = 60; f < 2000; f += 0.5) {
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
      re += x[start + i] * w * Math.cos((2 * Math.PI * f * i) / SR);
      im += x[start + i] * w * Math.sin((2 * Math.PI * f * i) / SR);
    }
    const m = re * re + im * im;
    if (m > best) {
      best = m;
      bestF = f;
    }
  }
  return bestF;
}

const rms = (x: Float32Array) => Math.sqrt(x.slice(SR / 4).reduce((s, v) => s + v * v, 0) / (x.length - SR / 4));

test("sem mudança de tom reconstrói o sinal", () => {
  const out = run(0, 440);
  assert.ok(Math.abs(dominant(out) - 440) <= 4);
  assert.ok(Math.abs(rms(out) - 0.5 / Math.SQRT2) < 0.02);
});

test("+12 semitons dobra a frequência", () => {
  assert.ok(Math.abs(dominant(run(12, 440)) - 880) <= 12);
});

test("-5 semitons abaixa a frequência", () => {
  const expected = 440 * Math.pow(2, -5 / 12);
  const out = run(-5, 440);
  assert.ok(Math.abs(dominant(out) - expected) <= 10, `got ${dominant(out)} expected ${expected}`);
  assert.ok(rms(out) > 0.25, `volume caiu demais: ${rms(out)}`);
});

test("graves: +1 semitom em 110 Hz fica afinado", () => {
  const expected = 110 * Math.pow(2, 1 / 12);
  const got = dominant(run(1, 110, 1.5));
  assert.ok(Math.abs(got - expected) <= 1.5, `got ${got} expected ${expected}`);
});

test("acorde: as duas notas sobem juntas", () => {
  const ps = new PitchShifter(1);
  ps.setSemitones(3);
  const total = 128 * 400;
  const out = new Float32Array(total);
  for (let i = 0; i < total; i += 128) {
    const inp = new Float32Array(128);
    for (let j = 0; j < 128; j++) inp[j] = 0.3 * Math.sin((2 * Math.PI * 220 * (i + j)) / SR) + 0.3 * Math.sin((2 * Math.PI * 330 * (i + j)) / SR);
    const o = new Float32Array(128);
    ps.process([inp], [o]);
    out.set(o, i);
  }
  const f = dominant(out);
  const k = Math.pow(2, 3 / 12);
  assert.ok(Math.abs(f - 220 * k) <= 2 || Math.abs(f - 330 * k) <= 2, `got ${f}`);
});
