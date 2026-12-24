// Owner: Role 3, Jun Kai.
// Loaded before every unit test file (npm run test:unit). The test runner of Node reads its own messages from the standard
// output of each test file. A line that the code under test prints there can land in the middle of such a message, and then the
// whole file fails with "Unable to deserialize cloned data". So the printed lines go to the error output, which is only shown.
// <Jun Kai start>
for (const name of ['log', 'info', 'debug']) console[name] = (...parts) => console.error(...parts);
// <Jun Kai end>
