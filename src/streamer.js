import { warn } from './log.js';
import { measureLoudness } from './loudness.js';

const STREAM_DRIFT_MS = 300;
const MAX_DECODED_MS = 20 * 60_000;
const OPEN_MS = 10_000;
const UNREADABLE = "Spotify can't decode this file format";

class DecodedSong {
	#source = null;
	#origin = 0;
	#context;
	#output;
	#buffer;

	constructor(context, output, buffer) {
		this.#context = context;
		this.#output = output;
		this.#buffer = buffer;
		this.loudness = measureLoudness(buffer);
	}

	follow(pos, playing) {
		const at = pos / 1000;
		if (!playing || at >= this.#buffer.duration) return this.stop();
		const now = this.#context.currentTime;
		if (this.#source && Math.abs(now - this.#origin - at) * 1000 <= STREAM_DRIFT_MS) return;
		this.stop();
		this.#source = new AudioBufferSourceNode(this.#context, { buffer: this.#buffer });
		this.#source.connect(this.#output);
		this.#source.start(0, at);
		this.#origin = now - at;
	}

	stop() {
		this.#source?.stop();
		this.#source?.disconnect();
		this.#source = null;
	}
}

class LongSong {
	#audio = new Audio();
	#node;
	#url;

	constructor(context, output, file) {
		this.#node = context.createMediaElementSource(this.#audio);
		this.#node.connect(output);
		this.#url = URL.createObjectURL(file);
	}

	open() {
		let timer;
		return new Promise((resolve, reject) => {
			timer = setTimeout(() => reject(new Error('long songs can only start while the Spotify window is visible')), OPEN_MS);
			this.#audio.onloadedmetadata = resolve;
			this.#audio.onerror = () => reject(new Error(UNREADABLE));
			this.#audio.src = this.#url;
		}).finally(() => clearTimeout(timer));
	}

	follow(pos, playing) {
		if (Math.abs(this.#audio.currentTime * 1000 - pos) > STREAM_DRIFT_MS) this.#audio.currentTime = pos / 1000;
		if (playing && this.#audio.paused && !this.#audio.ended) this.#audio.play().catch(e => warn('stream did not start', e));
		if (!playing && !this.#audio.paused) this.#audio.pause();
	}

	stop() {
		this.#audio.onerror = null;
		this.#audio.pause();
		this.#audio.removeAttribute('src');
		this.#audio.load();
		this.#node.disconnect();
		URL.revokeObjectURL(this.#url);
	}
}

export class Streamer {
	#context = new AudioContext({ sampleRate: 48000 });
	#output = this.#context.createMediaStreamDestination();
	#song = null;
	#relayed = null;
	#request = 0;

	constructor() {
		this.#context.resume();
		this.track = this.#output.stream.getAudioTracks()[0];
		this.track.contentHint = 'music';
	}

	get loudness() {
		return this.#song?.loudness ?? null;
	}

	async load(file, duration) {
		this.unload();
		const request = this.#request;
		const song = duration > MAX_DECODED_MS ? new LongSong(this.#context, this.#output, file) : await this.#decode(file);
		if (request !== this.#request) return song.stop();
		this.#song = song;
		await song.open?.();
	}

	async #decode(file) {
		try {
			return new DecodedSong(this.#context, this.#output, await this.#context.decodeAudioData(await file.arrayBuffer()));
		} catch (e) {
			warn('could not decode', file.name, e);
			throw new Error(UNREADABLE);
		}
	}

	unload() {
		this.#request++;
		this.#song?.stop();
		this.#song = null;
	}

	follow(pos, playing) {
		this.#song?.follow(pos, playing);
	}

	relay(track) {
		this.#relayed?.disconnect();
		this.#relayed = track && this.#context.createMediaStreamSource(new MediaStream([track]));
		this.#relayed?.connect(this.#output);
	}

	close() {
		this.unload();
		this.relay(null);
		this.track.stop();
		this.#context.close();
	}
}
