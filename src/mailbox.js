import { warn } from './log.js';

const REOPEN_MS = 5000;
const HEARTBEAT_MS = 5000;

const MAILBOX_URL = 'wss://0.peerjs.com';

export function openMailbox(address, { onOpen, onClosed, onDescription }) {
	const url = `${MAILBOX_URL}/peerjs?${new URLSearchParams({ key: 'peerjs', id: address, token: crypto.randomUUID(), version: '1.5.4' })}`;
	let socket, timer, beat, closed = false;
	const open = () => {
		const mine = socket = new WebSocket(url);
		mine.addEventListener('message', ({ data }) => {
			try {
				const { type, src, payload } = JSON.parse(data);
				if (type === 'OPEN') {
					clearInterval(beat);
					beat = setInterval(() => mine.readyState === WebSocket.OPEN && mine.send('{"type":"HEARTBEAT"}'), HEARTBEAT_MS);
					onOpen?.();
				} else if ((type === 'OFFER' || type === 'ANSWER') && typeof payload?.sdp?.sdp === 'string' && typeof payload.connectionId === 'string') {
					onDescription({ type: type.toLowerCase(), sdp: payload.sdp.sdp, id: payload.connectionId, from: src });
				}
			} catch (e) {
				warn('unreadable mail', e);
			}
		});
		mine.addEventListener('close', () => {
			clearInterval(beat);
			if (closed) return;
			onClosed?.();
			timer = setTimeout(open, REOPEN_MS);
		});
	};
	open();
	return {
		post({ type, sdp, id, to }) {
			if (socket.readyState !== WebSocket.OPEN) throw new Error('mailbox is not connected');
			const payload = { sdp: { type, sdp }, type: 'data', connectionId: id, browser: 'chrome' };
			if (type === 'offer') Object.assign(payload, { label: id, reliable: true, serialization: 'json' });
			socket.send(JSON.stringify({ type: type.toUpperCase(), dst: to, payload }));
		},
		close() {
			closed = true;
			clearTimeout(timer);
			clearInterval(beat);
			socket.close();
		},
	};
}
