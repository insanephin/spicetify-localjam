import { parseCode } from './codes.js';
import { helper } from './helper.js';
import { pickFolder, reopenFolder } from './library.js';
import { isIpv4 } from './link.js';
import { warn } from './log.js';

const ICON = '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 1a7 7 0 0 0-7 7v4a2 2 0 0 0 2 2h1V8H2.5a5.5 5.5 0 0 1 11 0H12v6h1a2 2 0 0 0 2-2V8a7 7 0 0 0-7-7z"/></svg>';
const ADDRESS_KEY = 'localjam:address';
const CSS = `
.localjam { display: grid; gap: 20px; color: var(--spice-text); line-height: 1.5; }
.localjam section { display: grid; gap: 10px; }
.localjam h3 { font-size: 1rem; font-weight: 700; margin: 0; }
.localjam p { margin: 0; }
.localjam label { display: grid; gap: 4px; font-size: .875rem; }
.localjam input, .localjam textarea { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid var(--spice-button-disabled); border-radius: 6px; background: var(--spice-main); color: var(--spice-text); font: inherit; }
.localjam textarea { min-height: 72px; resize: vertical; font-family: monospace; font-size: .75rem; word-break: break-all; }
.localjam button { padding: 8px 18px; border: 1px solid var(--spice-subtext); border-radius: 999px; background: transparent; color: var(--spice-text); font: inherit; font-weight: 700; cursor: pointer; }
.localjam button.main { border-color: transparent; background: var(--spice-button); color: var(--spice-main); }
.localjam button:disabled { opacity: .5; cursor: default; }
.localjam :focus-visible { outline: 2px solid var(--spice-text); outline-offset: 2px; }
.localjam summary { cursor: pointer; font-weight: 700; }
.localjam details[open] summary { margin-block-end: 10px; }
.localjam .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.localjam .quiet { color: var(--spice-subtext); font-size: .875rem; }
.localjam .alert { color: var(--spice-notification-error, #f15e6c); }
.localjam .alert:empty { display: none; }
.localjam-card { position: fixed; inset-inline-end: 16px; inset-block-end: 104px; z-index: 100; display: flex; gap: 12px; align-items: center; max-width: 320px; padding: 10px 14px 10px 10px; border-radius: 8px; background: var(--spice-card); color: var(--spice-text); box-shadow: 0 8px 24px rgb(0 0 0 / .5); font-size: .875rem; }
.localjam-card[hidden], .localjam-card img[hidden] { display: none; }
.localjam-card img { width: 56px; height: 56px; border-radius: 4px; object-fit: cover; }
.localjam-card div { min-width: 0; }
.localjam-card span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.localjam-card .title { font-weight: 700; }
.localjam-card .quiet { color: var(--spice-subtext); }
`;

function el(tag, props = {}, ...children) {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
}

const clock = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

