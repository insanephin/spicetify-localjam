import { deriveRoom, openCode, packCode, prove, proven } from './codes.js';
import { choose, holding, newIntent, noticed, overdue, press, release, songOver } from './control.js';
import { follow, newMemory, positionAt, sameTrack } from './follow.js';
import { BUFFER_MS, describe, newPeer, opusOnly, send, sendSound } from './link.js';
import { warn } from './log.js';
import { openMailbox } from './mailbox.js';
import { player } from './player.js';
import { cleanName, number, PROTOCOL, readArt, readControl, readState, readUri, TICK_MS } from './protocol.js';
import { LocalSound } from './sound.js';
import { Speaker } from './speaker.js';

const PING_MS = 5000;
const ASK_AGAIN_MS = 5000;
const CONNECT_MS = 25_000;
const MAX_RETRIES = 3;
const PATIENCE_MS = 1500;
const RETURN_MS = 4000;
const HOST_ONLY = 'Only the host can control this Jam.';
const LOST = 'Lost the connection to the host.';
const REFUSALS = { full: 'This Jam is full.', version: 'You and the host have different versions of LocalJam. Update both to the latest version.' };

export class Guest {
	status = 'connecting';
	error = '';
	hostName = '';
	request = '';
	state = null;
	art = null;
	gaveUp = false;
	#memory = newMemory();
	#intent = newIntent();
	#before = null;
	#beforeAt = 0;
	#library;
	#sound = null;
	#picked = null;
	#sharing = null;
	#returning = null;
	#voice = null;
	#patientUntil = 0;
	#channel = null;
	#offset = 0;
	#bestTrip = Infinity;
	#retries = 0;
	#speaker = new Speaker();
	#name;
	#onChange;
	#onNotice;
	#secret = null;
	#key = null;
	#id = null;
	#pc = null;
	#mailbox = null;
	#answered = false;
	#asking;
	#deadline;
	#pinging;
	#timer;
	#unlisten;
	#ignoreUser;

	constructor({ name, library, onChange, onNotice }) {
		this.#name = cleanName(name);
		this.#library = library;
		this.#onChange = onChange;
		this.#onNotice = onNotice;
		this.#speaker.muted = true;
	}

	get streaming() {
		return this.status === 'connected' && !!this.state?.stream && !this.state.mine;
	}

	get missing() {
		return this.#sharing ? this.#sound.missing : null;
	}

	get heard() {
		if (!this.streaming) return null;
		const { uri, title, artist, dur, playing, allowed } = this.state;
		return { title, artist, dur, pos: this.position, playing, image: this.art?.uri === uri ? this.art.image : '', controls: allowed };
	}

