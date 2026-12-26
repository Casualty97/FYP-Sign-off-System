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
const passedOn = process.argv.includes('--logon') ? ['--logon'] : [];
// What happens when a server ends is decided in backend/core/starter.js: the kiosk server alone leaves the admin
// server running, the admin server is started again a few times, and a stop on purpose stops both.
const starter = require('./backend/core/starter').createStarter({ root: __dirname, restart: (scriptName) => startScript(scriptName) });
// <Jun Kai end>

function startScript(scriptName) {
	const child = spawn(process.execPath, [path.join(__dirname, scriptName), ...passedOn], { // <Jun Kai/> passedOn
		cwd: __dirname,
		stdio: ['inherit', 'inherit', 'inherit', 'ipc'], // <Jun Kai/> ipc: the kiosk server says when it answers
		env: process.env,
	});
	child.on('message', (message) => { if (message === 'answers') starter.answered(scriptName); }); // <Jun Kai/>

	child.on('exit', (code, signal) => {
		// <Jun Kai start>
		if (children.includes(child)) children.splice(children.indexOf(child), 1); // a server that ended is not a child any more
		// true: the other server keeps running, so the lines below that stop it and set the exit code are skipped
		if (starter.ended(scriptName, code, signal)) return;
		// <Jun Kai end>

		for (const otherChild of children) {
			if (otherChild !== child && !otherChild.killed) {
				otherChild.kill();
			}
		}

		if (!process.exitCode) {
			process.exitCode = starter.onPurpose() ? 0 : (code ?? 1); // <Jun Kai/> 0 when stopped on purpose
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
	starter.beginStop(reason); // <Jun Kai/>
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
