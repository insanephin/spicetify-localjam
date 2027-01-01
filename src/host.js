import { deriveRoom, inviteCode, makeSecret, openCode, packCode, prove, proven } from './codes.js';
import { isLocal, positionAt } from './follow.js';
import { addAddress, BUFFER_MS, describe, newPeer, send, sendSound } from './link.js';
import { warn } from './log.js';
import { openMailbox } from './mailbox.js';
import { player } from './player.js';
import { cleanName, number, PROTOCOL, readArt, readControl, readState, text, TICK_MS } from './protocol.js';
import { LocalSound } from './sound.js';
import { Speaker } from './speaker.js';

const MAX_GUESTS = 10;
const MAX_PEERS = 20;
const JOIN_MS = 30_000;
const DIRECT_JOIN_MS = 10 * 60_000;
const GOODBYE_MS = 300;
const REFUSED_MS = 1000;
const SILENT_MS = 10_000;
const SETTLED_MS = 2500;

export class Host {
	online = false;
	allowed = true;
	#peers = new Map();
	#sound;
	#speaker = new Speaker();
	#guestSong = null;
	#secret = makeSecret();
	#name;
	#onChange;
	#timer;
	#unlisten;
	#ignoreUser;
	#mailbox;
	#stopped = false;
	#turn = 0;
	#starting = Promise.resolve();

