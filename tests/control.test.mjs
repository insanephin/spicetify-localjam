import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choose, holding, newIntent, noticed, overdue, press, release, songOver } from '../src/control.js';
import { readControl } from '../src/protocol.js';

const on = { allowed: true, stream: false, playing: true, mine: false };
const A = { uri: 'spotify:track:aaa', title: 'A', artist: 'X', dur: 200_000, pos: 10_000, playing: true, next: 'spotify:track:bbb', previous: 'spotify:track:zzz' };
const B = { ...A, uri: 'spotify:track:bbb', title: 'B', pos: 0 };
const pressed = (name, jam, pos) => press({ name, ...(pos !== undefined && { pos }) }, { ...on, ...jam }, A, newIntent(), 0);

test('nothing passes while the host has turned control off', () => {
	for (const name of ['play', 'pause', 'resume', 'next', 'previous', 'seek']) {
		for (const jam of [{}, { stream: true }, { mine: true }]) assert.deepEqual(pressed(name, { ...jam, allowed: false }, 1), { allow: false, send: null });
	}
});

test('buttons are sent to the host instead of moving only this Spotify', () => {
	for (const name of ['pause', 'resume', 'next', 'previous']) assert.deepEqual(pressed(name), { allow: false, send: { do: name } });
	assert.deepEqual(pressed('seek', {}, 5000), { allow: false, send: { do: 'seek', pos: 5000 } });
});

test('a picked song starts here first', () => {
	for (const jam of [{}, { stream: true }, { mine: true }]) assert.deepEqual(pressed('play', jam), { allow: true, send: null });
});

test('the play button controls the Jam while another PC sends the sound', () => {
	assert.deepEqual(pressed('resume', { stream: true }), { allow: false, send: { do: 'pause' } });
	assert.deepEqual(pressed('resume', { stream: true, playing: false }), { allow: false, send: { do: 'resume' } });
	assert.deepEqual(pressed('next', { stream: true }), { allow: false, send: { do: 'next' } });
	assert.deepEqual(pressed('seek', { stream: true }, 5000), { allow: false, send: null });
});

test('the friend whose song is playing controls it directly', () => {
	for (const name of ['pause', 'resume', 'seek']) assert.deepEqual(pressed(name, { mine: true }, 5), { allow: true, send: null });
	for (const name of ['next', 'previous']) assert.deepEqual(pressed(name, { mine: true }), { allow: false, send: { do: name } });
});

test('a chosen song is known once Spotify starts it', () => {
	const intent = newIntent();
	press({ name: 'play' }, on, A, intent, 0);
	assert.equal(choose(A, intent, 200), null);
	assert.deepEqual(choose(B, intent, 400), { uri: B.uri, title: 'B', artist: 'X', dur: 200_000 });
	assert.equal(choose(B, intent, 500), null);
});

test('choosing the loaded song again counts once it restarts', () => {
	const intent = newIntent();
	press({ name: 'play' }, on, A, intent, 0);
	assert.equal(choose({ ...A, pos: 11_000 }, intent, 1000), null);
	assert.equal(choose({ ...A, pos: 900 }, intent, 1100).uri, A.uri);
});

test('two quick picks are both passed on, in order', () => {
	const C = { ...A, uri: 'spotify:track:ccc', title: 'C', pos: 0 }, intent = newIntent();
	press({ name: 'play' }, on, A, intent, 0);
	press({ name: 'play' }, on, A, intent, 500);
	assert.equal(choose(B, intent, 700).uri, B.uri);
	assert.equal(holding(B, intent, 800), true);
	assert.equal(choose(B, intent, 900), null);
	assert.equal(choose(C, intent, 1200).uri, C.uri);
	assert.equal(holding(B, intent, 1300), true);
	assert.equal(holding(C, intent, 1400), false);
});

test('does not wait long for a pick that Spotify merged into another', () => {
	const intent = newIntent();
	press({ name: 'play' }, on, A, intent, 0);
	press({ name: 'play' }, on, A, intent, 100);
	choose(B, intent, 700);
	assert.equal(holding(B, intent, 3199), true);
	assert.equal(holding(B, intent, 3200), false);
});

test('a restarted song waits for the Jam to restart', () => {
	const intent = newIntent();
	press({ name: 'play' }, on, { ...A, pos: 65_000 }, intent, 0);
	choose({ ...A, pos: 900 }, intent, 1100);
	assert.equal(holding({ ...A, pos: 66_000 }, intent, 1500), true);
	assert.equal(holding({ ...A, pos: 100 }, intent, 1600), false);
});

