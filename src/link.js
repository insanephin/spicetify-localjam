import { warn } from './log.js';

const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const MAX_BITRATE = 256_000;
export const BUFFER_MS = 300;
const GATHER_MS = 2500;
const OPUS = 'stereo=1;sprop-stereo=1;maxaveragebitrate=256000;useinbandfec=1';

export const isIpv4 = text => /^(\d{1,3}\.){3}\d{1,3}$/.test(text) && text.split('.').every(n => Number(n) < 256);

export const newPeer = ({ direct }) => new RTCPeerConnection({ iceServers: direct ? [] : STUN, bundlePolicy: 'max-bundle' });

export function tuneSdp(sdp) {
	const id = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp)?.[1];
	return id ? sdp.replace(new RegExp(`a=fmtp:${id} .*`), `a=fmtp:${id} minptime=10;${OPUS}`) : sdp;
}

export function addAddress(sdp, address) {
	return sdp.replace(/^a=candidate:(\S+) (\d) udp (\d+) \S+ (\d+) typ host.*$/gim,
		(line, id, part, priority, port) => `${line}\r\na=candidate:${id}9 ${part} udp ${priority} ${address} ${port} typ host`);
}

export function opusOnly(transceiver) {
	const codecs = RTCRtpReceiver.getCapabilities('audio').codecs.filter(c => c.mimeType === 'audio/opus');
	transceiver.setCodecPreferences(codecs);
}

export function playStream(audio, track) {
	audio.srcObject = new MediaStream([track]);
	audio.play().catch(e => warn('stream did not start', e));
}

export function send(channel, message) {
	if (channel?.readyState === 'open') channel.send(JSON.stringify(message));
}

export async function sendSound(sender, track) {
	await sender.replaceTrack(track);
	if (!track) return;
	const parameters = sender.getParameters();
	parameters.encodings.forEach(e => (e.maxBitrate = MAX_BITRATE));
	await sender.setParameters(parameters);
}

export async function describe(pc) {
	const description = pc.signalingState === 'have-remote-offer' ? await pc.createAnswer() : await pc.createOffer();
	await pc.setLocalDescription({ type: description.type, sdp: tuneSdp(description.sdp) });
	if (pc.iceGatheringState !== 'complete') {
		await new Promise(resolve => {
			const timer = setTimeout(resolve, GATHER_MS);
			pc.addEventListener('icegatheringstatechange', () => {
				if (pc.iceGatheringState === 'complete') (clearTimeout(timer), resolve());
			});
		});
	}
	return pc.localDescription.sdp;
}
