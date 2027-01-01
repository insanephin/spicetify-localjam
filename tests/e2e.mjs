import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const work = mkdtempSync(join(tmpdir(), 'localjam-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function wav(path) {
	const rate = 48000, seconds = 60, data = Buffer.alloc(rate * seconds * 4);
	for (let i = 0; i < rate * seconds; i++) {
		const left = i < rate * 30 ? 440 : 880;
		data.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * left * i / rate)), i * 4);
		data.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * 1500 * i / rate)), i * 4 + 2);
	}
	const h = Buffer.alloc(44);
	h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
	h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 4, 28);
	h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
	const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
	const picture = Buffer.concat([Buffer.from('\0image/png\0\x03\0', 'latin1'), png]);
	const tag = Buffer.concat([Buffer.from('ID3\x03\0\0\0\0\0', 'latin1'), Buffer.from([picture.length + 10]), Buffer.from('APIC\0\0\0', 'latin1'), Buffer.from([picture.length, 0, 0]), picture]);
	assert.ok(picture.length + 10 < 128);
	writeFileSync(path, Buffer.concat([tag, h, data]));
}

const mock = `
const params = new URLSearchParams(location.search);
window.calls = []; window.notes = [];
const Real = RTCPeerConnection;
window.RTCPeerConnection = class extends Real {
	constructor(c) { super({ ...c, iceServers: [] }); calls.push('ice:' + c.iceServers.length); }
	setRemoteDescription(d) {
		const sdp = params.has('nolocal') ? d.sdp.replace(/^a=candidate:.*\\.local .*\\r\\n/gm, '') : d.sdp;
		return super.setRemoteDescription({ type: d.type, sdp });
	}
};
const tracks = {
	'spotify:track:one': ['One', 180000], 'spotify:track:two': ['Two', 180000], 'spotify:local:Me::tone:60': ['tone', 60000], 'spotify:local:Me::gone:60': ['gone', 60000], 'spotify:local:Me::Other+Name:60': ['Other Name', 60000],
};
const s = window.sim = { uri: 'spotify:track:one', base: 0, since: Date.now(), playing: false, refuse: [] };
const handlers = {};
const fire = e => (handlers[e] || []).forEach(h => h());
const pos = () => s.base + (s.playing ? Date.now() - s.since : 0);
const set = (b, p) => { s.base = b; s.since = Date.now(); s.playing = p; };
window.Spicetify = {
	Player: {
		get data() { const [title] = tracks[s.uri]; return { item: { uri: s.uri, metadata: { title, artist_name: 'Me' } } }; },
		getDuration: () => tracks[s.uri][1], getProgress: pos, isPlaying: () => s.playing, getVolume: () => 0.5, getMute: () => false,
		playUri: async u => { calls.push('play:' + u); if (s.refuse.includes(u)) throw new Error('refused'); s.uri = u; set(0, true); fire('songchange'); },
		play: () => { calls.push('resume'); set(pos(), true); fire('onplaypause'); },
		pause: () => { calls.push('pause'); set(pos(), false); fire('onplaypause'); },
		seek: ms => { calls.push('seek'); set(ms, s.playing); },
		addEventListener: (e, h) => (handlers[e] ||= []).push(h),
		removeEventListener: (e, h) => (handlers[e] = (handlers[e] || []).filter(x => x !== h)),
	},
	Platform: {
		LocalFilesAPI: { _client: { getLocalFilePath: async ({ uri }) => {
			if (params.has('path')) return { filePath: params.get('path') };
			if (uri.includes('tone')) throw new Error('unavailable');
			return { filePath: uri.includes('Other') ? 'D:\\\\Songs\\\\music\\\\tone.wav' : 'D:\\\\Elsewhere\\\\gone.mp3' };
		} } },
		UserAPI: { getUser: async () => ({ displayName: params.get('name') }) }, ClipboardAPI: { copy: async t => (window.copied = t) } },
	Topbar: { Button: class { constructor(l, i, run) { window.openPanel = run; } } },
	PopupModal: { display: ({ content }) => document.getElementById('modal').replaceChildren(content) },
	showNotification: t => notes.push(t),
};
const media = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...media, set(v) { if (!v.startsWith('blob:')) media.set.call(this, v); } });
const RealAudio = Audio; window.audios = [];
window.Audio = function () { const a = new RealAudio(); audios.push(a); return a; };
window.hear = async () => {
	const a = audios.find(x => x.srcObject);
	if (!a || a.muted) return { muted: true };
	const c = new AudioContext({ sampleRate: 48000 }), split = c.createChannelSplitter(2);
	await c.resume();
	c.createMediaStreamSource(a.srcObject).connect(split);
	const taps = [0, 1].map(ch => { const n = c.createAnalyser(); n.fftSize = 8192; split.connect(n, ch); return n; });
	await new Promise(r => setTimeout(r, 700));
	const peak = taps.map(n => { const d = new Float32Array(n.frequencyBinCount); n.getFloatFrequencyData(d); const i = d.indexOf(Math.max(...d)); return d[i] < -70 ? 0 : Math.round(i * 48000 / 8192); });
	c.close();
	return { muted: false, volume: a.volume, left: peak[0], right: peak[1] };
};
window.press = label => { const b = [...document.querySelectorAll('.localjam button')].find(x => x.textContent === label); if (!b) throw new Error('no button ' + label); b.click(); };
window.type = (start, value) => { const i = [...document.querySelectorAll('.localjam label')].find(x => x.textContent.startsWith(start)).querySelector('input,textarea'); i.value = value; };
window.code = start => [...document.querySelectorAll('.localjam label')].find(x => x.textContent.startsWith(start)).querySelector('textarea').value;
`;