test('remembers a pick that never started, for a while', () => {
	const intent = newIntent();
	press({ name: 'play' }, on, A, intent, 0);
	assert.equal(overdue(intent, 1000), false);
	choose(A, intent, 5000);
	assert.equal(overdue(intent, 5600), true);
	assert.equal(overdue(intent, 20_000), false);
});

test('a song that changes by itself is not a choice', () => assert.equal(choose(B, newIntent(), 0), null));

test('a choice that never starts is dropped after 5 seconds', () => {
	const intent = newIntent();
	press({ name: 'play' }, on, A, intent, 0);
	assert.equal(holding(A, intent, 4999), true);
	assert.equal(holding(A, intent, 5000), false);
	assert.equal(choose(B, intent, 5001), null);
});

test('waits until the host plays the choice, refuses, or 5 seconds pass', () => {
	const chosen = () => {
		const intent = newIntent();
		press({ name: 'play' }, on, A, intent, 0);
		choose(B, intent, 400);
		return intent;
	};
	assert.equal(holding(A, chosen(), 5399), true);
	assert.equal(holding(A, chosen(), 5400), false);
	assert.equal(holding({ ...B, uri: 'spotify:track:regional' }, chosen(), 500), false);
	const refused = chosen();
	release(refused);
	assert.equal(holding(A, refused, 500), false);
});

test('knows when a shared song is over, also on repeat', () => {
	const end = { ...A, pos: 199_000 };
	assert.equal(songOver(end, B, false), true);
	assert.equal(songOver(end, { ...A, pos: 300 }, false), true);
	assert.equal(songOver(end, { ...A, pos: 300 }, true), false);
	assert.equal(songOver(end, { ...A, pos: 199_800, playing: false }, false), true);
	assert.equal(songOver(A, { ...A, pos: 10_500 }, false), false);
	assert.equal(songOver(A, { ...A, playing: false }, false), false);
});

test('notices media keys from what changed', () => {
	const see = (before, current, commandedAt = 0) => noticed(before, current, commandedAt, 10_000);
	assert.deepEqual(see(A, { ...A, playing: false }), { name: 'pause' });
	assert.deepEqual(see({ ...A, playing: false }, A), { name: 'resume' });
	assert.deepEqual(see(A, B), { name: 'next' });
	assert.deepEqual(see({ ...A, playing: false, pos: 0 }, B), { name: 'next' });
	assert.deepEqual(see(A, { ...B, uri: A.previous }), { name: 'previous' });
	assert.deepEqual(see(A, { ...A, pos: 200 }), { name: 'previous' });
	assert.equal(see(A, { ...A, pos: 10_500 }), null);
	assert.equal(see(null, A), null);
});

test('does not mistake songs that end or fail for media keys', () => {
	const see = (before, current, commandedAt = 0) => noticed(before, current, commandedAt, 10_000);
	assert.equal(see({ ...A, pos: 185_000 }, B), null);
	assert.equal(see({ ...A, pos: 199_000 }, { ...A, pos: 300 }), null);
	assert.equal(see({ ...A, pos: 199_000 }, { ...A, pos: 0, playing: false }), null);
	assert.equal(see({ ...A, pos: 199_000 }, { ...A, pos: 199_900, playing: false }), null);
	assert.equal(see({ ...A, pos: 1500 }, B), null);
	assert.equal(see(A, { ...A, uri: null }), null);
	assert.equal(see(A, { ...A, uri: 'spotify:ad:x' }), null);
});

test('does not mistake the result of a command for a media key', () => {
	assert.equal(noticed(A, B, 7501, 10_000), null);
	assert.deepEqual(noticed(A, B, 7500, 10_000), { name: 'next' });
});

test('refuses malformed commands', () => {
	for (const bad of [{}, { do: 'stop' }, { do: 'seek' }, { do: 'seek', pos: -1 }, { do: 'seek', pos: 'x' }, { do: 'play' }, { do: 'play', uri: 'https://x' }, { do: 'play', uri: 'spotify:playlist:x' }, { do: 'toString' }]) assert.equal(readControl(bad), null);
	assert.deepEqual(readControl({ do: 'next', extra: 1 }), { do: 'next' });
	assert.deepEqual(readControl({ do: 'seek', pos: 5 }), { do: 'seek', pos: 5 });
	assert.deepEqual(readControl({ do: 'play', uri: A.uri, title: 5, artist: 'X', dur: 9, pos: 3 }), { do: 'play', uri: A.uri, title: '', artist: 'X', dur: 9 });
});
