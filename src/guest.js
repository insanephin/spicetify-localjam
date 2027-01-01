import { deriveRoom, openCode, packCode, prove, proven } from './codes.js';
import { follow, newMemory } from './follow.js';
import { describe, newPeer, opusOnly } from './link.js';
import { warn } from './log.js';
import { openMailbox } from './mailbox.js';
import { player } from './player.js';
import { cleanName, number, PROTOCOL, readArt, readState, TICK_MS } from './protocol.js';

const PING_MS = 5000;
const ASK_AGAIN_MS = 5000;
const CONNECT_MS = 25_000;
const BUFFER_MS = 300;
const MAX_RETRIES = 3;
const LOST = 'Lost the connection to the host.';
const REFUSALS = { full: 'This Jam is full.', version: 'You and the host have different versions of LocalJam. Update both to the latest version.' };

function send(channel, message) {
	if (channel.readyState === 'open') channel.send(JSON.stringify(message));
}

export class Guest {
	status = 'connecting';
	error = '';
	hostName = '';
	request = '';
	state = null;
	art = null;
	gaveUp = false;
	#memory = newMemory();
	#offset = 0;
	#bestTrip = Infinity;
	#retries = 0;
	#audio = new Audio();
	#name;
	#onChange;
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

	constructor({ name, onChange }) {
		this.#name = cleanName(name);
		this.#onChange = onChange;
		this.#audio.muted = true;
	}

	get streaming() {
		return this.status === 'connected' && !!this.state?.stream;
	}

	get position() {
		if (!this.state) return 0;
		const { pos, at, playing, dur } = this.state;
		const now = pos + (playing ? Date.now() + this.#offset - at : 0);
		return Math.max(0, dur ? Math.min(now, dur) : now);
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

	leave() {
		this.#end('');
	}

	#connect({ direct }) {
		const pc = this.#pc = newPeer({ direct });
		opusOnly(pc.addTransceiver('audio', { direction: 'recvonly' }));
		pc.addEventListener('track', ({ track, receiver }) => {
			receiver.jitterBufferTarget = BUFFER_MS;
			this.#audio.srcObject = new MediaStream([track]);
			this.#audio.muted = true;
			this.#audio.play().catch(e => warn('stream did not start', e));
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
		this.#bestTrip = Infinity;
		const ping = () => send(channel, { t: 'ping', c: Date.now() });
		ping();
		this.#pinging = setInterval(ping, PING_MS);
		this.#timer = setInterval(() => this.#tick(), TICK_MS);
		this.#unlisten = player.listen(() => this.#tick());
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
		const pc = this.#pc;
		this.#pc = null;
		pc?.close();
		this.#audio.muted = true;
		this.#audio.srcObject = null;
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
		const followed = this.status === 'connected' && this.state && !this.state.stream;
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
		else if (message.t === 'bye') this.#end('The host ended the Jam.');
	}

	#updateState(state) {
		const before = this.state;
		this.state = state;
		if (before?.uri !== state.uri) this.gaveUp = false;
		if (before && ['uri', 'playing', 'stream'].every(name => before[name] === state[name])) return;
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

	#tick() {
		if (!this.state || this.status !== 'connected') return;
		const step = follow({ ...this.state, pos: this.position }, player.now(), this.#memory, Date.now());
		this.#audio.muted = !step.stream;
		this.#audio.volume = Math.min(1, Math.max(0, player.volume()));
		if (step.action === 'play') Promise.resolve(player.play(step.uri)).catch(e => warn('could not play', step.uri, e));
		else if (step.action === 'seek') player.seek(step.pos);
		else if (step.action === 'pause') player.pause();
		else if (step.action === 'resume') player.resume();
		if (step.action === 'giveup' && !this.gaveUp) {
			this.gaveUp = true;
			this.#onChange();
		}
	}
}
