import { PLAYABLE } from './follow.js';

const MAX_TEXT = 500;
const MAX_URI = 8000;
const MAX_IMAGE = 200_000;

export const PROTOCOL = 2;
export const TICK_MS = 500;

export const text = (value, limit = MAX_TEXT) => (typeof value === 'string' ? value.slice(0, limit) : '');
export const number = value => (Number.isFinite(value) ? value : 0);
export const cleanName = name => text(name).replace(/\s+/g, ' ').trim().slice(0, 40) || 'Unnamed';

export const readUri = message => text(message.uri, MAX_URI);

export const readState = message => ({
	uri: readUri(message),
	title: text(message.title),
	artist: text(message.artist),
	dur: number(message.dur),
	pos: number(message.pos),
	at: number(message.at),
	playing: message.playing === true,
	stream: message.stream === true,
	allowed: message.allowed === true,
	mine: message.mine === true,
	loudness: Number.isFinite(message.loudness) ? message.loudness : null,
});

export function readControl(message) {
	const { do: action, pos } = message;
	if (action === 'seek') return Number.isFinite(pos) && pos >= 0 ? { do: action, pos } : null;
	if (action === 'play') {
		const uri = readUri(message);
		return PLAYABLE.test(uri) ? { do: action, uri, title: text(message.title), artist: text(message.artist), dur: number(message.dur) } : null;
	}
	return ['pause', 'resume', 'next', 'previous'].includes(action) ? { do: action } : null;
}

export function readArt(message) {
	const image = text(message.image, MAX_IMAGE + 1);
	return image.length <= MAX_IMAGE && /^data:image\/jpeg;base64,[\w+/=]+$/.test(image) ? { uri: readUri(message), image } : null;
}
