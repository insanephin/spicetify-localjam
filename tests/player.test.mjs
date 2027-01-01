import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { player } from '../src/player.js';

let calls, origin, stop;

beforeEach(() => {
	calls = [];
	const real = Object.create({
		async play({ uri }) { calls.push(`play:${uri}`); },
		async pause() { calls.push('pause'); },
		async resume() { calls.push('resume'); },
		async skipToNext() { calls.push('skipToNext'); },
		async skipTo({ uri }) { calls.push(`skipTo:${uri}`); },
		async skipToPrevious() { calls.push('skipToPrevious'); },
		async seekTo(ms) { calls.push(`seekTo:${ms}`); },
		async seekBy(ms) { calls.push(`seekBy:${ms}`); },
		async playAsNextInQueue([{ uri }]) { calls.push(`playAsNextInQueue:${uri}`); },
		async insertIntoQueue([{ uri }], { before }) { calls.push(`insertIntoQueue:${uri} before ${before.uri}`); },
		getQueue() { return { queued: this.queued }; },
	});
	origin = Object.assign(real, { queued: [] });
	globalThis.Spicetify = {
		Player: {
			origin,
			data: { item: { uri: 'spotify:track:a' } },
			getProgress: () => 10_000,
			playUri: async uri => await origin.play({ uri }, {}, {}),
			play: () => { origin.resume(); },
			pause: () => { origin.pause(); },
			next: () => { origin.skipToNext(); },
			back: () => { origin.skipToPrevious(); },
			seek: ms => { origin.seekTo(ms); },
		},
	};
});

afterEach(() => {
	stop?.();
	stop = null;
});

test('reports what the user pressed and can stop it', () => {
	const seen = [];
	stop = player.intercept(c => (seen.push(c), false));
	origin.pause(); origin.resume(); origin.skipToNext(); origin.skipToPrevious(); origin.seekTo(5000); origin.seekBy(-1000);
	origin.play({ uri: 'spotify:playlist:x' }, {}, {}); origin.skipToNext({ uri: 'spotify:track:b', uid: null }); origin.skipTo({ uri: 'spotify:track:b' });
	assert.deepEqual(seen, [{ name: 'pause' }, { name: 'resume' }, { name: 'next' }, { name: 'previous' },
		{ name: 'seek', pos: 5000 }, { name: 'seek', pos: 9000 }, { name: 'play' }, { name: 'play' }, { name: 'play' }]);
	assert.deepEqual(calls, []);
	stop();
	origin.pause();
	assert.deepEqual(calls, ['pause']);
});

test('puts back a wrapper that another extension installed', () => {
	const theirs = () => calls.push('theirs');
	origin.pause = theirs;
	player.intercept(() => true)();
	assert.equal(origin.pause, theirs);
});

test('lets an allowed command through with its arguments', () => {
	stop = player.intercept(() => true);
	origin.seekTo(5000);
	assert.deepEqual(calls, ['seekTo:5000']);
});

test('never reports our own commands', async () => {
	stop = player.intercept(() => assert.fail('our own command was reported'));
	player.pause(); player.resume(); player.seek(1); player.next(); player.previous();
	await player.play('spotify:track:a');
	await player.insert('spotify:track:b');
	origin.queued = [{ uri: 'spotify:track:q', uid: '1' }];
	await player.insert('spotify:track:b');
	assert.equal(calls.length, 10);
});

test('inserts a song and keeps the list', async () => {
	await player.insert('spotify:track:b');
	assert.deepEqual(calls, ['playAsNextInQueue:spotify:track:b', 'skipToNext']);
});

test('inserts ahead of songs the user queued', async () => {
	origin.queued = [{ uri: 'spotify:track:q', uid: '1' }];
	await player.insert('spotify:track:b');
	assert.deepEqual(calls, ['insertIntoQueue:spotify:track:b before spotify:track:q', 'skipToNext']);
});

test('plays directly when nothing is loaded', async () => {
	Spicetify.Player.data = null;
	await player.insert('spotify:track:b');
	assert.deepEqual(calls, ['play:spotify:track:b']);
});

test('remembers when a command last ran, ours or the user\'s', () => {
	player.pause();
	assert.ok(Date.now() - player.commandedAt < 1000);
	stop = player.intercept(() => true);
	player.commandedAt = 0;
	origin.pause();
	assert.ok(Date.now() - player.commandedAt < 1000);
});

test('turns the volume down as much as Spotify does', () => {
	const at = (level, mute = false) => Object.assign(Spicetify.Player, { getVolume: () => level, getMute: () => mute }) && player.volume();
	for (const [level, gain] of [[0.2, 0.01], [0.3, 0.0178], [0.4, 0.0316], [0.5, 0.0563], [0.6, 0.1], [0.7, 0.1779], [0.7312, 0.213], [0.8, 0.3164]]) {
		assert.ok(Math.abs(at(level) / gain - 1) < 0.01, `${level}: ${at(level)}, expected ${gain}`);
	}
	assert.equal(at(1), 1);
	assert.equal(at(0), 0);
	assert.equal(at(0.5, true), 0);
});
