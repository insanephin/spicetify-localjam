import { Guest } from './guest.js';
import { Host } from './host.js';
import { Library } from './library.js';
import { createUi } from './ui.js';

async function displayName() {
	try {
		return (await Spicetify.Platform.UserAPI.getUser()).displayName;
	} catch {
		return '';
	}
}

(async function main() {
	while (!(window.Spicetify?.Player?.data !== undefined && Spicetify.Topbar?.Button && Spicetify.PopupModal && Spicetify.showNotification && Spicetify.Platform)) {
		await new Promise(resolve => setTimeout(resolve, 200));
	}
	const app = {
		library: new Library(),
		host: null,
		guest: null,
		async startHost() {
			app.host = new Host({ name: await displayName(), library: app.library, onChange: ui.update });
			ui.update();
			await app.host.start();
		},
		stopHost() {
			app.host?.stop();
			app.host = null;
			ui.update();
		},
		async newGuest() {
			app.guest = new Guest({ name: await displayName(), library: app.library, onChange: ui.update, onNotice: text => Spicetify.showNotification(text, true) });
			ui.update();
			return app.guest;
		},
		leave() {
			app.guest?.leave();
			app.guest = null;
			ui.update();
		},
	};
	const ui = createUi(app);
	window.addEventListener('beforeunload', () => app.host?.stop());
})();
