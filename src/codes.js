const PREFIXES = { invite: 'LJ1-', offer: 'LJT1-', answer: 'LJR1-' };
const SECRET_BYTES = 16;
const MAX_PLAIN_BYTES = 64 * 1024;

function toBase64url(bytes) {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const fromBase64url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function pipe(bytes, transform, limit = Infinity) {
	const chunks = [];
	let size = 0;
	for await (const chunk of new Blob([bytes]).stream().pipeThrough(transform)) {
		size += chunk.length;
		if (size > limit) throw new Error('message too large');
		chunks.push(chunk);
	}
	return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

const deflate = obj => pipe(new TextEncoder().encode(JSON.stringify(obj)), new CompressionStream('deflate-raw'));
const inflate = async bytes => JSON.parse(new TextDecoder().decode(await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_PLAIN_BYTES)));

export const makeSecret = () => toBase64url(crypto.getRandomValues(new Uint8Array(SECRET_BYTES)));
export const inviteCode = secret => PREFIXES.invite + secret;

export function parseCode(text) {
	const code = text.replace(/\s+/g, '');
	for (const [kind, prefix] of Object.entries(PREFIXES)) {
		const body = code.slice(prefix.length);
		if (!code.startsWith(prefix) || !/^[\w-]+$/.test(body)) continue;
		if (kind !== 'invite') return { kind, data: body };
		return body.length === Math.ceil(SECRET_BYTES * 4 / 3) ? { kind, secret: body } : null;
	}
	return null;
}

export const packCode = async (kind, obj) => PREFIXES[kind] + toBase64url(await deflate(obj));

export async function openCode(kind, text, wrongKind) {
	const code = parseCode(text);
	if (code?.kind !== kind) throw new Error(wrongKind);
	try {
		return await inflate(fromBase64url(code.data));
	} catch {
		throw new Error('The code is cut off or damaged. Copy the whole code again.');
	}
}

export async function deriveRoom(secret) {
	const digest = async label => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`localjam:${label}:${secret}`)));
	const address = 'lj' + [...(await digest('address')).subarray(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
	const key = await crypto.subtle.importKey('raw', await digest('key'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
	return { address, key };
}

function proofText(role, offer, answer) {
	const prints = [offer, answer].map(sdp => [...sdp.matchAll(/^a=fingerprint:(.+?)\r?$/gim)].map(m => m[1].toLowerCase()).join());
	if (!prints.every(Boolean)) throw new Error('missing fingerprint');
	return new TextEncoder().encode(JSON.stringify([role, ...prints]));
}

export const prove = async (key, role, offer, answer) =>
	toBase64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, proofText(role, offer, answer))));

export async function proven(key, role, offer, answer, proof) {
	try {
		return await crypto.subtle.verify('HMAC', key, fromBase64url(proof), proofText(role, offer, answer));
	} catch {
		return false;
	}
}
