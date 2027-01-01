import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Library } from '../src/library.js';
import { readTags } from '../src/tags.js';

const bytes = (...parts) => Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));
const be32 = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = n => be32(n).reverse();
const safe = n => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
const file = (name, data = 'x', path) => Object.assign(new File([data], name), path && { localjamPath: path });

function id3(frames, { major = 3, padding = 0 } = {}) {
	const body = bytes(...frames.flatMap(([id, data]) => [id, major === 4 ? safe(data.length) : be32(data.length), [0, 0], data]), new Uint8Array(padding));
	return bytes('ID3', [major, 0, 0], safe(body.length), body, 'audio');
}
const utf16 = s => bytes([1, 0xff, 0xfe], Buffer.from(s, 'utf16le'));
const utf8 = s => bytes([3], Buffer.from(s, 'utf8'));
const box = (type, ...parts) => {
	const body = bytes(...parts);
	return bytes(be32(body.length + 8), type, body);
};

const tagged = (title, artist, album) => id3([['TIT2', utf16(title)], ['TPE1', utf16(artist)], ['TALB', utf16(album)]]);
const uri = (artist, album, title) => `spotify:local:${[artist, album, title].map(s => encodeURIComponent(s).replace(/%20/g, '+')).join(':')}:200`;

test('reads ID3v2.3 and v2.4 text and cover', async () => {
	const picture = bytes([0], 'image/png', [0, 3, 0], 'PNGDATA');
	const t3 = await readTags(new Blob([id3([['APIC', picture], ['TIT2', utf16('밤편지')], ['TPE1', utf16('아이유')]])]), { picture: true });
	assert.deepEqual([t3.titles, t3.artists], [['밤편지'], ['아이유']]);
	assert.equal(await t3.picture.text(), 'PNGDATA');
	assert.equal(t3.picture.type, 'image/png');
	const t4 = await readTags(new Blob([id3([['TIT2', utf8('노래')]], { major: 4 })]));
	assert.deepEqual(t4.titles, ['노래']);
});

test('reads text placed after a large cover', async () => {
	const t = await readTags(new Blob([id3([['APIC', new Uint8Array(200_000).fill(7)], ['TIT2', utf8('뒤쪽')]])]));
	assert.deepEqual(t.titles, ['뒤쪽']);
});

test('reads FLAC and MP4 tags', async () => {
	const lines = ['title=Song', 'ARTIST=가수', 'Album=앨범'].map(s => Buffer.from(s, 'utf8'));
	const vorbis = bytes(le32(3), 'ref', le32(lines.length), ...lines.flatMap(l => [le32(l.length), l]));
	const flac = await readTags(new Blob([bytes('fLaC', [0, 0, 0, 2], 'xx', [0x84, 0, 0, vorbis.length], vorbis)]));
	assert.deepEqual([flac.titles, flac.artists, flac.albums], [['Song'], ['가수'], ['앨범']]);
	const item = (type, s) => box(type, box('data', be32(1), be32(0), Buffer.from(s, 'utf8')));
	const mp4 = await readTags(new Blob([bytes(box('ftyp', 'M4A '), box('mdat', new Uint8Array(100_000)),
		box('moov', box('udta', box('meta', be32(0), box('ilst', item('\xa9nam', '제목'), item('\xa9ART', '가수'))))))]));
	assert.deepEqual([mp4.titles, mp4.artists], [['제목'], ['가수']]);
});

test('damaged tags give empty results instead of failing', async () => {
	for (const data of ['', 'ID3', bytes('ID3', [3, 0, 0], safe(50), 'TIT2', be32(9999)), bytes('fLaC', [4, 255, 255, 255], 'x'), bytes(be32(8), 'ftyp', be32(3), 'moov')]) {
		assert.deepEqual((await readTags(new Blob([data]))).titles, []);
	}
});

test('an oversized cover type does not hide the title', async () => {
	const t = await readTags(new Blob([id3([['APIC', bytes([0], new Uint8Array(300_000).fill(65), [0, 3, 0], 'x')], ['TIT2', utf8('Title')]])]));
	assert.deepEqual(t.titles, ['Title']);
});

test('finds an old Korean file whose tags are CP949', async () => {
	const data = id3([['TIT2', bytes([0, 0xbb, 0xe7, 0xb6, 0xfb])], ['TPE1', bytes([0, 0xb0, 0xa1, 0xbc, 0xf6])]]);
	const library = new Library();
	library.setFiles([file('01.mp3', data), file('02.mp3')]);
	assert.equal((await library.find({ uri: uri('가수', '', '사랑'), title: '사랑', artist: '가수' }))?.name, '01.mp3');
	assert.equal((await library.find({ uri: uri('°¡¼ö', '', '»ç¶û') }))?.name, '01.mp3');
});

test('tells apart songs with the same name by album', async () => {
	const library = new Library();
	library.setFiles([file('a.mp3', tagged('Intro', 'Band', 'First')), file('b.mp3', tagged('Intro', 'Band', 'Second'))]);
	assert.equal((await library.find({ uri: uri('Band', 'Second', 'Intro') })).name, 'b.mp3');
});

test('prefers the exact path when Spotify gives one', async () => {
	const library = new Library();
	library.setFiles([file('01.mp3', 'x', 'Music/A/01.mp3'), file('01.mp3', 'x', 'Music/B/01.mp3')]);
	const find = path => library.find({ uri: uri('', '', 'zzz'), path });
	assert.equal((await find('D:\\Music\\B\\01.mp3')).localjamPath, 'Music/B/01.mp3');
	assert.equal(await find('D:\\Other\\02.mp3'), null);
	assert.equal((await find('D:\\Music\\A\\01.mp3')).localjamPath, 'Music/A/01.mp3');
});

test('falls back to an unambiguous file name and ignores non-audio files', async () => {
	const library = new Library();
	library.setFiles([file('My Song.wav'), file('cover.jpg'), file('Same.mp3'), file('Same.flac')]);
	assert.equal(library.size, 3);
	assert.equal((await library.find({ uri: uri('', '', 'My Song') })).name, 'My Song.wav');
	assert.equal(await library.find({ uri: uri('', '', 'Same') }), null);
	assert.equal(await library.find({ uri: uri('', '', 'Nothing') }), null);
});
