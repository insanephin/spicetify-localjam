const DRIFT_MS = 1000;
const PLAY_WAIT_MS = 4000;
const SEEK_WAIT_MS = 2500;
const START_MS = 1500;
const MAX_TRIES = 3;

export const PLAYABLE = /^spotify:(?:(?:track|episode):[A-Za-z0-9]+|local:\S+)$/;

export const isLocal = uri => !!uri?.startsWith('spotify:local:');

const same = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();

export const sameTrack = (target, current) => current.uri === target.uri
	|| (!!target.title && same(target.title, current.title) && same(target.artist, current.artist) && Math.abs(target.dur - current.dur) < 2000);

export function positionAt({ pos, at, playing, dur }, now) {
	const reached = pos + (playing ? now - at : 0);
	return Math.max(0, dur ? Math.min(reached, dur) : reached);
}

export const newMemory = () => ({ uri: null, tries: 0, playAt: -Infinity, seekAt: -Infinity });

export function follow(target, current, memory, now) {
	if (memory.uri !== target.uri) Object.assign(memory, newMemory(), { uri: target.uri });
	const quiet = stream => ({ action: current.playing ? 'pause' : 'none', stream });

	if (target.stream) return quiet(true);
	if (!PLAYABLE.test(target.uri || '')) return quiet(false);

	if (!sameTrack(target, current)) {
		if (now - memory.playAt < PLAY_WAIT_MS) return { action: 'none', stream: false };
		if (!target.playing) return quiet(false);
		if (memory.tries >= MAX_TRIES) return { action: 'giveup', stream: false };
		memory.tries++;
		memory.playAt = now;
		return { action: 'play', uri: target.uri, stream: false };
	}

	if (!target.playing) return quiet(false);
	if (!current.playing) {
		if (now - memory.playAt < START_MS) return { action: 'none', stream: false };
		return { action: 'resume', stream: false };
	}
	memory.tries = 0;
	if (Math.abs(current.pos - target.pos) > DRIFT_MS && now - memory.seekAt > SEEK_WAIT_MS) {
		memory.seekAt = now;
		return { action: 'seek', pos: target.pos, stream: false };
	}
	return { action: 'none', stream: false };
}
