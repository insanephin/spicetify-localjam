import { isLocal } from './follow.js';
import { helper } from './helper.js';
import { player } from './player.js';
import { Streamer } from './streamer.js';
import { readTags } from './tags.js';

const ART_SIDE = 300;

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

export class LocalSound {
	#streamer = new Streamer();
	#library;
	#onChange;
	#onArt;
	#song;

	constructor(library, { onChange, onArt }) {
		this.#library = library;
		this.#onChange = onChange;
		this.#onArt = onArt;
		this.clear();
	}

	get track() {
		return this.#streamer.track;
	}

	get loudness() {
		return this.#streamer.loudness;
	}

	clear() {
		this.#set(null, false);
	}

	close() {
		this.clear();
		this.#streamer.close();
	}

	relay(track) {
		this.#streamer.relay(track);
	}

	follow({ uri, pos, playing }) {
		if (this.ready && this.uri === uri) this.#streamer.follow(pos, playing);
	}

	async change(now) {
		const local = isLocal(now.uri);
		const song = this.#set(now.uri, local);
		const current = () => this.#song === song;
		this.#onChange();
		if (!local) return;
		try {
			const path = await player.localPath(now.uri);
			const file = await helper.file(path) || await this.#library.find({ ...now, path });
			if (!current()) return;
			if (!file) return this.#fail(now, ...this.#whyMissing(path));
			await this.#streamer.load(file, now.dur);
			if (!current()) return;
			this.ready = true;
			this.#onChange();
			const image = await coverOf(file).catch(() => null);
			if (!image || !current()) return;
			this.art = { uri: now.uri, image };
			this.#onArt(this.art);
		} catch (e) {
			if (current()) this.#fail(now, e.message);
		}
	}

	#fail({ title }, reason, place = '') {
		this.stream = false;
		this.missing = { title, reason, place };
		this.#onChange();
	}

	#set(uri, stream) {
		this.#streamer.unload();
		Object.assign(this, { uri, stream, ready: false, art: null, missing: null });
		return this.#song = {};
	}

	#whyMissing(path) {
		const place = path && ` (file location: ${path})`;
		if (helper.ready) return ["the file can't be opened", place];
		if (this.#library.size) return ["it isn't in the folder you chose", place];
		return [helper.installed ? "the helper program isn't running" : 'no music folder is chosen'];
	}
}
