import { warn } from './log.js';

const HEAD_BYTES = 64 * 1024;
const MAX_TAG_BYTES = 32 * 1024 * 1024;

const readBytes = async (blob, start, length) =>
	new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const syncsafe = (b, o) => ((b[o] & 127) << 21) | ((b[o + 1] & 127) << 14) | ((b[o + 2] & 127) << 7) | (b[o + 3] & 127);
const utf8 = b => new TextDecoder().decode(b);

function latin1(bytes) {
	let out = '';
	for (const c of bytes) out += String.fromCharCode(c);
	return out;
}

const ascii = (b, o, n) => latin1(b.subarray(o, o + n));

function legacyReadings(bytes) {
	const plain = latin1(bytes);
	if (!bytes.some(c => c > 127)) return [plain];
	return [plain, new TextDecoder('euc-kr').decode(bytes)];
}

function id3Text(data) {
	const body = data.subarray(1);
	const readings = data[0] === 0 ? legacyReadings(body)
		: data[0] === 1 ? [new TextDecoder(body[0] === 0xfe && body[1] === 0xff ? 'utf-16be' : 'utf-16le').decode(body)]
		: data[0] === 2 ? [new TextDecoder('utf-16be').decode(body)]
		: [utf8(body)];
	return readings.map(s => s.replace(/\0+$/, '').replace(/\0/g, '/').trim()).filter(Boolean);
}

function id3Picture(data, v22) {
	const wide = data[0] === 1 || data[0] === 2;
	let at = 1, type;
	if (v22) {
		type = ascii(data, 1, 3) === 'PNG' ? 'image/png' : 'image/jpeg';
		at = 4;
	} else {
		const end = data.indexOf(0, 1);
		if (end < 0) return null;
		type = ascii(data, 1, end - 1);
		at = end + 1;
	}
	at++;
	if (wide) {
		while (at + 1 < data.length && (data[at] || data[at + 1])) at += 2;
		at += 2;
	} else {
		while (at < data.length && data[at]) at++;
		at++;
	}
	return at < data.length ? new Blob([data.subarray(at)], { type }) : null;
}

function deunsync(b) {
	const out = new Uint8Array(b.length);
	let n = 0;
	for (let i = 0; i < b.length; i++) {
		out[n++] = b[i];
		if (b[i] === 0xff && b[i + 1] === 0) i++;
	}
	return out.subarray(0, n);
}

function parseId3(tag, major, tags) {
	const v22 = major === 2;
	const header = v22 ? 6 : 10;
	const names = v22 ? { TT2: 'titles', TP1: 'artists', TAL: 'albums' } : { TIT2: 'titles', TPE1: 'artists', TALB: 'albums' };
	let at = 0;
	while (at + header <= tag.length && tag[at]) {
		const id = ascii(tag, at, v22 ? 3 : 4);
		const size = v22 ? (tag[at + 3] << 16) | (tag[at + 4] << 8) | tag[at + 5]
			: major === 4 ? syncsafe(tag, at + 4) : u32(tag, at + 4);
		const start = at + header;
		if (!size || start + size > tag.length) break;
		const data = tag.subarray(start, start + size);
		if (names[id]) tags[names[id]] = id3Text(data);
		else if (id === (v22 ? 'PIC' : 'APIC') && !tags.picture) tags.picture = id3Picture(data, v22);
		at = start + size;
	}
}

async function readId3(blob, head, tags, wantPicture) {
	const size = Math.min(syncsafe(head, 6), MAX_TAG_BYTES);
	const major = head[3];
	const parse = bytes => {
		let body = bytes.subarray(10, 10 + size);
		if (head[5] & 128) body = deunsync(body);
		if (head[5] & 64 && major > 2) body = body.subarray(major === 4 ? syncsafe(body, 0) : u32(body, 0) + 4);
		parseId3(body, major, tags);
	};
	parse(head);
	const complete = tags.titles.length && tags.artists.length && tags.albums.length;
	if (size + 10 > head.length && (wantPicture || !complete)) parse(await readBytes(blob, 0, size + 10));
}

