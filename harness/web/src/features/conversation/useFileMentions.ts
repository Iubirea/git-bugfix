import { type KeyboardEvent, type RefObject, type SyntheticEvent, useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { FileMentionItem } from '../../api/types'

export interface MentionPopupState {
  open: boolean
  mode: 'file' | 'slash'
  query: string
  items: FileMentionItem[]
  selectedIndex: number
  loading: boolean
}

const SLASH_ACTIONS: FileMentionItem[] = [
  { path: '/mention', kind: 'dir' },
  { path: '/plan', kind: 'file' },
  { path: '/review', kind: 'file' },
]

export function extractMentionedFiles(text: string): string[] {
  const results: string[] = []
  const seen = new Set<string>()
  const rx = /@(?:"([^"]+)"|([^\s,，。；;]+))/g
  let m: RegExpExecArray | null = rx.exec(text)
  while (m !== null) {
    const val = (m[1] ?? m[2] ?? '').trim()
    if (val && !seen.has(val)) {
      seen.add(val)
      results.push(val)
    }
    m = rx.exec(text)
  }
  return results
}

export function useFileMentions(params: {
  projectId: string
  taskId: string
  inputRef: RefObject<HTMLTextAreaElement | null>
  draft: string
  disabled: boolean
  onDraftChange: (next: string) => void
}) {
  const { projectId, taskId, inputRef, draft, disabled, onDraftChange } = params
  const [popupState, setPopupState] = useState<MentionPopupState>({
    open: false,
    mode: 'file',
    query: '',
    items: [],
    selectedIndex: 0,
    loading: false,
  })
  const tokenRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 })
  const abortRef = useRef<AbortController | null>(null)
  const debounceRef = useRef<number | null>(null)

  const close = useCallback(() => {
    setPopupState(prev => (prev.open ? { ...prev, open: false } : prev))
  }, [])

  const fetchMentions = useCallback(
    (q: string) => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current)
      debounceRef.current = window.setTimeout(async () => {
        abortRef.current?.abort()
        const ctrl = new AbortController()
        abortRef.current = ctrl
        setPopupState(prev => ({ ...prev, loading: true }))
        try {
          const res = await api.listFileMentions(projectId, q, taskId, ctrl.signal)
          setPopupState(prev => ({
            ...prev,
            items: res.items,
            selectedIndex: 0,
            loading: false,
          }))
        } catch {
          setPopupState(prev => ({ ...prev, loading: false }))
        }
      }, 120)
    },
    [projectId, taskId],
  )

  const trackCaret = useCallback(
    (e?: SyntheticEvent<HTMLTextAreaElement>) => {
      if (disabled) {
        close()
        return
      }
      const el = (e?.currentTarget ?? inputRef.current)
      if (!el) return
      const caret = el.selectionStart ?? draft.length
      const before = el.value.slice(0, caret)

      // Check leading slash action
      const slashMatch = /(?:^|\n)(\/[a-z]*)$/i.exec(before)
      if (slashMatch && slashMatch[1]) {
        const q = slashMatch[1].toLowerCase()
        tokenRangeRef.current = { start: caret - slashMatch[1].length, end: caret }
        const matched = SLASH_ACTIONS.filter(a => a.path.startsWith(q))
        setPopupState({
          open: matched.length > 0,
          mode: 'slash',
          query: q,
          items: matched,
          selectedIndex: 0,
          loading: false,
        })
        return
      }

      // Check @ mention
      const atMatch = /(?:^|[\s,，。；;(])@(?:"([^"]*)|([^\s"]*))$/.exec(before)
      if (atMatch) {
        const q = (atMatch[1] ?? atMatch[2] ?? '').trim()
        const atPos = before.lastIndexOf('@')
        tokenRangeRef.current = { start: atPos, end: caret }
        setPopupState(prev => ({ ...prev, open: true, mode: 'file', query: q }))
        fetchMentions(q)
        return
      }
      close()
    },
    [close, disabled, draft.length, fetchMentions, inputRef],
  )

  const choose = useCallback(
    (item: FileMentionItem, expandDir = false) => {
      const { start, end } = tokenRangeRef.current
      if (popupState.mode === 'slash') {
        if (item.path === '/mention') {
          const next = draft.slice(0, start) + '@' + draft.slice(end)
          onDraftChange(next)
          tokenRangeRef.current = { start, end: start + 1 }
          setPopupState(prev => ({ ...prev, open: true, mode: 'file', query: '' }))
          fetchMentions('')
          return
        }
        const next = draft.slice(0, start) + item.path + ' ' + draft.slice(end)
        onDraftChange(next)
        close()
        return
      }

      const needsQuotes = /\s/.test(item.path)
      const inserted = needsQuotes
        ? `@"${item.path}"${expandDir ? '' : ' '}`
        : `@${item.path}${expandDir ? '' : ' '}`
      const next = draft.slice(0, start) + inserted + draft.slice(end)
      onDraftChange(next)
      const nextCaret = start + inserted.length
      requestAnimationFrame(() => {
        const el = inputRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(nextCaret, nextCaret)
        }
      })
      if (expandDir && item.kind === 'dir') {
        tokenRangeRef.current = { start, end: nextCaret }
        fetchMentions(item.path)
      } else {
        close()
      }
    },
    [close, draft, fetchMentions, inputRef, onDraftChange, popupState.mode],
  )

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (!popupState.open || popupState.items.length === 0) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setPopupState(prev => ({
          ...prev,
          selectedIndex: (prev.selectedIndex + 1) % prev.items.length,
        }))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setPopupState(prev => ({
          ...prev,
          selectedIndex: (prev.selectedIndex - 1 + prev.items.length) % prev.items.length,
        }))
      } else if (e.key === 'Enter') {
        const target = popupState.items[popupState.selectedIndex]
        if (target) {
          e.preventDefault()
          choose(target, false)
        }
      } else if (e.key === 'Tab') {
        const target = popupState.items[popupState.selectedIndex]
        if (target) {
          e.preventDefault()
          choose(target, target.kind === 'dir')
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        close()
      }
    },
    [choose, close, popupState.items, popupState.open, popupState.selectedIndex],
  )

  useEffect(() => () => abortRef.current?.abort(), [])

  return {
    popupState,
    trackCaret,
    choose,
    onKeyDown,
    close,
    ariaProps: {
      'aria-expanded': popupState.open,
      'aria-autocomplete': 'list' as const,
    },
  }
}
