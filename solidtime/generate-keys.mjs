//@ts-check
// Generate the secret files for the solidtime chart (gitignored).
// Equivalent to `php artisan self-host:generate-keys` from the docs:
// https://docs.solidtime.io/self-hosting/guides/docker
// Existing files are never overwritten. Run: node solidtime/generate-keys.mjs

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const chartRoot = path.dirname(fileURLToPath(import.meta.url));

/** @param {string} name @param {() => string} generate */
function ensureFile(name, generate) {
	const file = path.join(chartRoot, name);
	if (existsSync(file)) {
		console.log(`${name} exists, keeping it`);
		return;
	}
	writeFileSync(file, generate());
	console.log(`${name} generated`);
}

ensureFile('appKey.password.txt', () => 'base64:' + randomBytes(32).toString('base64'));

ensureFile('db.password.txt', () => randomBytes(24).toString('hex'));

const passportFiles = ['passportPrivateKey.password.txt', 'passportPublicKey.key-file.txt'];
if (passportFiles.some(name => !existsSync(path.join(chartRoot, name)))) {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', {
		modulusLength: 4096,
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		publicKeyEncoding: { type: 'spki', format: 'pem' },
	});
	ensureFile('passportPrivateKey.password.txt', () => privateKey);
	ensureFile('passportPublicKey.key-file.txt', () => publicKey);
} else {
	passportFiles.forEach(name => console.log(`${name} exists, keeping it`));
}
