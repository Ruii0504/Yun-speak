// Build the actual shared LAN page in a test VM with only its known local dependency.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const project = path.resolve(__dirname, '../../..');
const ts = require(path.join(project, 'desktop/node_modules/typescript/lib/typescript.js'));
function load(name) {
  const source = fs.readFileSync(path.join(project, 'relay/src', name + '.ts'), 'utf8');
  const js = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports = {};
  vm.runInNewContext(js, {exports, require(id) {
    assert.equal(name, 'phone');
    assert.equal(id, './phone-resampler');
    return load('phone-resampler');
  }}, {filename:name+'.test-fixture.js'});
  return exports;
}
module.exports = {ts, phonePage:load('phone').phonePage};
