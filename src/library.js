import { warn } from './log.js';
import { readTags } from './tags.js';

const AUDIO_FILE = /\.(mp3|m4a|mp4|m4b|aac|flac|wav|ogg|oga|opus)$/i;
const TAG_READERS = 8;
const QUICK_REFUSAL_MS = 400;

const normal = s => (s || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
const pathOf = file => (file.localjamPath || file.webkitRelativePath || file.name).replace(/\\/g, '/').normalize('NFC').toLowerCase();
const stem = file => normal(file.name.replace(/\.[^.]+$/, ''));

function decodePart(text) {
	const spaced = text.replace(/\+/g, ' ');
	try {
		return decodeURIComponent(spaced);
	} catch {
		return spaced;
	}
}

function localParts(uri) {
	const [artist = '', album = '', title = ''] = uri.split(':').slice(2).map(decodePart);
	return { artist, album, title };
}

export class Library {
	#files = [];
	#tagged = null;

	get size() {
		return this.#files.length;
	}

	setFiles(files) {
		this.#files = files.filter(f => AUDIO_FILE.test(f.name));
		this.#tagged = null;
	}

	async find(track) {
		const byPath = this.#findByPath(track.path);
		if (byPath) return byPath;
		const fromUri = localParts(track.uri);
		const [titles, artists, albums] = ['title', 'artist', 'album'].map(name => [track[name], fromUri[name]].map(normal).filter(Boolean));

		this.#tagged ??= this.#readAll();
		const overlap = (have, want) => have.some(v => want.includes(v));
		const sameTitle = (await this.#tagged).filter(e => overlap(e.titles, titles));
		const sameArtist = sameTitle.filter(e => overlap(e.artists, artists));
		const match = sameArtist.find(e => overlap(e.albums, albums)) || sameArtist[0]
			|| (!artists.length && sameTitle.length === 1 ? sameTitle[0] : null);
		if (match) return match.file;

		const names = new Set([...titles, ...artists.flatMap(a => titles.map(t => `${a} - ${t}`))]);
		const named = this.#files.filter(f => names.has(stem(f)));
		return named.length === 1 ? named[0] : null;
	}

	#findByPath(path) {
		if (!path) return null;
		const wanted = path.replace(/\\/g, '/').normalize('NFC').toLowerCase().split('/');
		let best = null, bestDepth = 0, tied = false;
		for (const file of this.#files) {
			const have = pathOf(file).split('/');
			let depth = 0;
			while (depth < have.length && depth < wanted.length && have.at(-1 - depth) === wanted.at(-1 - depth)) depth++;
			if (depth > bestDepth) [best, bestDepth, tied] = [file, depth, false];
			else if (depth && depth === bestDepth) tied = true;
		}
		return tied ? null : best;
	}

	async #readAll() {
		const entries = [];
		const queue = [...this.#files];
		await Promise.all(Array.from({ length: TAG_READERS }, async () => {
			for (let file; (file = queue.pop());) {
				const tags = await readTags(file);
				entries.push({ file, titles: tags.titles.map(normal), artists: tags.artists.map(normal), albums: tags.albums.map(normal) });
			}
		}));
		return entries;
	}
}

async function filesIn(directory, path = directory.name) {
	const files = [];
	for await (const entry of directory.values()) {
		const here = `${path}/${entry.name}`;
		if (entry.kind === 'directory') files.push(...await filesIn(entry, here));
		else if (AUDIO_FILE.test(entry.name)) {
			const file = await entry.getFile();
			file.localjamPath = here;
			files.push(file);
		}
	}
	return files;
}

function folderStore(mode, run) {
	return new Promise((resolve, reject) => {
		const open = indexedDB.open('localjam', 1);
		open.onupgradeneeded = () => open.result.createObjectStore('folder');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const tx = open.result.transaction('folder', mode);
			const request = run(tx.objectStore('folder'));
			tx.oncomplete = () => (open.result.close(), resolve(request.result));
			tx.onabort = () => (open.result.close(), reject(tx.error));
		};
	});
}

function pickWithInput() {
	return new Promise(resolve => {
		const input = document.createElement('input');
		input.type = 'file';
		input.multiple = true;
		input.webkitdirectory = true;
		input.style.display = 'none';
		const done = files => (input.remove(), resolve(files));
		input.addEventListener('change', () => done([...input.files]));
		input.addEventListener('cancel', () => done(null));
		document.body.append(input);
		input.click();
	});
}

export async function pickFolder() {
	if (window.showDirectoryPicker) {
		const asked = performance.now();
		try {
			const directory = await window.showDirectoryPicker({ id: 'localjam', startIn: 'music' });
			await folderStore('readwrite', s => s.put(directory, 'last')).catch(e => warn('folder not remembered', e));
			return await filesIn(directory);
		} catch (e) {
			if (e.name === 'AbortError' && performance.now() - asked > QUICK_REFUSAL_MS) return null;
			warn('folder picker unavailable, using file input', e);
		}
	}
	return pickWithInput();
}

export async function reopenFolder() {
	try {
		const directory = await folderStore('readonly', s => s.get('last'));
		if (!directory || await directory.requestPermission({ mode: 'read' }) !== 'granted') return null;
		return await filesIn(directory);
	} catch (e) {
		warn('last folder unavailable', e);
		return null;
	}
}
