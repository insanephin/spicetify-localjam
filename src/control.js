import { PLAYABLE, sameTrack } from './follow.js';

const ANSWER_MS = 5000;
const SETTLE_MS = 2500;
const RESTART_MS = 1500;
const MERGED_MS = 2500;
const OVERDUE_MS = 15_000;
const AUTO_NEXT_MS = 15_000;
const JUST_STARTED_MS = 2000;
const WRAP_MS = 2000;
const STOPPED_MS = 500;

export const newIntent = () => ({ picks: 0, pickedAt: null, before: null, chosen: null, restarted: false, sentAt: 0, missedAt: null });

export const release = (intent, missedAt = intent.missedAt) => void Object.assign(intent, newIntent(), { missedAt });

export const overdue = (intent, now) => intent.missedAt !== null && now - intent.missedAt < OVERDUE_MS;

export function press({ name, pos }, jam, current, intent, now) {
	const pass = { allow: true, send: null }, block = { allow: false, send: null };
	const send = (action, extra) => ({ allow: false, send: { do: action, ...extra } });
	if (!jam.allowed) return block;
	if (name === 'play') {
		const picks = intent.picks + 1;
		Object.assign(intent, newIntent(), { picks, pickedAt: now, before: current.uri });
		return pass;
	}
	if (name === 'next' || name === 'previous') return send(name);
	if (jam.mine) return pass;
	if (!jam.stream) return send(name, name === 'seek' && { pos });
	return name === 'resume' ? send(jam.playing ? 'pause' : 'resume') : block;
}

export function choose(current, intent, now) {
	if (intent.pickedAt === null || expired(intent, now)) return null;
	const waited = now - intent.pickedAt;
	const changed = current.uri !== intent.before;
	const restarted = !changed && !intent.chosen && waited >= 1000 && current.pos <= waited;
	if (!current.playing || !(changed || restarted) || !PLAYABLE.test(current.uri || '')) return null;
	const { uri, title, artist, dur } = current;
	const picks = intent.picks - 1;
	Object.assign(intent, { picks, pickedAt: picks ? intent.pickedAt : null, before: uri, chosen: { uri, title, artist, dur }, restarted, sentAt: now });
	return intent.chosen;
}

function expired(intent, now) {
	if (now < (intent.chosen ? intent.sentAt + MERGED_MS : intent.pickedAt + ANSWER_MS)) return false;
	if (intent.chosen) Object.assign(intent, { picks: 0, pickedAt: null });
	else release(intent, now);
	return true;
}

export function holding(state, intent, now) {
	if (intent.pickedAt !== null && !expired(intent, now)) return true;
	const waited = now - intent.sentAt;
	const answered = intent.chosen && sameTrack(state, intent.chosen) && (!intent.restarted || state.pos <= waited + RESTART_MS);
	if (intent.chosen && waited < ANSWER_MS && !answered) return true;
	release(intent);
	return false;
}

export function songOver(before, current, sought) {
	if (before.uri !== current.uri) return true;
	if (!current.playing && current.dur && current.pos >= current.dur - STOPPED_MS) return true;
	return !sought && before.pos >= before.dur - WRAP_MS && current.pos < 1000;
}

export function noticed(before, current, commandedAt, now) {
	if (!before || now - commandedAt < SETTLE_MS) return null;
	if (![before, current].every(track => PLAYABLE.test(track.uri || ''))) return null;
	const ending = before.pos >= before.dur - AUTO_NEXT_MS;
	if (before.uri !== current.uri) {
		if (before.playing && (ending || before.pos < JUST_STARTED_MS)) return null;
		return { name: current.uri === before.previous && current.uri !== before.next ? 'previous' : 'next' };
	}
	if (before.playing && !current.playing) {
		const ranOut = ending && (current.pos < 1000 || current.pos >= current.dur - STOPPED_MS);
		return ranOut ? null : { name: 'pause' };
	}
	if (!before.playing && current.playing) return { name: 'resume' };
	const restarted = current.playing && !ending && current.pos < JUST_STARTED_MS && before.pos - current.pos > 3000;
	return restarted ? { name: 'previous' } : null;
}
