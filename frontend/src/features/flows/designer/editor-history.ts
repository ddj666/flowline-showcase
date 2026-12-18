import { createStore } from 'zustand/vanilla'
import type { FlowValues } from '../types'

type Snapshot = { values: FlowValues; selectedId: string }

type EditorState = Snapshot & {
  past: Snapshot[]
  future: Snapshot[]
  select: (id: string) => void
  change: (values: FlowValues) => void
  undo: () => void
  redo: () => void
  load: (values: FlowValues, resetSelection?: boolean) => void
}

/** 创建带撤销/重做历史的编辑器 store；历史最多保留 50 步，载入新内容时清空。 */
export function createFlowEditorStore(values: FlowValues) {
  return createStore<EditorState>((set, get) => ({
    values,
    selectedId: values.steps[0].id,
    past: [],
    future: [],
    select: (selectedId) => set({ selectedId }),
    change: (next) => {
      const current = get()
      set({
        values: next,
        past: [...current.past.slice(-49), { values: current.values, selectedId: current.selectedId }],
        future: [],
        selectedId: next.steps.some((s) => s.id === current.selectedId) ? current.selectedId : next.steps[0].id,
      })
    },
    undo: () => {
      const current = get(),
        previous = current.past.at(-1)
      if (previous)
        set({
          ...previous,
          past: current.past.slice(0, -1),
          future: [{ values: current.values, selectedId: current.selectedId }, ...current.future],
        })
    },
    redo: () => {
      const current = get(),
        next = current.future[0]
      if (next)
        set({
          ...next,
          past: [...current.past, { values: current.values, selectedId: current.selectedId }],
          future: current.future.slice(1),
        })
    },
    load: (next, resetSelection = false) =>
      set((current) => ({
        values: next,
        past: [],
        future: [],
        selectedId:
          !resetSelection && next.steps.some((s) => s.id === current.selectedId)
            ? current.selectedId
            : next.steps[0].id,
      })),
  }))
}
