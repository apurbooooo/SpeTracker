import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'

const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'))
const fallback = config.rewrites.find(({ destination }) => destination === '/index.html')
const matchesFallback = new RegExp(`^${fallback.source}$`)

test('Vercel falls back for app paths and leaves built and public asset paths alone', () => {
  for (const path of ['/', '/editor', '/dashboard', '/summary', '/unknown/nested']) {
    assert.match(path, matchesFallback)
  }
  for (const path of ['/assets/main-123.js', '/assets/missing', '/spetracker-mark.svg', '/manus-routes.json', '/missing.css']) {
    assert.doesNotMatch(path, matchesFallback)
  }
})

const bundled = await build({
  stdin: {
    contents: `
      import { createElement } from 'react'
      import { renderToStaticMarkup } from 'react-dom/server.browser'
      import App from './src/App'
      export const render = () => renderToStaticMarkup(createElement(App))
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  jsx: 'automatic',
  platform: 'node',
  format: 'esm',
  write: false,
})
const { render } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)

test('initial rendering selects the requested route rather than falling back to home', () => {
  try {
    for (const [pathname, expected] of [
      ['/', 'Never lose your place'],
      ['/editor', 'Script editor'],
      ['/dashboard', 'Overview'],
      ['/summary', 'Session summary'],
      ['/editor/', 'Script editor'],
      ['/unknown/nested', '404 · Page not found'],
    ]) {
      globalThis.window = { location: { pathname } }
      const html = render()
      assert.ok(html.includes(expected), `${pathname} should render "${expected}"`)
      if (pathname !== '/') assert.ok(!html.includes('Never lose your place'))
    }
  } finally {
    delete globalThis.window
  }
})
