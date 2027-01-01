import { warn } from './log.js';

const VOLUME_RANGE_DB = 50;

const chosen = item => ({ name: item?.uri ? 'play' : 'next' });

const COMMANDS = {
	play: () => ({ name: 'play' }),
	resume: () => ({ name: 'resume' }),
	pause: () => ({ name: 'pause' }),
	skipToNext: chosen,
	skipTo: chosen,
	skipToPrevious: () => ({ name: 'previous' }),
	seekTo: ms => ({ name: 'seek', pos: ms }),
	seekBy: ms => ({ name: 'seek', pos: Math.max(0, Spicetify.Player.getProgress() + ms) }),
};

let ourCommand = false;

function ours(run) {
	player.commandedAt = Date.now();
	ourCommand = true;
	try {
		return run();
	} finally {
		ourCommand = false;
	}
}

export const player = {
	commandedAt: -Infinity,
	now() {
		const data = Spicetify.Player.data;
		const item = data?.item;
		const meta = item?.metadata || {};
		return {
			uri: item?.uri || null,
			title: meta.title || item?.name || '',
			artist: meta.artist_name || item?.artists?.[0]?.name || '',
			album: meta.album_title || item?.album?.name || '',
			dur: Spicetify.Player.getDuration() || 0,
			pos: Spicetify.Player.getProgress() || 0,
			playing: Spicetify.Player.isPlaying(),
			next: data?.nextItems?.[0]?.uri || null,
			previous: data?.previousItems?.at(-1)?.uri || null,
		};
	},
	async localPath(uri) {
		try {
			return (await Spicetify.Platform.LocalFilesAPI._client.getLocalFilePath({ uri })).filePath || '';
		} catch (e) {
			warn('Spotify did not give a file path', e);
			return '';
		}
	},
	volume() {
		const level = Spicetify.Player.getMute?.() ? 0 : Math.min(1, Math.max(0, Spicetify.Player.getVolume()));
		return level && 10 ** (VOLUME_RANGE_DB * (level - 1) / 20);
	},
	play: async uri => ours(() => Spicetify.Player.playUri(uri)),
	resume: () => ours(() => Spicetify.Player.play()),
	pause: () => ours(() => Spicetify.Player.pause()),
	next: () => ours(() => Spicetify.Player.next()),
	previous: () => ours(() => Spicetify.Player.back()),
	seek: ms => ours(() => Spicetify.Player.seek(Math.max(0, Math.round(ms)))),
	async insert(uri) {
		if (!Spicetify.Player.data?.item) return player.play(uri);
		const origin = Spicetify.Player.origin;
		const first = (await origin.getQueue())?.queued?.[0];
		if (first) await ours(() => origin.insertIntoQueue([{ uri }], { before: { uri: first.uri, uid: first.uid } }));
		else await ours(() => origin.playAsNextInQueue([{ uri }]));
		await ours(() => origin.skipToNext());
	},
	intercept(handler) {
		const origin = Spicetify.Player.origin;
		const names = Object.keys(COMMANDS).filter(name => typeof origin[name] === 'function');
		const undo = names.map(name => {
			const real = origin[name], own = Object.hasOwn(origin, name);
			origin[name] = function (...args) {
				if (!ourCommand && !handler(COMMANDS[name](...args))) return Promise.resolve();
				player.commandedAt = Date.now();
				return real.apply(this, args);
			};
			return () => (own ? (origin[name] = real) : delete origin[name]);
		});
		return () => undo.forEach(run => run());
	},
	listen(run) {
		const events = ['songchange', 'onplaypause'];
		events.forEach(e => Spicetify.Player.addEventListener(e, run));
		return () => events.forEach(e => Spicetify.Player.removeEventListener(e, run));
	},
};
