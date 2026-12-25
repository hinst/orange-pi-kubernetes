//@ts-check
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = import.meta.dirname;
const destination = 'B:\\Storage\\Keys\\Orange-Pi';
const keep = 8;
const archivePattern = /^orange-pi-credentials-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.zip$/;

/** @param {string} directory */
function collectCredentials(directory) {
	const files = [];
	for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
		const relative = path.posix.join(directory, entry.name);
		if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
			files.push(...collectCredentials(relative));
		} else if (entry.isFile() && /\.(password|key-file)\.txt$/i.test(entry.name)) {
			files.push(relative);
		}
	}
	return files;
}

if (process.platform !== 'win32') throw new Error('Run this script on Windows with drive B: available.');
const files = collectCredentials('').sort();
if (!files.length) throw new Error('No credentials found. Existing backups left untouched.');

mkdirSync(destination, { recursive: true });
const timestamp = new Date().toISOString().replaceAll(':', '-');
const archive = path.join(destination, 'orange-pi-credentials-' + timestamp + '.zip');
const pending = archive + '.' + process.pid + '.partial';
const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');

try {
	execFileSync(tar, ['-cf', pending, '--format=zip', '--', ...files], { cwd: root });
	const entries = execFileSync(tar, ['-tf', pending], { encoding: 'utf8' }).trimEnd().split(/\r?\n/);
	if (entries.length !== files.length || entries.some((name, i) => name !== files[i]))
		throw new Error('ZIP file list verification failed.');

	// Read back the entries in archive order without writing credentials to disk again.
	const expected = Buffer.concat(files.map(file => readFileSync(path.join(root, file))));
	const result = spawnSync(tar, ['-xOf', pending], { maxBuffer: expected.length + 1024 * 1024 });
	if (result.status !== 0 || !result.stdout.equals(expected))
		throw new Error('ZIP content verification failed.');
	renameSync(pending, archive);
} finally {
	rmSync(pending, { force: true });
}
console.log('Verified ' + files.length + ' files in ' + archive);

const backups = readdirSync(destination, { withFileTypes: true })
	.filter(entry => entry.isFile() && archivePattern.test(entry.name))
	.map(entry => entry.name).sort().reverse();
for (const name of backups.slice(keep)) {
	rmSync(path.join(destination, name));
	console.log('Removed old backup ' + name);
}