const problems = [];
const HELPER_SECRET = 'e2e'.padEnd(64, '0');
const boxes = new Map();
let mailCount = 0;
function extension(params) {
	let code = readFileSync(new URL('../dist/localjam.js', import.meta.url), 'utf8');
	const swap = (from, to) => {
		assert.equal(code.split(from).length, 2, `${from} should appear once`);
		code = code.replace(from, () => to);
	};
	swap('const app = {', 'const app = window.localjam = {');
	if (!params.has('live')) swap('wss://0.peerjs.com', origin.replace('http', 'ws'));
	if (params.has('helper')) {
		swap('__LOCALJAM_TOKEN__', HELPER_SECRET);
		swap('localhost:47831', `localhost:${params.get('helper')}`);
	}
	return code;
}

const server = createServer((req, res) => {
	const url = new URL(req.url, 'http://x');
	if (url.pathname === '/localjam.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(extension(url.searchParams));
	else res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><body><div id="modal"></div><script>${mock}</script><script src="/localjam.js${url.search}"></script>`);
});
server.on('upgrade', (req, socket) => {
	const id = new URL(req.url, 'http://x').searchParams.get('id');
	const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
	socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
	const send = message => {
		const data = Buffer.from(JSON.stringify(message)), head = Buffer.from([0x81, 126, data.length >> 8, data.length & 255]);
		socket.write(data.length < 126 ? Buffer.concat([Buffer.from([0x81, data.length]), data]) : Buffer.concat([head, data]));
	};
	boxes.set(id, send);
	send({ type: 'OPEN' });
	let buffer = Buffer.alloc(0);
	socket.on('error', () => {}).on('close', () => boxes.get(id) === send && boxes.delete(id)).on('data', chunk => {
		buffer = Buffer.concat([buffer, chunk]);
		while (buffer.length >= 6) {
			const wide = (buffer[1] & 127) === 126, size = wide ? buffer.readUInt16BE(2) : buffer[1] & 127, start = wide ? 8 : 6;
			if (buffer.length < start + size) return;
			const text = Buffer.from(buffer.subarray(start, start + size).map((b, i) => b ^ buffer[start - 4 + (i % 4)])).toString();
			const op = buffer[0] & 15;
			buffer = buffer.subarray(start + size);
			if (op === 8) return socket.end();
			const message = JSON.parse(text);
			if (message.type === 'HEARTBEAT') continue;
			mailCount++;
			boxes.get(message.dst)?.({ type: message.type, src: id, payload: message.payload });
		}
	});
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(work, 'profile')}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const endpoint = await new Promise((resolve, reject) => {
	let log = '';
	chrome.stderr.on('data', d => { const m = /ws:\/\/\S+/.exec(log += d); if (m) resolve(m[0]); });
	chrome.on('exit', () => reject(new Error(log)));
});
const ws = new WebSocket(endpoint);
await new Promise(r => (ws.onopen = r));
let next = 0;
const waiting = new Map(), listeners = [];
ws.onmessage = ({ data }) => {
	const m = JSON.parse(data);
	if (m.id) { const { resolve, reject } = waiting.get(m.id); waiting.delete(m.id); m.error ? reject(new Error(m.error.message)) : resolve(m.result); }
	else listeners.forEach(l => l(m));
};
const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++next; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

async function openPage(query) {
	const { browserContextId } = await cdp('Target.createBrowserContext');
	const { targetId } = await cdp('Target.createTarget', { url: 'about:blank', browserContextId });
	const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
	await cdp('Runtime.enable', {}, sessionId);
	await cdp('Page.enable', {}, sessionId);
	listeners.push(m => {
		if (m.sessionId !== sessionId) return;
		if (m.method === 'Runtime.exceptionThrown') problems.push(`${query}: ${m.params.exceptionDetails.exception?.description}`);
	});
	await cdp('Page.navigate', { url: `${origin}/?${query}` }, sessionId);
	const run = async code => {
		const r = await cdp('Runtime.evaluate', { expression: `(async () => (${code}))()`, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
		if (r.exceptionDetails) throw new Error(`${code}: ${r.exceptionDetails.exception?.description}`);
		return r.result.value;
	};
	const until = async (code, ms = 12_000) => {
		for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await run(code).catch(() => null); if (v) return v; }
		throw new Error(`timed out: ${code}\n${await run('document.getElementById("modal").innerText + JSON.stringify({notes, calls})')}`);
	};
	await until('!!window.openPanel');
	await run('openPanel()');
	return { run, until, sessionId, close: () => cdp('Target.disposeBrowserContext', { browserContextId }) };
}

async function chooseFolder(page, files) {
	await page.run('void (window.showDirectoryPicker = undefined)');
	await cdp('Page.setInterceptFileChooserDialog', { enabled: true }, page.sessionId);
	const chooser = new Promise(r => listeners.push(m => m.method === 'Page.fileChooserOpened' && m.sessionId === page.sessionId && r(m.params)));
	await page.run('press("Choose folder")');
	await cdp('DOM.setFileInputFiles', { files, backendNodeId: (await chooser).backendNodeId }, page.sessionId);
	await page.until('localjam.library.size > 0');
}

const near = (a, b) => assert.ok(Math.abs(a - b) <= 12, `${a} Hz, expected ${b} Hz`);

async function inviteScenario() {
	const host = await openPage('name=Host'), guest = await openPage('name=Friend');
	await chooseFolder(host, [join(work, 'music')]);
	await host.run('press("Start Jam")');
	await host.until('localjam.host?.online');
	await host.run('Spicetify.Player.play()');
	await guest.run('press("Join")');
	await guest.until('document.querySelector(".localjam .alert").textContent.includes("not valid")');
	await guest.run(`type("Invite code", ${JSON.stringify(await host.run('code("Invite code")'))})`);
	await guest.run('press("Join")');
	await guest.until('localjam.guest?.status === "connected"');
	await host.until('localjam.host.guests.join() === "Friend"');
	console.log('ok invite code joins');

	await host.run('Spicetify.Player.playUri("spotify:track:two")');
	await host.run('Spicetify.Player.seek(60000)');
	await guest.until('sim.uri === "spotify:track:two" && sim.playing && Math.abs(Spicetify.Player.getProgress() - 60000) < 8000');
	await sleep(1500);
	const drift = await host.run('Date.now() - Spicetify.Player.getProgress()') - await guest.run('Date.now() - Spicetify.Player.getProgress()');
	assert.ok(Math.abs(drift) < 1000, `drift ${drift} ms`);
	assert.equal((await guest.run('hear()')).muted, true);
	console.log(`ok Spotify track follows (${Math.abs(drift)} ms apart)`);

	await host.run('Spicetify.Player.playUri("spotify:local:Me::tone:60")');
	await guest.until('localjam.guest.streaming && !sim.playing');
	await sleep(2000);
	const sound = await guest.run('hear()');
	near(sound.left, 440); near(sound.right, 1500);
	assert.equal(sound.volume, 0.5);
	assert.equal(await guest.run('document.querySelector(".localjam-card .title").textContent'), 'tone');
	assert.ok(!(await guest.run('calls')).includes('play:spotify:local:Me::tone:60'));
	console.log('ok local song arrives in stereo');

	await host.run('Spicetify.Player.seek(40000)');
	await sleep(2000);
	near((await guest.run('hear()')).left, 880);
	const level = `(async () => {
		const c = new AudioContext(), n = c.createAnalyser(), loud = [];
		c.createMediaStreamSource(audios.find(x => x.srcObject).srcObject).connect(n);
		for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 50)); const d = new Float32Array(n.fftSize); n.getFloatTimeDomainData(d); loud.push(Math.max(...d)); }
		c.close();
		return loud.slice(5).filter(v => v < 0.05).length;
	})()`;
	assert.equal(await guest.run(level), 0, 'the stream has gaps');
	await guest.run('Spicetify.Player.play()');
	await guest.until('!sim.playing');
	await host.run('Spicetify.Player.pause()');
	await sleep(1500);
	assert.equal((await guest.run('hear()')).left, 0);
	console.log('ok seek, guest lock and pause');

	await guest.run('void sim.refuse.push("spotify:local:Me::gone:60")');
	await host.run('Spicetify.Player.playUri("spotify:local:Me::gone:60")');
	await host.until('localjam.host.missing?.title === "gone"');
	await guest.until('localjam.guest.gaveUp', 20_000);
	assert.equal((await guest.run('calls')).filter(c => c === 'play:spotify:local:Me::gone:60').length, 3);
	assert.match(await host.run('localjam.host.missing.reason'), /D:\\Elsewhere\\gone\.mp3/);
	console.log('ok missing file is reported and not retried forever');

	await host.run('Spicetify.Player.playUri("spotify:local:Me::Other+Name:60")');
	await guest.until('localjam.guest.streaming && localjam.guest.state.title === "Other Name"');
	await sleep(1500);
	near((await guest.run('hear()')).right, 1500);
	console.log('ok a file is found by the path Spotify reports');

	await host.run('Spicetify.Player.playUri("spotify:track:one")');
	await guest.until('sim.uri === "spotify:track:one" && sim.playing');
	await host.run('press("End Jam")');
	await guest.until('localjam.guest.status === "ended" && !sim.playing');
	assert.ok((await guest.run('notes')).includes('The host ended the Jam.'));
	console.log('ok returns to Spotify and ends with the host');

	await host.run('Spicetify.Player.playUri("spotify:local:Me::tone:60")');
	await host.run('press("Start Jam")');
	await host.until('localjam.host?.online');
	await sleep(1000);
	await guest.run('press("Leave")');
	await guest.run(`type("Invite code", ${JSON.stringify(await host.run('localjam.host.invite'))})`);
	await guest.run('press("Join")');
	await guest.until('localjam.guest?.streaming');
	await guest.until('!document.querySelector(".localjam-card img").hidden', 3000);
	console.log('ok joining in the middle of a local song shows its cover');
	await Promise.all([host.close(), guest.close()]);
}

async function helperScenario() {
	const folder = join(work, 'helper'), user = join(work, 'users', 'someone-user'), music = join(work, 'music');
	mkdirSync(folder); mkdirSync(user, { recursive: true }); mkdirSync(join(work, 'loose')); mkdirSync(join(work, 'music-private'));
	const exe = join(folder, 'LocalJamHelper.exe'), tone = join(music, 'tone.wav');
	execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe', ['/nologo', '/target:winexe', `/out:${exe}`, join(import.meta.dirname, '..', 'helper', 'LocalJamHelper.cs')]);
	writeFileSync(join(folder, 'token.txt'), HELPER_SECRET);
	const text = s => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([Buffer.from(b.length < 128 ? [b.length] : [(b.length & 127) | 128, b.length >> 7]), b]); };
	const listed = join(work, 'loose', '한글 노래.mp3'), long = join(work, 'loose', `${'긴'.repeat(50)}.mp3`);
	writeFileSync(join(user, 'watch-sources.bnk'), Buffer.concat([Buffer.from('SPCO\x0e\0\0\0\x02\x0cWatchSources\x85\0', 'latin1'), gzipSync(Buffer.concat([Buffer.from([10]), text(music)]))]));
	writeFileSync(join(user, 'local-files.bnk'), Buffer.concat([Buffer.from('SPCO\x13\0\0\0\0\x11LocalFilesStorage\x14\x01', 'latin1'), text(listed), Buffer.from([8, 0, 0x14, 1]), text(long), Buffer.from([8, 0])]));
	for (const f of [listed, long, join(work, 'loose', 'unlisted.mp3'), join(work, 'music-private', 'x.mp3'), join(music, 'notes.txt')]) writeFileSync(f, 'data');

	const port = 40000 + Math.floor(Math.random() * 7000);
	const program = spawn(exe, [String(port), origin, join(work, 'users')]);
	try {
		const ask = (path, { t = HELPER_SECRET, from = origin, host = `localhost:${port}`, method = 'GET', address = '127.0.0.1' } = {}) => new Promise((resolve, reject) => request(
			{ host: address, port, method, path: `/file?${new URLSearchParams({ t, path })}`, headers: { host, ...(from && { origin: from }) } },
			res => (res.resume(), resolve(res.statusCode))).on('error', reject).end());
		for (let i = 0; i < 50 && !await ask(tone).catch(() => 0); i++) await sleep(100);
		assert.deepEqual(await Promise.all([tone, listed, long, tone.toUpperCase()].map(p => ask(p))), [200, 200, 200, 200]);
		const refused = [join(work, 'loose', 'unlisted.mp3'), join(work, 'music-private', 'x.mp3'), join(music, 'notes.txt'), `${music}\\..\\loose\\unlisted.mp3`, 'tone.wav', '', 'C:\\Windows\\win.ini', `${tone}:x.mp3`];
		assert.deepEqual(await Promise.all(refused.map(p => ask(p))), refused.map(() => 403));
		assert.equal(await ask(join(music, 'missing.mp3')), 404);
		assert.deepEqual(await Promise.all([{ t: 'wrong' }, { t: '' }, { from: 'https://example.com' }, { from: '' }, { method: 'POST' }].map(o => ask(tone, o))), [403, 403, 403, 403, 403]);
		assert.equal(await ask(tone, { host: `evil.example:${port}` }), 403);
		const outside = Object.values(networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal);
		for (const { address } of outside) assert.equal(await ask(tone, { address }).catch(() => 'closed'), 'closed');
		assert.equal(await ask(tone, { address: '::1' }), 200);
		console.log(`ok the helper gives only files Spotify lists, and only on this PC (${outside.length} other addresses refused)`);

		const korean = join(music, '밤 편지 + 100%.wav');
		writeFileSync(korean, readFileSync(tone));
		const broken = join(work, 'users', 'broken-user');
		mkdirSync(broken);
		writeFileSync(join(broken, 'local-files.bnk'), Buffer.concat([Buffer.from('SPCO\x1f\x8b\x08\0\0\0\0\0\0\x0a', 'latin1'), Buffer.alloc(200, 0xff)]));
		await Promise.all(Array.from({ length: 40 }, (_, i) => new Promise(done => {
			const socket = connect(port, '127.0.0.1', () => {
				if (i % 2) socket.write(['GET\r\n\r\n', `GET /file?t=%ZZ&path=% HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: ${origin}\r\n\r\n`, '\0'.repeat(40_000)][i % 3]);
				setTimeout(() => socket.resetAndDestroy(), 20);
			});
			socket.on('error', () => {}).on('close', done);
		})));
		assert.deepEqual(await Promise.all([ask(listed), ask(tone), ask(refused[0])]), [200, 200, 403]);
		console.log('ok the helper survives damaged lists and broken connections');

		const host = await openPage(`name=Host&helper=${port}&path=${encodeURIComponent(korean)}`), guest = await openPage('name=Friend');
		await host.until('document.querySelector(".localjam").innerText.includes("used automatically")');
		await host.run('press("Start Jam")');
		await host.until('localjam.host?.online');
		await host.run('Spicetify.Player.playUri("spotify:local:Me::tone:60")');
		await guest.run(`type("Invite code", ${JSON.stringify(await host.run('localjam.host.invite'))})`);
		await guest.run('press("Join")');
		await guest.until('localjam.guest?.streaming');
		await sleep(2000);
		near((await guest.run('hear()')).right, 1500);
		assert.equal(await host.run('localjam.library.size'), 0);
		console.log('ok a local song plays without choosing a folder');

		await host.run(`void (Spicetify.Platform.LocalFilesAPI._client.getLocalFilePath = async () => ({ filePath: ${JSON.stringify(listed)} }))`);
		await host.run('Spicetify.Player.playUri("spotify:local:Me::Other+Name:60")');
		await host.until('localjam.host.missing?.reason.includes("decode this file")');
		console.log('ok an unreadable file is reported');

		program.kill();
		await host.run('openPanel()');
		await host.until('document.querySelector(".localjam").innerText.includes("isn\'t running")');
		await host.run('Spicetify.Player.playUri("spotify:local:Me::gone:60")');
		await host.until('localjam.host.missing?.reason.includes("isn\'t running")');
		console.log('ok a stopped helper is reported');
		await Promise.all([host.close(), guest.close()]);
	} finally {
		if (program.exitCode === null && program.signalCode === null) await new Promise(done => (program.once('exit', done), program.kill()));
	}
}

async function strangerScenario() {
	const host = await openPage('name=Host'), stranger = await openPage('name=Stranger');
	await host.run('press("Start Jam")');
	await host.until('localjam.host?.online');
	const address = [...boxes.keys()].at(-1);
	const result = await stranger.run(`(async () => {
		const ws = new WebSocket(location.origin.replace('http', 'ws') + '/peerjs?id=stranger');
		const pc = new RTCPeerConnection({ iceServers: [] }), got = [];
		pc.addTransceiver('audio', { direction: 'recvonly' });
		const dc = pc.createDataChannel('x');
		const closed = new Promise(r => (dc.onclose = () => r('closed')));
		dc.onopen = () => dc.send(JSON.stringify({ t: 'hello', v: 1, proof: 'AAAA' }));
		dc.onmessage = e => got.push(e.data);
		await pc.setLocalDescription();
		await new Promise(r => (pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r()));
		ws.onmessage = e => { const m = JSON.parse(e.data); if (m.type === 'ANSWER') pc.setRemoteDescription(m.payload.sdp); };
		ws.send(JSON.stringify({ type: 'OFFER', dst: '${address}', payload: { sdp: { type: 'offer', sdp: pc.localDescription.sdp }, connectionId: 'x' } }));
		return { end: await Promise.race([closed, new Promise(r => setTimeout(() => r('still open'), 10000))]), got };
	})()`);
	assert.deepEqual(result, { end: 'closed', got: [] });
	assert.deepEqual(await host.run('localjam.host.guests'), []);
	console.log('ok a stranger without the invite gets nothing');
	await Promise.all([host.close(), stranger.close()]);
}

async function liveScenario() {
	const host = await openPage('name=Host&live'), guest = await openPage('name=Friend&live');
	await host.run('press("Start Jam")');
	await host.until('localjam.host?.online');
	await guest.run(`type("Invite code", ${JSON.stringify(await host.run('localjam.host.invite'))})`);
	await guest.run('press("Join")');
	await guest.until('localjam.guest?.status === "connected"', 20_000);
	console.log('ok joins through the real public server');
	await Promise.all([host.close(), guest.close()]);
}

async function addressScenario() {
	const address = process.env.ADDRESS || Object.values(networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal)?.address;
	const host = await openPage('name=Host&nolocal'), guest = await openPage('name=Friend&nolocal');
	await chooseFolder(host, [join(work, 'music')]);
	await host.run('press("Start Jam")');
	await host.until('localjam.host');
	await host.run('Spicetify.Player.playUri("spotify:local:Me::tone:60")');
	await guest.run('press("Create request code")');
	const request = await guest.until('localjam.guest?.request');
	await host.run(`type("Your Tailscale", ${JSON.stringify(address)}), type("Request code", ${JSON.stringify(request)})`);
	await host.run('press("Create reply code")');
	const reply = await host.until('code("Reply code")');
	await sleep(Number(process.env.REPLY_DELAY || 35_000));
	await guest.run(`type("2.", ${JSON.stringify(reply)})`);
	await guest.run('press("Connect")');
	await guest.until('localjam.guest.status === "connected"', 20_000);
	await sleep(2000);
	near((await guest.run('hear()')).right, 1500);
	await guest.until('!document.querySelector(".localjam-card img").hidden', 3000);
	assert.ok((await guest.run('calls')).includes('ice:0'));
	console.log('ok address and code exchange connects without public servers');
	await Promise.all([host.close(), guest.close()]);
}

let failed = false;
try {
	mkdirSync(join(work, 'music'));
	wav(join(work, 'music', 'tone.wav'));
	const scenarios = { invite: inviteScenario, address: addressScenario, stranger: strangerScenario, helper: helperScenario, live: liveScenario };
	const chosen = process.argv.length > 2 ? process.argv.slice(2) : ['invite', 'address', 'stranger', 'helper'];
	const results = await Promise.allSettled(chosen.map(name => scenarios[name]()));
	for (const r of results) if (r.status === 'rejected') (failed = true, console.error('FAILED', r.reason));
	if (problems.length) (failed = true, console.error('page errors', problems));
	console.log(`mail sent: ${mailCount}`);
} finally {
	const gone = new Promise(r => chrome.once('exit', r));
	await cdp('Browser.close').catch(() => chrome.kill());
	await gone;
	server.closeAllConnections();
	server.close();
	rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
