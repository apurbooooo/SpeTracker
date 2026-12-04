import type { Script, ScriptDraft, Workspace } from '../types'

export function selectedDraft(scripts: Script[], workspace: Workspace): ScriptDraft | null {
  const id = workspace.selectedId
  if (!id) return null
  return workspace.drafts[id] ?? scripts.find((script) => script.id === id) ?? null
}

export function withDraft(workspace: Workspace, draft: ScriptDraft): Workspace {
  return { selectedId: draft.id, drafts: { ...workspace.drafts, [draft.id]: draft } }
}

export function sampleDraft(sample: Script, id: string): ScriptDraft {
  return { id, title: sample.title, text: sample.text }
}

export function withoutDraft(workspace: Workspace, id: string): Workspace {
  const drafts = { ...workspace.drafts }
  delete drafts[id]
  return { selectedId: id, drafts }
}

export function upsertScript(scripts: Script[], draft: ScriptDraft, duration: string): Script[] {
  const existing = scripts.find((script) => script.id === draft.id)
  const saved: Script = {
    id: draft.id,
    title: draft.title.trim() || 'Untitled presentation',
    text: draft.text,
    updatedAt: 'Edited just now',
    duration,
    status: existing?.status ?? 'Draft',
    accent: existing?.accent ?? 'mint',
  }
  return [saved, ...scripts.filter((script) => script.id !== draft.id)]
}

export function canPresent(draft: ScriptDraft | null): boolean {
  return Boolean(draft?.text.trim())
}
