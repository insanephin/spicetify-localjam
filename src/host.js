import { deriveRoom, inviteCode, makeSecret, openCode, packCode, prove, proven } from './codes.js';
import { helper } from './helper.js';
import { addAddress, describe, newPeer } from './link.js';
import { warn } from './log.js';
import { openMailbox } from './mailbox.js';
import { player } from './player.js';
import { cleanName, number, PROTOCOL, TICK_MS } from './protocol.js';
import { Streamer } from './streamer.js';
import { readTags } from './tags.js';

const MAX_GUESTS = 10;
const MAX_PEERS = 20;
const JOIN_MS = 30_000;
const DIRECT_JOIN_MS = 10 * 60_000;
const GOODBYE_MS = 300;
const REFUSED_MS = 1000;
const ART_SIDE = 300;
const MAX_BITRATE = 256_000;

async function coverOf(file) {
	const { picture } = await readTags(file, { picture: true });
	if (!picture) return null;
	const bitmap = await createImageBitmap(picture);
	const scale = Math.min(1, ART_SIDE / Math.max(bitmap.width, bitmap.height));
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(bitmap.width * scale));
	canvas.height = Math.max(1, Math.round(bitmap.height * scale));
	canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
	bitmap.close();
	return canvas.toDataURL('image/jpeg', 0.85);
}

export class Host {
	online = false;
	missing = null;
	#peers = new Map();
	#streamer = new Streamer();
	#track = { uri: null, stream: false, art: null };
	#secret = makeSecret();
	#name;
	#library;
	#onChange;
	#timer;
	#unlisten;
	#mailbox;
	#stopped = false;

