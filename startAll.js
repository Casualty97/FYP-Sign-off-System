//=====================================================
// File: startAll.js (Done by Yu Kang)
// Description: This script starts both the backend server and the kiosk server concurrently.
// Usage: Run this script using Node.js to start both servers.
// Note: Ensure that you have the necessary permissions to run child processes and that the required scripts exist in the specified paths.
//=====================================================

const { spawn } = require('child_process');
const path = require('path');

const scripts = ['backend/server.js', 'backend/kioskServer.js'];
const children = [];
// <Jun Kai start>
// Why the programs stop is left in a small note for the next start (backend/core/stopNote.js), and why they started
// is passed on to the servers: the logon shortcut that install.cmd makes runs "startAll.js --logon".
const stopNote = require('./backend/core/stopNote');
const passedOn = process.argv.includes('--logon') ? ['--logon'] : [];
let stopping = false;
let onPurpose = false; // stopped by Ctrl+C, a closed window or a stop request, not by a server that ended by itself
let noted = false;
// Windows gives this exit code (0xC000013A) to a program that a console event closed: Ctrl+C, and also a closed
// window. The kiosk server has no handler for them, so it ends with that code, sometimes before this program gets
// the same event. The code only says the stop was on purpose; the signal that follows says which one it was.
const CONSOLE_EVENT_EXIT = 0xC000013A;

// One plain line for a stop on purpose and "Stopped ..." per server, not exit codes. reason: the stop note's reason,
// or null when the signal with the reason has not come yet.
function beginStop(reason) {
	if (!noted && typeof reason === 'string') {
		noted = true;
		stopNote.write(reason);
	}
	if (stopping) return;
	stopping = true;
	onPurpose = true;
	console.log('Stopping both servers...');
}
// <Jun Kai end>

function startScript(scriptName) {
	const child = spawn(process.execPath, [path.join(__dirname, scriptName), ...passedOn], { // <Jun Kai/> passedOn
		cwd: __dirname,
		stdio: 'inherit',
		env: process.env,
	});

	child.on('exit', (code, signal) => {
		// <Jun Kai start>
		if (code === CONSOLE_EVENT_EXIT) beginStop(null);
		if (onPurpose) {
			console.log(`Stopped ${scriptName}`);
		} else {
			console.log(`Process ended: ${scriptName} ${signal ? `(${signal})` : `(code ${code})`}`);
			// a server that ends by itself takes the other one with it: say which one it was
			if (!stopping) stopNote.write('child-exit', `${scriptName} ended ${signal ? `(${signal})` : `(code ${code})`}, so startAll.js stopped the other server too.`);
			noted = true;
		}
		stopping = true;
		// <Jun Kai end>

		for (const otherChild of children) {
			if (otherChild !== child && !otherChild.killed) {
				otherChild.kill();
			}
		}

		if (!process.exitCode) {
			process.exitCode = onPurpose ? 0 : (code ?? 1); // <Jun Kai/> 0 when stopped on purpose
		}
	});

	child.on('error', (error) => {
		console.error(`Failed to start ${scriptName}:`, error.message);
		process.exitCode = 1;
	});

	children.push(child);
}

for (const scriptName of scripts) {
	startScript(scriptName);
}

function shutdown(reason) {
	beginStop(reason); // <Jun Kai/>
	for (const child of children) {
		if (!child.killed) {
			child.kill();
		}
	}
}

// <Jun Kai start> each way of stopping leaves its own reason; SIGHUP is what Windows sends when the window is closed
process.on('SIGINT', () => shutdown('ctrl-c'));
process.on('SIGTERM', () => shutdown('terminated'));
process.on('SIGHUP', () => shutdown('window-closed'));
// <Jun Kai end>
