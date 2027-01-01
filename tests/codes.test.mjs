import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveRoom, inviteCode, makeSecret, openCode, packCode, parseCode, prove, proven } from '../src/codes.js';
import { addAddress, isIpv4, tuneSdp } from '../src/link.js';

test('invite codes survive spaces and line breaks', () => {
	const secret = makeSecret();
	const code = inviteCode(secret);
	assert.deepEqual(parseCode(`  ${code.slice(0, 9)}\n${code.slice(9)} `), { kind: 'invite', secret });
});

test('wrong or shortened codes are refused', async () => {
	for (const text of ['', 'hello', 'LJ1-', inviteCode(makeSecret()).slice(0, -1), 'LJ1-한글', `LJ1-${'!'.repeat(22)}`]) assert.equal(parseCode(text), null);
	const code = await packCode('offer', { sdp: 'v=0 '.repeat(50) });
	await assert.rejects(openCode('offer', code.slice(0, -8), 'wrong'), /cut off/);
	await assert.rejects(openCode('answer', code, 'wrong'), /wrong/);
});

test('request and reply codes round trip', async () => {
	assert.deepEqual(await openCode('answer', await packCode('answer', { id: 'x', name: '친구' }), 'wrong'), { id: 'x', name: '친구' });
});

test('only holders of the same invite can prove an untouched connection', async () => {
	const secret = makeSecret();
	const [a, b, other] = [await deriveRoom(secret), await deriveRoom(secret), await deriveRoom(makeSecret())];
	assert.equal(a.address, b.address);
	assert.notEqual(a.address, other.address);
	assert.ok(!a.address.includes(secret));
	const sdp = print => `v=0\r\na=fingerprint:sha-256 ${print}\r\n`;
	const proof = await prove(a.key, 'guest', sdp('AA'), sdp('BB'));
	assert.ok(await proven(b.key, 'guest', sdp('AA'), sdp('BB'), proof));
	assert.ok(!await proven(other.key, 'guest', sdp('AA'), sdp('BB'), proof));
	assert.ok(!await proven(b.key, 'host', sdp('AA'), sdp('BB'), proof));
	assert.ok(!await proven(b.key, 'guest', sdp('AA'), sdp('CC'), proof));
	for (const bad of [undefined, null, '', '***', 5]) assert.ok(!await proven(b.key, 'guest', sdp('AA'), sdp('BB'), bad));
});

test('offers the typed address next to each local UDP candidate', () => {
	const line = 'a=candidate:12 1 udp 2113937151 abc-def.local 50123 typ host generation 0';
	const tcp = 'a=candidate:13 1 tcp 1518280447 abc-def.local 9 typ host tcptype active';
	const out = addAddress(`v=0\r\n${line}\r\n${tcp}\r\n`, '100.64.0.5');
	assert.equal(out, `v=0\r\n${line}\r\na=candidate:129 1 udp 2113937151 100.64.0.5 50123 typ host\r\n${tcp}\r\n`);
	assert.ok(isIpv4('100.64.0.5'));
	for (const bad of ['', '100.64.0', '300.1.1.1', 'host.ts.net', '1.2.3.4\r\na=x']) assert.ok(!isIpv4(bad));
});

test('asks for stereo music quality', () => {
	const out = tuneSdp('a=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\na=mid:0\r\n');
	assert.match(out, /a=fmtp:111 .*stereo=1.*maxaveragebitrate=256000.*\r\na=mid:0\r\n$/);
});
