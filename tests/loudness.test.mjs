import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followNormalization, measureLoudness } from '../src/loudness.js';

const RATE = 48000;
const near = (actual, expected, by = 0.1) => assert.ok(Math.abs(actual - expected) <= by, `${actual}, expected ${expected}`);
const settle = () => new Promise(r => setTimeout(r));

function sound(seconds, channels, level) {
	const data = new Float32Array(seconds * RATE).map((_, i) => 10 ** (level(i / RATE) / 20) * Math.sin(2 * Math.PI * 997 * i / RATE));
	return { sampleRate: RATE, length: data.length, numberOfChannels: channels, getChannelData: () => data };
}

function settings({ on, level }) {
	const setting = value => {
		const listeners = new Set();
		return {
			listeners,
			getValue: async () => value,
			subValue: run => (listeners.add(run), () => listeners.delete(run)),
			change: next => { value = next; listeners.forEach(run => run(next)); },
		};
	};
	const quality = { normalizeVolume: setting(on), volumeLevel: setting(level) };
	globalThis.Spicetify = { Platform: { SettingsAPI: { quality } } };
	return quality;
}

test('measures loudness like the broadcast standard', () => {
	near(measureLoudness(sound(10, 2, () => -20)), -20);
	near(measureLoudness(sound(10, 1, () => -20)), -20);
});

test('leaves silence and quiet passages out', () => {
	near(measureLoudness(sound(40, 2, t => (t < 20 ? -10 : -200))), -10);
	near(measureLoudness(sound(40, 2, t => (t < 20 ? -10 : -40))), -10);
	assert.equal(measureLoudness(sound(5, 2, () => -200)), null);
	assert.equal(measureLoudness(sound(0.1, 2, () => -10)), null);
});

test('measures a long song quickly from all of it', () => {
	const song = sound(600, 2, t => (t < 300 ? -10 : -16));
	const start = performance.now();
	near(measureLoudness(song), 10 * Math.log10((10 ** -1 + 10 ** -1.6) / 2), 0.2);
	assert.ok(performance.now() - start < 1000);
});

test('turns loud songs down to the level chosen in Spotify', async () => {
	const quality = settings({ on: true, level: 0 });
	const normalization = followNormalization();
	await settle();
	near(20 * Math.log10(normalization.gain(-9)), -10);
	quality.volumeLevel.change(1);
	near(20 * Math.log10(normalization.gain(-9)), -5);
	quality.volumeLevel.change(2);
	near(20 * Math.log10(normalization.gain(-9)), -2);
	assert.equal(normalization.gain(-30), 1, 'a quiet song was made louder');
	quality.normalizeVolume.change(false);
	assert.equal(normalization.gain(-9), 1);
	normalization.stop();
	assert.equal(quality.volumeLevel.listeners.size + quality.normalizeVolume.listeners.size, 0);
});

test('assumes a loud song when the loudness is unknown', async () => {
	settings({ on: true, level: 0 });
	const normalization = followNormalization();
	await settle();
	near(20 * Math.log10(normalization.gain(null)), -9);
	normalization.stop();
});

test("uses Spotify's defaults when the settings can't be read", () => {
	globalThis.Spicetify = { Platform: {} };
	const normalization = followNormalization();
	near(20 * Math.log10(normalization.gain(-9)), -5);
	normalization.stop();
});
