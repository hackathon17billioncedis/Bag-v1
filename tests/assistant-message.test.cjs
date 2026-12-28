const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const filename = path.resolve(__dirname, '../components/assistant-message.tsx')
const source = fs.readFileSync(filename, 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const renderedModule = new Module(filename, module)
renderedModule.filename = filename
renderedModule.paths = Module._nodeModulePaths(path.dirname(filename))
renderedModule._compile(compiled, filename)
const { AssistantMessage } = renderedModule.exports
const render = (text) => renderToStaticMarkup(React.createElement(AssistantMessage, { text }))

test('preserves code and special characters in fenced blocks', () => {
  const html = render('\x60\x60\x60js\nconst snake_case = a * b;\n\x60\x60\x60')
  assert.match(html, /const snake_case = a \* b;/)
  assert.match(html, /reply-code-label/)
})

test('renders ordered lists and inline formatting', () => {
  const html = render('## Steps\n\n3. Use **care**\n4. Run \x60npm test\x60')
  assert.match(html, /<ol start="3">/)
  assert.match(html, /<strong>care<\/strong>/)
  assert.match(html, /<code>npm test<\/code>/)
})

test('escapes markup in assistant text', () => {
  const html = render('<script>alert(1)</script>')
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /&lt;script&gt;/)
})
