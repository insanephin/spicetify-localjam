import { warn } from './log.js';

const OUTPUT_EVENTS = ['selectedDeviceChanged', 'deviceListChanged'];
const LABEL_SUFFIX = / \((?:[\da-f]{4}:[\da-f]{4}|Bluetooth)\)$/i;
const ASK_MICROPHONE = "Allow the microphone so friends' local songs can play on the output you chose in Spotify. Nothing is recorded.";
const WRONG_OUTPUT = "Couldn't use the output you chose in Spotify. Friends' local songs will play on the Windows default output.";

async function unlockOutputs() {
	const { state } = await navigator.permissions.query({ name: 'microphone' });
	if (state === 'granted') return;
	if (state === 'prompt') Spicetify.showNotification(ASK_MICROPHONE);
	const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
	stream.getTracks().forEach(t => t.stop());
}

async function findOutput(name) {
	const outputs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput');
	const found = name && (outputs.find(d => d.label === name) ?? outputs.find(d => d.label.replace(LABEL_SUFFIX, '') === name));
	if (!found) throw new Error(`no output named ${name}`);
	return found.deviceId;
}

export function followOutput(audio) {
	const api = Spicetify.Platform.ExclusiveModeAPI;
	if (!api?.selectedAudioDevice) return () => {};
	let turn = 0, unlocked = null, failed = null;
	const apply = async () => {
		const mine = ++turn, current = () => mine === turn;
		const id = api.selectedAudioDevice();
		try {
			if (id) await (unlocked ??= unlockOutputs());
			if (!current()) return;
			const sink = id ? await findOutput(api.audioDevices().find(d => d.id === id)?.description) : '';
			if (!current()) return;
			await audio.setSinkId(sink);
			if (current()) failed = null;
		} catch (e) {
			if (!current()) return;
			warn('could not use the chosen output', e);
			if (failed !== id) Spicetify.showNotification(WRONG_OUTPUT, true);
			failed = id;
			audio.setSinkId('').catch(error => warn(error));
		}
	};
	const events = api.getEvents();
	const undo = OUTPUT_EVENTS.map(name => events.addListener(name, apply));
	navigator.mediaDevices.addEventListener('devicechange', apply);
	apply();
	return () => {
		turn++;
		undo.forEach(run => run());
		navigator.mediaDevices.removeEventListener('devicechange', apply);
	};
}
