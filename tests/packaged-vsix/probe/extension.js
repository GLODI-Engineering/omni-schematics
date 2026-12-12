// Test-only extension. It exists so `@vscode/test-electron` has a development extension to
// host the probe in `suite.js`; the extension under test is the *installed* .vsix, not this.
exports.activate = () => {};
exports.deactivate = () => {};
