import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const bundled = await build({ entryPoints: ['src/features/alignment/index.ts'], bundle: true, platform: 'node', format: 'esm', write: false })
const { normalizeToken, prepareScript } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
const prepare = (text) => prepareScript('script-1', 'revision-1', text)

test('preserves source and UTF-16 offsets, including supplementary Unicode characters', () => {
  const text = '  “Hello,”  café 🙂 world!\n\nNext.'
  const document = prepare(text)
  assert.equal(document.originalText, text)
  assert.deepEqual(document.tokens.map((token) => token.text), ['Hello,”', 'café', 'world!', 'Next.'])
  for (const token of document.tokens) {
    assert.equal(text.slice(token.startOffset, token.endOffset), token.text)
    assert.equal(token.id, `revision-1:${token.index}`)
  }
  assert.equal(document.tokens[2].startOffset, text.indexOf('world'))
  assert.equal(document.paragraphs.length, 2)
  assert.equal(document.sentences.length, 2)
  assert.ok(Object.isFrozen(document.tokens))
  assert.ok(Object.isFrozen(document.tokens[0]))
})

test('normalizes comparison forms without changing display text', () => {
  const text = 'Ｈｅｌｌｏ, DON’T co‐operate 3.14 naïve 中文'
  const document = prepare(text)
  assert.deepEqual(document.tokens.map((token) => token.normalized), ['hello', "don't", 'co-operate', '3.14', 'naïve', '中文'])
  assert.equal(document.tokens[0].text, 'Ｈｅｌｌｏ,')
  assert.equal(normalizeToken('“Quoted!”'), 'quoted')
})

test('keeps internal apostrophes, hyphens, and decimal points within words', () => {
  const document = prepare("don't we’ll re-enter 12.50 U.S. 10-20")
  assert.deepEqual(document.tokens.map((token) => token.text), ["don't", 'we’ll', 're-enter', '12.50', 'U.S.', '10-20'])
  assert.deepEqual(document.tokens.map((token) => token.normalized), ["don't", "we'll", 're-enter', '12.50', 'u.s', '10-20'])
})

test('treats common abbreviations and decimals as nonterminal, but closes quoted sentences', () => {
  const document = prepare('Dr. Smith paid 3.14 dollars. She said “Go now!” Mr. Jones agreed.')
  assert.equal(document.sentences.length, 3)
  assert.deepEqual(document.sentences.map((span) => document.originalText.slice(span.startOffset, span.endOffset)), [
    'Dr. Smith paid 3.14 dollars.', 'She said “Go now!”', 'Mr. Jones agreed.',
  ])
  assert.deepEqual(document.tokens.map((token) => token.sentenceIndex).filter((value, index, values) => index === 0 || value !== values[index - 1]), [0, 1, 2])
})

test('recognizes Bengali danda as sentence-ending punctuation', () => {
  const text = 'এটি প্রথম বাক্য। এটি দ্বিতীয় বাক্য।'
  const document = prepare(text)
  assert.deepEqual(document.tokens.map((token) => token.text), ['এটি', 'প্রথম', 'বাক্য।', 'এটি', 'দ্বিতীয়', 'বাক্য।'])
  assert.deepEqual(document.sentences.map((span) => text.slice(span.startOffset, span.endOffset)), [
    'এটি প্রথম বাক্য।', 'এটি দ্বিতীয় বাক্য।',
  ])
})

test('keeps mid-sentence abbreviations intact but closes at true abbreviation boundaries', () => {
  const midSentence = prepare('Dr. Rahman used e.g. examples in the talk. He met Dr.')
  assert.deepEqual(midSentence.sentences.map((span) => midSentence.originalText.slice(span.startOffset, span.endOffset)), [
    'Dr. Rahman used e.g. examples in the talk.', 'He met Dr.',
  ])

  const boundary = prepare('The examples ended etc. Then we stopped.')
  assert.deepEqual(boundary.sentences.map((span) => boundary.originalText.slice(span.startOffset, span.endOffset)), [
    'The examples ended etc.', 'Then we stopped.',
  ])
})

test('detects sentence punctuation separated from a word by whitespace', () => {
  const text = 'First sentence ! পরের বাক্য । শেষ বাক্য?'
  const document = prepare(text)
  assert.deepEqual(document.tokens.map((token) => token.text), ['First', 'sentence', 'পরের', 'বাক্য', 'শেষ', 'বাক্য?'])
  assert.deepEqual(document.sentences.map((span) => text.slice(span.startOffset, span.endOffset)), [
    'First sentence !', 'পরের বাক্য ।', 'শেষ বাক্য?',
  ])
  assert.equal(document.sentences[0].endOffset, text.indexOf('!') + 1)
  assert.equal(document.sentences[1].endOffset, text.indexOf('।') + 1)
})

test('keeps emoji and symbols outside word-token boundaries', () => {
  const text = 'Hello🙂world €100 + বাংলা'
  const document = prepare(text)
  assert.deepEqual(document.tokens.map((token) => token.text), ['Hello', 'world', '100', 'বাংলা'])
  for (const token of document.tokens) {
    assert.equal(text.slice(token.startOffset, token.endOffset), token.text)
    assert.equal(/[\p{S}\p{Extended_Pictographic}]/u.test(token.text), false)
  }
})

test('single newlines stay in a paragraph; blank lines start a new paragraph and sentence', () => {
  const text = 'First line\ncontinues here\n\n  Second paragraph.\r\n\r\nThird'
  const document = prepare(text)
  assert.equal(document.paragraphs.length, 3)
  assert.equal(document.sentences.length, 3)
  assert.deepEqual(document.tokens.map((token) => token.paragraphIndex), [0, 0, 0, 0, 1, 1, 2])
  for (const span of [...document.paragraphs, ...document.sentences]) {
    assert.ok(span.startOffset < span.endOffset)
    assert.ok(span.firstTokenIndex < span.endTokenIndex)
  }
})

test('empty and whitespace-only text yield no tokens or spans', () => {
  for (const text of ['', ' \t\n\n  ', '\r\n']) {
    const document = prepare(text)
    assert.equal(document.originalText, text)
    assert.deepEqual(document.tokens, [])
    assert.deepEqual(document.sentences, [])
    assert.deepEqual(document.paragraphs, [])
  }
})

test('revision ID changes token identities without changing script offsets', () => {
  const first = prepareScript('script-1', 'revision-a', 'Same words.')
  const second = prepareScript('script-1', 'revision-b', 'Same words.')
  assert.notEqual(first.tokens[0].id, second.tokens[0].id)
  assert.equal(first.tokens[0].startOffset, second.tokens[0].startOffset)
  assert.throws(() => prepareScript('', 'revision', 'Text'), /IDs are required/)
})