	constructor({ name, library, onChange }) {
		this.#name = cleanName(name);
		this.#library = library;
		this.#onChange = onChange;
		this.invite = inviteCode(this.#secret);
	}

	get guests() {
		return [...this.#peers.values()].filter(p => p.greeted).map(p => p.name);
	}

	async start() {
		const tick = () => this.#tick();
		this.#timer = setInterval(tick, TICK_MS);
		this.#unlisten = player.listen(tick);
		tick();
		const { address, key } = await deriveRoom(this.#secret);
		if (this.#stopped) return;
		this.#mailbox = openMailbox(address, {
			onOpen: () => {
				this.online = true;
				this.#onChange();
			},
			onClosed: () => {
				this.online = false;
				this.#onChange();
			},
			onDescription: async ({ type, id, sdp, from }) => {
				if (type !== 'offer' || this.#stopped) return;
				try {
					const answer = await this.#admit({ id, sdp }, { key });
					if (answer) this.#mailbox.post({ type: 'answer', id, sdp: answer, to: from });
				} catch (e) {
					warn('could not answer a guest', e);
				}
			},
		});
	}

	stop() {
		this.#stopped = true;
		clearInterval(this.#timer);
		this.#unlisten?.();
		this.#mailbox?.close();
		this.#broadcast({ t: 'bye' });
		const peers = [...this.#peers.values()];
		this.#peers.clear();
		setTimeout(() => {
			peers.forEach(p => p.pc.close());
			this.#streamer.close();
		}, GOODBYE_MS);
	}

	reloadTrack() {
		this.#track.uri = null;
		this.#tick();
	}

	async answerRequest(text, address) {
		const offer = await openCode('offer', text, 'This is not a request code from a friend.');
		const answer = await this.#admit(offer, { key: null });
		if (!answer) throw new Error("This code can't be used to connect. Ask your friend for a new request code.");
		return packCode('answer', { id: offer.id, sdp: addAddress(answer, address) });
	}

	async #admit(offer, { key }) {
		if (typeof offer.id !== 'string' || typeof offer.sdp !== 'string') return null;
		const known = this.#peers.get(offer.id);
		if (known) return known.answer;
		if (this.#peers.size >= MAX_PEERS) return null;

		const pc = newPeer({ direct: !key });
		const peer = { pc, key, name: cleanName(''), greeted: false, answer: null, channel: null };
		this.#peers.set(offer.id, peer);
		const remove = () => this.#remove(offer.id, peer);
		peer.expiry = setTimeout(remove, key ? JOIN_MS : DIRECT_JOIN_MS);
		pc.addEventListener('connectionstatechange', () => {
			if (peer.greeted && pc.connectionState === 'failed') remove();
		});
		pc.addEventListener('datachannel', ({ channel }) => {
			if (peer.channel) return;
			peer.channel = channel;
			channel.addEventListener('message', e => this.#onMessage(peer, e.data, remove));
			channel.addEventListener('close', remove);
		});
		try {
			await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
			peer.audio = pc.getTransceivers().find(t => t.receiver.track.kind === 'audio');
			if (!peer.audio) throw new Error('the guest did not ask for audio');
			peer.audio.direction = 'sendonly';
			peer.answer = await describe(pc);
		} catch (e) {
			remove();
			throw e;
		}
		return peer.answer;
	}

	async #greet(peer, hello, remove) {
		if (peer.checked) return;
		peer.checked = true;
		const { pc, key } = peer;
		const descriptions = [pc.remoteDescription.sdp, pc.localDescription.sdp];
		if (key && !await proven(key, 'guest', ...descriptions, hello.proof)) return remove();
		const proof = key && await prove(key, 'host', ...descriptions);
		const refusal = hello.v !== PROTOCOL ? 'version' : this.guests.length >= MAX_GUESTS ? 'full' : null;
		if (refusal) {
			this.#send(peer, { t: 'refused', reason: refusal });
			setTimeout(remove, REFUSED_MS);
			return;
		}
		clearTimeout(peer.expiry);
		this.#send(peer, { t: 'welcome', name: this.#name, proof });
		peer.greeted = true;
		this.#send(peer, this.#state());
		if (this.#track.art) this.#send(peer, this.#track.art);
		this.#onChange();

		const sender = peer.audio.sender;
		await sender.replaceTrack(this.#streamer.track);
		const parameters = sender.getParameters();
		parameters.encodings.forEach(e => (e.maxBitrate = MAX_BITRATE));
		await sender.setParameters(parameters);
	}

	#remove(id, peer) {
		clearTimeout(peer.expiry);
		peer.pc.close();
		if (this.#peers.get(id) === peer && this.#peers.delete(id)) this.#onChange();
	}

	#onMessage(peer, data, remove) {
		try {
			const message = JSON.parse(data);
			if (message.t === 'hello') this.#greet(peer, message, remove).catch(e => warn('could not welcome a guest', e));
			else if (!peer.greeted) return;
			else if (message.t === 'ping') this.#send(peer, { t: 'pong', c: number(message.c), h: Date.now() });
			else if (message.t === 'name') {
				peer.name = cleanName(message.name);
				this.#onChange();
			}
		} catch {
			warn('unreadable message from a guest');
		}
	}

	#send(peer, message) {
		this.#sendText(peer, JSON.stringify(message));
	}

	#sendText(peer, text) {
		if (peer.channel?.readyState === 'open') peer.channel.send(text);
	}

	#broadcast(message) {
		const text = JSON.stringify(message);
		for (const peer of this.#peers.values()) if (peer.greeted) this.#sendText(peer, text);
	}

	#state({ album, ...now } = player.now()) {
		return { t: 'state', ...now, at: Date.now(), stream: this.#track.uri === now.uri && this.#track.stream };
	}

	#tick() {
		const now = player.now();
		if (now.uri !== this.#track.uri) this.#changeTrack(now);
		if (this.#track.ready) this.#streamer.follow(now.pos, now.playing);
		this.#broadcast(this.#state(now));
	}

	#whyMissing(path) {
		const place = path ? ` (file location: ${path})` : '';
		if (helper.ready) return `the file can't be opened${place}`;
		if (this.#library.size) return `it isn't in the folder you chose${place}`;
		return helper.installed ? "the helper program isn't running" : 'no music folder is chosen';
	}

	async #changeTrack(now) {
		const local = !!now.uri?.startsWith('spotify:local:');
		const track = this.#track = { uri: now.uri, stream: local, ready: false, art: null };
		const current = () => this.#track === track && !this.#stopped;
		this.#streamer.unload();
		this.missing = null;
		this.#onChange();
		if (!local) return;
		try {
			const path = await player.localPath(now.uri);
			const file = await helper.file(path) || await this.#library.find({ ...now, path });
			if (!current()) return;
			if (!file) throw new Error(this.#whyMissing(path));
			await this.#streamer.load(file, now.dur);
			if (!current()) return;
			track.ready = true;
			this.#tick();
			const image = await coverOf(file).catch(() => null);
			if (image && current()) this.#broadcast(track.art = { t: 'art', uri: now.uri, image });
		} catch (e) {
			if (!current()) return;
			track.stream = false;
			this.missing = { title: now.title, reason: e.message };
			this.#broadcast(this.#state());
			this.#onChange();
		}
	}
}
