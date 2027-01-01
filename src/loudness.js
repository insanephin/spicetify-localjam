import { warn } from './log.js';

const LEVEL_LUFS = [-19, -14, -11];
const NORMAL_LEVEL = 1;
const ASSUMED_LUFS = -10;
const SILENCE_LUFS = -70;
const BLOCK_SECONDS = 0.4;
const WARM_UP_SECONDS = 0.05;
const MAX_BLOCKS = 300;

const SHELF = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
const HIGH_PASS = [1, -2, 1, -1.99004745483398, 0.99007225036621];

const toLufs = power => 10 * Math.log10(power) - 0.691;
const toPower = lufs => 10 ** ((lufs + 0.691) / 10);

function blockPower(data, start, end, warmUp) {
	const [b0, b1, b2, a1, a2] = SHELF, [c0, c1, c2, d1, d2] = HIGH_PASS;
	let s1 = 0, s2 = 0, h1 = 0, h2 = 0, sum = 0;
	for (let i = Math.max(0, start - warmUp); i < end; i++) {
		const x = data[i];
		const y = b0 * x + s1;
		s1 = b1 * x - a1 * y + s2;
		s2 = b2 * x - a2 * y;
		const z = c0 * y + h1;
		h1 = c1 * y - d1 * z + h2;
		h2 = c2 * y - d2 * z;
		if (i >= start) sum += z * z;
	}
	return sum / (end - start);
}

export function measureLoudness(buffer) {
	const size = Math.round(BLOCK_SECONDS * buffer.sampleRate), warmUp = Math.round(WARM_UP_SECONDS * buffer.sampleRate);
	const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
	const total = Math.floor(buffer.length / size), count = Math.min(total, MAX_BLOCKS);
	const powers = Array.from({ length: count }, (_, i) => {
		const start = Math.floor(i * total / count) * size;
		const sum = channels.reduce((power, data) => power + blockPower(data, start, start + size, warmUp), 0);
		return sum * 2 / channels.length;
	});
	const meanAbove = gate => {
		const loud = powers.filter(power => power > gate);
		return loud.reduce((sum, power) => sum + power, 0) / loud.length;
	};
	const silence = toPower(SILENCE_LUFS), mean = meanAbove(silence);
	return mean ? toLufs(meanAbove(Math.max(silence, mean / 10))) : null;
}

export function followNormalization() {
	const quality = Spicetify.Platform.SettingsAPI?.quality;
	let on = true, target = LEVEL_LUFS[NORMAL_LEVEL];
	const follow = (setting, use) => {
		if (!setting?.getValue) return () => {};
		setting.getValue().then(use).catch(e => warn('could not read the volume settings', e));
		return setting.subValue(use);
	};
	const undo = [
		follow(quality?.normalizeVolume, value => (on = value !== false)),
		follow(quality?.volumeLevel, value => (target = LEVEL_LUFS[value] ?? LEVEL_LUFS[NORMAL_LEVEL])),
	];
	return {
		gain: loudness => (on ? Math.min(1, 10 ** ((target - (loudness ?? ASSUMED_LUFS)) / 20)) : 1),
		stop: () => undo.forEach(run => run()),
	};
}
