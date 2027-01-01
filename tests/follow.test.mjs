import assert from 'node:assert/strict';
import { test } from 'node:test';
import { follow, newMemory, positionAt } from '../src/follow.js';

const A = { uri: 'spotify:track:aaa', title: 'A', artist: 'X', dur: 200_000, pos: 10_000, playing: true, stream: false };
const B = { ...A, uri: 'spotify:track:bbb', title: 'B' };
const L = { ...A, uri: 'spotify:local:x:y:z:200', title: 'z', stream: true };
const run = (target, current, memory = newMemory(), now = 100_000) => follow(target, current, memory, now);

test('plays the host track and then waits for it to load', () => {
	const memory = newMemory();
	assert.deepEqual(run(B, A, memory), { action: 'play', uri: B.uri, stream: false });
	assert.equal(run(B, A, memory, 101_000).action, 'none');
});

test('corrects only noticeable drift, and not repeatedly', () => {
	const memory = newMemory();
	assert.equal(run(A, { ...A, pos: 10_900 }, memory).action, 'none');
	assert.deepEqual(run(A, { ...A, pos: 15_000 }, memory), { action: 'seek', pos: 10_000, stream: false });
	assert.equal(run(A, { ...A, pos: 15_000 }, memory, 100_500).action, 'none');
});

test('follows pause and resume', () => {
	assert.equal(run({ ...A, playing: false }, A).action, 'pause');
	assert.equal(run(A, { ...A, playing: false }).action, 'resume');
	assert.equal(run({ ...B, playing: false }, A).action, 'pause');
	assert.equal(run({ ...B, playing: false }, { ...A, playing: false }).action, 'none');
});

test('quiets Spotify while the host sends a local song', () => {
	assert.deepEqual(run(L, A), { action: 'pause', stream: true });
	assert.deepEqual(run(L, { ...A, playing: false }), { action: 'none', stream: true });
});

test('plays its own copy when the host cannot send the local song', () => {
	assert.deepEqual(run({ ...L, stream: false }, A), { action: 'play', uri: L.uri, stream: false });
});

test('accepts the same recording under a regional address', () => {
	assert.equal(run(A, { ...A, uri: 'spotify:track:other', dur: 200_900 }).action, 'none');
	assert.equal(run(A, { ...A, uri: 'spotify:track:other', dur: 260_000 }).action, 'play');
});

test('gives up after three tries and starts over on the next track', () => {
	const memory = newMemory();
	const actions = [0, 1, 2, 3, 4].map(i => run(B, A, memory, 100_000 + i * 5000).action);
	assert.deepEqual(actions, ['play', 'play', 'play', 'giveup', 'giveup']);
	assert.equal(run({ ...A, uri: 'spotify:track:ccc', title: 'C' }, A, memory, 130_000).action, 'play');
});

test('ignores addresses that are not playable', () => {
	for (const uri of ['', 'spotify:app:x', 'https://example.com', 'spotify:track:a b']) assert.equal(run({ ...B, uri }, A).action, 'pause');
});

test('works out the position from when it was reported', () => {
	const song = { pos: 5000, at: 1000, playing: true, dur: 60_000 };
	assert.equal(positionAt(song, 3000), 7000);
	assert.equal(positionAt({ ...song, playing: false }, 3000), 5000);
	assert.equal(positionAt(song, 999_000), 60_000);
	assert.equal(positionAt({ ...song, dur: 0 }, 99_000), 103_000);
	assert.equal(positionAt(song, -99_000), 0);
});
