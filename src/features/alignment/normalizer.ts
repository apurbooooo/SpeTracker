/** English-first comparison form. Display text must always come from the source. */
export function normalizeToken(text: string): string {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replace(/[\u2018\u2019\u02bc]/gu, "'")
    .replace(/[\u2010-\u2015]/gu, '-')
    .replace(/^[^\p{L}\p{M}\p{N}]+/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+$/gu, '')
}
