const MAX_TEXT = 500;
const MAX_URI = 8000;

export const PROTOCOL = 1;
export const TICK_MS = 500;

export const text = (value, limit = MAX_TEXT) => (typeof value === 'string' ? value.slice(0, limit) : '');
export const number = value => (Number.isFinite(value) ? value : 0);
export const cleanName = name => text(name).replace(/\s+/g, ' ').trim().slice(0, 40) || 'Unnamed';

export const readState = message => ({
	uri: text(message.uri, MAX_URI),
	title: text(message.title),
	artist: text(message.artist),
	dur: number(message.dur),
	pos: number(message.pos),
	at: number(message.at),
	playing: message.playing === true,
	stream: message.stream === true,
});

export const readArt = message => (/^data:image\/jpeg;base64,[\w+/=]+$/.test(message.image)
	? { uri: text(message.uri, MAX_URI), image: message.image }
	: null);
