import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

async function loadModule(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

const workspaceModule = await loadModule('src/lib/scriptWorkspace.ts')
const storage = await loadModule('src/lib/storage.ts')
const { canPresent, sampleDraft, selectedDraft, upsertScript, withDraft, withoutDraft } = workspaceModule

function memoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
    values,
  }
}

test('rename updates the same script ID without removing a different script with the same title', () => {
  const scripts = [
    { id: 'a', title: 'First', text: 'One', updatedAt: 'old', duration: '00:01', status: 'Ready', accent: 'lime' },
    { id: 'b', title: 'Shared', text: 'Two', updatedAt: 'old', duration: '00:01', status: 'Draft', accent: 'mint' },
  ]
  const updated = upsertScript(scripts, { id: 'a', title: 'Shared', text: 'Changed' }, '00:03')
  assert.equal(updated.length, 2)
  assert.deepEqual(updated.map((script) => script.id), ['a', 'b'])
  assert.equal(updated[0].text, 'Changed')
  assert.equal(updated[0].status, 'Ready')
})

test('drafts and selected script restore across a storage round trip', () => {
  globalThis.localStorage = memoryStorage()
  const scripts = [{ id: 'a', title: 'Saved', text: 'Original', updatedAt: 'old', duration: '00:01', status: 'Draft', accent: 'mint' }]
  const workspace = withDraft({ selectedId: null, drafts: {} }, { id: 'a', title: 'Renamed', text: 'Unsaved text' })
  assert.equal(storage.saveScripts(scripts), true)
  assert.equal(storage.saveWorkspace(workspace), true)
  assert.equal(selectedDraft(storage.loadScripts(), storage.loadWorkspace())?.text, 'Unsaved text')
  assert.equal(selectedDraft(storage.loadScripts(), withoutDraft(storage.loadWorkspace(), 'a'))?.text, 'Original')
})

test('empty scripts still allow an explicit sample draft, while empty text cannot present', () => {
  globalThis.localStorage = memoryStorage()
  assert.equal(storage.saveScripts([]), true)
  assert.deepEqual(storage.loadScripts(), [])
  const sample = sampleDraft({ id: 'built-in', title: 'Sample', text: 'Good morning', updatedAt: 'old', duration: '00:01', status: 'Draft', accent: 'mint' }, 'new-sample-id')
  const workspace = withDraft({ selectedId: null, drafts: {} }, sample)
  assert.equal(selectedDraft(storage.loadScripts(), workspace)?.id, sample.id)
  assert.equal(canPresent(selectedDraft([], workspace)), true)
  assert.equal(canPresent({ ...sample, text: '   ' }), false)
  assert.equal(canPresent(null), false)
})

test('malformed stored scripts, workspace, and settings use safe defaults', () => {
  globalThis.localStorage = memoryStorage()
  localStorage.setItem('spetracker:scripts', '{bad')
  localStorage.setItem('spetracker:workspace:v1', JSON.stringify({ selectedId: 'x', drafts: { x: { id: 'y', title: 'Bad', text: 'Text' } } }))
  localStorage.setItem('spetracker:settings', JSON.stringify({ pace: 'fast' }))
  assert.ok(storage.loadScripts().length > 0)
  assert.deepEqual(storage.loadWorkspace(), { selectedId: null, drafts: {} })
  assert.equal(storage.loadSettings().pace, 1)
  localStorage.setItem('spetracker:settings', JSON.stringify({
    fontSize: 40,
    pace: 1.3,
    theme: 'light',
    autoScroll: false,
    reduceMotion: true,
    highContrast: true,
    showTranscript: false,
    keepScreenAwake: true,
  }))
  const migrated = storage.loadSettings()
  assert.deepEqual(migrated, {
    fontSize: 40,
    pace: 1.3,
    theme: 'light',
    autoScroll: false,
    reduceMotion: true,
    highContrast: true,
    showTranscript: false,
    keepScreenAwake: true,
    speechLanguage: 'en-US',
  })
  localStorage.setItem('spetracker:settings', JSON.stringify({ ...migrated, speechLanguage: '' }))
  assert.equal(storage.loadSettings().fontSize, 32)
  localStorage.setItem('spetracker:settings', JSON.stringify({ ...migrated, speechLanguage: 42 }))
  assert.equal(storage.loadSettings().speechLanguage, 'en-US')
})

test('storage failures are reported as failures', () => {
  globalThis.localStorage = { getItem: () => { throw Error('blocked') }, setItem: () => { throw Error('blocked') } }
  assert.equal(storage.saveScripts([]), false)
  assert.equal(storage.saveWorkspace({ selectedId: null, drafts: {} }), false)
  assert.equal(storage.saveSettings(storage.loadSettings()), false)
  assert.deepEqual(storage.loadWorkspace(), { selectedId: null, drafts: {} })
})
