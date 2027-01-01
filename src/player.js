import { warn } from './log.js';

export const player = {
	now() {
		const item = Spicetify.Player.data?.item;
		const meta = item?.metadata || {};
		return {
			uri: item?.uri || null,
			title: meta.title || item?.name || '',
			artist: meta.artist_name || item?.artists?.[0]?.name || '',
			album: meta.album_title || item?.album?.name || '',
			dur: Spicetify.Player.getDuration() || 0,
			pos: Spicetify.Player.getProgress() || 0,
			playing: Spicetify.Player.isPlaying(),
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
	volume: () => (Spicetify.Player.getMute?.() ? 0 : Spicetify.Player.getVolume()),
	play: uri => Spicetify.Player.playUri(uri),
	resume: () => Spicetify.Player.play(),
	pause: () => Spicetify.Player.pause(),
	seek: ms => Spicetify.Player.seek(Math.max(0, Math.round(ms))),
	listen(run) {
		const events = ['songchange', 'onplaypause'];
		events.forEach(e => Spicetify.Player.addEventListener(e, run));
		return () => events.forEach(e => Spicetify.Player.removeEventListener(e, run));
	},
};