	constructor({ name, library, onChange }) {
		this.#name = cleanName(name);
		this.#sound = new LocalSound(library, { onChange: () => this.#soundChanged(), onArt: art => this.#broadcast({ t: 'art', ...art }) });
		this.#onChange = onChange;
		this.invite = inviteCode(this.#secret);
	}

	get missing() {
		return (this.#guestSong ?? this.#sound).missing;
	}

	get guestSong() {
		if (!this.#guestSong) return null;
		const { uri, title, artist, dur, pos, at, playing, stream, loudness } = this.#guestSong;
		return { uri, title, artist, dur, pos, at, playing, stream, loudness };
	}

	get heard() {
		const song = this.#guestSong;
		if (!song) return null;
		const { title, artist, dur, playing } = song;
		return { title, artist, dur, pos: positionAt(song, Date.now()), playing, image: song.art?.image ?? '', controls: true };
	}

	get guests() {
		return this.#greeted.map(p => p.name);
	}

	get #greeted() {
		return [...this.#peers.values()].filter(p => p.greeted);
	}

	async start() {
		const tick = () => this.#tick();
		this.#timer = setInterval(tick, TICK_MS);
		this.#unlisten = player.listen(tick);
		this.#ignoreUser = player.intercept(command => this.#pressed(command));
		this.#speaker.open();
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
		this.#ignoreUser?.();
		this.#speaker.close();
		this.#mailbox?.close();
		this.#broadcast({ t: 'bye' });
		const peers = [...this.#peers.values()];
		this.#peers.clear();
		setTimeout(() => {
			peers.forEach(p => p.pc.close());
			this.#sound.close();
		}, GOODBYE_MS);
	}

	setAllowed(allowed) {
		this.allowed = allowed;
		this.#sendState();
		this.#onChange();
	}

	press({ name, pos }) {
		this.#perform({ do: name, pos });
	}

	reloadTrack() {
		if (this.#guestSong) return;
		this.#sound.clear();
		this.#tick();
	}

	async answerRequest(request, address) {
		const offer = await openCode('offer', request, 'This is not a request code from a friend.');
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
		const peer = { id: offer.id, pc, key, name: cleanName(''), greeted: false, answer: null, channel: null };
		this.#peers.set(offer.id, peer);
		const remove = () => this.#remove(peer);
		peer.expiry = setTimeout(remove, key ? JOIN_MS : DIRECT_JOIN_MS);
		pc.addEventListener('connectionstatechange', () => {
			if (peer.greeted && pc.connectionState === 'failed') remove();
		});
		pc.addEventListener('datachannel', ({ channel }) => {
			if (peer.channel) return;
			peer.channel = channel;
			channel.addEventListener('message', e => this.#onMessage(peer, e.data));
			channel.addEventListener('close', remove);
		});
		try {
			await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
			peer.audio = pc.getTransceivers().find(t => t.receiver.track.kind === 'audio');
			if (!peer.audio) throw new Error('the guest did not ask for audio');
			peer.audio.direction = 'sendrecv';
			peer.audio.receiver.jitterBufferTarget = BUFFER_MS;
			peer.answer = await describe(pc);
		} catch (e) {
			remove();
			throw e;
		}
		return peer.answer;
	}

	async #greet(peer, hello) {
		if (peer.checked) return;
		peer.checked = true;
		const { pc, key } = peer;
		const descriptions = [pc.remoteDescription.sdp, pc.localDescription.sdp];
		if (key && !await proven(key, 'guest', ...descriptions, hello.proof)) return this.#remove(peer);
		const proof = key && await prove(key, 'host', ...descriptions);
		const refusal = hello.v !== PROTOCOL ? 'version' : this.#greeted.length >= MAX_GUESTS ? 'full' : null;
		if (refusal) {
			send(peer.channel, { t: 'refused', reason: refusal });
			setTimeout(() => this.#remove(peer), REFUSED_MS);
			return;
		}
		clearTimeout(peer.expiry);
		send(peer.channel, { t: 'welcome', name: this.#name, proof });
		peer.greeted = true;
		this.#sendState([peer]);
		const { art } = this.#guestSong ?? this.#sound;
		if (art) send(peer.channel, { t: 'art', ...art });
		this.#onChange();
		await sendSound(peer.audio.sender, this.#sound.track);
	}

	#remove(peer) {
		clearTimeout(peer.expiry);
		peer.pc.close();
		if (this.#peers.get(peer.id) !== peer) return;
		this.#peers.delete(peer.id);
		if (this.#guestSong?.peer === peer) this.#perform({ do: 'next' });
		this.#onChange();
	}

	#onMessage(peer, data) {
		try {
			const message = JSON.parse(data);
			if (message.t === 'hello') this.#greet(peer, message).catch(e => warn('could not welcome a guest', e));
			else if (!peer.greeted) return;
			else if (message.t === 'ping') send(peer.channel, { t: 'pong', c: number(message.c), h: Date.now() });
			else if (message.t === 'control') this.#control(peer, readControl(message));
			else if (['mine', 'art', 'done'].includes(message.t)) this.#heardFrom(peer, message);
			else if (message.t === 'name') {
				peer.name = cleanName(message.name);
				this.#onChange();
			}
		} catch {
			warn('unreadable message from a guest');
		}
	}

	#control(peer, control) {
		if (!this.allowed || !control) send(peer.channel, { t: 'denied' });
		else this.#perform(control, peer);
	}

	#perform(control, peer) {
		const song = this.#guestSong;
		if (control.do === 'play') return this.#choose(control, peer);
		if (song && ['pause', 'resume', 'seek'].includes(control.do)) return send(song.peer.channel, { t: 'control', ...control });
		this.#endGuestSong();
		if (song && control.do === 'previous') player.resume();
		else player[control.do](control.pos);
	}

	#choose(control, peer) {
		const turn = ++this.#turn, current = () => turn === this.#turn && !this.#stopped;
		const { uri } = control;
		this.#starting = this.#starting.then(async () => {
			if (!current()) return;
			const friendOnly = isLocal(uri) && !await player.localPath(uri);
			if (!current() || (friendOnly && !this.#peers.has(peer.id))) return;
			if (friendOnly) return this.#startGuestSong(control, peer);
			this.#endGuestSong();
			if (player.now().uri !== uri) return player.insert(uri);
			player.seek(0);
			player.resume();
		}).catch(e => {
			warn('could not play the song a friend chose', e);
			send(peer.channel, { t: 'denied' });
		});
	}

	#startGuestSong({ uri, title, artist, dur }, peer) {
		this.#endGuestSong();
		const now = Date.now(), own = player.now();
		this.#guestSong = { peer, uri, title, artist, dur, pos: 0, at: now, playing: true, stream: true, loudness: null, missing: null, art: null, reportedAt: now, own: own.uri, quiet: false };
		this.#sound.clear();
		player.pause();
		const { track } = peer.audio.receiver;
		this.#speaker.adjust(null);
		this.#speaker.play(track);
		this.#sound.relay(track);
		send(peer.channel, { t: 'share', uri });
		this.#sendState();
		this.#onChange();
	}

	#endGuestSong() {
		if (!this.#guestSong) return;
		this.#guestSong = null;
		this.#speaker.clear();
		this.#sound.relay(null);
		this.#onChange();
	}

	#heardFrom(peer, message) {
		const song = this.#guestSong;
		if (song?.peer !== peer || song.uri !== message.uri) return;
		if (message.t === 'done') return this.#perform({ do: 'next' });
		if (message.t === 'art') {
			song.art = readArt(message);
			if (song.art) this.#broadcast({ t: 'art', ...song.art });
			return this.#onChange();
		}
		const before = { ...song };
		const { pos, at, playing, dur, stream, loudness } = readState(message);
		const reason = text(message.reason);
		Object.assign(song, { pos, at, playing, dur, stream, loudness, reportedAt: Date.now() });
		this.#speaker.adjust(loudness);
		if (!reason) song.missing = null;
		else if (song.missing?.reason !== reason) song.missing = { title: song.title, reason, place: '' };
		if (['playing', 'stream', 'missing', 'loudness'].every(name => before[name] === song[name])) return;
		this.#sendState();
		this.#onChange();
	}

	#pressed({ name }) {
		if (name === 'play') {
			this.#turn++;
			this.#endGuestSong();
		}
		const song = this.#guestSong;
		if (!song) return true;
		if (name === 'resume') this.#toggleGuestSong();
		else if (name === 'next' || name === 'previous') this.#perform({ do: name });
		return false;
	}

	#toggleGuestSong() {
		this.#perform({ do: this.#guestSong.playing ? 'pause' : 'resume' });
	}

	#broadcast(message) {
		for (const peer of this.#greeted) send(peer.channel, message);
	}

	#sendState(peers = this.#greeted) {
		const song = this.guestSong ?? this.#ownSong();
		for (const peer of peers) send(peer.channel, { t: 'state', ...song, allowed: this.allowed, mine: peer === this.#guestSong?.peer });
	}

	#ownSong() {
		const { uri, title, artist, dur, pos, playing } = player.now();
		const { stream, loudness } = this.#sound;
		return { uri, title, artist, dur, pos, at: Date.now(), playing, stream: this.#sound.uri === uri && stream, loudness };
	}

	#tick() {
		const now = player.now();
		if (this.#guestSong) this.#watchGuestSong(now);
		if (!this.#guestSong) {
			if (now.uri !== this.#sound.uri) this.#sound.change(now);
			this.#sound.follow(now);
		}
		this.#sendState();
	}

	#watchGuestSong(now) {
		const song = this.#guestSong;
		this.#speaker.adjust(song.loudness);
		if (Date.now() - song.reportedAt > SILENT_MS) return this.#perform({ do: 'next' });
		const settled = Date.now() - player.commandedAt > SETTLED_MS;
		if (!now.playing) song.quiet ||= settled;
		else if (!song.quiet) {
			if (settled || now.uri !== song.own) player.pause();
			song.own = now.uri;
		} else if (now.uri === song.own) {
			song.quiet = false;
			player.pause();
			this.#toggleGuestSong();
		} else this.#endGuestSong();
	}

	#soundChanged() {
		if (this.#stopped || this.#guestSong) return;
		this.#sound.follow(player.now());
		this.#sendState();
		this.#onChange();
	}
}
