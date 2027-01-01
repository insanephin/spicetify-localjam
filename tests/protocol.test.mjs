import assert from 'node:assert/strict';
import { test } from 'node:test';
import { follow, newMemory, PLAYABLE } from '../src/follow.js';
import { cleanName, readArt, readState } from '../src/protocol.js';

test('keeps the full address of a long Korean title', () => {
	const uri = `spotify:local:${encodeURIComponent('가'.repeat(60))}::${encodeURIComponent('나'.repeat(120))}:200`;
	assert.ok(uri.length > 1000);
	const state = readState({ uri, title: '나'.repeat(120), artist: '가', dur: 200_000, pos: 0, at: 0, playing: true, stream: false });
	assert.equal(state.uri, uri);
	assert.equal(follow(state, { uri: null, playing: false }, newMemory(), 0).uri, uri);
});

test('turns malformed state into harmless values', () => {
	assert.deepEqual(readState({ uri: 5, title: {}, artist: null, dur: 'x', pos: NaN, at: Infinity, playing: 1, stream: 'yes' }),
		{ uri: '', title: '', artist: '', dur: 0, pos: 0, at: 0, playing: false, stream: false, allowed: false, mine: false, loudness: null });
	assert.equal(readState({ loudness: '-9' }).loudness, null);
	assert.equal(readState({ loudness: -9 }).loudness, -9);
	assert.equal(readState({ title: 'x'.repeat(5000) }).title.length, 500);
});

test('plays only track, episode and local addresses', () => {
	for (const uri of ['spotify:track:4uLU6hMCjMI75M1A2tKUQC', 'spotify:episode:abc', 'spotify:local:a:b:c%20d:1']) assert.ok(PLAYABLE.test(uri));
	for (const uri of ['spotify:track:../x', 'spotify:track:', 'spotify:user:x', 'javascript:alert(1)', 'spotify:local:a\nb', ' spotify:track:abc']) assert.ok(!PLAYABLE.test(uri));
});

test('accepts only small JPEG covers', () => {
	const image = 'data:image/jpeg;base64,AAAA', uri = 'spotify:track:a';
	assert.deepEqual(readArt({ uri, image }), { uri, image });
	for (const bad of [undefined, 5, '', 'https://example.com/a.jpg', 'data:image/svg+xml;base64,AAAA', image + 'A'.repeat(200_000), [image + 'A'.repeat(200_000)], [image]]) assert.equal(readArt({ uri, image: bad }), null);
});

test('names are short single-line text', () => {
	assert.equal(cleanName('  a\n b '), 'a b');
	assert.equal(cleanName('x'.repeat(99)).length, 40);
	assert.equal(cleanName(undefined), 'Unnamed');
});
