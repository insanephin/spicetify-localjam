import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { followOutput } from '../src/output.js';

const CABLE = 'Voicemeeter VAIO3 Input(VB-Audio Voicemeeter VAIO)';
const HEADSET = 'Headset(Arctis)';
const settle = () => new Promise(r => setTimeout(r, 5));

let spotify, browser, audio, stop;

beforeEach(() => {
	const listeners = new Map();
	spotify = {
		selected: 'cable',
		list: [{ id: 'cable', description: CABLE }, { id: 'headset', description: HEADSET }],
		listeners,
		notes: [],
		select(id) { this.selected = id; listeners.get('selectedDeviceChanged')?.(); },
	};
	globalThis.Spicetify = {
		showNotification: text => spotify.notes.push(text),
		Platform: {
			ExclusiveModeAPI: {
				selectedAudioDevice: () => spotify.selected,
				audioDevices: () => spotify.list,
				getEvents: () => ({ addListener: (name, run) => (listeners.set(name, run), () => listeners.delete(name)) }),
			},
		},
	};
	browser = Object.assign(new EventTarget(), {
		state: 'prompt', asked: 0, stopped: 0, answer: async () => {},
		devices: [
			{ kind: 'audioinput', deviceId: 'mic', label: CABLE },
			{ kind: 'audiooutput', deviceId: 'default', label: `Default - ${CABLE}` },
			{ kind: 'audiooutput', deviceId: 'hash-cable', label: CABLE },
			{ kind: 'audiooutput', deviceId: 'hash-headset', label: `${HEADSET} (1038:227a)` },
		],
		async enumerateDevices() { return this.state === 'granted' ? this.devices : [{ kind: 'audiooutput', deviceId: '', label: '' }]; },
		async getUserMedia() {
			this.asked++;
			await this.answer();
			this.state = 'granted';
			return { getTracks: () => [{ stop: () => this.stopped++ }] };
		},
	});
	Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: browser, permissions: { query: async () => ({ state: browser.state }) } } });
	audio = { sinkId: '', async setSinkId(id) { this.sinkId = id; } };
});

afterEach(() => {
	stop?.();
	stop = null;
});

test('plays on the output chosen in Spotify and follows changes', async () => {
	stop = followOutput(audio);
	await settle();
	assert.equal(audio.sinkId, 'hash-cable');
	spotify.select('headset');
	await settle();
	assert.equal(audio.sinkId, 'hash-headset');
	spotify.select(undefined);
	await settle();
	assert.equal(audio.sinkId, '');
	assert.equal(browser.asked, 1);
	assert.equal(browser.stopped, 1, 'the microphone stayed open');
});

test('never asks for the microphone when Spotify uses the system default', async () => {
	spotify.selected = undefined;
	stop = followOutput(audio);
	await settle();
	assert.equal(browser.asked, 0);
	assert.deepEqual(spotify.notes, []);
});

test('never opens the microphone when it is already allowed', async () => {
	browser.state = 'granted';
	stop = followOutput(audio);
	await settle();
	assert.equal(audio.sinkId, 'hash-cable');
	assert.equal(browser.asked, 0);
	assert.deepEqual(spotify.notes, []);
});

test('asks once, and the last choice wins', async () => {
	let allow;
	browser.answer = () => new Promise(r => (allow = r));
	stop = followOutput(audio);
	await settle();
	spotify.select('headset');
	browser.dispatchEvent(new Event('devicechange'));
	await settle();
	assert.equal(browser.asked, 1);
	allow();
	await settle();
	assert.equal(audio.sinkId, 'hash-headset');
});

test('stays on the system default and says so once when it is refused', async () => {
	browser.answer = async () => { throw new DOMException('no', 'NotAllowedError'); };
	stop = followOutput(audio);
	await settle();
	browser.dispatchEvent(new Event('devicechange'));
	await settle();
	assert.equal(audio.sinkId, '');
	assert.equal(browser.asked, 1);
	assert.equal(spotify.notes.filter(n => n.includes("Couldn't")).length, 1);
});

test('picks the output up when it appears later', async () => {
	browser.state = 'granted';
	const all = browser.devices;
	browser.devices = all.slice(0, 2);
	stop = followOutput(audio);
	await settle();
	assert.equal(audio.sinkId, '');
	browser.devices = all;
	browser.dispatchEvent(new Event('devicechange'));
	await settle();
	assert.equal(audio.sinkId, 'hash-cable');
});

test('stops following', async () => {
	followOutput(audio)();
	await settle();
	assert.equal(audio.sinkId, '');
	assert.equal(spotify.listeners.size, 0);
});

test('does nothing in a Spotify without an output setting', () => {
	delete Spicetify.Platform.ExclusiveModeAPI;
	followOutput(audio)();
});
