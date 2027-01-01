import { warn } from './log.js';

const HELPER_URL = 'http://localhost:47831';
const HELPER_TOKEN = '__LOCALJAM_TOKEN__';

async function askHelper(route, params = {}) {
	try {
		const response = await fetch(`${HELPER_URL}/${route}?${new URLSearchParams({ t: HELPER_TOKEN, ...params })}`);
		helper.ready = true;
		return response.ok ? response : null;
	} catch (e) {
		warn('the helper is not running', e);
		helper.ready = false;
		return null;
	}
}

export const helper = {
	installed: !HELPER_TOKEN.startsWith('__'),
	ready: false,
	async check() {
		if (helper.installed) await askHelper('ping');
		return helper.ready;
	},
	async file(path) {
		if (!helper.installed || !path) return null;
		const response = await askHelper('file', { path });
		return response && new File([await response.blob()], path.split('\\').at(-1));
	},
};