function parseVorbis(b, tags) {
	const names = { TITLE: 'titles', ARTIST: 'artists', ALBUM: 'albums' };
	let at = 4 + u32le(b, 0);
	const count = u32le(b, at);
	at += 4;
	for (let i = 0; i < count && at + 4 <= b.length; i++) {
		const size = u32le(b, at);
		const line = utf8(b.subarray(at + 4, at + 4 + size));
		const eq = line.indexOf('=');
		const list = names[line.slice(0, eq).toUpperCase()];
		if (list) tags[list].push(line.slice(eq + 1).trim());
		at += 4 + size;
	}
}

async function readFlac(blob, tags, wantPicture) {
	let at = 4;
	for (let last = false; !last && at + 4 <= blob.size;) {
		const h = await readBytes(blob, at, 4);
		const type = h[0] & 127, size = (h[1] << 16) | (h[2] << 8) | h[3];
		last = h[0] > 127;
		if (type === 4) parseVorbis(await readBytes(blob, at + 4, size), tags);
		if (type === 6 && wantPicture && !tags.picture) {
			const b = await readBytes(blob, at + 4, size);
			const mime = u32(b, 4), text = u32(b, 8 + mime), data = 8 + mime + 4 + text + 16;
			tags.picture = new Blob([b.subarray(data + 4, data + 4 + u32(b, data))], { type: ascii(b, 8, mime) });
		}
		at += 4 + size;
	}
}

function* atoms(b, start, end) {
	for (let at = start; at + 8 <= end;) {
		const size = u32(b, at);
		if (size < 8 || at + size > end) return;
		yield { type: ascii(b, at + 4, 4), start: at + 8, end: at + size };
		at += size;
	}
}

function parseMoov(moov, tags) {
	const inside = (range, type) => range && [...atoms(moov, range.start, range.end)].find(a => a.type === type);
	const meta = inside(inside({ start: 0, end: moov.length }, 'udta'), 'meta');
	const list = meta && inside({ start: meta.start + 4, end: meta.end }, 'ilst');
	if (!list) return;
	const names = { '\xa9nam': 'titles', '\xa9ART': 'artists', '\xa9alb': 'albums' };
	for (const item of atoms(moov, list.start, list.end)) {
		const data = inside(item, 'data');
		if (!data) continue;
		const value = moov.subarray(data.start + 8, data.end);
		if (names[item.type]) tags[names[item.type]].push(utf8(value).trim());
		else if (item.type === 'covr' && !tags.picture) {
			tags.picture = new Blob([value], { type: moov[data.start + 3] === 14 ? 'image/png' : 'image/jpeg' });
		}
	}
}

async function readMp4(blob, tags) {
	for (let at = 0; at + 8 <= blob.size;) {
		const h = await readBytes(blob, at, 16);
		let size = u32(h, 0), header = 8;
		if (size === 1) {
			size = u32(h, 8) * 2 ** 32 + u32(h, 12);
			header = 16;
		} else if (size === 0) size = blob.size - at;
		if (size < header) return;
		if (ascii(h, 4, 4) === 'moov') {
			if (size <= MAX_TAG_BYTES) parseMoov(await readBytes(blob, at + header, size - header), tags);
			return;
		}
		at += size;
	}
}

export async function readTags(blob, { picture = false } = {}) {
	const tags = { titles: [], artists: [], albums: [], picture: null };
	try {
		const head = await readBytes(blob, 0, HEAD_BYTES);
		if (ascii(head, 0, 3) === 'ID3') await readId3(blob, head, tags, picture);
		else if (ascii(head, 0, 4) === 'fLaC') await readFlac(blob, tags, picture);
		else if (ascii(head, 4, 4) === 'ftyp') await readMp4(blob, tags);
		if (!tags.titles.length && blob.size > 128) {
			const old = await readBytes(blob, blob.size - 128, 128);
			if (ascii(old, 0, 3) === 'TAG') {
				const field = (o, n) => legacyReadings(old.subarray(o, o + n)).map(s => s.replace(/\0[\s\S]*$/, '').trim()).filter(Boolean);
				tags.titles = field(3, 30);
				tags.artists = field(33, 30);
				tags.albums = field(63, 30);
			}
		}
	} catch (e) {
		warn('unreadable tags', e);
	}
	return tags;
}