	get position() {
		return this.state ? positionAt(this.state, Date.now() + this.#offset) : 0;
	}

	async join(secret) {
		this.#secret = secret;
		const pc = this.#connect({ direct: false });
		const id = `dc_${crypto.randomUUID()}`;
		const room = await deriveRoom(secret);
		const sdp = await describe(pc);
		if (this.#pc !== pc) return;
		this.#key = room.key;
		const ask = () => {
			try {
				this.#mailbox?.post({ type: 'offer', id, sdp, to: room.address });
			} catch (e) {
				warn('could not reach the mailbox', e);
			}
		};
		this.#expectConnection();
		this.#mailbox = openMailbox(`lj${crypto.randomUUID()}`, {
			onOpen: () => {
				clearInterval(this.#asking);
				this.#asking = setInterval(ask, ASK_AGAIN_MS);
				ask();
			},
			onDescription: answer => {
				if (answer.type === 'answer' && answer.id === id && this.#pc === pc) this.#accept(answer.sdp);
			},
		});
	}

	async prepareRequest() {
		const pc = this.#connect({ direct: true });
		this.status = 'waiting';
		this.#id = crypto.randomUUID();
		const sdp = await describe(pc);
		this.request = await packCode('offer', { id: this.#id, sdp });
		this.#onChange();
	}

	async acceptReply(reply) {
		const answer = await openCode('answer', reply, 'This is not a reply code from the host.');
		if (answer.id !== this.#id) throw new Error('This reply is for a different request. Send the host the request code shown here.');
		this.status = 'connecting';
		this.#expectConnection();
		this.#onChange();
		await this.#accept(answer.sdp);
	}

	press({ name, pos }) {
		if (this.state?.allowed) this.#control({ do: name, pos });
	}

	reloadTrack() {
		if (this.#sharing) this.#sound.change(player.now());
	}

	leave() {
		this.#end('');
	}

	#connect({ direct }) {
		const pc = this.#pc = newPeer({ direct });
		this.#voice = pc.addTransceiver('audio', { direction: 'sendrecv' });
		opusOnly(this.#voice);
		pc.addEventListener('track', ({ track, receiver }) => {
			receiver.jitterBufferTarget = BUFFER_MS;
			this.#speaker.play(track);
		});
		const channel = pc.createDataChannel('localjam');
		channel.addEventListener('open', () => this.#pc === pc && this.#hello(pc, channel));
		let inbox = Promise.resolve();
		channel.addEventListener('message', e => {
			inbox = inbox.then(() => this.#pc === pc && this.#onMessage(e.data, channel)).catch(error => warn(error));
		});
		channel.addEventListener('close', () => this.#pc === pc && this.#lost());
		pc.addEventListener('connectionstatechange', () => {
			if (this.#pc === pc && this.status === 'connected' && pc.connectionState === 'failed') this.#lost();
		});
		return pc;
	}

	async #accept(sdp) {
		if (this.#pc?.signalingState !== 'have-local-offer') return;
		clearInterval(this.#asking);
		this.#answered = true;
		try {
			await this.#pc.setRemoteDescription({ type: 'answer', sdp });
		} catch (e) {
			warn('unusable answer', e);
			this.#end("Couldn't read the host's connection details.");
		}
	}

	async #hello(pc, channel) {
		const proof = this.#key && await prove(this.#key, 'guest', pc.localDescription.sdp, pc.remoteDescription.sdp);
		send(channel, { t: 'hello', v: PROTOCOL, proof });
	}

	async #welcomed(message, channel) {
		const pc = this.#pc;
		if (this.status === 'connected') return;
		if (this.#key && !await proven(this.#key, 'host', pc.localDescription.sdp, pc.remoteDescription.sdp, message.proof)) {
			return this.#end("Disconnected because the host couldn't be verified.");
		}
		if (this.#pc !== pc) return;
		this.hostName = cleanName(message.name);
		send(channel, { t: 'name', name: this.#name });
		this.#connected(channel);
	}

	#expectConnection() {
		clearTimeout(this.#deadline);
		this.#answered = false;
		this.#deadline = setTimeout(() => this.#end(this.#answered
			? "Found the host but couldn't connect directly. Try joining with Tailscale."
			: "Couldn't find the host. Check the invite code and that the host's Jam is open."), CONNECT_MS);
	}

	#connected(channel) {
		this.#stopWaiting();
		this.status = 'connected';
		this.#retries = 0;
		this.#channel = channel;
		this.#before = null;
		release(this.#intent);
		this.#bestTrip = Infinity;
		const ping = () => send(channel, { t: 'ping', c: Date.now() });
		ping();
		this.#pinging = setInterval(ping, PING_MS);
		this.#timer = setInterval(() => this.#tick(), TICK_MS);
		this.#unlisten = player.listen(() => this.#tick());
		this.#ignoreUser = player.intercept(command => this.#pressed(command));
		this.#speaker.open();
		this.#onChange();
	}

	#stopWaiting() {
		clearTimeout(this.#deadline);
		clearInterval(this.#asking);
		this.#mailbox?.close();
		this.#mailbox = null;
	}

	#disconnect() {
		this.#stopWaiting();
		clearInterval(this.#pinging);
		clearInterval(this.#timer);
		this.#unlisten?.();
		this.#unlisten = null;
		this.#ignoreUser?.();
		this.#ignoreUser = null;
		this.#channel = null;
		this.#sharing = null;
		this.#sound?.close();
		this.#sound = null;
		const pc = this.#pc;
		this.#pc = null;
		pc?.close();
		this.#speaker.muted = true;
		this.#speaker.close();
	}

	#lost() {
		this.#disconnect();
		if (!this.#secret || this.#retries >= MAX_RETRIES) return this.#end(LOST);
		this.#retries++;
		this.status = 'connecting';
		this.#onChange();
		this.join(this.#secret).catch(e => {
			warn('could not rejoin', e);
			this.#end(LOST);
		});
	}

	#end(error) {
		if (this.status === 'ended') return;
		const followed = this.status === 'connected' && this.state && !this.state.stream && !this.state.mine;
		this.#disconnect();
		this.status = 'ended';
		this.error = error;
		if (followed && player.now().playing) player.pause();
		this.#onChange();
	}

	#onMessage(data, channel) {
		const message = JSON.parse(data);
		if (message.t === 'refused') return this.#end(Object.hasOwn(REFUSALS, message.reason) ? REFUSALS[message.reason] : 'The host refused the connection.');
		if (message.t === 'welcome') return this.#welcomed(message, channel);
		if (this.status !== 'connected') return;
		if (message.t === 'state') this.#updateState(readState(message));
		else if (message.t === 'art') this.#updateArt(readArt(message));
		else if (message.t === 'pong') this.#updateClock(number(message.c), number(message.h));
		else if (message.t === 'share') this.#share(readUri(message));
		else if (message.t === 'control') this.#obey(readControl(message));
		else if (message.t === 'denied') this.#settle();
		else if (message.t === 'bye') this.#end('The host ended the Jam.');
	}

	#updateState(state) {
		const before = this.state;
		this.state = state;
		if (before?.uri !== state.uri) this.gaveUp = false;
		if (before && ['uri', 'playing', 'stream', 'allowed', 'mine', 'loudness'].every(name => before[name] === state[name])) return;
		this.#patientUntil = 0;
		this.#tick();
		this.#onChange();
	}

	#updateArt(art) {
		if (!art) return;
		this.art = art;
		this.#onChange();
	}

	#updateClock(sent, hostTime) {
		const now = Date.now(), trip = now - sent;
		if (trip < 0 || trip > this.#bestTrip) return;
		this.#bestTrip = trip;
		this.#offset = hostTime - (sent + now) / 2;
	}

	#control(control) {
		send(this.#channel, { t: 'control', ...control });
	}

	#settle() {
		release(this.#intent);
		this.#patientUntil = 0;
		this.#tick();
	}

	#pressed(command) {
		if (!this.state) return true;
		const { allow, send: control } = press(command, this.state, player.now(), this.#intent, Date.now());
		if (!this.state.allowed) this.#onNotice(HOST_ONLY);
		if (control) this.#control(control);
		return allow;
	}

	#noticeMediaKey(current, now) {
		const command = noticed(this.#before, current, player.commandedAt, now);
		if (!command || !this.state.allowed) return;
		if (current.uri !== this.#before.uri && (sameTrack(this.state, current) || overdue(this.#intent, now))) return;
		const { send: control } = press(command, this.state, current, this.#intent, now);
		if (!control) return;
		this.#control(control);
		if (!this.state.stream) this.#patientUntil = now + PATIENCE_MS;
	}

	#share(uri) {
		const current = player.now();
		if (current.uri !== uri || this.#picked !== uri) {
			if (!holding(this.state, this.#intent, Date.now())) send(this.#channel, { t: 'done', uri });
			return;
		}
		this.#sound ??= new LocalSound(this.#library, { onChange: () => this.#soundChanged(), onArt: art => send(this.#channel, { t: 'art', ...art }) });
		this.#sharing = uri;
		this.#returning = null;
		this.#sound.change(current);
		sendSound(this.#voice.sender, this.#sound.track).catch(e => warn('could not send the song', e));
	}

	#stopSharing() {
		this.#sharing = null;
		this.#sound.clear();
		this.#voice.sender.replaceTrack(null).catch(e => warn(e));
	}

	#soundChanged() {
		if (!this.#sharing) return;
		this.#report(player.now());
		this.#onChange();
	}

	#report(current) {
		const { uri, pos, playing, dur } = current;
		if (uri !== this.#sharing) return;
		this.#sound.follow(current);
		const { stream, missing, loudness } = this.#sound;
		send(this.#channel, { t: 'mine', uri, pos, playing, dur, at: Date.now() + this.#offset, stream, loudness, reason: missing?.reason });
	}

	#obey(control) {
		if (!this.#sharing || !['pause', 'resume', 'seek'].includes(control?.do)) return;
		player[control.do](control.pos);
		this.#report(player.now());
	}

	#playForAll(before, current, { waiting, sought }) {
		this.#speaker.muted = true;
		const uri = this.#sharing, now = Date.now();
		if (!uri) return;
		if (this.#returning) {
			const back = current.uri === uri && current.playing;
			if (!back && now < this.#returning.until) return;
			if (back) player.seek(this.#returning.pos + now - this.#returning.at);
			this.#returning = null;
			if (back) return;
		}
		if (waiting) {
			if (current.uri !== uri) this.#stopSharing();
			return;
		}
		const key = noticed(before, current, player.commandedAt, now)?.name;
		if (key && key !== 'resume' && !this.state.allowed) {
			this.#onNotice(HOST_ONLY);
			if (key === 'pause') return player.resume();
			if (current.uri === uri) return player.seek(before.pos);
			this.#returning = { pos: before.pos, at: now, until: now + RETURN_MS };
			return player.play(uri).catch(e => warn('could not go back to the shared song', e));
		}
		if (current.uri === uri && !(before?.uri === uri && songOver(before, current, sought))) return this.#report(current);
		this.#stopSharing();
		player.pause();
		if (key === 'previous') this.#control({ do: 'previous' });
		else send(this.#channel, { t: 'done', uri });
	}

	#giveUp() {
		if (this.gaveUp) return;
		this.gaveUp = true;
		this.#onChange();
	}

	#tick() {
		if (!this.state || this.status !== 'connected') return;
		const current = player.now(), now = Date.now();
		const song = choose(current, this.#intent, now);
		if (song) {
			this.#picked = song.uri;
			this.#control({ do: 'play', ...song });
		}
		const waiting = holding(this.state, this.#intent, now);
		const before = this.#before, sought = player.commandedAt >= this.#beforeAt;
		if (!waiting && !this.state.mine) this.#noticeMediaKey(current, now);
		this.#before = current;
		this.#beforeAt = now;
		if (this.state.mine) return this.#playForAll(before, current, { waiting, sought });
		if (this.#sharing) this.#stopSharing();
		if (waiting || now < this.#patientUntil) return;
		const step = follow({ ...this.state, pos: this.position }, current, this.#memory, now);
		this.#speaker.muted = !step.stream;
		this.#speaker.adjust(this.state.loudness);
		if (step.action === 'play') player.play(step.uri).catch(e => warn('could not play', step.uri, e));
		else if (step.action === 'giveup') this.#giveUp();
		else if (step.action !== 'none') player[step.action](step.pos);
	}
}
