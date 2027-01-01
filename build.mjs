import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const modules = ['log', 'loudness', 'protocol', 'tags', 'library', 'codes', 'mailbox', 'link', 'follow', 'control', 'helper', 'output', 'player', 'streamer', 'sound', 'speaker', 'host', 'guest', 'ui', 'main'];
const at = path => new URL(path, import.meta.url);

const names = new Map();
const parts = modules.map(name => {
	const source = readFileSync(at(`src/${name}.js`), 'utf8');
	for (const [, id] of source.matchAll(/^(?:export )?(?:async )?(?:const|let|class|function\*?) (\w+)/gm)) {
		if (names.has(id)) throw new Error(`${id} is declared in both ${names.get(id)}.js and ${name}.js`);
		names.set(id, name);
	}
	return source.replace(/^import .*$\r?\n/gm, '').replace(/^export /gm, '').trim();
});
mkdirSync(at('dist/'), { recursive: true });
writeFileSync(at('dist/localjam.js'), `(() => {\n'use strict';\n\n${parts.join('\n\n')}\n})();\n`);
