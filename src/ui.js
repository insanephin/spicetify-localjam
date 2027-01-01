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
.localjam label.check { display: flex; gap: 8px; align-items: center; }
.localjam input[type=checkbox] { width: auto; margin: 0; accent-color: var(--spice-button); }
.localjam textarea { min-height: 72px; resize: vertical; font-family: monospace; font-size: .75rem; word-break: break-all; }
.localjam button { padding: 8px 18px; border: 1px solid var(--spice-subtext); border-radius: 999px; background: transparent; color: var(--spice-text); font: inherit; font-weight: 700; cursor: pointer; }
.localjam button.main { border-color: transparent; background: var(--spice-button); color: var(--spice-main); }
.localjam button:disabled { opacity: .5; cursor: default; }
:is(.localjam, .localjam-card) :focus-visible { outline: 2px solid var(--spice-text); outline-offset: 2px; }
.localjam summary { cursor: pointer; font-weight: 700; }
.localjam details[open] summary { margin-block-end: 10px; }
.localjam .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.localjam .quiet { color: var(--spice-subtext); font-size: .875rem; }
.localjam .alert { color: var(--spice-notification-error, #f15e6c); }
.localjam .alert:empty { display: none; }
.localjam-card { position: fixed; inset-inline-end: 16px; inset-block-end: 104px; z-index: 100; display: flex; gap: 12px; align-items: center; width: 320px; box-sizing: border-box; padding: 10px 14px 10px 10px; border-radius: 8px; background: var(--spice-card); color: var(--spice-text); box-shadow: 0 8px 24px rgb(0 0 0 / .5); font-size: .875rem; }
.localjam-card[hidden], .localjam-card img[hidden] { display: none; }
.localjam-card img { width: 56px; height: 56px; border-radius: 4px; object-fit: cover; }
.localjam-card > div { flex: 1; min-width: 0; }
.localjam-card .controls { display: flex; justify-content: center; gap: 8px; }
.localjam-card .controls[hidden] { display: none; }
.localjam-card button { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--spice-text); cursor: pointer; }
.localjam-card button:hover { background: var(--spice-button-disabled); }
.localjam-card input { display: block; width: 100%; margin: 6px 0; accent-color: var(--spice-button); }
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

const explain = ({ title, reason, place }) => `Can't send '${title}': ${reason}${place}`;

const PICTURES = {
	Previous: 'M3 2h2v5l8-5v12L5 9v5H3z',
	Play: 'M4 2l10 6-10 6z',
	Pause: 'M3 2h4v12H3zM9 2h4v12H9z',
	Next: 'M13 2h-2v5L3 2v12l8-5v5h2z',
};
const picture = name => `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="${PICTURES[name]}"/></svg>`;

export function createUi(app) {
	document.head.append(el('style', { textContent: CSS }));
	const body = el('div', { className: 'localjam' });
	const cover = el('img', { alt: '', hidden: true });
	const cardTitle = el('span', { className: 'title' });
	const cardArtist = el('span');
	const cardTime = el('span', { className: 'quiet' });
	const session = () => app.host ?? app.guest;
	const control = (name, run) => {
		const node = el('button', { type: 'button', innerHTML: picture(name) });
		node.setAttribute('aria-label', name);
		node.addEventListener('click', run);
		return node;
	};
	const toggleButton = control('Play', () => session()?.press({ name: session().heard?.playing ? 'pause' : 'resume' }));
	const controls = el('div', { className: 'controls' },
		control('Previous', () => session()?.press({ name: 'previous' })),
		toggleButton,
		control('Next', () => session()?.press({ name: 'next' })));
	const bar = el('input', { type: 'range', min: 0, step: 1000 });
	bar.setAttribute('aria-label', 'Seek');
	let dragging = false;
	bar.addEventListener('input', () => {
		dragging = true;
		showTime(Number(bar.value));
	});
	for (const end of ['pointerup', 'pointercancel', 'blur']) bar.addEventListener(end, () => setTimeout(() => (dragging = false)));
	bar.addEventListener('change', () => {
		dragging = false;
		session()?.press({ name: 'seek', pos: Number(bar.value) });
	});
	const card = el('div', { className: 'localjam-card', hidden: true }, cover, el('div', {}, cardTitle, cardArtist, bar, cardTime, controls));
	card.setAttribute('role', 'group');
	card.setAttribute('aria-label', 'LocalJam');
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

	function toggle(label, read, write) {
		const box = el('input', { type: 'checkbox' });
		box.addEventListener('change', () => write(box.checked));
		live.push(() => (box.checked = read()));
		return el('label', { className: 'check' }, box, label);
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
			session()?.reloadTrack();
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

	const missingText = () => liveText(() => {
		const missing = session()?.missing;
		return missing ? `${explain(missing)}. Only friends who have the same file can hear it.` : '';
	}, { className: 'alert', role: 'status' });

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
				toggle('Friends can control playback', () => app.host.allowed, allowed => app.host.setAllowed(allowed)),
				missingText()),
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
				liveText(() => (app.guest.gaveUp ? "Your Spotify can't play this song. You'll be back in sync from the next song." : ''), { className: 'alert' }),
				missingText()),
			folder(),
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
		const missing = session()?.missing ?? null;
		if (missing && missing !== lastMissing) Spicetify.showNotification(explain(missing), true);
		lastMissing = missing;
	}

	function showTime(pos) {
		const song = session()?.heard;
		if (!song) return;
		const { dur, playing } = song;
		bar.setAttribute('aria-valuetext', `${clock(pos)} of ${clock(dur)}`);
		cardTime.textContent = `${clock(pos)} / ${clock(dur)}${playing ? '' : ' · Paused'}`;
	}

	function drawCard() {
		const song = session()?.heard;
		card.hidden = !song;
		if (!song) {
			dragging = false;
			return;
		}
		cardTitle.textContent = song.title;
		cardArtist.textContent = song.artist;
		controls.hidden = !song.controls;
		bar.disabled = !song.controls;
		bar.max = song.dur;
		if (!dragging) {
			bar.value = song.pos;
			showTime(song.pos);
		}
		const action = song.playing ? 'Pause' : 'Play';
		if (toggleButton.getAttribute('aria-label') !== action) {
			toggleButton.setAttribute('aria-label', action);
			toggleButton.innerHTML = picture(action);
		}
		cover.hidden = !song.image;
		if (song.image && cover.src !== song.image) cover.src = song.image;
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