export function createUi(app) {
	document.head.append(el('style', { textContent: CSS }));
	const body = el('div', { className: 'localjam' });
	const cover = el('img', { alt: '', hidden: true });
	const cardTitle = el('span', { className: 'title' });
	const cardArtist = el('span');
	const cardTime = el('span', { className: 'quiet' });
	const card = el('div', { className: 'localjam-card', hidden: true }, cover, el('div', {}, cardTitle, cardArtist, cardTime));
	document.body.append(card);

	let view = null;
	let live = [];
	let lastStatus = null;
	let lastMissing = null;
	const alert = el('p', { className: 'alert', role: 'alert' });

	const liveText = (read, props = {}) => {
		const node = el('p', props);
		live.push(() => {
			const value = read();
			if (node.textContent !== value) node.textContent = value;
		});
		return node;
	};

	function button(label, run, main = false) {
		const node = el('button', { type: 'button', textContent: label, className: main ? 'main' : '' });
		node.addEventListener('click', async () => {
			alert.textContent = '';
			node.disabled = true;
			try {
				await run();
			} catch (e) {
				warn(e);
				alert.textContent = e.message;
			} finally {
				node.disabled = false;
			}
		});
		return node;
	}

	const field = (label, input) => el('label', {}, label, input);

	function codeBox(label, read) {
		const box = el('textarea', { readOnly: true, spellcheck: false });
		box.addEventListener('focus', () => box.select());
		live.push(() => {
			if (box.value !== read()) box.value = read();
		});
		const copy = button('Copy', async () => {
			if (Spicetify.Platform.ClipboardAPI?.copy) await Spicetify.Platform.ClipboardAPI.copy(box.value);
			else await navigator.clipboard.writeText(box.value);
			Spicetify.showNotification('Code copied.');
		});
		return [field(label, box), el('div', { className: 'row' }, copy)];
	}

	function folder() {
		const use = files => {
			if (!files) return;
			app.library.setFiles(files);
			if (!app.library.size) throw new Error('There are no playable music files in this folder.');
			app.host?.reloadTrack();
			update();
		};
		const picker = [
			liveText(() => (app.library.size ? `Music files found: ${app.library.size.toLocaleString('en')}` : 'Choose your music folder to share local songs.'), { className: 'quiet' }),
			el('div', { className: 'row' },
				button('Choose folder', async () => use(await pickFolder())),
				button('Use last folder', async () => {
					const files = await reopenFolder();
					if (!files) throw new Error("Couldn't open the last folder. Choose the folder again.");
					use(files);
				})),
		];
		if (!helper.installed) return el('section', {}, el('h3', { textContent: 'Music folder' }), ...picker);
		return el('section', {},
			el('h3', { textContent: 'Local files' }),
			liveText(() => (helper.ready ? 'Local files you added to Spotify are used automatically.' : "The helper program isn't running. Sign in to Windows again or reinstall LocalJam."), { className: 'quiet', role: 'status' }),
			el('details', {}, el('summary', { textContent: 'Choose a folder yourself' }), ...picker));
	}

	function homeView() {
		const code = el('input', { type: 'text', autocomplete: 'off', spellcheck: false, placeholder: 'LJ1-…' });
		return [
			folder(),
			el('section', {}, el('h3', { textContent: 'Host a Jam' }), el('div', { className: 'row' }, button('Start Jam', () => app.startHost(), true))),
			el('section', {},
				el('h3', { textContent: 'Join a Jam' }),
				field('Invite code', code),
				el('div', { className: 'row' }, button('Join', async () => {
					const parsed = parseCode(code.value);
					if (parsed?.kind !== 'invite') throw new Error('This invite code is not valid. Paste the whole code, starting with LJ1-.');
					await (await app.newGuest()).join(parsed.secret);
				}, true)),
				el('details', {},
					el('summary', { textContent: 'Join with Tailscale' }),
					el('p', { className: 'quiet', textContent: 'Connect without public servers by exchanging one code each with the host.' }),
					el('div', { className: 'row' }, button('Create request code', async () => (await app.newGuest()).prepareRequest())))),
		];
	}

	function hostView() {
		const address = el('input', { type: 'text', autocomplete: 'off', placeholder: '100.x.y.z', value: localStorage.getItem(ADDRESS_KEY) || '' });
		const request = el('textarea', { spellcheck: false, placeholder: 'LJT1-…' });
		let reply = '';
		return [
			el('section', {},
				el('h3', { textContent: 'Your Jam is open' }),
				...codeBox('Invite code (share only with people you want to listen with)', () => app.host.invite),
				liveText(() => (app.host.online ? 'Waiting for friends.' : "Connecting to the invite server. If this doesn't change, invite with Tailscale instead."), { className: 'quiet', role: 'status' })),
			el('section', {},
				el('h3', { textContent: 'Listening with you' }),
				liveText(() => app.host.guests.join(', ') || 'No one yet.'),
				liveText(() => (app.host.missing ? `Can't send '${app.host.missing.title}': ${app.host.missing.reason}. Only friends who have the same file can hear it.` : ''), { className: 'alert', role: 'status' })),
			folder(),
			el('details', {},
				el('summary', { textContent: 'Invite with Tailscale' }),
				el('section', {},
					field('Your Tailscale address', address),
					field('Request code from your friend', request),
					el('div', { className: 'row' }, button('Create reply code', async () => {
						const ip = address.value.trim();
						if (!isIpv4(ip)) throw new Error('Enter the address shown in the Tailscale app. It starts with 100.');
						localStorage.setItem(ADDRESS_KEY, ip);
						reply = await app.host.answerRequest(request.value, ip);
						request.value = '';
						update();
					})),
					...codeBox('Reply code to send to your friend', () => reply))),
			el('div', { className: 'row' }, button('End Jam', () => app.stopHost())),
		];
	}

	function waitingView() {
		const reply = el('textarea', { spellcheck: false, placeholder: 'LJR1-…' });
		return [
			el('section', {},
				el('h3', { textContent: 'Join with Tailscale' }),
				...codeBox('1. Send this request code to the host', () => app.guest.request || 'Creating…'),
				field('2. Paste the reply code from the host', reply),
				el('div', { className: 'row' }, button('Connect', () => app.guest.acceptReply(reply.value), true), button('Cancel', () => app.leave()))),
		];
	}

	function guestView() {
		return [
			el('section', {},
				liveText(() => ({ connecting: 'Connecting to the host…', connected: `You're listening to ${app.guest.hostName}'s Jam.`, ended: app.guest.error || 'The Jam has ended.' })[app.guest.status], { role: 'status' }),
				liveText(() => (app.guest.status === 'connected' && app.guest.state?.title ? `${app.guest.state.title} · ${app.guest.state.artist}` : '')),
				liveText(() => (app.guest.gaveUp ? "Your Spotify can't play this song. You'll be back in sync from the next song." : ''), { className: 'alert' })),
			el('div', { className: 'row' }, button('Leave', () => app.leave())),
		];
	}

	function render() {
		const next = app.host ? 'host' : !app.guest ? 'home' : app.guest.status === 'waiting' ? 'waiting' : 'guest';
		if (next !== view) {
			view = next;
			live = [];
			alert.textContent = '';
			body.replaceChildren(alert, ...{ home: homeView, host: hostView, waiting: waitingView, guest: guestView }[next]());
		}
		live.forEach(run => run());
	}

	function notify() {
		const status = app.guest?.status ?? null;
		if (status !== lastStatus) {
			if (status === 'connected') Spicetify.showNotification('You joined the Jam.');
			if (status === 'ended' && app.guest.error) Spicetify.showNotification(app.guest.error, true);
			lastStatus = status;
		}
		const missing = app.host?.missing ?? null;
		if (missing && missing !== lastMissing) Spicetify.showNotification(`Can't send '${missing.title}': ${missing.reason}`, true);
		lastMissing = missing;
	}

	function drawCard() {
		const guest = app.guest;
		card.hidden = !guest?.streaming;
		if (card.hidden) return;
		cardTitle.textContent = guest.state.title;
		cardArtist.textContent = guest.state.artist;
		cardTime.textContent = `${clock(guest.position)} / ${clock(guest.state.dur)}${guest.state.playing ? '' : ' · Paused'}`;
		const image = guest.art?.uri === guest.state.uri ? guest.art.image : '';
		cover.hidden = !image;
		if (image && cover.src !== image) cover.src = image;
	}

	function update() {
		render();
		notify();
		drawCard();
	}

	setInterval(drawCard, 1000);
	new Spicetify.Topbar.Button('LocalJam', ICON, () => {
		render();
		helper.check().then(render);
		Spicetify.PopupModal.display({ title: 'LocalJam', content: body, isLarge: true });
	});
	render();
	return { update };
}
